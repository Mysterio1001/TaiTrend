const lotSize = 1000
const minMedian = 100 * lotSize
const windowSize = 20
const tolerance = 1e-7 // 配股比例換算後的浮點尾差

// 事後核對成交紀錄。全日量在開盤時尚不可知，不能用來撤回或調整成交。
export function auditFills(result, histories) {
  const volumes = new Map(
    Object.entries(histories).map(([code, rows]) => [
      code,
      new Map(rows.map(({ date, volume }) => [date, volume]))
    ])
  )
  const flags = []
  function check(code, date, side, shares) {
    const volume = volumes.get(code)?.get(date) ?? null
    const fill = { code, date, side, shares, volume }
    if (Number.isFinite(volume) && shares - volume > tolerance) {
      flags.push({ ...fill, reason: 'over-volume' })
    }
    if (Math.abs(shares - Math.round(shares / lotSize) * lotSize) > tolerance) {
      flags.push({ ...fill, reason: 'odd-lot' })
    }
  }
  for (const trade of [...result.trades, ...result.openPositions]) {
    check(trade.code, trade.entryDate, 'buy', trade.entryShares)
    if (trade.exitDate) check(trade.code, trade.exitDate, 'sell', trade.shares)
  }
  return flags.sort((a, b) => a.date.localeCompare(b.date))
}

// 訊號收盤日及之前 19 筆有效日線，可包含回測起日前的暖機資料。
export function liquidSignals(histories, signals) {
  const filtered = {}
  for (const [code, daily] of Object.entries(signals)) {
    const window = []
    const eligible = new Set()
    for (const { date, volume, suspended } of histories[code] ?? []) {
      if (suspended || !Number.isFinite(volume) || volume <= 0) continue
      window.push(volume)
      if (window.length > windowSize) window.shift()
      if (window.length < windowSize || daily[date]?.signalKey !== 'entry') continue
      const sorted = [...window].sort((a, b) => a - b)
      const middle = windowSize / 2
      if ((sorted[middle - 1] + sorted[middle]) / 2 >= minMedian) eligible.add(date)
    }
    filtered[code] = Object.fromEntries(
      Object.entries(daily).filter(([date, signal]) => signal.signalKey !== 'entry' || eligible.has(date))
    )
  }
  return filtered
}
