export const HISTORY_LENGTH = 720

export function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value.trim()))
    return null
  const result = Number(value.replaceAll(',', ''))
  return Number.isFinite(result) ? result : null
}

// FinMind 在無公告價格日仍可能附上非零成交量。缺價不可補成平盤或零元。
function validQuote(row) {
  if (!isDate(row?.date) || !Number.isFinite(row.close) || row.close <= 0) return false
  if (!Number.isSafeInteger(row.volume) || row.volume < 0) return false
  const { open, high, low, close } = row
  // 證交所 FMTQIK 僅提供收盤指數。
  if (open === null && high === null && low === null) return true
  return (
    [open, high, low].every((v) => Number.isFinite(v) && v > 0) &&
    low <= Math.min(open, close) &&
    high >= Math.max(open, close)
  )
}

export function normalizeRows(input, { until } = {}) {
  const byDate = new Map()
  if (!Array.isArray(input)) return []
  for (const row of input) {
    if (!validQuote(row) || (until && row.date > until)) continue
    const { date, open, high, low, close, volume, spread, adjustedClose } = row
    byDate.set(date, {
      date,
      open,
      high,
      low,
      close,
      volume,
      spread: Number.isFinite(spread) ? spread : null,
      adjustedClose: Number.isFinite(adjustedClose) && adjustedClose > 0 ? adjustedClose : null,
      nonComparable: row.nonComparable === true,
      ...(row.adjustmentPending === true && row.nonComparable && !adjustedClose ? { adjustmentPending: true } : {})
    })
  }
  const rows = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    const difference = row.close - rows[i - 1].close
    // FinMind 把交易所 X（不比價）填成 0。分割日則可能有依新基準計算的非零價差。
    if (row.spread !== null && Math.abs(difference - row.spread) > 0.0001) {
      row.nonComparable = true
      if (!row.adjustedClose && row.spread === 0) row.spread = null
    }
  }
  return rows.slice(-HISTORY_LENGTH)
}

// 僅接受與前一有效收盤價吻合的官方除權息／分割事件，倒序累乘換算至最新價格基準。
// 未確認的斷點保留 null，分析端不會跨越該日計算報酬率。
export function applyAdjustments(rows, events) {
  const byDate = new Map(events.map((event) => [event.date, event]))
  let factor = 1
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]
    // 缺少漲跌欄位時留給分析器檢查異常跳價，不用其他日期的還原係數掩蓋缺失。
    row.adjustedClose = factor !== 1 && (i === 0 || row.spread !== null) ? row.close * factor : null
    if (!row.nonComparable || i === 0) continue
    const event = byDate.get(row.date)
    const before = number(event?.before_price)
    const after = number(event?.after_price)
    if (!(before > 0 && after > 0) || Math.abs(rows[i - 1].close - before) > 0.0001) {
      row.adjustedClose = null
      row.spread = null
      factor = 1
      continue
    }
    row.adjustedClose = row.close * factor
    row.spread = Number((row.close - after).toFixed(8))
    factor *= after / before
  }
}
