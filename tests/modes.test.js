import test from 'node:test'
import assert from 'node:assert/strict'
import { createCache } from '../js/services/cache.js'
import { createMarket } from '../js/services/market.js'
import { createState } from '../js/store/state.js'

const now = Date.parse('2026-12-22T17:00:00+08:00')
const session = { phase: 'closed', verified: true, expectedDate: '2026-12-22', previousDate: '2026-12-21' }
const quote = {
  source: 'FinMind',
  fetchedAt: now,
  rows: Array.from({ length: 720 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 11, 22 - (719 - i))).toISOString().slice(0, 10)
    const close = i === 719 ? 101 : 100
    return { date, open: close, high: close, low: close, close, volume: 100 }
  })
}

function setup(history, storage = new Map()) {
  const cache = createCache({
    getItem: (key) => storage.get(key),
    setItem: (key, value) => storage.set(key, value)
  })
  const state = createState(['2330'], session, cache.mode())
  const notices = []
  const market = createMarket({
    state,
    cache,
    history,
    info: (code) => ({ code }),
    now: () => now,
    changed() {},
    notify: (a) => notices.push(a.mode)
  })
  return { cache, market, state, notices, storage }
}

test('股票預設卡片，能保存條列偏好，損壞的設定回復卡片', () => {
  const { cache, storage } = setup(() => quote)
  assert.equal(cache.stockView(), 'card')
  assert.equal(cache.saveStockView('list'), true)
  assert.equal(cache.saveStockView('invalid'), false)
  assert.equal(setup(() => quote, storage).cache.stockView(), 'list')
  storage.set('taitrend-stock-view-v1', 'bad')
  assert.equal(cache.stockView(), 'card')
})

test('偏好預設波段，非法的切換與儲存都不會改寫偏好', () => {
  const { market, state, cache, storage } = setup()
  assert.equal(state.mode, 'swing')
  assert.equal(market.setMode('swing'), false)
  assert.equal(market.setMode('shortTerm'), true)
  assert.equal(cache.saveMode(state.mode), true)
  for (const invalid of ['unknown', 'constructor', null, ['longTerm']]) {
    assert.equal(market.setMode(invalid), false)
    assert.equal(cache.saveMode(invalid), false)
    assert.equal(state.mode, 'shortTerm')
    assert.equal(cache.mode(), 'shortTerm')
  }
  storage.set('taitrend-mode-v1', JSON.stringify('unknown'))
  assert.equal(cache.mode(), 'swing')
})

test('通知按交易日、代號、訊號及週期去重，重載後仍記得同週期已通知', () => {
  const { cache, storage } = setup()
  const event = { date: session.expectedDate, code: '2330', signal: '觀察' }
  for (const mode of ['swing', 'shortTerm', 'longTerm']) {
    assert.equal(cache.firstNotice({ ...event, mode }), true)
    assert.equal(cache.firstNotice({ ...event, mode }), false)
    assert.equal(setup(null, storage).cache.firstNotice({ ...event, mode }), false)
  }
  assert.equal(cache.firstNotice(event), false)
  assert.equal(cache.firstNotice({ ...event, signal: '偏弱' }), true)
  assert.equal(cache.firstNotice({ ...event, code: '0050' }), true)
  assert.equal(cache.firstNotice({ ...event, date: '2026-12-23' }), true)
})

test('切換時用現有日線重算大盤與自選股，同一份 720 筆快取重載後能恢復中長期偏好', async (t) => {
  const download = t.mock.fn(() => quote)
  const { cache, state, market, storage, notices } = setup(download)
  await Promise.all(['TAIEX', '2330'].map((code) => market.request(code)))
  const original = state.records['2330'].analysis
  market.setMode('longTerm')
  cache.saveMode(state.mode)
  assert.equal(state.records.TAIEX.analysis.mode, 'longTerm')
  assert.equal(state.records['2330'].analysis.rows, original.rows)
  assert.equal(state.records['2330'].analysis.returnDays, 120)
  assert.deepEqual(notices, ['swing'])
  const reload = setup(download, storage)
  const record = await reload.market.request('2330')
  assert.equal(download.mock.callCount(), 2)
  assert.equal(record.fromCache, true)
  assert.equal(record.analysis.mode, 'longTerm')
  assert.equal(record.analysis.rows.length, 720)
  assert.deepEqual(record.analysis, state.records['2330'].analysis)
})

test('舊版 120 日物件快取即使仍在有效期限內，也要重新取得長期歷史', async (t) => {
  const download = t.mock.fn(() => quote)
  const { storage, market, state, cache } = setup(download)
  storage.set(
    'taitrend-quote-v2:2330',
    JSON.stringify({ ...quote, code: '2330', rows: quote.rows.slice(-120) })
  )
  market.setMode('longTerm')
  market.loadCache('2330')
  assert.equal(state.records['2330'].status, 'cached')
  assert.equal(state.records['2330'].analysis.ready, false)
  const record = await market.request('2330')
  assert.equal(download.mock.callCount(), 1)
  assert.equal(record.status, 'current')
  assert.equal(record.analysis.ready, true)
  assert.equal(cache.quote('2330', now).needsRefresh, false)
  assert.equal(cache.quote('2330', now).rows.length, 720)
})

test('請求中連續切換兩次，回應只依最後選定的週期重算並發通知', async () => {
  const deferred = Promise.withResolvers()
  const { market, notices } = setup(() => deferred.promise)
  const pending = market.request('2330')
  market.setMode('longTerm')
  market.setMode('shortTerm')
  assert.equal(market.request('2330'), pending)
  deferred.resolve(quote)
  const record = await pending
  assert.equal(record.analysis.mode, 'shortTerm')
  assert.equal(record.analysis.returnDays, 5)
  assert.deepEqual(notices, ['shortTerm'])
})

test('更新失敗保留舊行情與新週期，不能恢復上一個週期或發出通知', async () => {
  const deferred = Promise.withResolvers()
  const { market, cache, state, notices } = setup(() => deferred.promise)
  cache.saveQuote('2330', quote)
  const pending = market.request('2330', { force: true })
  market.setMode('longTerm')
  const latest = state.records['2330'].analysis
  deferred.reject(new Error('來源暫停'))
  const record = await pending
  assert.equal(record.status, 'error')
  assert.equal(record.analysis.mode, 'longTerm')
  assert.equal(record.analysis, latest)
  assert.deepEqual(notices, [])
})

test('取消仍在排隊的更新，恢復快取時保留已切換的週期', async () => {
  const deferred = Promise.withResolvers()
  const { market, cache, state, notices } = setup(() => deferred.promise)
  cache.saveQuote('2330', quote)
  const active = ['1101', '1102', '1216', '1301']
  const running = active.map((code) => market.request(code))
  const queued = market.request('2330', { force: true })
  market.setMode('shortTerm')
  market.keepQueued(active)
  deferred.resolve(quote)
  await Promise.all(running)
  assert.equal(await queued, undefined)
  const restored = state.records['2330']
  assert.equal(restored.fromCache, true)
  assert.equal(restored.status, 'current')
  assert.equal(restored.analysis.mode, 'shortTerm')
  assert.equal(restored.analysis.returnDays, 5)
  assert.deepEqual(notices, [])
})

test('跨交易日取消執行中的舊請求，延遲回應不能覆寫新週期、日期與通知', async () => {
  const deferred = Promise.withResolvers()
  const { state, market, notices } = setup((_, { expectedDate }) =>
    expectedDate === session.previousDate ? deferred.promise : quote
  )
  market.setSession({ ...session, expectedDate: session.previousDate, previousDate: '2026-12-18' })
  const earlier = market.request('2330')
  market.setMode('longTerm')
  market.setSession(session)
  const current = await market.request('2330')
  deferred.resolve({ ...quote, rows: quote.rows.slice(0, -1) })
  assert.equal(await earlier, undefined)
  assert.equal(state.records['2330'], current)
  assert.equal(current.analysis.date, session.expectedDate)
  assert.equal(current.analysis.mode, 'longTerm')
  assert.deepEqual(notices, ['longTerm'])
})

test('跨日備援只有 120 筆時先顯示新收盤，年線不足只停用長期訊號', async () => {
  const next = { ...quote, rows: quote.rows.slice(-120) }
  const { market, notices } = setup((_, options) =>
    options.expectedDate === session.expectedDate ? next : { ...quote, rows: quote.rows.slice(0, -1) }
  )
  market.setSession({ ...session, expectedDate: session.previousDate, previousDate: '2026-12-18' })
  market.setMode('longTerm')
  assert.equal((await market.request('2330')).analysis.ready, true)
  market.setSession(session)
  const result = await market.request('2330')
  assert.equal(result.status, 'current')
  assert.equal(result.analysis.date, session.expectedDate)
  assert.equal(result.analysis.ready, false)
  assert.match(result.analysis.plain, /還差 120 筆/)
  assert.deepEqual(notices, [])
  market.setMode('swing')
  assert.equal(result.analysis.ready, true)
})
