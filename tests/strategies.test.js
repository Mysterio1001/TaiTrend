import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, maSeries } from '../js/analysis/index.js'
import { strategies } from '../js/analysis/strategies.js'

const modes = ['shortTerm', 'swing', 'longTerm']
const history = (n = 240) =>
  Array.from({ length: n }, (_, i) => ({
    date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10),
    close: 100 + Math.floor(i / 20) + (i % 2 ? 0 : 1),
    volume: 100
  }))
const run = (rows, mode) => analyze('2330', rows, undefined, mode)
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' ≠ ' + expected)

test('預設與無效偏好都回到波段，三個週期使用指定日數，切換時不改寫原始行情', () => {
  const rows = history()
  const copy = structuredClone(rows)
  const [short, swing, long] = modes.map((mode) => run(rows, mode))
  assert.deepEqual(run(rows), swing)
  assert.deepEqual(run(rows, 'invalid'), swing)
  assert.deepEqual(run(rows, 'constructor'), swing)
  assert.deepEqual(rows, copy)
  for (const a of [short, swing, long]) assert.equal(a.strategy, strategies[a.mode])
  assert.deepEqual(
    [short, swing, long].map((a) => a.strategy.ma),
    [
      [5, 10, 20],
      [20, 60, 120],
      [60, 120, 240]
    ]
  )
  assert.deepEqual(
    [short, swing, long].map((a) => a.strategy.chartDays),
    [60, 180, 720]
  )
  assert.deepEqual(
    [short, swing, long].map((a) => a.strategy.rsiPeriod),
    [6, 14, 21]
  )
  assert.deepEqual(
    [short, swing, long].map((a) => a.strategy.minDays),
    [21, 60, 240]
  )
  assert.match(short.riskText, /跨日.*當沖/)
  assert.match(swing.riskText, /波段趨勢/)
  assert.match(long.riskText, /基本面.*估值.*無法預測/)
})

test('可比收盤不足時依所選週期停止評分，不補長均線、不跨不比價斷點', () => {
  for (const mode of modes) {
    const { minDays } = strategies[mode]
    const missing = run(history(minDays - 1), mode)
    assert.equal(missing.ready, false)
    assert.equal(missing.score, null)
    assert.equal(missing.signalKey, 'neutral')
    assert.ok(missing.plain.includes(minDays + ' 筆'))
    assert.equal(run(history(minDays), mode).ready, true)
    const rows = history(400)
    rows.at(-minDays + 1).nonComparable = true
    const a = run(rows, mode)
    assert.equal(a.comparableCount, minDays - 1)
    assert.equal(a.ready, false)
    assert.ok(a.reasonCodes.includes('PRICE_DISCONTINUITY'))
    rows.at(-1).volume = 0
    rows.at(-minDays + 1).nonComparable = false
    assert.equal(run(rows, mode).ready, false)
  }
  assert.equal(run(history(239), 'longTerm').ma240, null)
  assert.equal(run(history(239), 'longTerm').rangeHigh, null)
  assert.equal(run(history(119), 'swing').ma120, null)
  assert.equal(run(history(119), 'swing').ready, true)
  assert.match(run(history(119), 'swing').reasons.join(''), /MA120 還差 1 筆收盤價/)
  assert.equal(run(history(5), 'shortTerm').periodReturn, null)
})

test('跨日短線採 5 日漲跌、波段採 20 日、中長期採 120 日，區間包含當日', () => {
  const rows = history(720)
  rows.at(-1).close = 140
  for (const [i, mode] of modes.entries()) {
    const a = run(rows, mode)
    const n = [5, 20, 120][i]
    const days = [20, 60, 240][i]
    assert.equal(a.returnDays, n)
    assert.equal(a.rangeDays, days)
    near(a.periodReturn, (140 / rows.at(-n - 1).close - 1) * 100)
    near(a.ret5, (140 / rows.at(-6).close - 1) * 100)
    near(a.ret20, (140 / rows.at(-21).close - 1) * 100)
    assert.equal(a.rangeHigh, 140)
    assert.equal(a.rangeLow, Math.min(...rows.slice(-days).map((row) => row.close)))
    for (const n of [5, 10, 20, 60, 120, 240]) assert.equal(a['ma' + n], maSeries(a.closes, n).at(-1))
  }
})

test('五日漲跌需要六筆可比收盤，未還原的價格斷點會中止五日漲跌與評分', () => {
  const rows = history()
  const recent = rows.slice(-6)
  recent[0].close = 200
  recent[1].nonComparable = true
  for (const mode of modes) {
    const a = run(rows, mode)
    assert.equal(a.ret5, null)
    assert.equal(a.score, null)
  }
  for (const [i, row] of recent.entries()) row.adjustedClose = i === 0 ? 100 : row.close
  near(run(recent).ret5, (recent.at(-1).close / 100 - 1) * 100)
})

test('同一筆行情依週期產生不同趨勢、評分與觀察方向，長期不受單日放量影響', () => {
  const rows = history()
  const [short, swing, long] = modes.map((mode) => run(rows, mode))
  assert.equal(short.signalKey, 'weak')
  assert.equal(swing.signalKey, 'weak')
  assert.equal(long.signalKey, 'entry')
  assert.equal(long.signal, '長期趨勢觀察')
  assert.doesNotMatch(long.plain + long.entryText + long.exitText, /買入|買進|賣出|進場|出場/)
  assert.match(long.entryText, /基本面/)
  assert.deepEqual([short.score, swing.score, long.score], [31, 54, 85])
  rows.at(-1).volume = 500
  assert.equal(run(rows, 'shortTerm').score, short.score - 5)
  assert.equal(run(rows, 'swing').score, swing.score - 5)
  assert.equal(run(rows, 'longTerm').score, long.score)
  assert.equal(run(rows, 'longTerm').signal, long.signal)
})

test('短線突破只比較前 10 筆收盤，量比至少 1.5，RSI 6 達 80 時優先提示過熱', () => {
  const rows = history()
  rows.at(-12).close = 116
  rows.at(-1).close = 114
  rows.at(-1).volume = 149
  const quiet = run(rows, 'shortTerm')
  assert.equal(quiet.priorHigh20, 116)
  assert.equal(quiet.priorHigh, 112)
  assert.equal(quiet.signalKey, 'neutral')
  rows.at(-1).volume = 150
  const breakout = run(rows, 'shortTerm')
  assert.deepEqual(breakout.reasonCodes, ['BREAKOUT', 'HIGH_VOLUME'])
  assert.match(breakout.plain, /前 10 日/)
  rows.at(-1).close = 117
  const hot = run(rows, 'shortTerm')
  assert.equal(hot.rsi, 80)
  assert.equal(hot.signalKey, 'exit')
  assert.deepEqual(hot.reasonCodes, ['HIGH_RSI'])
  assert.match(hot.signal, /過熱觀察/)
})

test('短線均線需同時確認價格、MA5、MA10、MA20 與 RSI6，波段與長期使用其他期間', () => {
  const rows = history()
  rows.at(-1).close = 113
  const [short, swing, long] = modes.map((mode) => run(rows, mode))
  assert.ok(short.ma5 > short.ma10 && short.ma10 >= short.ma20)
  assert.ok(short.reasonCodes.includes('NEAR_MA10'))
  assert.match(short.entryText, /MA10.*1.5%/)
  assert.ok(swing.reasonCodes.includes('NEAR_MA20'))
  assert.ok(long.reasonCodes.includes('NEAR_MA60'))
  near(short.rsi, (4 / 6) * 100)
  near(swing.rsi, (8 / 14) * 100)
  near(long.rsi, (12 / 22) * 100)
})

test('收盤突破但量不足，觀望說明沿用各週期的前高、量比與均線門檻', () => {
  const rows = history(60).map((row, i) => ({ ...row, close: i % 2 ? 99 : 101 }))
  Object.assign(rows.at(-1), { close: 103, volume: 88 })
  const short = run(rows, 'shortTerm')
  const swing = run(rows, 'swing')
  for (const a of [short, swing]) {
    assert.equal(a.signal, '觀望')
    assert.deepEqual(a.reasonCodes, ['NO_SIGNAL'])
    assert.match(a.plain, /前 20 日均量的 0.88 倍/)
  }
  assert.match(short.plain, /突破前 10 日.*未達 1.5 倍.*10 日均線.*1.5%/)
  assert.match(swing.plain, /突破前 20 日.*未達 1.3 倍.*月線.*2%/)
  for (const row of rows) row.volume = 1000
  rows.at(-1).volume = 1299
  const rounded = run(rows, 'swing')
  assert.match(rounded.plain, /略低於前 20 日均量的 1.3 倍/)
  assert.doesNotMatch(rounded.reasons.join(''), /1.3 倍，未達 1.3 倍/)
})

test('觀望時分開說明收盤位置、均線排列與長期觀察範圍', () => {
  const rows = history().map((row) => ({ ...row, close: 100 }))
  for (const mode of modes) {
    const a = run(rows, mode)
    assert.equal(a.signal, '觀望')
    assert.match(a.plain, /同為 100/)
    assert.doesNotMatch(a.plain, /低於|高於|未達/)
  }
  const long = (price, prior) => {
    const data = rows.map((r, i) => ({
      ...r,
      close: i < 120 ? 90 : i < 180 ? prior : i % 2 ? 99 : 101
    }))
    data.at(-1).close = price
    const a = run(data, 'longTerm')
    assert.deepEqual(a.reasonCodes, ['NO_SIGNAL'])
    assert.doesNotMatch(a.plain, /成交量|進場|出場/)
    return a.plain
  }
  assert.match(long(99.5, 97), /收盤價低於季線/)
  assert.match(long(101.2, 102), /季線仍低於半年線/)
  assert.match(long(106, 97), /季線 5.88%，超過 5%/)
})

test('長期弱勢由年線及季線、半年線相對位置判斷；過熱只提示技術風險', () => {
  const rows = history()
  rows.at(-1).close = 105
  assert.deepEqual(run(rows, 'longTerm').reasonCodes, ['BELOW_MA240'])
  for (const row of rows.slice(-120, -60)) row.close = 114
  rows.at(-1).close = 111
  const weak = run(rows, 'longTerm')
  assert.ok(weak.price > weak.ma240)
  assert.equal(weak.signalKey, 'weak')
  assert.match(weak.plain, /半年線/)
  const rising = history(240).map((row, i) => ({ ...row, close: 100 + i }))
  const hot = run(rising, 'longTerm')
  assert.equal(hot.signal, '長期過熱觀察')
  assert.doesNotMatch(hot.exitText, /賣出|出場/)
  assert.match(hot.exitText, /無法判定長期價值/)
})

test('MACD 用 12、26 日 EMA 差與 9 日訊號線，至少需 34 筆，不影響短線最低門檻', () => {
  const partial = run(history(33), 'shortTerm')
  assert.equal(partial.macd, null)
  assert.equal(partial.ready, true)
  const rows = history(34).map((row) => ({ ...row, close: 100 }))
  rows.at(-1).close = 101
  const a = run(rows, 'shortTerm')
  const dif = 2 / 13 - 2 / 27
  near(a.macd.dif, dif)
  near(a.macd.signal, dif / 9)
  near(a.macd.histogram, dif - dif / 9)
  assert.match(a.reasons.join(''), /MACD.*不計入評分/)
  rows.push({ date: '2025-02-04', close: 101, volume: 100 })
  const b = run(rows, 'shortTerm')
  near(b.macd.signal, a.macd.signal * 0.8 + b.macd.dif * 0.2)
})

test('所有模式維持槓桿與反向商品限制，不能因切換週期而發出訊號', () => {
  const rows = history()
  for (const mode of modes) {
    const a = analyze('00632R', rows, { code: '00632R', type: 'ETF' }, mode)
    assert.equal(a.indicatorsReady, true)
    assert.equal(a.ready, false)
    assert.equal(a.score, null)
    assert.equal(a.signalKey, 'neutral')
    assert.match(a.riskText, /每日再平衡/)
  }
})
