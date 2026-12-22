import test from 'node:test'
import assert from 'node:assert/strict'
import { walkForward } from '../../backtest/validation/walk.js'

// 研究年度例假日之外的休市日，以及 2016 至 2018 年的週六補交易日。
const holidays = [
  '0101 0204 0205 0208 0209 0210 0211 0212 0229 0404 0405 0502 0609 0610 0708 0915 0916 0927 0928 1010',
  '0102 0125 0126 0127 0130 0131 0201 0227 0228 0403 0404 0501 0529 0530 1004 1009 1010',
  '0101 0213 0214 0215 0216 0219 0220 0228 0404 0405 0406 0501 0618 0924 1010 1231',
  '0101 0131 0201 0204 0205 0206 0207 0208 0228 0301 0404 0405 0501 0607 0809 0913 0930 1010 1011',
  '0101 0121 0122 0123 0124 0127 0128 0129 0228 0402 0403 0501 0625 0626 1001 1002 1009',
  '0101 0208 0209 0210 0211 0212 0215 0216 0301 0402 0405 0430 0614 0920 0921 1011 1231',
  '0127 0128 0131 0201 0202 0203 0204 0228 0404 0405 0502 0603 0909 1010'
]
const saturdays = new Set([
  '2016-01-30',
  '2016-06-04',
  '2016-09-10',
  '2017-02-18',
  '2017-06-03',
  '2017-09-30',
  '2018-03-31',
  '2018-12-22'
])
const calendar = []
for (let t = Date.UTC(2016, 0, 1); t < Date.UTC(2023, 0, 1); t += 86400000) {
  const date = new Date(t)
  const day = date.toISOString().slice(0, 10)
  const off = holidays[date.getUTCFullYear() - 2016].includes(day.slice(5).replace('-', ''))
  if (saturdays.has(day) || (!off && ![0, 6].includes(date.getUTCDay()))) calendar.push(day)
}

function fixture() {
  const rows = calendar.map((date) => ({ date, open: 50, close: 50, volume: 1000000 }))
  return {
    calendar,
    histories: { 2330: rows },
    signals: { 2330: {} },
    mode: 'shortTerm',
    cost: 'ideal',
    capital: 100000,
    allocation: 1
  }
}

// 第 1 日訊號，第 2 日開盤成交，持有 8/10/12 日後分別於第 10/12/14 日開盤賣出。
function setReturns(data, year, prices) {
  const rows = data.histories[2330].filter((row) => row.date.startsWith(String(year)))
  data.signals[2330][rows[0].date] = { signalKey: 'entry', score: 60 }
  for (const [i, price] of prices.entries()) rows[9 + i * 2].open = price
}

const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8, value + ' ≠ ' + expected)

test('2016 至 2022 只產生四個三年訓練、一年測試的連續視窗，無交易同分選基準', () => {
  const inputs = fixture()
  for (const [mode, base] of [
    ['shortTerm', 10],
    ['swing', 60],
    ['longTerm', 240]
  ]) {
    const output = walkForward({ ...inputs, mode })
    assert.equal(output.length, 4)
    assert.deepEqual(
      output.map((r) => r.trainStart),
      ['2016-01-04', '2017-01-03', '2018-01-02', '2019-01-02']
    )
    assert.deepEqual(
      output.map((r) => r.trainEnd),
      ['2018-12-28', '2019-12-31', '2020-12-31', '2021-12-30']
    )
    assert.deepEqual(
      output.map((r) => r.testStart),
      ['2019-01-02', '2020-01-02', '2021-01-04', '2022-01-03']
    )
    assert.deepEqual(
      output.map((r) => r.testEnd),
      ['2019-12-31', '2020-12-31', '2021-12-30', '2022-12-30']
    )
    for (const r of output) {
      assert.equal(r.selectedDays, base)
      assert.equal(r.tradeCount, 0)
      assert.equal(r.baseReturn, 0)
      assert.equal(r.testReturn, 0)
    }
  }
})

test('只依訓練期挑選，測試年反向下跌也保留當時參數，下一視窗才採用新結果', () => {
  const input = fixture()
  setReturns(input, 2016, [53, 51, 50])
  setReturns(input, 2019, [48, 51, 54])
  setReturns(input, 2020, [48, 52, 53])
  const [first, second] = walkForward(input)
  assert.equal(first.selectedDays, 8)
  near(first.trainReturn, 6)
  near(first.testReturn, -4)
  near(first.baseReturn, 2)
  near(first.testDrawdown, -4)
  assert.equal(first.tradeCount, 1)
  assert.equal(second.selectedDays, 12)
  near(second.trainReturn, 8)
  near(second.testReturn, 6)
  near(second.baseReturn, 4)
})

test('未來股價或訊號不能回寫舊結果，2023 年起即使附帶資料也不參與驗證', () => {
  const input = fixture()
  setReturns(input, 2018, [50, 51, 53])
  const before = walkForward(input)
  setReturns(input, 2020, [51, 50, 49])
  const later = walkForward(input)
  assert.deepEqual(before[0], later[0])
  assert.equal(before[1].selectedDays, later[1].selectedDays)
  assert.notEqual(before[1].testReturn, later[1].testReturn)
  const date = '2023-01-03'
  const forbid = () => assert.fail('不應讀取保留期的價格或訊號')
  input.histories[2330].push({
    date,
    get open() {
      return forbid()
    },
    get close() {
      return forbid()
    }
  })
  Object.defineProperty(input.signals[2330], date, { get: forbid })
  assert.deepEqual(walkForward({ ...input, calendar: [...calendar, date] }), later)
})

test('測試年不繼承訓練期部位、待執行訂單或累積資金，基準同樣從空倉開始', () => {
  const input = fixture()
  input.signals[2330]['2018-12-27'] = { signalKey: 'entry' }
  input.signals[2330]['2018-12-28'] = { signalKey: 'entry' }
  input.histories[2330].find((r) => r.date === '2018-12-28').close = 53
  const [first] = walkForward(input)
  near(first.trainReturn, 6)
  assert.equal(first.testReturn, 0)
  assert.equal(first.baseReturn, 0)
  assert.equal(first.tradeCount, 0)
})

test('維持訓練與測試的同一成本模型、配置與自訂基準，持有期四捨五入', () => {
  const input = fixture()
  setReturns(input, 2016, [53, 51, 50])
  setReturns(input, 2019, [53, 51, 50])
  const [first] = walkForward({ ...input, maxDays: 7, cost: 'standard', discount: 0.5, minFee: 40 })
  // 基準 7 日的 +20% 候選為 8 日。一張，買賣佣金各 40，稅 159，滑價 25 + 26.5。
  assert.equal(first.selectedDays, 8)
  near(first.trainReturn, 2.7095)
  near(first.testReturn, 2.7095)
  near(first.baseReturn, -0.28)
})

test('剔除截尾、缺日、重複與不連續年度，不跳過缺口拼接四年', () => {
  const input = fixture()
  assert.deepEqual(walkForward({ ...input, calendar: [] }), [])
  assert.deepEqual(walkForward({ ...input, calendar: calendar.slice(-700) }), [])
  assert.deepEqual(walkForward({ ...input, calendar: calendar.filter((d) => d !== '2019-06-05') }), [])
  assert.deepEqual(walkForward({ ...input, start: '2017-02-01', end: '2021-01-02' }), [])
  const duplicate = calendar.map((d) => (d === '2019-06-05' ? '2019-06-04' : d))
  assert.deepEqual(walkForward({ ...input, calendar: duplicate }), [])
  const windows = walkForward({ ...input, calendar: calendar.slice(1, -1) })
  assert.deepEqual(
    windows.map((w) => w.testEnd),
    ['2020-12-31', '2021-12-30']
  )
  assert.throws(() => walkForward({ ...input, maxDays: 0 }), RangeError)
  assert.throws(() => walkForward({ ...input, mode: 'buyHold' }), RangeError)
})
