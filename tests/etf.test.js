import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchETF } from '../js/api/etf.js'

const listed = { type: 'ETF', market: '上市', code: '0050', name: '元大台灣50' }
const otc = { type: 'ETF', market: '上櫃', code: '00679B', name: '元大美債20年' }
const today = { expectedDate: '2026-12-22' }
const july = ['0050', '元大台灣50', '115年07月21日', '115年07月27日', '115年08月10日', '0.6']

function mockApi(t, data) {
  const urls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(new URL(url))
    return data instanceof Response ? data : Response.json(data)
  })
  return urls
}

test('上市 ETF 依除息日取最近 365 天，排除其他代號、無效金額及未來公告', async (t) => {
  const urls = mockApi(t, {
    status: 'ok',
    data: [
      july,
      july,
      ['0050 ', '元大台灣50', '115年1月22日', '115年01月28日', '115年02月11日', '1.0'],
      ['0050', '', '114年12月23日', '', '', '2.7'],
      ['0050', '', '114年12月22日', '', '', '3.3'],
      ['0050', '', '115年12月23日', '', '', '4.2'],
      ['0050', '', '115年12月22日', '', '', '無收益分配'],
      ['0050', '', '115年02月29日', '', '', '6.4'],
      ['0056', '', '115年12月21日', '', '', '5.4']
    ]
  })
  const result = await fetchETF(listed, today)
  assert.equal(urls.length, 1)
  assert.equal(urls[0].hostname, 'www.twse.com.tw')
  assert.equal(urls[0].searchParams.get('stkNo'), '0050')
  assert.equal(urls[0].searchParams.get('startDate'), '20251223')
  assert.equal(urls[0].searchParams.get('endDate'), '20261222')
  assert.deepEqual(
    result.items.map((item) => item.value),
    ['0.6 元／單位', '1 元／單位', '3 次']
  )
  assert.match(result.items[0].date, /2026-07-21/)
  assert.match(result.items[0].note, /2026-08-10/)
  assert.match(result.items[1].note, /分割/)
  assert.match(result.items[2].date, /2025-12-23 至 2026-12-22/)
  assert.match(result.source, /證券交易所/)
  assert.ok(result.links.some((link) => link.url.endsWith('/0050')))
})

test('公告發放日在未來時標為預計發放，不誤示成已收到配息', async (t) => {
  mockApi(t, { status: 'ok', data: [july] })
  const result = await fetchETF(listed, { expectedDate: '2026-07-22' })
  assert.match(result.items[0].note, /預計發放日 2026-08-10/)
})

test('上櫃 ETF 使用 FinMind 除息結果，不將除權或其他股票納入紀錄', async (t) => {
  const row = {
    stock_id: '00679B',
    date: '2026-02-26',
    stock_or_cache_dividend: '除息',
    stock_and_cache_dividend: 0.28
  }
  const urls = mockApi(t, {
    status: 200,
    data: [
      row,
      { ...row, date: '2026-04-01', stock_or_cache_dividend: '除權' },
      { ...row, stock_id: '00687B', date: '2026-05-11' },
      { ...row, stock_and_cache_dividend: -1 }
    ]
  })
  const { items, source, links } = await fetchETF(otc, today)
  assert.equal(urls.length, 1)
  assert.equal(urls[0].hostname, 'api.finmindtrade.com')
  assert.equal(urls[0].searchParams.get('dataset'), 'TaiwanStockDividendResult')
  assert.equal(urls[0].searchParams.get('data_id'), otc.code)
  assert.equal(urls[0].searchParams.get('start_date'), '2025-12-23')
  assert.deepEqual(
    items.map((item) => item.value),
    ['0.28 元／單位', '1 次']
  )
  assert.match(items[0].note, /發放日請查/)
  assert.match(source, /FinMind/)
  assert.ok(links.every((link) => new URL(link.url).hostname === 'info.tpex.org.tw'))
})

test('查無配息或服務失敗時只顯示限制和官方引導，不補零', async (t) => {
  for (const data of [
    { status: 'ok', data: [] },
    { status: 'ok', data: [july, [...july.slice(0, 5), '0.9']] },
    { status: 'ok' },
    new Response(null, { status: 403 })
  ]) {
    mockApi(t, data)
    const result = await fetchETF(listed, today)
    assert.deepEqual(result.items, [])
    assert.match(result.warning, /查無|無法取得/)
    assert.match(result.warning, /費用率/)
    assert.ok(result.links.length)
    t.mock.restoreAll()
  }
})

test('非 ETF、外幣交易櫃檯、無效日期及已取消的工作不送出請求', async (t) => {
  const urls = mockApi(t, {})
  const ordinary = await fetchETF({ type: '股票', code: '2330', market: '上市' }, today)
  assert.deepEqual(ordinary.items, [])
  for (const info of [
    { ...otc, code: '00687C' },
    { ...listed, code: '00625K' }
  ]) {
    const result = await fetchETF(info, today)
    assert.deepEqual(result.items, [])
    assert.match(result.warning, /外幣/)
  }
  await assert.rejects(fetchETF(listed, { expectedDate: '2026-02-29' }), /預期交易日/)
  await assert.rejects(fetchETF(otc, { ...today, signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(urls.length, 0)
})
