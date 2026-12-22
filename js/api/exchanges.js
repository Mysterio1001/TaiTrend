import { request } from './request.js'
import { HISTORY_LENGTH, normalizeRows, number } from './rows.js'

function tradingDate(value) {
  const match = /^(\d{3})\/(\d{1,2})\/(\d{1,2})$/.exec(value)
  return match
    ? [Number(match[1]) + 1911, match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-')
    : ''
}

function exchangeRow(raw, isIndex, multiplier) {
  const date = tradingDate(raw[0])
  const amount = number(raw[1])
  const volume = amount === null ? null : amount * multiplier
  if (isIndex) {
    return {
      date,
      open: null,
      high: null,
      low: null,
      close: number(raw[4]),
      volume,
      spread: number(raw[5])
    }
  }
  const spread = number(raw[7])
  return {
    date,
    open: number(raw[3]),
    high: number(raw[4]),
    low: number(raw[5]),
    close: number(raw[6]),
    volume,
    spread,
    nonComparable: /^(?:X|除|分割|反分割|減資)/.test(String(raw[7]).trim()) || raw[9] === '**'
  }
}

let useLocalRelay = false

async function otcMonth(code, month, signal) {
  const date = month.slice(0, 4) + '/' + month.slice(4) + '/01'
  const local = ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname)
  if (!local || !useLocalRelay) {
    const params = new URLSearchParams({ code, date, response: 'json' })
    try {
      return await request(
        'TPEx',
        'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock?' + params,
        signal
      )
    } catch (cause) {
      if (!local || cause.kind !== 'network') throw cause
      useLocalRelay = true
    }
  }
  return request('TPEx', '/api/tpex?' + new URLSearchParams({ code, month }), signal)
}

async function monthRows(code, market, month, signal) {
  const isIndex = code === 'TAIEX'
  const otc = !isIndex && market === '上櫃'
  let data,
    multiplier = 1
  if (otc) {
    const payload = await otcMonth(code, month, signal)
    if (payload?.code != null && String(payload.code) !== code) throw new Error('TPEx 回傳代號不符')
    const table = payload?.tables?.[0]
    data = table?.data
    // 櫃買的月表使用整張且不含鉅額交易。00687C 每張 100 受益權單位。
    if (table?.fields?.[1] !== '成交股數') multiplier = code === '00687C' ? 100 : 1000
  } else {
    const endpoint = isIndex ? 'FMTQIK' : 'STOCK_DAY'
    const params = new URLSearchParams({ response: 'json', date: month + '01' })
    if (!isIndex) params.set('stockNo', code)
    const payload = await request(
      'TWSE',
      'https://www.twse.com.tw/exchangeReport/' + endpoint + '?' + params,
      signal
    )
    if (!isIndex && payload?.title && !payload.title.split(/\s+/).includes(code))
      throw new Error('TWSE 回傳代號不符')
    data = payload?.data
  }
  if (!Array.isArray(data)) return []
  return data
    .filter(Array.isArray)
    .map((row) => exchangeRow(row, isIndex, multiplier))
    .filter((row) => (isIndex || row.open !== null) && row.date.replaceAll('-', '').startsWith(month))
}

export async function exchangeHistory({ code, market }, until, primary, signal) {
  const cursor = new Date(until.slice(0, 7) + '-01T00:00:00Z')
  const last = primary.at(-1)?.date
  let rows = []
  // 主來源完全缺席時，月表只補到足以算年線，避免逐月下載三年資料。
  for (let i = 0; i < 15; i++) {
    const month = cursor.toISOString().slice(0, 7).replace('-', '')
    const chunk = await monthRows(code, market, month, signal)
    // 同一天應只採用主來源，避免備援的重疊日期干擾下一日比價。
    rows = normalizeRows([...chunk.filter((row) => !last || row.date > last), ...rows], { until })
    if (rows.length === HISTORY_LENGTH || (!last && rows.length >= 240)) break
    // 備援只補尚未發布的交易日期，不重複下載整段歷史資料。
    if (last && month <= last.slice(0, 7).replace('-', '')) {
      if (!rows.length || rows.at(-1).date <= last) return []
      return normalizeRows([...primary, ...rows], { until })
    }
    if (!chunk.length && i > 0) break
    cursor.setUTCMonth(cursor.getUTCMonth() - 1)
  }
  return rows
}
