import { simulate } from '../engine/index.js'
import { metrics } from '../metrics/index.js'
import { isDate } from '../../js/api/rows.js'

// 以研究區間的 TAIEX 日線核對首末交易日與筆數，避免截尾、缺日或誤刪週六補交易日。
const sessions = {
  2016: ['2016-01-04', '2016-12-30', 244],
  2017: ['2017-01-03', '2017-12-29', 246],
  2018: ['2018-01-02', '2018-12-28', 247],
  2019: ['2019-01-02', '2019-12-31', 242],
  2020: ['2020-01-02', '2020-12-31', 245],
  2021: ['2021-01-04', '2021-12-30', 244],
  2022: ['2022-01-03', '2022-12-30', 246]
}
const holdingLimit = { shortTerm: 10, swing: 60, longTerm: 240 }

function completeYears(calendar, start, end) {
  const years = new Map()
  for (const [year, [first, last, length]] of Object.entries(sessions)) {
    if (first < start || last > end) continue
    const days = calendar.filter((date) => date.startsWith(year + '-'))
    if (days.length !== length || days[0] !== first || days.at(-1) !== last) continue
    if (days.some((date, i) => !isDate(date) || (i && date <= days[i - 1]))) continue
    years.set(Number(year), days)
  }
  return years
}

// 各段從相同初始資金、空倉開始。訊號由 replay 逐日產生，未平倉部位以期末淨值計入。
export function walkForward({
  calendar,
  histories,
  signals,
  regimes = {},
  mode,
  capital = 1_000_000,
  start = calendar[0],
  end = calendar.at(-1),
  maxDays = holdingLimit[mode],
  ...options
}) {
  if (!Object.hasOwn(holdingLimit, mode)) throw new RangeError('未知滾動驗證週期')
  if (!Number.isSafeInteger(maxDays) || maxDays < 1) throw new RangeError('持有期須為正整數')
  const years = completeYears(calendar, start, end)
  // 同淨值保留先前候選，確保基準優先，再按實際日數距離、較短期間決定。
  const candidates = [...new Set([maxDays, Math.round(maxDays * 0.8), Math.round(maxDays * 1.2)])].sort(
    (a, b) => Math.abs(a - maxDays) - Math.abs(b - maxDays) || a - b
  )
  const results = []
  for (let year = 2019; year <= 2022; year++) {
    const test = years.get(year)
    const training = [years.get(year - 3), years.get(year - 2), years.get(year - 1)]
    if (!test || training.some((days) => !days)) continue
    const train = training.flat()
    function run(days, limit) {
      return simulate({ ...options, signals, histories, mode, capital, calendar: days, maxDays: limit })
    }
    let best = -Infinity
    let selectedDays
    for (const n of candidates) {
      const value = run(train, n).equity.at(-1).value
      if (value > best) {
        best = value
        selectedDays = n
      }
    }
    const selected = run(test, selectedDays)
    const baseline = selectedDays === maxDays ? selected : run(test, maxDays)
    const { totalReturn, maxDrawdown, tradeCount } = metrics(selected, capital, regimes)
    results.push({
      trainStart: train[0],
      trainEnd: train.at(-1),
      testStart: test[0],
      testEnd: test.at(-1),
      selectedDays,
      trainReturn: (best / capital - 1) * 100,
      testReturn: totalReturn,
      baseReturn: (baseline.equity.at(-1).value / capital - 1) * 100,
      testDrawdown: maxDrawdown,
      tradeCount
    })
  }
  return results
}
