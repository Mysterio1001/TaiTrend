import { unavailableReason } from '../engine/index.js'
import { intervalMethod, meanInterval } from './intervals.js'

const periods = {
  shortTerm: [1, 3, 5, 10, 20, 60],
  swing: [5, 10, 20, 40, 60],
  longTerm: [5, 20, 60, 120, 240]
}
const buckets = ['0-20', '21-40', '41-60', '61-80', '81-100']
const keys = ['entry', 'exit', 'weak', 'neutral']
const method =
  '研究以每檔每日的有效訊號為一筆，連續出現逐日計入。正報酬率一律指標的上漲比率，出場訊號也不反轉方向。' +
  '訊號日和觀察期間均須在測試區間內。按次一交易日可買進的開盤價，計至第 N 個交易日收盤，' +
  '開盤當日為第 1 日。持有中按舊股數計入現金股利和減資退現，再調整分割股數，現金不再投入。' +
  '缺日線、停牌或公司行動無法核對時剔除跨越該日的觀察。此為未扣交易成本的標的報酬，不假設期末能賣出。' +
  intervalMethod +
  '以訊號日聚合，窗長為 N 個交易日。樣本重疊且同市場股票相關，區間未校正多重比較。'

function samples(days) {
  return { values: [], sums: new Float64Array(days), counts: new Uint32Array(days), wins: 0 }
}

function add(group, day, value) {
  group.values.push(value)
  group.sums[day] += value
  group.counts[day]++
  if (value > 0) group.wins++
}

function summarize({ values, sums, counts, wins }, horizon) {
  const count = values.length
  if (!count) return { horizon, count, mean: null, median: null, winRate: null, ci: null }
  const mean = values.reduce((sum, v) => sum + v, 0) / count
  values.sort((a, b) => a - b)
  const mid = Math.floor(count / 2)
  const median = count % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
  return {
    horizon,
    count,
    mean,
    median,
    winRate: (100 * wins) / count,
    ci: meanInterval(sums, counts, mean, count, horizon)
  }
}

function groupBy(labels, horizons, length) {
  const groups = new Map()
  function get(label) {
    if (!groups.has(label))
      groups.set(
        label,
        horizons.map(() => samples(length))
      )
    return groups.get(label)
  }
  for (const label of labels) get(label)
  function results(describe) {
    return [...groups].flatMap(([label, series]) =>
      series.map((sample, i) => ({ ...describe(label), ...summarize(sample, horizons[i]) }))
    )
  }
  return { get, results }
}

function reason(signal) {
  if (signal.signal) return signal.signal
  const codes = signal.reasonCodes ?? []
  if (codes.includes('BREAKOUT')) return '帶量突破'
  if (codes.includes('LOW_RSI')) return '跌深反彈'
  if (codes.some((code) => code.startsWith('NEAR_MA'))) return '均線附近'
  if (codes.includes('HIGH_RSI') || codes.includes('HIGH_BIAS')) return '過熱'
  return signal.signalKey
}

function validClose(row) {
  return Number.isFinite(row?.close) && row.close > 0 && row.volume !== 0 && !row.suspended
}

// 每個起點只往前走一次，所有期間共用同一套持有數量與權息現金。
function observe(rows, start, horizons, groups) {
  const cost = rows[start + 1].open
  let units = 1
  let cash = 0
  let next = 0
  for (let n = 1; n <= horizons.at(-1) && start + n < rows.length; n++) {
    const row = rows[start + n]
    if (!validClose(row) || (row.nonComparable && !(row.adjustedClose > 0))) break
    if (n > 1) {
      const { dividend = 0, capitalReturn = 0, split = 1 } = row
      if (
        ![dividend, capitalReturn, split].every(Number.isFinite) ||
        dividend < 0 ||
        capitalReturn < 0 ||
        split <= 0
      )
        break
      cash += units * (dividend + capitalReturn)
      units *= split
    }
    if (n !== horizons[next]) continue
    const value = ((units * row.close + cash) / cost - 1) * 100
    for (const group of groups) add(group[next], start, value)
    next++
  }
}

export function study({ histories, signals, calendar, start, end, mode }) {
  if (!Object.hasOwn(periods, mode)) throw new RangeError('未知的訊號觀察週期')
  if (calendar.some((d, i) => i && d <= calendar[i - 1])) {
    throw new RangeError('訊號觀察交易日須嚴格遞增')
  }
  const horizons = periods[mode].slice()
  const dates = calendar.filter((date) => date >= start && date <= end)
  const bySignal = groupBy(keys, horizons, dates.length)
  const byScore = groupBy(buckets, horizons, dates.length)
  const byReason = groupBy([], horizons, dates.length)
  const reasons = new Map()
  for (const [code, daily] of Object.entries(signals)) {
    if (!histories[code] || code === 'TAIEX') continue
    const index = new Map(histories[code].map((row) => [row.date, row]))
    const rows = dates.map((date) => index.get(date))
    for (let i = 0; i + horizons[0] < dates.length; i++) {
      const signal = daily[dates[i]]
      if (!keys.includes(signal?.signalKey) || signal.ready === false || !validClose(rows[i])) continue
      const score = signal.score
      if (!Number.isInteger(score) || score < 0 || score > 100) continue
      if (unavailableReason(code, rows[i + 1], rows[i].close, 'buy')) continue
      const label = reason(signal)
      reasons.set(label, signal.signalKey)
      const bucket = buckets[Math.max(0, Math.ceil(score / 20) - 1)]
      observe(rows, i, horizons, [bySignal.get(signal.signalKey), byScore.get(bucket), byReason.get(label)])
    }
  }
  return {
    horizons,
    bySignal: bySignal.results((signalKey) => ({ signalKey })),
    byScore: byScore.results((bucket) => ({ bucket })),
    byReason: byReason.results((reason) => ({ reason, signalKey: reasons.get(reason) })),
    method
  }
}
