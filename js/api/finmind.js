import { request } from './request.js'
import { applyAdjustments, normalizeRows, number } from './rows.js'
import { supplementReferences } from './references.js'

async function query(dataset, code, start, end, signal) {
  const params = new URLSearchParams({ dataset, data_id: code, start_date: start, end_date: end })
  const payload = await request('FinMind', 'https://api.finmindtrade.com/api/v4/data?' + params, signal)
  if (!Array.isArray(payload?.data)) throw new Error('FinMind 回傳格式異常，缺少資料欄位')
  return payload.data.filter((item) => item && (item.stock_id == null || String(item.stock_id) === code))
}

export async function prices(code, until, signal) {
  const start = new Date(until + 'T00:00:00Z')
  // 一次取足三個週期共用的日線，預留週末與休市日。
  start.setUTCDate(start.getUTCDate() - 1200)
  const data = await query('TaiwanStockPrice', code, start.toISOString().slice(0, 10), until, signal)
  const rows = data
    .map((item) => ({
      date: item.date,
      open: number(item.open),
      high: number(item.max),
      low: number(item.min),
      close: number(item.close),
      volume: number(item.Trading_Volume),
      spread: number(item.spread)
    }))
    .filter((row) => row.open !== null)
  // 區分尚未發布與已經收到但無法採用的日線。先讓交易所補查當日，再決定是否待確認。
  const valid = normalizeRows(rows, { until })
  let pendingReason = ''
  const today = data.filter((item) => item.date === until)
  const latest = valid.at(-1)
  if (today.length > 1) pendingReason = '當日行情有重複紀錄'
  else if (today.length && latest?.date !== until) pendingReason = '當日價格或成交量欄位不完整'
  else if (latest?.date === until && !latest.volume) pendingReason = '當日成交量為零，尚無法確認收盤行情'
  if (pendingReason && latest?.date === until) valid.pop()
  return { rows: valid, pendingReason }
}

export async function adjustPrices(code, rows, signal, previousRows = [], market) {
  // 除權息當天收盤恰好等於前收時，FinMind 的 spread=0 和真正平盤無法區分。
  // 直接用一份結果表確認所有候選日，避免每個平盤各查詢一次。
  const candidates = rows.filter((row, i) => i && (row.nonComparable || row.spread === 0))
  if (code === 'TAIEX' || !candidates.length) return { warning: '', references: '' }
  const start = candidates[0].date
  const end = candidates.at(-1).date
  const adjustments = []
  let warning = ''
  try {
    const dividends = await query('TaiwanStockDividendResult', code, start, end, signal)
    adjustments.push(...dividends)
    const dates = new Set(dividends.map((event) => event.date))
    for (const row of candidates) {
      if (dates.has(row.date)) row.nonComparable = true
    }
    if (candidates.some((row) => row.nonComparable && !dates.has(row.date))) {
      const splits = await query('TaiwanStockSplitPrice', code, start, end, signal)
      adjustments.push(...splits)
    }
  } catch (error) {
    // 事件來源異常時保留真實報價，未核實的事件由分析端切斷序列。
    signal?.throwIfAborted()
    warning = '查詢除權息或分割資料時，' + error.message
  }
  if (!warning && !candidates.some((row) => row.nonComparable)) return { warning, references: '' }
  const { references, error } = await supplementReferences({
    code,
    market,
    rows,
    previousRows,
    adjustments,
    failed: Boolean(warning),
    signal
  })
  if (error) warning = [warning, '證交所除權息補查失敗。' + error].filter(Boolean).join('。')
  if (warning && references) warning += '。已從其他來源補上可核對的參考價，詳見個股分析'
  if (candidates.some((row) => row.nonComparable)) {
    applyAdjustments(rows, adjustments)
    for (const row of candidates) {
      if (row.nonComparable && !row.adjustedClose && warning) row.adjustmentPending = true
    }
  }
  return { warning, references }
}
