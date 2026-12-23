import { prices, adjustPrices } from './finmind.js'
import { exchangeHistory, exchangeReader, indexHistory } from './exchanges.js'
import { isDate } from './rows.js'

export { normalizeRows } from './rows.js'

async function finMindHistory(code, expectedDate, signal) {
  try {
    return await prices(code, expectedDate, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (error.kind === 'offline') throw error
    return { rows: [], warning: error.message }
  }
}

export async function fetchHistory(info, options = {}) {
  const { expectedDate, previousDate, signal, previousRows } = options
  const { code, market } = info
  const isIndex = code === 'TAIEX'
  if (!isDate(expectedDate)) throw new Error('預期交易日格式不正確')
  if (previousDate != null && (!isDate(previousDate) || previousDate >= expectedDate))
    throw new Error('前一交易日格式不正確')
  if (!isIndex && !/^\d{4}[A-Z0-9]{0,2}$/.test(code)) throw new Error('股票代號格式不正確')
  const provider = market === '上櫃' && !isIndex ? 'TPEx' : 'TWSE'
  const exchange = exchangeReader(info, options)
  // 大盤一律先查官方月表，與 FinMind 長歷史並行。個股只在需要補查時才讀月表。
  const [month, primary] = await Promise.all([
    isIndex ? exchange.read(expectedDate.slice(0, 7)) : null,
    finMindHistory(code, expectedDate, signal)
  ])
  const result = isIndex
    ? await indexHistory(options, primary.rows, month, exchange)
    : await exchangeHistory(expectedDate, primary.rows, exchange, previousRows)
  const { rows, includesPrimary, usedExchange, usedCache } = result
  const current = rows.at(-1)?.date === expectedDate
  const pendingReason = result.pendingReason || (!current && (exchange.pendingReason || primary.pendingReason)) || ''
  const issues = []
  if (primary.warning) issues.push(primary.warning)
  else if (!primary.rows.length && !primary.pendingReason) issues.push('FinMind 查無有效日線')
  if (exchange.warning) {
    const context = current && !pendingReason ? '歷史行情補查失敗，' : ''
    issues.push(context + exchange.warning)
  } else if (!rows.length && !pendingReason) {
    issues.push(provider + ' 查無有效日線')
  }
  if (!rows.length && !pendingReason) throw new Error(issues.join('。'))
  let source = usedExchange ? provider : 'FinMind'
  if (usedExchange && includesPrimary) source = isIndex ? 'TWSE + FinMind' : 'FinMind + ' + provider
  if (usedCache) source += ' + 歷史快取'
  const { warning, references } = await adjustPrices(code, rows, signal, previousRows, market)
  if (references) source += ' + ' + references
  if (warning) issues.push(warning)
  signal?.throwIfAborted()
  return { rows, source, warning: issues.join('。'), pendingReason }
}
