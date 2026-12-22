import { analyze, classifyProduct } from '../../js/analysis/index.js'
import { strategies } from '../../js/analysis/strategies.js'
import { applyAdjustments, HISTORY_LENGTH, isDate } from '../../js/api/rows.js'

// 收盤後確定的市場狀態從下一個交易日開始使用。年線斜率比較前一個交易日。
export function marketRegimes(index, window = 240) {
  const result = {}
  let total = 0
  let previous
  let next = 'unknown'
  for (let i = 0; i < index.length; i++) {
    const { date, close } = index[i]
    result[date] = next
    total += close
    if (i >= window) total -= index[i - window].close
    if (i + 1 < window) continue
    const ma = Number((total / window).toPrecision(12))
    if (previous !== undefined)
      next = close > ma && ma > previous ? 'bull' : close < ma && ma < previous ? 'bear' : 'flat'
    previous = ma
  }
  return result
}

// 只在該交易日到來時更新已知事件。不能直接截取全期間事後還原的價格序列。
export function replay(rows, info, start, end) {
  const modes = Object.keys(strategies)
  const output = Object.fromEntries(modes.map((mode) => [mode, {}]))
  const past = []
  const events = []
  let previousDate = ''
  for (const original of rows) {
    const { date, close, nonComparable, spread, referencePrice } = original
    if (date > end) break
    if (!isDate(date) || date <= previousDate || !(close > 0))
      throw new Error(info.code + ' 日線錯誤 ' + date)
    previousDate = date
    // 無價日後價差被填 0 且收盤與前收不同。與前端 normalizeRows 一樣切斷比價，
    // 但保留實際交易價格供持倉估值，不能將此斷點當成股數或現金變動。
    const row = {
      ...original,
      adjustedClose: null,
      nonComparable: nonComparable || original.resumed === true
    }
    if (nonComparable && past.length) {
      const reference = referencePrice ?? (Number.isFinite(spread) ? close - spread : null)
      if (!(reference > 0)) throw new Error(info.code + ' 缺少可核實事件參考價 ' + date)
      events.push({ date, before_price: past.at(-1).close, after_price: reference })
    }
    past.push(row)
    if (past.length > HISTORY_LENGTH) past.shift()
    if (date < start) continue
    while (events.length && events[0].date <= past[0].date) events.shift()
    applyAdjustments(past, events)
    for (const mode of modes) {
      if (past.length < strategies[mode].minDays) continue
      const a = analyze(info.code, past, info, mode)
      if (!a.ready) continue
      const { signalKey, score, signal, reasonCodes } = a
      output[mode][date] = { signalKey, score, signal, reasonCodes }
    }
  }
  return output
}

export function prepare({ histories, info, codes, start, end, log = () => {} }) {
  if (!isDate(start) || !isDate(end) || start >= end) throw new Error('請指定有效的起訖日期')
  const index = histories.TAIEX
  if (!index?.length) throw new Error('回測需要 TAIEX 交易日及市場資料')
  if (index.some(({ date, close }, i) => !isDate(date) || !(close > 0) || (i && date <= index[i - 1].date)))
    throw new Error('TAIEX 行情無效或交易日不連續排序')
  const sessions = new Set(index.map((r) => r.date))
  const calendar = [...sessions].filter((date) => date >= start && date <= end)
  if (calendar.length < 2) throw new Error('回測期間至少要有兩個交易日')
  const eligible = {}
  const coverage = []
  const signals = Object.fromEntries(Object.keys(strategies).map((mode) => [mode, {}]))
  for (const code of new Set([...codes, '0050'])) {
    if (code === 'TAIEX') continue
    const rows = (histories[code] || []).filter((r) => r.date <= end)
    const meta = info(code)
    const product = classifyProduct(meta)
    const active = rows.filter((r) => r.date >= start)
    const first = active[0]?.date
    const last = active.at(-1)?.date
    const record = {
      code,
      name: meta.name,
      product,
      first,
      last,
      days: active.length,
      missing: calendar.filter((d) => d >= first && d <= last).length - active.length,
      warmup: rows.length - active.length,
      benchmarkOnly: !codes.includes(code)
    }
    coverage.push(record)
    const unverified = rows.find(
      (r) =>
        r.unresolvedAction ||
        (r.nonComparable && (!(r.adjustedClose > 0) || !(r.referencePrice > 0 || Number.isFinite(r.spread))))
    )
    if (!['一般 ETF', '個股'].includes(product)) record.excluded = '不適用本次交易與稅費模型'
    else if (!active.length) record.excluded = '區間內沒有報價'
    // 未核實事件、期末停牌或下市時，不得回頭把整檔從樣本移除而掩蓋風險。
    else if (unverified)
      throw new Error(code + ' 公司行動未核實 ' + (unverified.unresolvedAction || unverified.date))
    else if (rows.some((r) => r.date >= start && !sessions.has(r.date)))
      throw new Error(code + ' 交易日無法與大盤對齊')
    else if (last < calendar.at(-1)) throw new Error(code + ' 缺少期末行情，須查證停牌或下市處置')
    if (record.excluded) continue
    eligible[code] = rows
    if (record.benchmarkOnly) continue
    log(code + ' ' + meta.name + ' · ' + active.length + ' 日')
    const series = replay(rows, meta, start, end)
    record.firstSignal = {}
    for (const [mode, daily] of Object.entries(series)) {
      signals[mode][code] = daily
      record.firstSignal[mode] = Object.keys(daily)[0] ?? null
    }
  }
  if (!eligible['0050'] || eligible['0050'][0].date > calendar[0])
    throw new Error('缺少全期間可用的 0050 基準，請確認資料與公司行動')
  const universe = codes.filter((code) => eligible[code])
  if (!universe.length) throw new Error('沒有符合此期間的可交易標的')
  return { histories: eligible, coverage, signals, calendar, universe, regimes: marketRegimes(index) }
}
