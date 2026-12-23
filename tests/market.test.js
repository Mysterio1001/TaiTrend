import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { activeSymbols, createCatalog, createState, viewOf } from '../js/store/state.js'
import { createCache } from '../js/services/cache.js'
import { createMarket, freshness, shouldCheck, updateSummary } from '../js/services/market.js'
import { marketSession } from '../js/services/tradingCalendar.js'

const json = (name) => JSON.parse(readFileSync(new URL('../data/' + name + '.json', import.meta.url)))
const catalog = createCatalog(json('stocks'), json('categories'))
const calendar = json('holidays')
const now = Date.parse('2026-12-22T17:00:00+08:00')
const session = marketSession(now, calendar)

function memory() {
  const map = new Map()
  return {
    getItem: (k) => map.get(k) || null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k)
  }
}

function history(date = session.expectedDate, price = 101, length = 60) {
  const rows = []
  for (let t = Date.parse(date); rows.length < length; t -= 86400000) {
    const d = new Date(t).toISOString().slice(0, 10)
    if (calendar['2026'].closed.includes(d) || [0, 6].includes(new Date(t).getUTCDay())) continue
    const close = d === date ? price : 100
    rows.unshift({ date: d, open: close, low: close, high: close, close, volume: 100 })
  }
  return { rows, source: 'FinMind' }
}

function setup(handler, favorites = [], storage = memory()) {
  const state = createState(favorites, session)
  const cache = createCache(storage)
  const notices = []
  const market = createMarket({
    state,
    info: catalog.info,
    cache,
    history: handler,
    changed: () => {},
    notify: (a) => notices.push(a),
    now: () => now
  })
  return { state, cache, market, notices, storage }
}

test('TT-001/002/015 首頁只抓大盤及最愛，全部股票按頁查詢且不重複收藏', () => {
  const state = createState([], session)
  const scope = () => activeSymbols(state, viewOf(state, catalog))
  assert.deepEqual(scope(), ['TAIEX'])
  assert.equal(catalog.entries.size, catalog.codes.length)
  assert.ok(catalog.entries.size > 2000)
  state.favorites = ['2330', '6488', '2887Z1']
  assert.deepEqual(scope(), ['TAIEX', ...state.favorites])
  state.tab = '權值股'
  assert.deepEqual(scope().sort(), ['TAIEX', '2330', '6488', '2887Z1', '2317', '2454'].sort())
  state.tab = '全部股票'
  const first = viewOf(state, catalog)
  assert.equal(first.codes.length, 12)
  assert.equal(first.totalPages, Math.ceil(catalog.codes.length / 12))
  state.page = 2
  assert.ok(viewOf(state, catalog).codes.every((c) => !first.codes.includes(c)))
  state.query = '臺積電'
  assert.equal(viewOf(state, catalog).matches[0], '2330')
  state.query = '2887z1'
  assert.equal(viewOf(state, catalog).matches[0], '2887Z1')
})

test('TT-003 舊收藏僅載入合法代碼並去重，舊版行情不當最新快取', () => {
  const storage = memory()
  const cache = createCache(storage)
  storage.setItem(
    'tw-stock-favorites-v1',
    JSON.stringify({ v: 3, favorites: ['2330', '2330', '0050', 'TAIEX', null, 1] })
  )
  assert.deepEqual(cache.favorites(), ['2330', '0050'])
  storage.setItem('tw-stock-data-cache-v1', JSON.stringify({ quotes: [history()] }))
  assert.equal(cache.quote('2330', now), null)
  storage.setItem('tw-stock-favorites-v1', '{broken')
  assert.deepEqual(cache.favorites(), [])
  assert.equal(cache.saveFavorites(['0050']), true)
  assert.deepEqual(cache.favorites(), ['0050'])
  const quote = { ...history(), fetchedAt: now }
  cache.saveQuote('2330', quote)
  assert.equal(cache.quote('2330', now).rows.length, 60)
  assert.equal(cache.quote('2330', now - 1), null)
  cache.saveQuote('2330', { ...quote, rows: [{ date: '2026-12-22', close: 0 }] })
  assert.equal(cache.quote('2330', now), null)
})

test('TT-003 儲存空間不足或無法使用時仍能查行情和在記憶體去重', async () => {
  const broken = () => {
    throw new Error('quota')
  }
  const { cache, market, notices } = setup(() => history(), ['2330'], { getItem: broken, setItem: broken })
  assert.deepEqual(cache.favorites(), [])
  assert.equal(cache.saveFavorites(['2330']), false)
  const result = await market.request('2330')
  assert.equal(result.status, 'current')
  assert.equal(result.persisted, false)
  await market.request('2330', { force: true })
  assert.equal(notices.length, 1)
})

test('舊版快取只重查缺歷史或有近期價格斷點的行情，不重複補查已處理的新股', async () => {
  for (const scenario of ['短歷史', '近期斷點', '早期斷點', '完整']) {
    const storage = memory()
    const quote = history(session.expectedDate, 101, scenario === '短歷史' ? 32 : 260)
    if (scenario === '近期斷點') quote.rows.at(-42).nonComparable = true
    if (scenario === '早期斷點') quote.rows.at(-240).nonComparable = true
    storage.setItem('taitrend-quote-v2:2330', JSON.stringify({
      ...quote, code: '2330', fetchedAt: now, historyLength: 720
    }))
    let calls = 0
    const load = () => setup((_, { previousRows }) => {
      calls++
      assert.equal(previousRows.length, quote.rows.length)
      return quote
    }, [], storage).market.request('2330')
    await load()
    await load()
    assert.equal(calls, ['短歷史', '近期斷點'].includes(scenario) ? 1 : 0, scenario)
  }
})

test('TT-003/005 已驗證的快取可重用，逾時、跨交易日或手動更新才重查', async () => {
  let calls = 0
  const quote = () => {
    calls++
    return history()
  }
  const { storage, market } = setup(quote)
  const first = await market.request('2330')
  assert.equal(first.unchanged, false)
  const reload = setup(quote, [], storage)
  const cached = await reload.market.request('2330')
  assert.equal(calls, 1)
  assert.equal(cached.status, 'current')
  assert.equal(shouldCheck(cached, session, now + 14400000), true)
  assert.equal(shouldCheck(cached, { ...session, expectedDate: '2026-12-23' }, now), true)
  assert.equal((await reload.market.request('2330', { force: true })).unchanged, true)
  assert.equal(calls, 2)
})

test('TT-004/005 盤後來源只有昨天的行情時等待發布，十分鐘後可再查，過期日線不發通知', async () => {
  const { market, notices } = setup(() => history('2026-12-21'), ['2330'])
  const r = await market.request('2330')
  assert.equal(r.status, 'pending')
  assert.equal(shouldCheck(r, session, now + 599999), false)
  assert.equal(shouldCheck(r, session, now + 600000), true)
  assert.equal(notices.length, 0)
  assert.equal(freshness('2026-12-18', session), 'stale')
  assert.equal(freshness('2026-12-22', { ...session, verified: false }), 'cached')
  assert.match(updateSummary([r], session).status, /等待盤後/)
})

test('TT-005 空資料、未來日期、倒退或不完整回應不能覆蓋現有資料', async () => {
  const replies = [
    history(),
    history('2026-12-21'),
    { rows: [] },
    history('2026-12-23', 1, 1),
    history('2026-12-22', 1, 1)
  ]
  const { market, cache } = setup(() => replies.shift())
  await market.request('TAIEX')
  for (const status of ['error', 'error', 'error', 'unconfirmed']) {
    const record = await market.request('TAIEX', { force: true })
    assert.equal(record.status, status)
    assert.equal(record.analysis.price, 101)
    assert.equal(cache.quote('TAIEX', now).rows.at(-1).close, 101)
    assert.match(updateSummary([record], session).status, status === 'error' ? /失敗/ : /待確認/)
    const mixed = updateSummary([record, { status: 'current' }], session)
    assert.match(mixed.status, status === 'error' ? /部分行情更新失敗/ : /部分收盤資料待確認/)
  }
})

test('TT-101 收盤日正確但價格、成交量或漲跌有異常時保留已核對行情，十分鐘後重查', async () => {
  for (const invalid of [{ volume: 0 }, { volume: null }, { low: 120 }, { spread: -2 }, { spread: 0 }]) {
    const bad = history(session.expectedDate, 99)
    Object.assign(bad.rows.at(-1), invalid)
    const replies = [history(), bad, history(session.expectedDate, 99)]
    const { market, notices, cache } = setup(() => replies.shift(), ['2330'])
    await market.request('2330')
    const saved = cache.quote('2330', now)
    const result = await market.request('2330', { force: true })
    assert.equal(result.status, 'unconfirmed')
    assert.ok(result.pendingReason)
    assert.equal(result.analysis.price, 101)
    assert.deepEqual(cache.quote('2330', now), { ...saved, needsRefresh: true })
    assert.equal(shouldCheck(result, session, now + 599999), false)
    assert.equal(shouldCheck(result, session, now + 600000), true)
    assert.equal(notices.length, 1)
    const fixed = await market.request('2330', { force: true })
    assert.equal(fixed.status, 'current')
    assert.equal(fixed.analysis.price, 99)
    assert.equal(cache.quote('2330', now).needsRefresh, false)
    assert.equal(notices.length, 2)
  }
})

test('TT-101 有核實除息基準時允許不同於前收的漲跌，錯誤還原比例則待確認', async () => {
  const quote = history(session.expectedDate, 98)
  const yesterday = quote.rows.at(-2)
  Object.assign(quote.rows.at(-1), { nonComparable: true, spread: 1, adjustedClose: 98 })
  yesterday.adjustedClose = 97
  const { market } = setup(() => quote)
  const first = await market.request('2330')
  assert.equal(first.status, 'current')
  assert.equal(first.analysis.change, 1)
  yesterday.adjustedClose = 95
  assert.equal((await market.request('2330', { force: true })).status, 'unconfirmed')
})

test('TT-102 當日資料截短至 240 筆、漏掉中間交易日、歷史零量或丟失參考價都不覆寫', async () => {
  const full = history(session.expectedDate, 101, 300)
  let response = full
  const { market, cache } = setup(() => response)
  await market.request('2330')
  const original = cache.quote('2330', now)
  for (const edit of [
    (rows) => rows.splice(0, 60),
    (rows) => rows.splice(178, 1),
    (rows) => { rows.at(-2).volume = 0 },
    (rows) => { rows.at(-80).nonComparable = true }
  ]) {
    response = structuredClone(full)
    edit(response.rows)
    const record = await market.request('2330', { force: true })
    assert.equal(record.status, 'unconfirmed')
    assert.equal(record.analysis.rows.length, 300)
    assert.deepEqual(cache.quote('2330', now).rows, original.rows)
  }
})

test('TT-102 跨日備援可顯示新收盤，重複查詢也不以短歷史取代已核對長歷史', async () => {
  const full = history(session.previousDate, 100, 300)
  const short = history(session.expectedDate, 99, 120)
  const replies = [full, short, short, history(session.expectedDate, 99, 301)]
  const { market, cache } = setup((_, { previousRows }) => {
    if (replies.length < 4) assert.equal(previousRows.length, 300)
    return replies.shift()
  })
  market.setSession(marketSession(now - 5 * 3600000, calendar))
  await market.request('2330')
  market.setSession(session)
  for (let i = 0; i < 2; i++) {
    const result = await market.request('2330', { force: true })
    assert.equal(result.status, 'current')
    assert.equal(result.analysis.price, 99)
    assert.equal(result.analysis.rows.length, 120)
    assert.equal(updateSummary([result], session).warnings, 1)
    assert.equal(cache.quote('2330', now).rows.length, 300)
  }
  const fixed = await market.request('2330', { force: true })
  assert.equal(fixed.warning, '')
  assert.equal(cache.quote('2330', now).rows.length, 301)
})

test('TT-102 盤後等候公布時不可改寫已核實的前收或取得時間', async () => {
  const previous = { ...history(session.previousDate, 100), source: 'TWSE' }
  const replies = [previous, history(session.previousDate, 101)]
  const { market, cache } = setup(() => replies.shift())
  market.setSession(marketSession(now - 5 * 3600000, calendar))
  await market.request('TAIEX')
  const saved = cache.quote('TAIEX', now)
  market.setSession(session)
  const record = await market.request('TAIEX')
  assert.equal(record.status, 'pending')
  assert.equal(record.analysis.price, 100)
  assert.equal(record.source, 'TWSE')
  assert.deepEqual(cache.quote('TAIEX', now), saved)
})

test('TT-102 跨日遺漏已確認的前收日，即使還有足夠筆數且價差正確也不發訊號', async () => {
  const full = history(session.previousDate, 100, 300)
  const missing = history(session.expectedDate, 99, 301)
  missing.rows.splice(-2, 1)
  missing.rows.at(-1).spread = -1
  const replies = [full, missing]
  const { market, notices, cache } = setup(() => replies.shift(), ['2330'])
  market.setSession(marketSession(now - 5 * 3600000, calendar))
  await market.request('2330')
  market.setSession(session)
  const record = await market.request('2330')
  assert.equal(record.status, 'unconfirmed')
  assert.equal(record.analysis.price, 100)
  assert.equal(cache.quote('2330', now).rows.at(-1).date, session.previousDate)
  assert.equal(notices.length, 0)
})

test('TT-103 首次資料未核實不寫入快取，舊版大盤快取強制核對，成功後重載可沿用', async () => {
  const pending = { ...history(), pendingReason: '證交所尚未公布當日大盤收盤資料' }
  const { market, cache, storage } = setup(() => pending)
  const cold = await market.request('TAIEX')
  assert.equal(cold.status, 'unconfirmed')
  assert.equal(cold.analysis, undefined)
  assert.equal(cache.quote('TAIEX', now), null)
  cache.saveQuote('TAIEX', { ...history(), fetchedAt: now })
  assert.equal(cache.quote('TAIEX', now).needsRefresh, true)
  const unverified = await setup(() => pending, [], storage).market.request('TAIEX')
  assert.equal(unverified.status, 'unconfirmed')
  assert.equal(unverified.analysis, undefined)
  let calls = 0
  const check = (_, options) => {
    calls++
    assert.equal(options.previousDate, session.previousDate)
    return { ...history(session.expectedDate, 99), source: 'TWSE + FinMind' }
  }
  const first = await setup(check, [], storage).market.request('TAIEX')
  assert.equal(first.status, 'current')
  assert.equal(first.analysis.price, 99)
  const second = await setup(check, [], storage).market.request('TAIEX')
  assert.equal(second.fromCache, true)
  assert.equal(calls, 1)
})

test('TT-012 跨頁重載同日同股同訊號只通知一次，移除後不再通知', async () => {
  let price = 101
  const fetch = () => history(session.expectedDate, price)
  const first = setup(fetch, ['2330'])
  await first.market.request('TAIEX')
  await first.market.request('0050')
  assert.equal(first.notices.length, 0)
  await first.market.request('2330')
  assert.equal(first.notices.length, 1)
  const second = setup(fetch, ['2330'], first.storage)
  const force = () => second.market.request('2330', { force: true })
  await force()
  assert.equal(second.notices.length, 0)
  price = 99
  await force()
  assert.equal(second.notices[0].signalKey, 'weak')
  second.state.favorites = []
  price = 101
  await force()
  assert.equal(second.notices.length, 1)
})

test('TT-013 同股共用請求，跨收盤時間舊回應無法覆寫大盤', async () => {
  let finish
  const { market, state, cache } = setup((_, { expectedDate }) => {
    if (expectedDate === '2026-12-21')
      return new Promise((resolve) => {
        finish = resolve
      })
    return history()
  })
  market.setSession(marketSession(now - 5 * 3600000, calendar))
  const early = market.request('TAIEX')
  assert.equal(early, market.request('TAIEX'))
  market.setSession(session)
  await market.request('TAIEX')
  finish(history('2026-12-21', 98))
  await early
  assert.equal(state.records.TAIEX.analysis.price, 101)
  assert.equal(cache.quote('TAIEX', now).rows.at(-1).date, '2026-12-22')
})

test('TT-013 每批最多同時處理四檔', async () => {
  let running = 0,
    peak = 0
  const { market } = setup(async () => {
    peak = Math.max(peak, ++running)
    await new Promise((resolve) => setImmediate(resolve))
    running--
    return history()
  })
  await Promise.all(catalog.codes.slice(0, 12).map((code) => market.request(code)))
  assert.equal(peak, 4)
})

test('TT-004 請求期間剛收盤，不採用舊交易日回應或發送過時通知', async () => {
  let finish
  let at = marketSession(now - 5 * 3600000, calendar)
  const state = createState(['2330'], at)
  const notices = []
  let next
  const market = createMarket({
    state,
    info: catalog.info,
    cache: createCache(memory()),
    getSession: () => at,
    history: (_, { expectedDate }) =>
      expectedDate === '2026-12-21'
        ? new Promise((resolve) => {
            finish = resolve
          })
        : history(session.expectedDate, 99),
    changed() {},
    notify: (a) => notices.push(a.date),
    onRollover() {
      next = market.request('2330')
    }
  })
  const old = market.request('2330')
  at = session
  finish(history('2026-12-21'))
  await old
  await next
  assert.equal(state.records['2330'].analysis.price, 99)
  assert.deepEqual(notices, ['2026-12-22'])
})

test('TT-005 跨日僅一筆或同日還原依據查詢失敗時保護既有完整快取', async () => {
  const gap = history(session.expectedDate, 101, 61)
  Object.assign(gap.rows.at(-1), { nonComparable: true, spread: null })
  const replies = [
    history('2026-12-21', 100),
    history(session.expectedDate, 99, 1),
    history(session.expectedDate, 101, 61),
    { ...gap, warning: '無法完整核對除權息' }
  ]
  const { market, cache } = setup(() => replies.shift())
  const fetch = () => market.request('2330', { force: true })
  market.setSession(marketSession(now - 5 * 3600000, calendar))
  assert.equal((await fetch()).status, 'current')
  market.setSession(session)
  assert.equal((await fetch()).status, 'unconfirmed')
  assert.equal(cache.quote('2330', now).rows.length, 60)
  assert.equal((await fetch()).status, 'current')
  assert.equal((await fetch()).status, 'unconfirmed')
  assert.equal(cache.quote('2330', now).rows.at(-1).nonComparable, false)
})

test('TT-013 切頁後略過排隊中的舊頁，點選詳情能優先查詢', async () => {
  const calls = []
  const { state, market } = setup(async ({ code }) => {
    calls.push(code)
    await new Promise((resolve) => setImmediate(resolve))
    return history()
  })
  const codes = catalog.codes.slice(0, 20)
  const jobs = codes.map((code) => market.request(code))
  market.keepQueued(codes.slice(12))
  assert.equal(market.request(codes.at(-1), { priority: true }), jobs.at(-1))
  await Promise.all(jobs)
  assert.equal(calls[4], codes.at(-1))
  assert.equal(calls.length, 12)
  assert.equal(state.records[codes[5]], undefined)
})

test('TT-003/005 上一次更新失敗後重載須再查詢，不能直接恢復快取訊號', async () => {
  const { market, storage } = setup(() => history())
  await market.request('2330')
  const offline = () => {
    throw new Error('離線')
  }
  const failed = setup(offline, ['2330'], storage)
  await failed.market.request('2330', { force: true })
  const retry = setup(offline, ['2330'], storage)
  retry.market.loadCache('2330')
  assert.equal(retry.state.records['2330'].status, 'cached')
  const record = await retry.market.request('2330')
  assert.equal(record.status, 'error')
  assert.equal(record.analysis.price, 101)
  assert.equal(retry.notices.length, 0)
})

test('TT-003 行情快取寫入超額時只清理最舊行情，保留收藏與其他設定', () => {
  const storage = {
    getItem(k) {
      return this[k]
    },
    setItem(k, v) {
      if (!(k in this) && Object.keys(this).length > 6) throw new Error('quota')
      this[k] = v
    },
    removeItem(k) {
      delete this[k]
    },
    appSettings: 'unrelated'
  }
  const cache = createCache(storage)
  cache.saveFavorites(['2330'])
  const data = history()
  cache.saveQuote('2330', { ...data, fetchedAt: now - 1 })
  cache.saveQuote('TAIEX', { ...data, fetchedAt: now })
  assert.ok(cache.saveQuote('0050', { ...data, fetchedAt: now }))
  assert.deepEqual(cache.favorites(), ['2330'])
  assert.equal(storage.appSettings, 'unrelated')
  assert.equal(cache.quote('2330', now), null)
  assert.equal(cache.quote('TAIEX', now).rows.length, 60)
})
