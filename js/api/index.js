import { prices, adjustPrices } from './finmind.js'
import { exchangeHistory } from './exchanges.js'
import { isDate } from './rows.js'
import { strategies } from '../analysis/strategies.js'

export { normalizeRows } from './rows.js'

export async function fetchHistory(info, { expectedDate, signal, previousRows } = {}) {
  const { code, market } = info
  if (!isDate(expectedDate)) throw new Error('預期交易日格式不正確')
  if (code !== 'TAIEX' && !/^\d{4}[A-Z0-9]{0,2}$/.test(code)) throw new Error('股票代號格式不正確')
  const backup = market === '上櫃' && code !== 'TAIEX' ? 'TPEx' : 'TWSE'
  let source = 'FinMind'
  let rows = []
  const issues = []
  try {
    rows = await prices(code, expectedDate, signal)
    if (!rows.length) issues.push('FinMind 查無有效日線')
  } catch (error) {
    signal?.throwIfAborted()
    if (error.kind === 'offline') throw error
    issues.push(error.message)
  }

  if (rows.at(-1)?.date !== expectedDate || rows.length < strategies.longTerm.minDays) {
    const extra = await exchangeHistory(info, expectedDate, rows, signal, previousRows)
    rows = extra.rows
    if (extra.warning) issues.push(extra.warning)
    else if (!rows.length) issues.push(backup + ' 查無有效日線')
    if (extra.usedExchange) source = extra.includesPrimary ? source + ' + ' + backup : backup
    if (extra.usedCache) source += ' + 歷史快取'
  }
  if (!rows.length) throw new Error(issues.join('。'))
  const { warning, references } = await adjustPrices(code, rows, signal, previousRows, market)
  if (references) source += ' + ' + references
  if (warning) issues.push(warning)
  signal?.throwIfAborted()
  return { rows, source, warning: issues.join('。') }
}
