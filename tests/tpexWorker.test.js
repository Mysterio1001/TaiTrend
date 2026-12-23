import test from 'node:test'
import assert from 'node:assert/strict'
import worker from '../worker/tpex.js'

const origin = 'https://taitrend.handlebyme.com'
const endpoint = origin + '/api/tpex?code=6488&month=202612'
const table = {
  date: '20261201',
  fields: ['日 期', '成交張數', '成交仟元', '開盤', '最高', '最低', '收盤', '漲跌', '筆數'],
  data: [['115/12/01', '8,977', '5,456,109', '618.00', '618.00', '584.00', '618.00', '56.00', '12,314']],
  totalCount: 1
}
const monthly = { stat: 'ok', code: '6488', date: table.date, tables: [table] }

test('TT-105 只查詢固定的櫃買月表，不轉送用戶端標頭或快取結果', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(monthly))
  const response = await worker.fetch(new Request(endpoint, { headers: { 'X-Test': 'client' } }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'no-store')
  assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
  assert.deepEqual(await response.json(), monthly)
  assert.equal(upstream.mock.callCount(), 1)
  const [url, options] = upstream.mock.calls[0].arguments
  assert.equal(
    url,
    'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?date=2026%2F12%2F01&code=6488&response=json'
  )
  assert.equal(options.redirect, 'manual')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.headers, undefined)
})

test('TT-105 上櫃 ETF 允許掛牌首日的星號及掛牌前空月', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', async () => {
    const date = '20260401'
    const data = [['115/04/15*', '43,428', '694,617', '15.96', '16.03', '15.96', '16.03', '0.34', '5,252']]
    return Response.json({ stat: 'ok', code: '00998A', date, tables: [{ ...table, date, data }] })
  })
  const request = (month) => new Request(origin + '/api/tpex?month=' + month + '&code=00998A')
  const listed = await worker.fetch(request('202604'))
  assert.equal((await listed.json()).tables[0].data[0][0], '115/04/15*')
  const date = '20260301'
  const empty = { stat: 'ok', code: '00998A', date, tables: [{ ...table, date, data: [], totalCount: 0 }] }
  upstream.mock.mockImplementation(async () => Response.json(empty))
  const earlier = await worker.fetch(request('202603'))
  assert.equal(earlier.status, 200)
  assert.deepEqual(await earlier.json(), empty)
})

test('TT-105 非預期來源、路徑、方法、代號、年月或額外參數不發出請求', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', () => {})
  const post = await worker.fetch(new Request(endpoint, { method: 'POST' }))
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('Allow'), 'GET')
  for (const url of [endpoint.replace(origin, 'https://example.org'), endpoint.replace('tpex', 'tpex2')])
    assert.equal((await worker.fetch(new Request(url))).status, 404)
  for (const query of [
    '', 'code=6488', 'month=202612', 'code=6488a&month=202612', 'code=6488XYZ&month=202612',
    'code=6488&month=202600', 'code=6488&month=202613', 'code=6488&month=000001',
    'code=6488&month=202612&code=0050', 'code=6488&month=202612&extra=1'
  ]) {
    const response = await worker.fetch(new Request(origin + '/api/tpex?' + query))
    assert.equal(response.status, 400, query)
  }
  assert.equal(upstream.mock.callCount(), 0)
})

test('TT-105 代號、年月、筆數或表格異常時拒絕回傳行情', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', () => {})
  for (const payload of [
    null,
    { ...monthly, stat: 'fail' },
    { ...monthly, code: '2330' },
    { ...monthly, date: '20261101' },
    { ...monthly, tables: [] },
    { ...monthly, tables: [{ ...table, date: '20261101' }] },
    { ...monthly, tables: [{ ...table, totalCount: 2 }] },
    { ...monthly, tables: [{ ...table, data: [null] }] }
  ]) {
    upstream.mock.mockImplementation(async () => Response.json(payload))
    const response = await worker.fetch(new Request(endpoint))
    assert.equal(response.status, 502)
    assert.ok((await response.json()).error)
  }
})

test('TT-105 區分上游限流、格式錯誤、連線失敗及八秒逾時', async (t) => {
  const upstream = t.mock.method(globalThis, 'fetch', () => {})
  for (const [status, expected] of [[302, 502], [429, 429], [503, 502], [200, 502]]) {
    upstream.mock.mockImplementation(async () => new Response('<html>', { status }))
    const response = await worker.fetch(new Request(endpoint))
    assert.equal(response.status, expected)
    assert.doesNotMatch((await response.json()).error, /html/)
  }
  upstream.mock.mockImplementation(async () => { throw new Error('internal') })
  const failed = await worker.fetch(new Request(endpoint))
  assert.equal(failed.status, 502)
  assert.doesNotMatch((await failed.json()).error, /internal/)
  const timer = t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort())
  upstream.mock.mockImplementation(async (_, { signal }) => signal.throwIfAborted())
  const timeout = await worker.fetch(new Request(endpoint))
  assert.equal(timer.mock.calls[0].arguments[0], 8000)
  assert.equal(timeout.status, 504)
})
