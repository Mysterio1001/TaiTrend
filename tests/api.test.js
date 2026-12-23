import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchHistory, normalizeRows } from '../js/api/index.js'
import { applyAdjustments } from '../js/api/rows.js'

const listed = { code: '2330', market: '上市' }
const otc = { code: '6488', market: '上櫃' }
const today = { expectedDate: '2026-12-22' }

function price(date, close, spread) {
  return { date, open: close, max: close, min: close, close, spread, Trading_Volume: 1000 }
}

function exchangePrice(date, close, spread = '') {
  return ['115/' + date, '2000', '', close, close, close, close, spread]
}

function cachedYear() {
  return Array.from({ length: 240 }, (_, i) => ({
    date: new Date(Date.parse('2026-12-21') - (239 - i) * 86400000).toISOString().slice(0, 10),
    open: 100,
    high: 100,
    low: 100,
    close: 100,
    volume: 5000,
    adjustedClose: 90
  }))
}

function mockApi(t, handle) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const parsed = new URL(url, 'http://localhost')
    calls.push(parsed)
    const result = await handle(parsed, options, calls.length)
    return result instanceof Response ? result : Response.json(result)
  })
  return calls
}

test('日線移除無價、無效交易日、錯誤欄位與超出預期日期的紀錄，保留最後一筆有效價格', () => {
  const row = { date: '2026-12-21', open: 20, high: 24, low: 19, close: 21, volume: 100 }
  const rows = normalizeRows(
    [
      null,
      row,
      { ...row, close: 23 },
      { ...row, date: '2026-02-29' },
      { ...row, volume: -1 },
      { ...row, close: 0 },
      { ...row, high: 5 },
      { ...row, low: -2 },
      { ...row, date: '2027-01-01' },
      { ...row, date: '2026-12-18' }
    ],
    { until: today.expectedDate }
  )
  assert.deepEqual(
    rows.map((r) => [r.date, r.close]),
    [
      ['2026-12-18', 21],
      ['2026-12-21', 23]
    ]
  )
})

test('FinMind 代號含英數混排可查詢，無公告價格、錯誤代號、欄位缺失和超前資料都捨棄', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'www.twse.com.tw') return { data: [] }
    assert.equal(url.searchParams.get('data_id'), '2887Z1')
    assert.equal(url.searchParams.get('end_date'), today.expectedDate)
    return {
      status: 200,
      data: [
        { ...price('2026-12-22', 19.6), stock_id: '2887Z1' },
        { ...price('2026-12-22', 888), stock_id: '2330' },
        price('2026-12-21', 0),
        price('2026-12-23', 55),
        { ...price('2026-12-17', 22), Trading_Volume: '1,8' },
        { ...price('2026-12-18', 21), open: null }
      ]
    }
  })
  const result = await fetchHistory({ ...listed, code: '2887Z1' }, today)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].searchParams.get('stockNo'), '2887Z1')
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].close, 19.6)
  assert.equal(result.source, 'FinMind')
})

test('一次請求多個週期所需日線，僅保留最近 720 筆有效交易日', async (t) => {
  const data = []
  for (let time = Date.parse(today.expectedDate); data.length < 750; time -= 86400000) {
    const day = new Date(time)
    if (![0, 6].includes(day.getUTCDay())) data.unshift(price(day.toISOString().slice(0, 10), 100))
  }
  const calls = mockApi(t, () => ({ data }))
  const { rows } = await fetchHistory(listed, today)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].searchParams.get('start_date') <= data[0].date)
  assert.equal(rows.length, 720)
  assert.equal(rows[0].date, data.at(-720).date)
  assert.equal(rows.at(-1).date, today.expectedDate)
})

test('FinMind 無資料時，交易所月表補足年線即停止', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [] }
    const month = url.searchParams.get('date').slice(4, 6)
    const data = Array.from({ length: 20 }, (_, i) => [
      '115/' + month + '/' + (i + 1),
      '1000',
      '',
      '',
      '100',
      '0'
    ])
    return { data }
  })
  const { rows, source } = await fetchHistory({ code: 'TAIEX', market: '上市' }, today)
  assert.equal(source, 'TWSE')
  assert.equal(calls.length, 13)
  assert.equal(rows.length, 240)
  assert.equal(rows[0].date, '2026-01-01')
})

test('主來源日期正確但歷史偏短時向前補到年線，重疊日期保留主來源價格和成交量', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') {
      return { data: [price('2026-12-21', 100), price('2026-12-22', 101, 1)] }
    }
    const month = url.searchParams.get('date').slice(4, 6)
    const data = Array.from({ length: 20 }, (_, i) => exchangePrice(month + '/' + (i + 1), 100))
    if (month === '12') data.push(exchangePrice('12/21', 100), exchangePrice('12/22', 90))
    return { data }
  })
  const { rows, source } = await fetchHistory(listed, today)
  assert.equal(source, 'FinMind + TWSE')
  assert.equal(calls.length, 13)
  assert.equal(rows.length, 242)
  assert.equal(rows.at(-1).close, 101)
  assert.equal(rows.at(-2).volume, 1000)
  assert.equal(rows.at(-3).volume, 2000)
  assert.ok(rows.every((row) => !row.nonComparable))
})

test('同股歷史快取與新資料首日同價才補入前綴，沿用原始行情但不沿用舊還原價', async (t) => {
  const previousRows = cachedYear()
  const original = structuredClone(previousRows)
  const calls = mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com'
      ? { data: [price('2026-12-21', 100), price('2026-12-22', 101, 1)] }
      : { data: [] }
  )
  const { rows, source } = await fetchHistory(listed, { ...today, previousRows })
  assert.equal(calls.length, 1)
  assert.equal(source, 'FinMind + 歷史快取')
  assert.equal(rows.length, 241)
  assert.equal(rows.at(-2).volume, 1000)
  assert.equal(rows.at(-3).volume, 5000)
  assert.ok(rows.every((row) => row.adjustedClose === null))
  assert.deepEqual(previousRows, original)
  previousRows.at(-1).close = 99
  const fresh = await fetchHistory(listed, { ...today, previousRows })
  assert.equal(fresh.rows.length, 2)
  assert.equal(fresh.source, 'FinMind')
})

test('主來源空白時若交易所與歷史快取可核對，無須再次查詢一整年', async (t) => {
  const calls = mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com'
      ? { data: [] }
      : { data: [exchangePrice('12/21', 100), exchangePrice('12/22', 101, 1)] }
  )
  const { rows, source } = await fetchHistory(listed, { ...today, previousRows: cachedYear() })
  assert.equal(calls.length, 2)
  assert.equal(source, 'TWSE + 歷史快取')
  assert.equal(rows.length, 241)
  assert.equal(rows.at(-1).close, 101)
  assert.equal(rows.at(-2).volume, 2000)
})

test('補查月表遇交易日稀少的標的，每次最多查 15 個月', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price(today.expectedDate, 100)] }
    const date = url.searchParams.get('date')
    const day = [Number(date.slice(0, 4)) - 1911, date.slice(4, 6), '22'].join('/')
    return { data: [[day, '1000', '', 100, 100, 100, 100, '']] }
  })
  const { rows } = await fetchHistory(listed, today)
  assert.equal(calls.length, 16)
  assert.equal(rows.length, 15)
  assert.equal(rows[0].date, '2025-10-22')
})

test('缺少重疊交易日或同日不同價不接歷史，遇空月停止補查', async (t) => {
  let overlap
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price('2026-12-22', 100)] }
    if (url.searchParams.get('date') !== '20261201') return { data: [] }
    return { data: [exchangePrice('12/21', 99), ...(overlap ? [exchangePrice('12/22', overlap)] : [])] }
  })
  for (overlap of [null, 99, 100]) {
    const { rows, source } = await fetchHistory(listed, today)
    assert.equal(rows.length, overlap === 100 ? 2 : 1)
    assert.equal(source, overlap === 100 ? 'FinMind + TWSE' : 'FinMind')
    assert.equal(rows.at(-1).close, 100)
  }
  assert.equal(calls.filter((url) => url.hostname === 'www.twse.com.tw').length, 4)
})

test('補查上櫃歷史途中月表失敗，已取得的當日行情與前綴仍可使用', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price('2026-12-22', 100)] }
    if (url.searchParams.get('date') !== '2026/12/01') throw new Error('網路錯誤')
    return { tables: [{ data: [exchangePrice('12/21', 99), exchangePrice('12/22', 100)] }] }
  })
  const { rows, source, warning } = await fetchHistory(otc, today)
  assert.equal(source, 'FinMind + TPEx')
  assert.equal(calls.length, 3)
  assert.match(warning, /TPEx 連線失敗/)
  assert.equal(rows.at(-1).close, 100)
  assert.equal(rows[0].volume, 2000000)
})

test('取消補查月表時不回傳已取消工作中的部分行情', async (t) => {
  const controller = new AbortController()
  const calls = mockApi(t, (url, { signal }) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price(today.expectedDate, 100)] }
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(fetchHistory(listed, { ...today, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls.length, 2)
})

test('各來源沒有重疊日則單獨保留最新備援，絕不跨月接上未核實的主來源', async (t) => {
  mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price('2026-11-30', 99)] }
    return { data: [exchangePrice('12/01', 100, 1)] }
  })
  const { rows, source } = await fetchHistory(listed, { expectedDate: '2026-12-01' })
  assert.equal(source, 'TWSE')
  assert.deepEqual(rows.map((row) => row.date), ['2026-12-01'])
})

test('補新交易日及補歷史共用查過的月表，不比價的銜接日不自行推算', async (t) => {
  const calls = mockApi(t, (url) => {
    const dataset = url.searchParams.get('dataset')
    if (dataset === 'TaiwanStockPrice') return { data: [price('2026-12-21', 99)] }
    if (url.searchParams.get('date') !== '20261201') return { data: [] }
    return {
      data: [
        exchangePrice('12/18', 100),
        exchangePrice('12/21', 99, 'X0.00'),
        exchangePrice('12/22', 101, 2)
      ]
    }
  })
  const { rows } = await fetchHistory(listed, today)
  assert.deepEqual(rows.map((row) => row.close), [100, 99, 101])
  assert.equal(rows[1].nonComparable, true)
  assert.equal(rows[1].adjustedClose, null)
  assert.equal(calls.filter((url) => url.searchParams.get('date') === '20261201').length, 1)
})

test('前一交易日的 FinMind 日線由 TWSE 補齊，股數與價差保留正確單位', async (t) => {
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [price('2026-12-21', 2195)] }
    return {
      data: [
        ['115/12/22', '23,081,444', '', '2,165.00', '2,180', '2,135', '2,145', '-50.00'],
        ['115/12/21', '100', '', '1', '1', '1', '1', '-1.00']
      ]
    }
  })
  const { rows, source } = await fetchHistory(listed, today)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].pathname, '/exchangeReport/STOCK_DAY')
  assert.equal(calls[1].searchParams.get('stockNo'), '2330')
  assert.equal(source, 'FinMind + TWSE')
  assert.deepEqual(
    rows.map((row) => row.close),
    [2195, 2145]
  )
  assert.equal(rows[1].spread, -50)
  assert.equal(rows[1].volume, 23081444)
})

test('備援沒有較新資料，主來源舊日線保留原日期和來源', async (t) => {
  mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com' ? { data: [price('2026-12-21', 2195)] } : { data: [] }
  )
  const { rows, source } = await fetchHistory(listed, today)
  assert.equal(source, 'FinMind')
  assert.equal(rows[0].date, '2026-12-21')
})

test('兩來源回傳空陣列不能視為更新成功', async (t) => {
  const calls = mockApi(t, () => ({ data: [] }))
  await assert.rejects(fetchHistory(listed, today), /FinMind 查無有效日線。TWSE 查無有效日線/)
  assert.ok(calls.length <= 3)
})

test('大盤專用 FMTQIK 依欄位取得收盤指數和漲跌點數，不捏造最高最低', async (t) => {
  const calls = mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com'
      ? { data: [] }
      : { data: [['115/12/22', '9,834,149,165', '726,005,393,616', '3,904,067', '38,667.49', '-853.20']] }
  )
  const { rows, source } = await fetchHistory({ code: 'TAIEX' }, today)
  assert.equal(source, 'TWSE')
  assert.equal(calls[1].pathname, '/exchangeReport/FMTQIK')
  assert.equal(rows[0].close, 38667.49)
  assert.equal(rows[0].high, null)
  assert.equal(rows[0].spread, -853.2)
})

test('上櫃股票走 TPEx，月表的張數換算至股數', async (t) => {
  const calls = mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com'
      ? { data: [] }
      : {
          code: '6488',
          tables: [
            {
              fields: ['日 期', '成交張數'],
              data: [['115/12/22', '10,825', '6,113,998', '583', '583', '544', '550', '-19', '18,496']]
            }
          ]
        }
  )
  const { rows, source } = await fetchHistory(otc, today)
  assert.equal(source, 'TPEx')
  assert.equal(calls[1].hostname, 'www.tpex.org.tw')
  assert.equal(calls[1].searchParams.get('date'), '2026/12/01')
  assert.equal(rows[0].volume, 10825000)
  assert.equal(rows[0].spread, -19)
})

test('TWSE 不比價欄位沒有可驗證參考價時標記斷點，不把 X0.00 當平盤', async (t) => {
  mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com'
      ? { data: [] }
      : {
          data: [
            ['115/09/01', '2,855,090', '', '7,115', '7,800', '7,050', '7,800', '+705'],
            ['115/09/02', '10,869,612', '', '2,790', '2,875', '2,585', '2,610', 'X0.00']
          ]
        }
  )
  const { rows } = await fetchHistory({ ...listed, code: '6669' }, { expectedDate: '2026-09-02' })
  assert.equal(rows[1].nonComparable, true)
  assert.equal(rows[1].spread, null)
  assert.equal(rows[1].adjustedClose, null)
})

test('用 FinMind 的除權前後參考價計算緯穎還原價，保留實際報價', async (t) => {
  mockApi(t, (url) =>
    url.searchParams.get('dataset') === 'TaiwanStockPrice'
      ? { data: [price('2026-09-01', 7800, 705), price('2026-09-02', 2610, 0)] }
      : { data: [{ date: '2026-09-02', before_price: 7800, after_price: 2614.99 }] }
  )
  const { rows } = await fetchHistory({ code: '6669', market: '上市' }, { expectedDate: '2026-09-02' })
  assert.equal(rows[0].close, 7800)
  assert.equal(rows[0].adjustedClose, 2614.99)
  assert.equal(rows[1].nonComparable, true)
  assert.equal(rows[1].adjustedClose, 2610)
  assert.equal(rows[1].spread, -4.99)
})

test('除息當日恰等於前一日收盤仍能核對公告，未除息的平盤維持 0', async (t) => {
  const calls = mockApi(t, (url) =>
    url.searchParams.get('dataset') === 'TaiwanStockPrice'
      ? { data: [price('2026-12-18', 100, 1), price('2026-12-21', 100, 0), price('2026-12-22', 100, 0)] }
      : { data: [{ date: '2026-12-22', before_price: 100, after_price: 97 }] }
  )
  const { rows } = await fetchHistory(listed, today)
  assert.equal(calls.filter((url) => url.hostname === 'api.finmindtrade.com').length, 2)
  assert.equal(rows[1].nonComparable, false)
  assert.equal(rows[1].spread, 0)
  assert.equal(rows[2].nonComparable, true)
  assert.equal(rows[2].spread, 3)
})

test('分割日有非零價差也要取得分割參考價', async (t) => {
  const calls = mockApi(t, (url) => {
    const dataset = url.searchParams.get('dataset')
    if (dataset === 'TaiwanStockPrice')
      return { data: [price('2025-06-10', 188.65), price('2025-06-18', 47.57, 0.41)] }
    if (dataset === 'TaiwanStockSplitPrice')
      return { data: [{ date: '2025-06-18', before_price: 188.65, after_price: 47.16 }] }
    return { data: [] }
  })
  const { rows } = await fetchHistory({ code: '0050', market: '上市' }, { expectedDate: '2025-06-18' })
  assert.equal(calls.filter((url) => url.hostname === 'api.finmindtrade.com').length, 3)
  assert.equal(rows[0].adjustedClose, 47.16)
  assert.equal(rows[1].spread, 0.41)
})

test('反分割和現金股利依時間累乘，參考價與前收不符時中斷換算', () => {
  const rows = [
    { date: '2026-01-01', close: 10 },
    { date: '2026-01-02', close: 105, nonComparable: true },
    { date: '2026-02-03', close: 95, nonComparable: true }
  ]
  const events = [
    { date: '2026-01-02', before_price: 10, after_price: 100 },
    { date: '2026-02-03', before_price: 105, after_price: 94.5 }
  ]
  applyAdjustments(rows, events)
  assert.deepEqual(
    rows.map((row) => row.adjustedClose),
    [90, 94.5, 95]
  )
  events[1].before_price = 110
  applyAdjustments(rows, events)
  assert.equal(rows[2].adjustedClose, null)
  assert.equal(rows[2].spread, null)
})

test('取消查詢時中止主要來源，且不另外呼叫備援', async (t) => {
  const controller = new AbortController()
  const calls = mockApi(t, (_, { signal }) => {
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(fetchHistory(listed, { ...today, signal: controller.signal }), { name: 'AbortError' })
  assert.equal(calls.length, 1)
})

test('離線時不發送請求', async (t) => {
  const calls = mockApi(t, () => ({ data: [] }))
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
  t.after(() =>
    original ? Object.defineProperty(globalThis, 'navigator', original) : delete globalThis.navigator
  )
  await assert.rejects(fetchHistory(listed, today), /離線/)
  assert.equal(calls.length, 0)
})

test('逾時後切換備援，兩者逾時時回報具體原因', async (t) => {
  t.mock.method(globalThis, 'setTimeout', (fn) => queueMicrotask(fn))
  const calls = mockApi(
    t,
    (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
  )
  await assert.rejects(fetchHistory(listed, today), /FinMind 連線逾時。TWSE 連線逾時/)
  assert.equal(calls.length, 2)
})

test('暫時性錯誤只重試一次', async (t) => {
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    if (ms < 1000) queueMicrotask(fn)
  })
  const calls = mockApi(t, (_, __, attempt) =>
    attempt === 1 ? new Response('', { status: 503 }) : { data: [price('2026-12-22', 2145)] }
  )
  const { source } = await fetchHistory(listed, today)
  assert.equal(source, 'FinMind')
  assert.equal(calls.filter((url) => url.hostname === 'api.finmindtrade.com').length, 2)
})

test('本機遇 TPEx 跨域失敗才改用固定路徑', async (t) => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { value: { hostname: 'localhost' }, configurable: true })
  t.after(() => (old ? Object.defineProperty(globalThis, 'location', old) : delete globalThis.location))
  const calls = mockApi(t, (url) => {
    if (url.hostname === 'api.finmindtrade.com') return { data: [] }
    if (url.hostname === 'www.tpex.org.tw') throw new TypeError('network')
    return { tables: [{ data: [['115/12/22', '250', '225', '9.01', '9.01', '9.01', '9.01', '-0.03']] }] }
  })
  const { rows } = await fetchHistory({ ...otc, code: '00687C' }, today)
  assert.equal(calls[2].href, 'http://localhost/api/tpex?code=00687C&month=202612')
  assert.equal(rows[0].volume, 25000)
})

test('429 遵守 Retry-After，冷卻期間不再呼叫該來源', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const calls = mockApi(t, (url, _, attempt) => {
    if (attempt === 1) return new Response('', { status: 429, headers: { 'Retry-After': '120' } })
    return url.hostname === 'api.finmindtrade.com' ? { data: [price('2026-12-22', 2145)] } : { data: [] }
  })
  await assert.rejects(fetchHistory(listed, today), /429/)
  now += 61000
  await assert.rejects(fetchHistory(listed, today), /上限/)
  assert.equal(calls.filter((url) => url.hostname === 'api.finmindtrade.com').length, 1)
  now += 60000
  const { source } = await fetchHistory(listed, today)
  assert.equal(source, 'FinMind')
})

test('同一頁面 FinMind 滾動一小時最多 300 次，額度超過時直接嘗試交易所', async (t) => {
  let now = Date.now() + 7200000
  t.mock.method(Date, 'now', () => now)
  const calls = mockApi(t, (url) =>
    url.hostname === 'api.finmindtrade.com' ? { data: [price('2026-12-22', 2145)] } : { data: [] }
  )
  for (let i = 0; i < 300; i++) await fetchHistory(listed, today)
  await assert.rejects(fetchHistory(listed, today), /FinMind 已達請求上限/)
  assert.equal(calls.filter((url) => url.hostname === 'api.finmindtrade.com').length, 300)
  now += 3600000
  const { source } = await fetchHistory(listed, today)
  assert.equal(source, 'FinMind')
})
