import { maSeries } from '../analysis/index.js'
import { escape, number } from './format.js'

const intervals = { day: '每日收盤', week: '每週收盤', month: '每月收盤' }

// 週期以週一或每月一日開始，只取各期最後一個可用交易日，包含未結束的本期。
export function periodEnds(rows, interval) {
  const ends = new Map()
  rows.forEach(({ date }, i) => {
    const key =
      interval === 'week'
        ? Math.floor((Date.parse(date) - Date.UTC(1970, 0, 5)) / (7 * 86400000))
        : date.slice(0, 7)
    ends.set(key, i)
  })
  return [...ends.values()]
}

// 只畫最後一段可比收盤價。均線先用完整日線計算，再裁切與取樣。
export function chart(analysis, compact = false, interval = 'day') {
  const { closes, comparableCount, rows, priceBasis, change } = analysis
  if (!(comparableCount >= 2)) {
    return compact ? '' : '<p class="empty-note">尚無兩筆連續可比的收盤價可繪圖。</p>'
  }
  const history = closes.slice(-comparableCount)
  const prices = history.slice(-analysis.strategy.chartDays)
  const days = prices.length
  const selectable = !compact && analysis.mode === 'longTerm' && days >= 32
  if (!selectable || !Object.hasOwn(intervals, interval)) interval = 'day'
  const indices = interval === 'day' ? null : periodEnds(rows.slice(-days), interval)
  const length = indices?.length ?? days
  const sample = (values) => (indices ? indices.map((i) => values[i]) : values)
  // 卡片小圖表示當日漲跌，完整圖則按線的意義固定顏色，切換週期時也不變色。
  const sparkColor = change > 0 ? 'var(--up)' : change < 0 ? 'var(--down)' : 'var(--flat)'
  const series = [
    { label: priceBasis, color: compact ? sparkColor : 'var(--chart-price)', values: sample(prices) }
  ]
  if (!compact) {
    for (const n of analysis.strategy.ma) {
      if (history.length < n) continue
      series.push({
        label: 'MA' + n,
        color: `var(--chart-ma${n})`,
        dashed: n === 20 || n === 240,
        values: sample(maSeries(history, n).slice(-days))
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
      const area = compact ? `<polygon class="area" fill="${sparkColor}" points="4,52 ${path} 296,52"/>` : ''
      const dash = line.dashed ? ' stroke-dasharray="10 4"' : ''
      return `${area}<polyline points="${path}" stroke="${line.color}"${dash} stroke-width="2.5" fill="none"/>`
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
    .map(({ color, dashed, label }) => {
      const key = `<i${dashed ? ' class="dashed"' : ''} style="background:${color}"></i>`
      return `<span>${key}${escape(label)}</span>`
    })
    .join('')
  const control = selectable
    ? `<div class="chart-control">
    <label>走勢圖 <select id="chart-interval" aria-label="走勢圖顯示頻率">${Object.entries(intervals)
      .map(
        ([value, name]) => `<option value="${value}"${interval === value ? ' selected' : ''}>${name}</option>`
      )
      .join('')}</select></label>
    ${indices ? '<span>每期取最後一筆，均線仍按交易日計算。</span>' : ''}</div>`
    : ''
  return `${control}<svg class="chart" viewBox="0 0 720 260" role="img"
      aria-label="近 ${days} 個交易日${escape(priceBasis)}走勢圖，${intervals[interval]}">
    <g class="chart-labels" fill="var(--muted)" font-size="15">${axes}
      <text x="${left}" y="252">${escape(rows.at(-days + (indices?.[0] ?? 0)).date)}</text>
      <text x="${right}" y="252" text-anchor="end">${escape(rows.at(-1).date)}</text>
    </g>${lines}</svg><div class="legend"><b>近 ${days} 個交易日</b>${legend}</div>`
}
