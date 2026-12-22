import { maSeries } from '../analysis/index.js'
import { escape, number } from './format.js'

// 只畫最後一段可比收盤價。均線先用該段完整歷史計算，再裁切為顯示期間。
export function chart(analysis, compact = false) {
  const { closes, comparableCount, rows, priceBasis, change } = analysis
  if (!(comparableCount >= 2)) {
    return compact ? '' : '<p class="empty-note">尚無兩筆連續可比的收盤價可繪圖。</p>'
  }
  const history = closes.slice(-comparableCount)
  const prices = history.slice(compact ? -30 : -90)
  const length = prices.length
  const color = change > 0 ? 'var(--up)' : change < 0 ? 'var(--down)' : 'var(--flat)'
  const series = [{ label: priceBasis, color, values: prices }]
  if (!compact) {
    for (const n of [20, 60]) {
      if (history.length < n) continue
      series.push({
        label: 'MA' + n,
        color: n === 20 ? 'var(--accent)' : '#e8a100',
        values: maSeries(history, n).slice(-length)
      })
    }
  }
  const values = series.flatMap((line) => line.values).filter(Number.isFinite)
  const min = Math.min(...values),
    max = Math.max(...values)
  const [left, right, top, bottom] = compact ? [4, 296, 4, 48] : [8, 620, 14, 226]
  const x = (i) => (left + (i * (right - left)) / (length - 1)).toFixed(1)
  const y = (v) =>
    (max === min ? (top + bottom) / 2 : top + ((max - v) * (bottom - top)) / (max - min)).toFixed(1)
  const lines = series
    .map((line) => {
      const points = line.values.map((v, i) => (Number.isFinite(v) ? `${x(i)},${y(v)}` : '')).filter(Boolean)
      if (points.length === 1) {
        return `<circle cx="${x(length - 1)}" cy="${y(line.values.at(-1))}" r="3" fill="${line.color}"/>`
      }
      const path = points.join(' ')
      const area = compact ? `<polygon class="area" fill="${color}" points="4,52 ${path} 296,52"/>` : ''
      return `${area}<polyline points="${path}" stroke="${line.color}" stroke-width="2.5" fill="none"/>`
    })
    .join('')
  if (compact) {
    return `<svg class="spark" viewBox="0 0 300 52" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>`
  }
  const ticks = max === min ? [min] : [min, (min + max) / 2, max]
  const axes = ticks
    .map(
      (v) => `
    <line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/>
    <text x="630" y="${y(v)}" dominant-baseline="middle">${number(v)}</text>`
    )
    .join('')
  const legend = series
    .map((line) => `<span><i style="background:${line.color}"></i>${escape(line.label)}</span>`)
    .join('')
  return `<svg class="chart" viewBox="0 0 720 260" role="img"
      aria-label="近 ${length} 個交易日${escape(priceBasis)}走勢圖">
    <g class="chart-labels" fill="var(--muted)" font-size="15">${axes}
      <text x="${left}" y="252">${escape(rows.at(-length).date)}</text>
      <text x="${right}" y="252" text-anchor="end">${escape(rows.at(-1).date)}</text>
    </g>${lines}</svg><div class="legend">${legend}</div>`
}
