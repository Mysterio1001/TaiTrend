import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze } from '../js/analysis/index.js'
import { chart, periodEnds } from '../js/ui/chart.js'
import { pagination } from '../js/ui/index.js'
import { alertItem, alertNote, market, quoteNotice, refreshResult, summarize } from '../js/ui/overview.js'
import { card, noMatches, searchItem, sheetContent, sheetHeader, stockRow } from '../js/ui/stock.js'

const info = { code: '2330', name: '台積電', type: '股票', group: '權值股' }
const rows = Array.from({ length: 60 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
  close: i === 59 ? 101 : 100,
  volume: 100
}))
const current = {
  status: 'current',
  source: 'FinMind',
  fetchedAt: Date.parse('2026-03-01T23:10:00Z'),
  analysis: analyze(info.code, rows, info)
}
const listViews = (record) => [card(info, true, record), stockRow(info, true, record)]

test('最愛總覽只計入可產生訊號的當期資料，未列入的原因分別統計', () => {
  const records = {
    included: current,
    nonFavorite: current,
    short: { ...current, analysis: analyze(info.code, rows.slice(-5), info) },
    leveraged: { ...current, analysis: analyze('00631L', rows, { type: 'ETF', code: '00631L' }) }
  }
  for (const status of ['pending', 'unconfirmed', 'loading', 'cached', 'stale', 'error']) {
    records[status] = { ...current, status }
  }
  const favorites = [...Object.keys(records).filter((code) => code !== 'nonFavorite'), 'unqueried']
  const summary = summarize({ favorites, records })
  assert.equal(summary.count, 1)
  assert.equal(summary.up, 1)
  assert.equal(summary.exit, 1)
  assert.deepEqual(summary.alerts, ['included'])
  const note = alertNote(summary, favorites.length)
  assert.match(note, /待載入 3 檔/)
  for (const reason of ['待公布', '待確認', '資料不足', '僅顯示指標', '過期', '更新失敗']) {
    assert.ok(note.includes(reason + ' 1 檔'))
  }
  const empty = summarize({ favorites: [], records })
  assert.equal(empty.count, 0)
  assert.deepEqual(empty.alerts, [])
})

test('最愛超過九則通知時不截斷，移出後不再計入', () => {
  const favorites = Array.from({ length: 15 }, (_, i) => String(1000 + i))
  const records = Object.fromEntries(favorites.map((code) => [code, current]))
  assert.equal(summarize({ favorites, records }).alerts.length, 15)
  favorites.pop()
  assert.deepEqual(summarize({ favorites, records }).alerts, favorites)
})

test('各畫面共用行情與訊號，僅搜尋、通知與詳情保留來源和台北取得時間', () => {
  for (const record of [
    current,
    {
      ...current,
      analysis: analyze(info.code, [...rows.slice(0, -1), { ...rows.at(-1), close: 99 }], info)
    }
  ]) {
    const a = record.analysis
    const detail = sheetContent(info.code, record)
    const full = [searchItem(info, true, record), alertItem(info, record), detail]
    const list = listViews(record)
    for (const html of [...list, ...full]) {
      assert.ok(html.includes(a.price.toFixed(2)))
      assert.ok(html.includes(a.signal))
    }
    for (const html of list) assert.doesNotMatch(html, /FinMind|2026\/03\/02|07:10|已更新/)
    for (const html of full) {
      for (const value of [a.date, 'FinMind', '2026/03/02', '07:10', '已更新']) {
        assert.ok(html.includes(value), value)
      }
    }
    assert.ok(detail.includes(a.entryText))
    assert.ok(detail.includes(a.exitText))
    assert.ok(detail.includes(a.riskText))
  }
})

test('卡片與條列現價依當日漲跌方向顯色，平盤與無法比價保留原色', () => {
  for (const [change, direction] of [
    [1, 'up'],
    [-1, 'down'],
    [0, 'flat'],
    [null, 'flat']
  ]) {
    const record = { ...current, analysis: { ...current.analysis, change, ret5: -5 } }
    for (const html of listViews(record)) assert.ok(html.includes(`class="price num ${direction}"`))
  }
})

test('列表分開顯示當日與近五日漲跌、溫度、最愛與詳情入口，缺值以破折號表示', () => {
  const data = structuredClone(rows)
  data.at(-6).close = 105
  const analysis = analyze(info.code, data, info)
  const html = stockRow(info, true, { ...current, analysis })
  assert.match(html, /台積電\s*<span[^>]*>2330</)
  assert.match(html, /data-star="2330" aria-pressed="true"/)
  assert.match(html, /data-open="2330"[^>]*>查看完整分析</)
  assert.match(html, /\+1\.00%/)
  assert.match(html, /近 5 日.*-3\.81%/)
  assert.match(html, /price num up[\s\S]*return-5d down/)
  assert.ok(html.includes('多空溫度 ' + analysis.score + ' 分'))
  const short = { ...current, analysis: analyze(info.code, data.slice(-5), info) }
  for (const record of [undefined, short]) {
    const row = stockRow(info, false, record)
    assert.match(row, /近 5 日.*>—</)
    assert.match(row, /溫度.*>—</)
    assert.doesNotMatch(row, /多空溫度|NaN|undefined/)
  }
})

test('保留舊報價時不顯示舊訊號、分數、進出場條件，失敗可單檔重試', () => {
  for (const status of ['cached', 'loading', 'pending', 'unconfirmed', 'stale', 'error']) {
    const record = { ...current, status }
    const list = listViews(record)
    for (const html of list) {
      assert.ok(html.includes(current.analysis.date))
      assert.doesNotMatch(html, /FinMind|07:10/)
      if (status === 'stale') assert.match(html, /資料過期/)
    }
    for (const html of [...list, searchItem(info, true, record), sheetContent(info.code, record)]) {
      assert.match(html, /101\.00/)
      assert.doesNotMatch(html, /過熱留意出場|多空溫度|進出場觀察|已更新/)
      if (status === 'error' || status === 'unconfirmed') assert.match(html, /data-retry="2330"/)
      if (status === 'unconfirmed') assert.match(html, /資料待確認/)
    }
  }
  const failure = sheetContent(info.code, { status: 'error', error: '查無行情' })
  assert.match(failure, /查無行情/)
  assert.doesNotMatch(failure, /class="price|class="chart|NaN|undefined/)
  assert.match(card(info, false, { status: 'loading' }), /載入中/)
  assert.match(searchItem(info, false), /點看分析/)
})

test('TT-104 待確認的收盤資料標示原因，僅在有先前報價時說明保留行情', () => {
  const record = { status: 'unconfirmed', pendingReason: '收盤點數與前收不符 <待查>' }
  const state = { records: { TAIEX: record }, favorites: [] }
  const index = market(state, summarize(state))
  assert.match(index, /收盤點數與前收不符 &lt;待查&gt;/)
  assert.match(index, /暫無判斷/)
  assert.doesNotMatch(index, /上次核對|已更新|<待查>|undefined/)
  const detail = sheetContent(info.code, { ...current, ...record })
  assert.match(detail, /顯示上次核對的行情，暫停評分與訊號/)
  assert.doesNotMatch(detail, /判斷依據|進出場觀察|多空溫度/)
})

test('TT-104 已核實收盤價與歷史補查失敗並存時，說明來源且保留可用週期的分析', () => {
  const record = { ...current, fromCache: true, warning: '歷史行情補查失敗，<TPEx> 連線逾時' }
  const detail = sheetContent(info.code, record)
  assert.match(detail, /使用快取.*已取得收盤價，部分資料待補查/)
  assert.match(detail, /歷史行情補查失敗，&lt;TPEx&gt; 連線逾時/)
  assert.match(detail, /多空溫度/)
  assert.doesNotMatch(detail, /已更新|<TPEx>/)
  const short = { ...record, analysis: analyze(info.code, rows.slice(-42), info) }
  assert.match(sheetContent(info.code, short), /還差 18 筆/)
  assert.match(sheetContent(info.code, short), /data-retry="2330"/)
})

test('TT-104 提示依標的合併相同問題，手動查詢不把待確認、待公布與更新失敗混在一起', () => {
  const records = {
    TAIEX: { status: 'unconfirmed', pendingReason: '收盤點數與前收不符' },
    '2330': { status: 'pending' },
    '6488': { ...current, warning: '歷史行情補查失敗' },
    '00998A': { ...current, warning: '歷史行情補查失敗' },
    '0056': { status: 'error', error: '連線逾時' }
  }
  const notice = quoteNotice(['TAIEX', '2330', '6488', '00998A', '0056'], records)
  assert.equal(notice.retry, true)
  assert.equal(notice.body, '大盤｜收盤點數與前收不符。 6488、00998A｜歷史行情補查失敗。 0056｜連線逾時。')
  const result = refreshResult(Object.values(records))
  for (const item of ['1 檔資料待確認', '1 檔待公布', '2 檔已取得收盤價，部分資料待補查', '1 檔更新失敗']) {
    assert.ok(result.includes(item), item)
  }
  assert.doesNotMatch(result, /取得新資料/)
  assert.equal(quoteNotice(['2330'], { '2330': { ...current, persisted: false } }).retry, false)
})

test('資料不足或不適用策略的商品保留可用指標和風險說明，不顯示進出場條件', () => {
  const etf = { code: '00632R', type: 'ETF', name: '元大台灣50反1' }
  for (const a of [analyze(info.code, rows.slice(-1), info), analyze(etf.code, rows, etf)]) {
    const record = { ...current, analysis: a }
    const detail = sheetContent(a.code, record)
    assert.ok(detail.includes(a.riskText))
    assert.ok(detail.includes(a.plain))
    for (const html of [detail, card(a.info, true, record), searchItem(a.info, true, record)]) {
      assert.ok(html.includes(a.signal))
      assert.doesNotMatch(html, /多空溫度|進出場觀察|NaN|undefined/)
    }
  }
})

test('歷史不足列出可用與缺少的筆數，行情過期後條列不沿用舊判斷', () => {
  const history = rows.slice(-42)
  const record = { ...current, analysis: analyze(info.code, history, info) }
  assert.match(card(info, false, record), /波段操作需要 60 筆收盤價，目前有 42 筆可用，還差 18 筆/)
  assert.match(stockRow(info, false, record), /資料不足.*收盤價還差 18 筆/)
  assert.doesNotMatch(stockRow(info, false, { ...record, status: 'stale' }), /還差|row-hint/)
  const short = { ...current, analysis: analyze(info.code, history, info, 'shortTerm') }
  assert.doesNotMatch(stockRow(info, false, short), /資料不足|row-hint/)
})

test('價格中斷說明可用日期，僅在該日的除權息或分割資料待確認時提示', () => {
  const data = structuredClone(rows)
  Object.assign(data[1], { nonComparable: true, adjustmentPending: true })
  const start = data.at(-42)
  start.nonComparable = true
  for (const pending of [false, true]) {
    start.adjustmentPending = pending
    const analysis = analyze(info.code, data, info)
    const record = { ...current, analysis }
    const hint = pending ? '除權息或分割資料待確認' : '前後價格無法比較'
    assert.ok(analysis.plain.includes(start.date))
    assert.match(analysis.plain, /42 筆可用，還差 18 筆/)
    const detail = sheetContent(info.code, record)
    assert.ok(detail.includes(analysis.dataNote))
    for (const html of [...listViews(record), detail]) {
      assert.ok(html.includes(hint))
      assert.doesNotMatch(html, /多空溫度|進出場觀察/)
    }
    if (!pending) assert.doesNotMatch(analysis.plain, /除權息|分割/)
  }
})

test('成交量異常分別說明當日零成交、前期均量為零及缺漏筆數', () => {
  const zero = structuredClone(rows)
  zero.at(-1).volume = 0
  const previous = structuredClone(rows)
  for (const row of previous.slice(-21, -1)) row.volume = 0
  const incomplete = structuredClone(rows)
  for (const i of [-1, -21, -22]) incomplete.at(i).volume = null
  for (const [data, reason] of [
    [zero, '最新交易日成交量為零'],
    [previous, '前 20 日均量為零'],
    [incomplete, '成交量缺 2 筆']
  ]) {
    const record = { ...current, analysis: analyze(info.code, data, info) }
    for (const html of [...listViews(record), sheetContent(info.code, record)]) {
      assert.ok(html.includes(reason))
      assert.doesNotMatch(html, /多空溫度|進出場觀察/)
    }
  }
})

test('大盤保留小數二位及獨立日期，舊資料不產生市場氣氛', () => {
  const a = { ...current.analysis, price: 23789.56, change: -112.38 }
  const state = { records: { TAIEX: { ...current, analysis: a } }, favorites: [] }
  const html = market(state, summarize(state))
  assert.match(html, /23,789\.56/)
  assert.match(html, /▼ 112\.38/)
  assert.ok(html.includes(a.date))
  assert.ok(html.includes(a.trend))
  state.records.TAIEX.status = 'error'
  const failure = market(state, summarize(state))
  assert.ok(!failure.includes(a.trend))
  assert.match(failure, /data-retry="TAIEX"/)
})

test('圖表只畫最後一段可比價格，單筆或缺值不連線，未滿季線不顯示 MA60', () => {
  for (const count of [0, 1, 2, 20, 59]) {
    const data = rows.map((r, i) => ({ ...r, close: i < 60 - count ? 100 : 10 }))
    if (!count) data.at(-1).close = null
    const a = analyze(info.code, data, info)
    const html = chart(a)
    assert.doesNotMatch(html + chart(a, true), /NaN|Infinity|undefined|MA60/)
    if (count < 2) {
      assert.doesNotMatch(html, /<svg/)
      assert.equal(chart(a, true), '')
    } else {
      assert.ok(html.includes(data.at(-count).date))
      assert.ok(!html.includes(data.at(-count - 1).date))
      assert.equal(html.includes('MA20'), count >= 20)
    }
  }
  assert.match(chart(current.analysis), /MA60/)
})

test('走勢圖與圖例依收盤價和均線天數固定配色，卡片小圖仍依當日漲跌顯色', () => {
  const data = Array.from({ length: 260 }, (_, i) => ({
    date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    close: 100 + i / 100,
    volume: 100
  }))
  for (const mode of ['shortTerm', 'swing', 'longTerm']) {
    const a = analyze(info.code, data, info, mode)
    for (const [change, direction, priceBasis] of [
      [1, 'up', '收盤價'],
      [-1, 'down', '還原收盤價'],
      [0, 'flat', '收盤價']
    ]) {
      const analysis = { ...a, change, priceBasis }
      const html = chart(analysis)
      for (const label of [priceBasis, ...a.strategy.ma.map((n) => 'MA' + n)]) {
        const color = `var(--chart-${label === priceBasis ? 'price' : label.toLowerCase()})`
        assert.ok(html.includes(`stroke="${color}"`), label)
        assert.ok(html.includes(`background:${color}"></i>${label}</span>`), label)
      }
      assert.ok(chart(analysis, true).includes(`stroke="var(--${direction})"`))
    }
  }
})

test('搜尋清單外合法代號可查詢，外部名稱、狀態及查詢字串只呈現文字', () => {
  assert.match(noMatches('00991a'), /data-open="00991A"/)
  assert.doesNotMatch(noMatches('台積電'), /data-open/)
  const label = '<b>字樣 & "範例"</b>'
  const named = { ...info, name: label, desc: label }
  const failure = { status: 'error', error: label }
  for (const html of [
    noMatches(label),
    card(named, false, failure),
    stockRow(named, false, failure),
    searchItem(named, false),
    sheetHeader(named, false),
    sheetContent(info.code, failure)
  ]) {
    assert.ok(!html.includes(label))
    assert.ok(html.includes('&lt;b&gt;字樣 &amp; &quot;範例&quot;&lt;/b&gt;'))
  }
})

test('分頁可前往頭尾，首尾按鈕不產生無效頁碼', () => {
  const first = pagination({ page: 1, totalPages: 201 })
  const last = pagination({ page: 201, totalPages: 201 })
  assert.match(first, /data-page="201"/)
  assert.match(first, /data-page="1" disabled/)
  assert.match(last, /data-page="1"/)
  assert.match(last, /data-page="201" disabled/)
  assert.doesNotMatch(first + last, /data-page="(?:0|202)"/)
  assert.equal(last.match(/aria-current="page"/g).length, 1)
})

test('中長期週、月取樣按交易日曆跨年，採月末、週末或本期最新一筆，日均線與評分保持不變', () => {
  const days = ['2025-12-29', '2025-12-31', '2026-01-02', '2026-01-05', '2026-01-08', '2026-02-03']
  const dates = days.map((date) => ({ date }))
  assert.deepEqual(periodEnds(dates, 'week'), [2, 4, 5])
  assert.deepEqual(periodEnds(dates, 'month'), [1, 4, 5])
  const a = analyze(
    info.code,
    Array.from({ length: 720 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
      close: 100 + i / 100,
      volume: 100
    })),
    info,
    'longTerm'
  )
  for (const interval of ['week', 'month', 'day']) {
    const html = sheetContent(info.code, { ...current, analysis: a }, a.date, { chartInterval: interval })
    assert.ok(html.includes('近 720 個交易日'))
    assert.ok(html.includes('多空溫度 ' + a.score))
    assert.ok(html.includes('年線 MA240'))
    assert.ok(html.includes('value="' + interval + '" selected'))
    assert.doesNotMatch(html, /NaN|Infinity|undefined|進出場觀察/)
  }
  assert.doesNotMatch(chart(current.analysis), /chart-interval/)
})

test('中長期詳情在行情待公布時獨立顯示財報期間與來源，保留缺漏說明且不發交易訊號', () => {
  const research = {
    source: 'FinMind',
    items: [{ label: 'EPS', date: '2026-09-30', value: '9 元／股', note: '每股盈餘' }],
    warning: '<b>部分資料尚未發布</b>',
    links: [
      { label: '基金資料', url: 'https://www.twse.com.tw/' },
      { label: '異常資料', url: 'about:blank' }
    ]
  }
  const a = analyze(info.code, rows, info, 'longTerm')
  const html = sheetContent(a.code, { analysis: a, status: 'pending' }, '2026-12-22', { research })
  assert.match(html, /尚未取得 2026-12-22/)
  assert.match(html, /公司獲利與估值/)
  assert.match(html, /2026-09-30/)
  assert.match(html, /&lt;b&gt;部分資料尚未發布/)
  assert.match(html, /https:\/\/www.twse.com.tw/)
  assert.doesNotMatch(html, /異常資料|多空溫度|進出場觀察/)
  const etf = sheetContent('0050', { status: 'loading' }, '2026-12-22', {
    research: { loading: true },
    isETF: true
  })
  assert.match(etf, /ETF 配息與基金資料/)
  assert.doesNotMatch(etf, /公司獲利與估值/)
})
