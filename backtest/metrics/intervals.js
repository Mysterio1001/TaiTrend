const Z = 1.959963984540054

// Wilson score interval，輸出百分點。適用於獨立、同勝率的二項試驗。
export function winInterval(wins, count) {
  if (!count) return null
  const p = wins / count
  const scale = 1 + Z ** 2 / count
  const center = p + Z ** 2 / (2 * count)
  const half = Z * Math.sqrt((p * (1 - p) + Z ** 2 / (4 * count)) / count)
  return [wins ? (100 * (center - half)) / scale : 0, wins === count ? 100 : (100 * (center + half)) / scale]
}

// 每日誤差為該日所有觀察值相對全體平均的偏差總和。同日多檔不當成獨立樣本，
// 無訊號日仍佔一格。Bartlett 權重的共變異數和等於補零後滑動和的平方和除以窗長。
export function meanInterval(sums, counts, mean, count, window) {
  let days = 0
  let first = -1
  let last = -1
  for (let i = 0; i < counts.length; i++) {
    if (!counts[i]) continue
    if (!days) first = i
    days++
    last = i
  }
  if (days < 20 || last - first + 1 < 3 * window) return null
  const residual = (i) => sums[i] - counts[i] * mean
  let rolling = 0
  let squares = 0
  for (let i = first; i < last + window; i++) {
    if (i <= last) rolling += residual(i)
    if (i >= first + window) rolling -= residual(i - window)
    squares += rolling * rolling
  }
  const half = (Z * Math.sqrt(squares / window)) / count
  return [mean - half, mean + half]
}

export const intervalMethod =
  '平均報酬的 95% 區間以交易日聚合，使用 Newey–West 標準誤、Bartlett 權重和常態近似。' +
  '有效日期不足 20 日或首末觀察跨度不足 3 倍窗長時不估計。假設報酬大致平穩、遠期相關性弱。'
