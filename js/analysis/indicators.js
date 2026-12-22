function mean(values) {
  // 避免 0.1 等小數加總的尾差，使完全平盤被判為站上／跌破均線。
  return Number((values.reduce((sum, v) => sum + v, 0) / values.length).toPrecision(12))
}

function movingAverage(values, n) {
  if (values.length < n) return null
  const window = values.slice(-n)
  return window.every(Number.isFinite) ? mean(window) : null
}

export function maSeries(closes, n) {
  return closes.map((_, i) => (i + 1 < n ? null : movingAverage(closes.slice(i - n + 1, i + 1), n)))
}

// Cutler RSI 使用最近 n 次收盤變化，不做 Wilder 指數平滑。
function rsi(values, n) {
  if (values.length <= n) return null
  let gains = 0,
    losses = 0
  for (let i = values.length - n; i < values.length; i++) {
    const diff = values[i] - values[i - 1]
    if (diff > 0) gains += diff
    else losses -= diff
  }
  return gains + losses === 0 ? 50 : (gains / (gains + losses)) * 100
}

// 首個 EMA 是前 n 筆算術平均，輸出從第 n 筆開始，不以 0 補值。
function ema(values, n) {
  const series = [mean(values.slice(0, n))]
  const weight = 2 / (n + 1)
  for (let i = n; i < values.length; i++) {
    const last = series.at(-1)
    series.push(last + weight * (values[i] - last))
  }
  return series
}

function macd(values) {
  if (values.length < 34) return null
  const fast = ema(values, 12).slice(26 - 12)
  const difs = ema(values, 26).map((slow, i) => fast[i] - slow)
  const dif = difs.at(-1)
  const signal = ema(difs, 9).at(-1)
  return { dif, signal, histogram: dif - signal }
}

function volumeRatio(rows) {
  const volume = rows.at(-1).volume
  const previous = rows.slice(-21, -1).map((r) => r.volume)
  if (previous.length < 20 || ![volume, ...previous].every((v) => Number.isFinite(v) && v >= 0)) {
    return null
  }
  const average = mean(previous)
  return average > 0 ? volume / average : null
}

export function indicators(rows, { comparableCount, closes, price }, strategy) {
  const recent = closes.slice(closes.length - comparableCount)
  const { rangeDays, returnDays, referenceDays } = strategy
  const range = comparableCount >= rangeDays ? recent.slice(-rangeDays) : null
  const ma5 = movingAverage(recent, 5)
  const ma10 = movingAverage(recent, 10)
  const ma20 = movingAverage(recent, 20)
  const ma60 = movingAverage(recent, 60)
  const ma120 = movingAverage(recent, 120)
  const ma240 = movingAverage(recent, 240)
  const hi20 = ma20 === null ? null : Math.max(...recent.slice(-20))
  const lo20 = ma20 === null ? null : Math.min(...recent.slice(-20))
  const hi60 = ma60 === null ? null : Math.max(...recent.slice(-60))
  const lo60 = ma60 === null ? null : Math.min(...recent.slice(-60))
  const pos20 = hi20 === null ? null : hi20 === lo20 ? 50 : ((price - lo20) / (hi20 - lo20)) * 100
  const reference = { 10: ma10, 20: ma20, 60: ma60 }[referenceDays]
  const bias = (value) => (value === null ? null : Number((((price - value) / value) * 100).toFixed(8)))
  // 區間含當日，突破與報酬率須額外取前 n 個收盤，不可包含當日。
  const priorHigh = (n) => (comparableCount <= n ? null : Math.max(...recent.slice(-n - 1, -1)))
  const changePct = (n) => (comparableCount <= n ? null : (price / recent.at(-n - 1) - 1) * 100)
  const volRatio = comparableCount < 21 ? null : volumeRatio(rows)
  return {
    ma5,
    ma10,
    ma20,
    ma60,
    ma120,
    ma240,
    hi20,
    lo20,
    hi60,
    lo60,
    pos20,
    bias20: bias(ma20),
    priorHigh20: priorHigh(20),
    ret5: changePct(5),
    ret20: changePct(20),
    reference,
    referenceBias: bias(reference),
    priorHigh: priorHigh(referenceDays),
    rangeDays,
    rangeLow: range ? Math.min(...range) : null,
    rangeHigh: range ? Math.max(...range) : null,
    returnDays,
    periodReturn: changePct(returnDays),
    rsi: rsi(recent, strategy.rsiPeriod),
    macd: macd(recent),
    volRatio
  }
}
