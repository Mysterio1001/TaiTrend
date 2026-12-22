import { prices, adjustPrices } from './finmind.js'
import { exchangeHistory } from './exchanges.js'
import { isDate } from './rows.js'

export { normalizeRows } from './rows.js'

export async function fetchHistory(info, { expectedDate, signal } = {}) {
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

  // HTTP 200 不代表當日收盤已發布。若主來源仍停在前一日，向對應市場補查。
  if (rows.at(-1)?.date !== expectedDate) {
    try {
      const extra = await exchangeHistory(info, expectedDate, rows, signal)
      if (extra.length && (!rows.length || extra.at(-1).date > rows.at(-1).date)) {
        source = rows.length && extra[0].date <= rows.at(-1).date ? 'FinMind + ' + backup : backup
        rows = extra
      } else if (!rows.length) issues.push(backup + ' 查無有效日線')
    } catch (error) {
      signal?.throwIfAborted()
      issues.push(error.message)
    }
  }
  if (!rows.length) throw new Error(issues.join('。'))
  const warning = await adjustPrices(code, rows, signal)
  if (warning) issues.push(warning)
  signal?.throwIfAborted()
  return { rows, source, warning: issues.join('。') }
}
