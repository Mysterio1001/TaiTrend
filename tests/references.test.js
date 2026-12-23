import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchHistory } from '../js/api/index.js'
import { analyze } from '../js/analysis/index.js'
import { createCache } from '../js/services/cache.js'
import { createMarket } from '../js/services/market.js'
import { createState } from '../js/store/state.js'
import { retry } from '../js/ui/format.js'

const info = { code: '0056', market: '上市', type: 'ETF' }
const session = { expectedDate: '2026-12-22', phase: 'closed', verified: true }
const values = Array.from({ length: 260 }, (_, i) => {
  const date = new Date(Date.parse(session.expectedDate) - (259 - i) * 86400000).toISOString().slice(0, 10)
  const close = i < 218 ? 100 : 97
  return { date, open: close, max: close, min: close, close, spread: 0, Trading_Volume: 100 }
})
const date = values.at(-42).date
const rocDate = date.replace(/^(\d+)-(\d+)-(\d+)$/, (_, y, m, d) => (Number(y) - 1911) + '年' + m + '月' + d + '日')
const official = [rocDate, '0056', '元大高股息', '100.00', '97.00']
const fields = ['資料日期', '股票代號', '股票名稱', '除權息前收盤價', '除權息參考價']
const event = { date, before_price: 100, after_price: 97 }

function fixtures(t) {
  const api = { listed: [official], calls: [], dividends: null, prices: structuredClone(values) }
  t.mock.method(globalThis, 'fetch', async (href) => {
    const url = new URL(href)
    const dataset = url.searchParams.get('dataset')
    api.calls.push(url)
    if (dataset === 'TaiwanStockPrice') return Response.json({ data: api.prices })
    if (dataset === 'TaiwanStockDividendResult') {
      if (!api.dividends) throw new Error('連線失敗')
      return Response.json({ data: api.dividends })
    }
    if (dataset === 'TaiwanStockSplitPrice') return Response.json({ data: [] })
    if (!api.listed) throw new Error('查詢失敗')
    return Response.json({ stat: 'OK', fields, data: api.listed })
  })
  return api
}

test('官方除息公告須與代號、日期、前收吻合，恢復後日線、三週期評分及訊號與主來源一致', async (t) => {
  const api = fixtures(t)
  const actual = await fetchHistory(info, session)
  assert.match(actual.source, /證交所除權息/)
  assert.equal(api.calls.length, 3)
  const url = api.calls.at(-1)
  assert.equal(url.pathname, '/rwd/zh/exRight/TWT49U')
  assert.equal(url.searchParams.get('startDate'), date.replaceAll('-', ''))
  assert.equal(url.searchParams.get('endDate'), date.replaceAll('-', ''))
  assert.equal(actual.rows.at(-43).close, 100)
  assert.equal(actual.rows.at(-43).adjustedClose, 97)
  api.dividends = [event]
  const primary = await fetchHistory(info, session)
  assert.equal(api.calls.length, 5)
  assert.deepEqual(actual.rows, primary.rows)
  for (const mode of ['shortTerm', 'swing', 'longTerm']) {
    const a = analyze(info.code, actual.rows, info, mode)
    assert.equal(a.comparableCount, 260)
    assert.equal(a.ready, true)
    assert.equal(a.score, 50)
    assert.equal(a.signal, '觀望')
    assert.equal(retry(info.code, { ...actual, status: 'current', analysis: a }), '')
  }
})

test('錯誤日期、其他股票、前收不合、重複或無效公告都不得跨越斷點，上櫃不查上市除息表', async (t) => {
  const api = fixtures(t)
  for (api.listed of [
    [['115年01月01日', ...official.slice(1)]],
    [[rocDate, '0050', '', 100, 97]],
    [[rocDate, '0056', '', 111, 97]],
    [official, official],
    [[rocDate, '0056', '', 100, 0]],
    []
  ]) {
    const result = await fetchHistory(info, session)
    const a = analyze(info.code, result.rows, info)
    assert.equal(a.comparableCount, 42)
    assert.equal(a.score, null)
    assert.match(a.plain, /除權息或分割資料待確認.*42 筆可用，還差 18 筆/)
    assert.equal(result.rows.at(-42).adjustedClose, null)
    assert.doesNotMatch(result.source, /證交所/)
  }
  api.calls.length = 0
  const otc = await fetchHistory({ code: '6488', market: '上櫃' }, session)
  assert.equal(otc.rows.at(-42).adjustmentPending, true)
  assert.equal(api.calls.length, 2)
  assert.ok(api.calls.every((url) => url.hostname === 'api.finmindtrade.com'))
})

test('前次除息參考價需與本次行情交叉核對，重新換算且不覆蓋本次價格', async (t) => {
  const api = fixtures(t)
  api.dividends = [event]
  const { rows: previousRows } = await fetchHistory(info, session)
  api.calls.length = 0
  api.dividends = null
  Object.assign(api.prices.at(-1), { close: 98, max: 98, spread: 1 })
  const result = await fetchHistory(info, { ...session, previousRows })
  assert.equal(api.calls.length, 2)
  assert.match(result.source, /參考價快取/)
  assert.equal(result.rows.at(-1).close, 98)
  assert.equal(previousRows.at(-1).close, 97)
  assert.equal(result.rows.at(-43).adjustedClose, 97)
  api.listed = []
  for (const corrupt of [
    (rows) => { rows.at(-43).close = 99 },
    (rows) => { rows.at(-43).adjustedClose = 96 },
    (rows) => { rows.at(-42).close = 98 },
    (rows) => { rows.at(-42).date = '2026-01-01' }
  ]) {
    const copy = structuredClone(previousRows)
    corrupt(copy)
    const stale = await fetchHistory(info, { ...session, previousRows: copy })
    assert.equal(stale.rows.at(-42).adjustedClose, null)
    assert.doesNotMatch(stale.source, /參考價快取/)
  }
})

test('查詢受阻時保存報價和缺口，重載不發通知，重新查詢後恢復評分並可沿用核對結果', async (t) => {
  const api = fixtures(t)
  api.listed = null
  const map = new Map()
  const cache = createCache({ getItem: (k) => map.get(k), setItem: (k, v) => map.set(k, v) })
  const load = () => createMarket({
    state: createState([info.code], session),
    info: () => info,
    cache,
    notify() { assert.fail('不得以不完整行情發送通知') },
    changed() {}
  })
  const first = await load().request(info.code)
  assert.equal(first.status, 'current')
  assert.equal(first.analysis.score, null)
  assert.equal(first.analysis.price, 97)
  assert.match(first.warning, /證交所除權息補查失敗/)
  assert.match(retry(info.code, first), /data-retry="0056"/)
  const market = load()
  const reloaded = await market.request(info.code)
  assert.ok(reloaded.fromCache)
  assert.equal(reloaded.analysis.dataHint, '除權息或分割資料待確認')
  api.listed = [official]
  const fixed = await market.request(info.code, { force: true })
  assert.equal(fixed.analysis.score, 50)
  assert.equal(retry(info.code, fixed), '')
  api.listed = null
  const restored = await load().request(info.code, { force: true })
  assert.match(restored.source, /參考價快取/)
  assert.equal(restored.analysis.score, 50)
})
