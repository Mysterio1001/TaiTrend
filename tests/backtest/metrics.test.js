import test from 'node:test'
import assert from 'node:assert/strict'
import { metrics, study } from '../../backtest/metrics/index.js'
import { meanInterval } from '../../backtest/metrics/intervals.js'

const date = (n) => new Date(Date.UTC(2024, 11, 30 + n)).toISOString().slice(0, 10)
const closeTo = (n, expected) => assert.ok(Math.abs(n - expected) < 1e-9, `${n} ≠ ${expected}`)
const equity = (values) => values.map((value, i) => ({ value, date: date(i), exposure: 0.6 }))
const trade = (entry, exit, profit, returnPct) => ({
  code: '2330',
  entryDate: date(entry),
  exitDate: date(exit),
  profit,
  returnPct
})

test('初始資金也是淨值基準，最大回撤含第一日損失，回本自谷底起算', () => {
  const result = {
    equity: equity([90, 80, 90, 100, 110, 99]),
    trades: [],
    totalCosts: 1.5,
    openPositions: [{}],
    skipped: [{}, {}]
  }
  const m = metrics(result, 100)
  closeTo(m.totalReturn, -1)
  closeTo(m.cagr, (0.99 ** (365.2425 / 6) - 1) * 100)
  closeTo(m.maxDrawdown, -20)
  closeTo(m.exposure, 60)
  assert.equal(m.recoveryDays, 2)
  assert.equal(m.drawdownDays, 4)
  assert.equal(m.recovered, true)
  assert.equal(m.tradeCount, 0)
  assert.equal(m.winRate, null)
  assert.equal(m.winRateCI, null)
  assert.equal(m.expectancyCI, null)
  assert.equal(m.openCount, 1)
  assert.equal(m.skippedCount, 2)
  assert.equal(m.costPct, 1.5)
})

test('未修復的最大回撤、無波動及零交易情境不偽造比率', () => {
  const m = metrics({ equity: equity([110, 110, 88, 95]), trades: [] }, 100)
  closeTo(m.maxDrawdown, -20)
  assert.equal(m.recovered, false)
  assert.equal(m.recoveryDays, null)
  assert.equal(m.drawdownDays, 2)
  const flat = metrics({ equity: equity([100, 100]), trades: [] }, 100)
  assert.equal(flat.sharpe, null)
  assert.equal(flat.volatility, 0)
  assert.equal(flat.profitFactor, null)
  assert.equal(flat.maxDrawdown, 0)
  assert.equal(flat.expectancy, null)
  const one = metrics({ equity: equity([110]), trades: [trade(0, 0, 10, 10)] }, 100)
  assert.equal(one.profitFactor, null)
  assert.equal(one.winRateCI[1], 100)
  assert.equal(one.volatility, null)
  assert.throws(() => metrics({ equity: [], trades: [] }, 0))
  assert.throws(() => metrics({ equity: equity([110, 120]).reverse(), trades: [] }, 100))
})

test('日報酬使用樣本標準差及 252 日年化，夏普以零風險利率計算', () => {
  const m = metrics({ equity: equity([110, 110]), trades: [] }, 100)
  closeTo(m.volatility, Math.sqrt(0.005 * 252) * 100)
  closeTo(m.sharpe, Math.sqrt(126))
})

test('年度複利串接前一期末淨值，市場歸因按日加總，交易依進場環境、出場年分類', () => {
  const trades = [trade(0, 2, 30, 10), trade(1, 3, -10, -8), trade(2, 4, -5, -4), trade(3, 5, 0, 0)]
  const regimes = { [date(0)]: 'bull', [date(1)]: 'bear', [date(2)]: 'bull', [date(3)]: 'flat' }
  const m = metrics({ equity: equity([110, 99, 108.9, 108.9, 110, 120]), trades }, 100, regimes)
  closeTo(m.years[0].totalReturn, -1)
  closeTo(m.years[1].totalReturn, (120 / 99 - 1) * 100)
  assert.equal(m.years[0].tradeCount, 0)
  assert.equal(m.years[1].tradeCount, 4)
  closeTo(m.byRegime.bull.totalReturn, 21)
  assert.equal(m.byRegime.bull.tradeCount, 2)
  assert.equal(m.byRegime.bear.winRate, 0)
  assert.equal(m.byRegime.unknown.days, 2)
  closeTo(
    Object.values(m.byRegime).reduce((sum, g) => sum + g.contributionPct, 0),
    20
  )
  assert.equal(m.profitFactor, 2)
  assert.equal(m.averageLoss, -6)
  assert.equal(m.averageWin, 10)
  closeTo(m.payoffRatio, 10 / 6)
  assert.equal(m.longestLosingStreak, 2)
  assert.equal(m.winRate, 25)
  closeTo(m.winRateCI[0], 4.558726080970059)
  closeTo(m.winRateCI[1], 69.9358157417598)
  assert.equal(m.expectancy, -0.5)
})

test('交易報酬信賴區間按平倉日分群，同日重複觀察不會虛增精確度', () => {
  const trades = Array.from({ length: 30 }, (_, i) => trade(i, i, i - 12, i - 12))
  const curve = equity(Array(30).fill(100))
  const one = metrics({ equity: curve, trades }, 100)
  const two = metrics({ equity: curve, trades: [...trades, ...trades] }, 100)
  assert.deepEqual(one.expectancyCI, two.expectancyCI)
  assert.ok(one.expectancyCI[0] < one.expectancy && one.expectancyCI[1] > one.expectancy)
  const sameDay = trades.map((t) => ({ ...t, exitDate: date(29) }))
  assert.equal(metrics({ equity: curve, trades: sameDay }, 100).expectancyCI, null)
})

test('Newey–West 區間和逐項加權共變異數一致，保留無訊號日與同日多筆樣本', () => {
  const counts = Array.from({ length: 42 }, (_, i) => i % 3)
  const sums = counts.map((n, i) => n * ((i % 5) - 2))
  const mean = sums.reduce((s, value) => s + value, 0) / 42
  const residuals = sums.map((sum, i) => sum - counts[i] * mean)
  let covariance = 0
  for (let i = 0; i < counts.length; i++) {
    for (let j = 0; j < counts.length; j++) {
      covariance += residuals[i] * residuals[j] * Math.max(0, 1 - Math.abs(i - j) / 5)
    }
  }
  const bounds = meanInterval(sums, counts, mean, 42, 5)
  const half = (1.959963984540054 * Math.sqrt(covariance)) / 42
  closeTo(bounds[0], mean - half)
  closeTo(bounds[1], mean + half)
})

const entry = { signalKey: 'entry', score: 60, signal: '突破帶量', reasonCodes: ['BREAKOUT'] }
function fixture(length = 6) {
  const calendar = Array.from({ length }, (_, i) => date(i))
  const rows = calendar.map((date) => ({ date, open: 100, close: 100, volume: 1000 }))
  return {
    mode: 'shortTerm',
    calendar,
    start: date(0),
    end: calendar.at(-1),
    histories: { 2330: rows },
    signals: { 2330: { [date(0)]: entry } }
  }
}
const forward = (result, n) => result.bySignal.find((r) => r.signalKey === 'entry' && r.horizon === n)

test('次日開盤進場，除息當日買進未領息。持有中先按舊股數計息及退現，再調整分割股數', () => {
  const input = fixture()
  const rows = input.histories['2330']
  Object.assign(rows[1], { open: 95, close: 96, dividend: 5 })
  Object.assign(rows[2], {
    close: 47,
    dividend: 1,
    capitalReturn: 1,
    split: 2,
    nonComparable: true,
    adjustedClose: 47
  })
  Object.assign(rows[3], { close: 49, dividend: 0.5 })
  const result = study(input)
  closeTo(forward(result, 1).mean, (96 / 95 - 1) * 100)
  closeTo(forward(result, 3).mean, ((49 * 2 + 1 + 1 + 0.5 * 2) / 95 - 1) * 100)
  assert.equal(forward(result, 3).winRate, 100)
  assert.equal(forward(result, 3).ci, null)
  assert.equal(forward(result, 10).count, 0)
})

test('研究不使用區間外的訊號或報酬，不跨缺價、停牌與未確認事件，不追買漲停開盤', () => {
  const input = fixture()
  input.signals['2330'][date(1)] = entry
  input.start = date(1)
  input.end = date(4)
  assert.equal(forward(study(input), 3).count, 1)
  assert.equal(forward(study(input), 5).count, 0)
  const rows = input.histories['2330']
  rows[2].open = 110
  assert.equal(forward(study(input), 1).count, 0)
  rows[2].open = 100
  rows[3].volume = 0
  assert.equal(forward(study(input), 1).count, 1)
  assert.equal(forward(study(input), 3).count, 0)
  rows[3].volume = 500
  rows[3].nonComparable = true
  assert.equal(forward(study(input), 3).count, 0)
  rows.splice(3, 1)
  assert.equal(forward(study(input), 3).count, 0)
})

test('三週期含共同 5、20、60 日檢查，溫度端點歸組，未知分數不當成零分', () => {
  const input = fixture(250)
  const scores = [0, 20, 21, 40, 41, 60, 61, 80, 81, 100, null, undefined, 101]
  scores.forEach((score, i) => {
    input.signals['2330'][date(i)] = { ...entry, score, signal: i % 2 ? '跌深留意反彈' : '突破帶量' }
  })
  const result = study(input)
  assert.deepEqual(result.horizons, [1, 3, 5, 10, 20, 60])
  assert.deepEqual(study({ ...input, mode: 'swing' }).horizons, [5, 10, 20, 40, 60])
  assert.deepEqual(study({ ...input, mode: 'longTerm' }).horizons, [5, 20, 60, 120, 240])
  assert.equal(forward(result, 5).count, 10)
  assert.deepEqual(
    result.byScore.filter((r) => r.horizon === 5).map((r) => r.count),
    [2, 2, 2, 2, 2]
  )
  assert.deepEqual(
    result.byReason.filter((r) => r.horizon === 5).map((r) => r.count),
    [5, 5]
  )
  assert.equal(forward(result, 5).winRate, 0)
})

test('訊號前瞻區間支援連續訊號與多檔同步，完整日期不足三倍窗長時不估計', () => {
  const input = fixture(90)
  input.calendar.forEach((d, i) => {
    input.signals['2330'][d] = entry
    input.histories['2330'][i].close = i % 2 ? 101 : 99
  })
  const one = study(input)
  input.signals['2317'] = input.signals['2330']
  input.histories['2317'] = input.histories['2330']
  const both = study(input)
  assert.equal(forward(one, 5).count, 85)
  assert.equal(forward(both, 5).count, 170)
  closeTo(forward(one, 5).median, 1)
  closeTo(forward(one, 5).ci[0], forward(both, 5).ci[0])
  closeTo(forward(one, 5).ci[1], forward(both, 5).ci[1])
  assert.equal(forward(both, 60).ci, null)
})
