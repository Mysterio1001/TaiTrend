import { intervalMethod, meanInterval, winInterval } from './intervals.js'

export { study } from './study.js'

const environments = ['bull', 'bear', 'flat', 'unknown']
const annualDays = 252
const method =
  '淨值含交易成本和未平倉部位。第一日以初始資金為基準，年複合報酬以實際起訖日曆天數（含首尾）及每年 365.2425 天計，波動率與夏普以 252 個交易日年化。' +
  '夏普比率採日報酬樣本標準差及零無風險利率。成本占比以初始資金為分母。' +
  '最大回撤為負值，恢復日數自谷底至前高，未恢復留空。' +
  '歷年及市場環境分別連乘所屬日的報酬，分組回撤也只計組內日期。貢獻度以分組淨值增減除以初始資金。' +
  '年度交易依平倉日，市場交易依進場日分類。損益、期望報酬與連虧只看已平倉交易，依平倉順序計算。' +
  '期望報酬採每筆報酬率算術平均，零損益計入筆數但不算勝場。獲利因子用總獲利金額除以總虧損金額絕對值，無虧損時不計。' +
  '勝率 95% 區間使用 Wilson 法，假設各筆交易獨立、勝率固定，重疊部位可能使區間偏窄。' +
  intervalMethod +
  '期望報酬依平倉日聚合，窗長 5 日。'

function drawdown(values, capital) {
  let peak = capital
  let peakDay = -1
  let start = -1
  let trough = -1
  let maxDrawdown = 0
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value >= peak) {
      peak = value
      peakDay = i
    }
    const loss = (value / peak - 1) * 100
    if (loss < maxDrawdown) {
      maxDrawdown = loss
      start = peakDay
      trough = i
    }
  }
  if (trough === -1) return { maxDrawdown, drawdownDays: 0, recoveryDays: 0, recovered: true }
  const target = start === -1 ? capital : values[start]
  let end = trough + 1
  while (end < values.length && values[end] < target) end++
  const recovered = end < values.length
  return {
    maxDrawdown,
    drawdownDays: (recovered ? end : values.length - 1) - start,
    recoveryDays: recovered ? end - trough : null,
    recovered
  }
}

function tradeStats(trades) {
  let wins = 0
  let losses = 0
  let streak = 0
  let longestLosingStreak = 0
  let gains = 0
  let loss = 0
  let returns = 0
  let positive = 0
  let negative = 0
  for (const { profit, returnPct } of trades) {
    returns += returnPct
    if (profit > 0) {
      wins++
      gains += profit
      positive += returnPct
    }
    if (profit < 0) {
      losses++
      loss -= profit
      negative += returnPct
    }
    streak = profit < 0 ? streak + 1 : 0
    longestLosingStreak = Math.max(longestLosingStreak, streak)
  }
  const averageWin = wins ? positive / wins : null
  const averageLoss = losses ? negative / losses : null
  return {
    tradeCount: trades.length,
    winRate: trades.length ? (100 * wins) / trades.length : null,
    winRateCI: winInterval(wins, trades.length),
    expectancy: trades.length ? returns / trades.length : null,
    profitFactor: loss ? gains / loss : null,
    averageWin,
    averageLoss,
    payoffRatio: averageLoss < 0 && wins ? averageWin / -averageLoss : null,
    longestLosingStreak
  }
}

// 分組日報酬以連乘呈現。contributionPct 是這些日期實際淨值增減占初始資金的比例，可跨組相加。
function group(days, trades, capital) {
  let wealth = 1
  const values = days.map((day) => (wealth *= 1 + day.rate))
  return {
    days: days.length,
    totalReturn: days.length ? (wealth - 1) * 100 : null,
    contributionPct: (100 * days.reduce((sum, day) => sum + day.change, 0)) / capital,
    maxDrawdown: days.length ? drawdown(values, 1).maxDrawdown : null,
    ...tradeStats(trades)
  }
}

export function metrics(result, capital, regimes = {}) {
  if (!(Number.isFinite(capital) && capital > 0)) throw new RangeError('初始資金必須是正數')
  const { equity, totalCosts = 0 } = result
  const trades = [...result.trades].sort((a, b) => a.exitDate.localeCompare(b.exitDate))
  const regime = (date) => (environments.includes(regimes[date]) ? regimes[date] : 'unknown')
  const days = equity.map(({ date, value, exposure }, i) => {
    const previous = i ? equity[i - 1].value : capital
    if (!Number.isFinite(value) || value < 0 || (i && date <= equity[i - 1].date)) {
      throw new Error('淨值須為非負數，日期須嚴格遞增')
    }
    if (!previous && value) throw new Error('淨值歸零後無法計算後續報酬')
    return { date, exposure, change: value - previous, rate: previous ? (value - previous) / previous : 0 }
  })
  const n = days.length
  const mean = n ? days.reduce((sum, d) => sum + d.rate, 0) / n : 0
  const variance = n > 1 ? days.reduce((s, d) => s + (d.rate - mean) ** 2, 0) / (n - 1) : null
  const trade = tradeStats(trades)
  const dayIndex = new Map(days.map((d, i) => [d.date, i]))
  const sums = new Float64Array(n)
  const counts = new Uint32Array(n)
  for (const t of trades) {
    const index = dayIndex.get(t.exitDate)
    if (index === undefined || !Number.isFinite(t.returnPct) || !Number.isFinite(t.profit)) {
      throw new Error('交易須有有效損益、報酬及對應的平倉日淨值')
    }
    sums[index] += t.returnPct
    counts[index]++
  }
  const years = [...new Set(days.map((d) => d.date.slice(0, 4)))].map((year) => ({
    year,
    ...group(
      days.filter((d) => d.date.startsWith(year)),
      trades.filter((t) => t.exitDate.startsWith(year)),
      capital
    )
  }))
  const byRegime = {}
  for (const key of environments) {
    byRegime[key] = group(
      days.filter((d) => regime(d.date) === key),
      trades.filter((t) => regime(t.entryDate) === key),
      capital
    )
  }
  const finalValue = equity.at(-1)?.value ?? capital
  const calendarDays = n ? (Date.parse(days.at(-1).date) - Date.parse(days[0].date)) / 86400000 + 1 : 0
  const cagr = calendarDays ? ((finalValue / capital) ** (365.2425 / calendarDays) - 1) * 100 : null
  return {
    days: n,
    finalValue,
    totalReturn: n ? (finalValue / capital - 1) * 100 : null,
    cagr: Number.isFinite(cagr) ? cagr : null,
    volatility: n > 1 ? Math.sqrt(annualDays * variance) * 100 : null,
    sharpe: variance > 0 ? mean * Math.sqrt(annualDays / variance) : null,
    exposure: n ? (100 * days.reduce((sum, d) => sum + d.exposure, 0)) / n : null,
    ...drawdown(
      equity.map((d) => d.value),
      capital
    ),
    ...trade,
    expectancyCI: meanInterval(sums, counts, trade.expectancy, trade.tradeCount, 5),
    totalCosts,
    costPct: (100 * totalCosts) / capital,
    openCount: result.openPositions?.length ?? 0,
    skippedCount: result.skipped?.length ?? 0,
    years,
    byRegime,
    method
  }
}
