import { request } from './request.js'
import { HISTORY_LENGTH, latestIssue, normalizeRows, number } from './rows.js'
import { strategies } from '../analysis/strategies.js'

function tradingDate(value, otc) {
  // TPEx 在首個交易日可附註一個星號，例如 115/04/15*。
  const date = otc ? String(value).replace(/\*$/, '') : value
  const match = /^(\d{3})\/(\d{1,2})\/(\d{1,2})$/.exec(date)
  return match
    ? [Number(match[1]) + 1911, match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-')
    : ''
}

function exchangeRow(raw, isIndex, multiplier, otc) {
  const date = tradingDate(raw[0], otc)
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
  const hostname = globalThis.location?.hostname
  const local = ['localhost', '127.0.0.1'].includes(hostname)
  // 正式站固定走同源代理。命令列沒有瀏覽器跨域限制，本機保留直連失敗後改走 Python 的機制。
  if (!hostname || (local && !useLocalRelay)) {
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
    if (isIndex && payload?.data?.length) {
      if (payload.stat && payload.stat !== 'OK') throw new Error('TWSE 加權指數回傳狀態異常')
      const fields = payload.fields
      if (fields && (fields[1] !== '成交股數' || fields[4] !== '發行量加權股價指數' || fields[5] !== '漲跌點數'))
        throw new Error('TWSE 加權指數回傳欄位不符')
    }
    data = payload?.data
  }
  if (!Array.isArray(data)) return []
  return data
    .filter(Array.isArray)
    .map((row) => exchangeRow(row, isIndex, multiplier, otc))
    .filter((row) => row.date.replaceAll('-', '').startsWith(month))
}

function previousMonth(month) {
  const date = new Date(month + '-01T00:00:00Z')
  date.setUTCMonth(date.getUTCMonth() - 1)
  return date.toISOString().slice(0, 7)
}

// 兩來源必須有重疊日。同日報價不一致時，只在次日公布的漲跌價差能核對主來源前收時續接。
function matchesLast(chunk, last, next) {
  const overlap = chunk.find((row) => row.date === last.date)
  if (!overlap) return false
  if (overlap.close === last.close) return true
  return (
    !next.nonComparable &&
    Number.isFinite(next.spread) &&
    Math.abs(next.close - next.spread - last.close) <= 0.0001
  )
}

// 只採用第一筆前的歷史資料，不用快取填補最新報價。還原基準須由本次最後交易日重新計算。
function withCachedHistory(rows, previousRows) {
  if (!rows.length || !previousRows?.length || rows.length >= HISTORY_LENGTH) return rows
  const first = rows[0]
  const index = previousRows.findIndex((row) => row.date === first.date && row.close === first.close)
  if (index < 1) return rows
  const older = previousRows.slice(0, index).map((row) => ({
    ...row,
    adjustedClose: null,
    adjustmentPending: false
  }))
  const join = previousRows[index].nonComparable ? { ...first, nonComparable: true } : first
  return normalizeRows([...older, join, ...rows.slice(1)])
}

// 從第一筆所在月查起，切點當日必須同價，並保留交易所的不比價標記，供後續核對還原依據。
async function withEarlierMonths(rows, read) {
  const first = rows[0]
  let month = first.date.slice(0, 7)
  const chunk = normalizeRows(await read(month), { until: first.date })
  const overlap = chunk.at(-1)
  if (overlap?.date !== first.date || overlap.close !== first.close) return rows
  const prefix = chunk.slice(0, -1)
  while (prefix.length + rows.length < strategies.longTerm.minDays) {
    month = previousMonth(month)
    const earlier = normalizeRows(await read(month))
    if (!earlier.length) break
    prefix.unshift(...earlier)
  }
  if (!prefix.length) return rows
  const join = overlap.nonComparable ? { ...first, nonComparable: true } : first
  return normalizeRows([...prefix, join, ...rows.slice(1)])
}

export function exchangeReader({ code, market }, { signal, expectedDate }) {
  const months = new Map()
  let warning = ''
  let pendingReason = ''
  // 補最新交易日和向前補歷史共用月表，最多查 15 個月。失敗只停止補查，不丟棄已取得的行情。
  async function read(month) {
    if (months.has(month)) return months.get(month)
    if (months.size >= 15 || warning) return []
    try {
      const raw = await monthRows(code, market, month.replace('-', ''), signal)
      let chunk = raw
      if (code !== 'TAIEX') {
        chunk = raw.filter((row) => row.open !== null)
        const current = raw.filter((row) => row.date === expectedDate)
        if (current.length > 1) {
          pendingReason = '交易所當日行情有重複紀錄'
          chunk = chunk.filter((row) => row.date !== expectedDate)
        } else if (current.length && (current[0].open === null || !normalizeRows(current).length)) {
          pendingReason = '交易所當日價格或成交量欄位不完整'
        }
      }
      months.set(month, chunk)
      return chunk
    } catch (error) {
      signal?.throwIfAborted()
      warning = error.message
      return []
    }
  }
  return {
    read,
    get warning() {
      return warning
    },
    get pendingReason() {
      return pendingReason
    }
  }
}

// FMTQIK 的當日收盤、漲跌與成交量必須一起採用。月初要讀上個月的官方前收。
export async function indexHistory({ expectedDate, previousDate, previousRows }, primary, month, exchange) {
  const current = month.filter((row) => row.date === expectedDate)
  if (!current.length) {
    const extra = await exchangeHistory(expectedDate, primary, exchange, previousRows)
    if (exchange.warning && extra.rows.length) extra.pendingReason = exchange.warning + '，無法核對大盤收盤行情'
    else if (primary.at(-1)?.date === expectedDate) extra.pendingReason = '證交所尚未公布當日大盤收盤資料'
    return extra
  }

  let published = month
  if (previousDate && previousDate.slice(0, 7) !== expectedDate.slice(0, 7)) {
    published = [...await exchange.read(previousDate.slice(0, 7)), ...month]
  }
  const official = normalizeRows(published, { until: expectedDate })
  const latest = official.at(-1)
  const before = official.at(-2)
  let pendingReason = ''
  if (current.length !== 1 || latest?.date !== expectedDate || latest.spread === null) {
    pendingReason = '證交所當日大盤資料不完整'
  } else if (
    !before?.volume ||
    (previousDate && before.date !== previousDate) ||
    published.filter((row) => row.date === before.date).length !== 1
  ) {
    pendingReason = '證交所大盤前一交易日收盤尚未核對'
  } else {
    pendingReason = latestIssue('TAIEX', official)
  }
  if (pendingReason) {
    return { rows: primary.length ? primary : official, usedExchange: !primary.length, pendingReason }
  }

  // 以當月官方日線為準，只在同一交易日、收盤相同時向前銜接 FinMind 或已核對的歷史。
  const extended = withCachedHistory(official, primary)
  const cached = withCachedHistory(extended, previousRows)
  const rows =
    cached.length && cached.length < strategies.longTerm.minDays
      ? await withEarlierMonths(cached, exchange.read)
      : cached
  return {
    rows,
    usedExchange: true,
    includesPrimary: extended !== official,
    usedCache: cached !== extended
  }
}

export async function exchangeHistory(until, primary, exchange, previousRows) {
  const { read } = exchange
  const target = strategies.longTerm.minDays

  const last = primary.at(-1)
  let rows = primary
  let includesPrimary = !!last
  let usedExchange = false
  let usedCache = false
  if (last?.date !== until) {
    // 先由最新月份往前查，當月還沒有任何報價時才容許從上個月開始。
    let recent = []
    const currentMonth = until.slice(0, 7)
    for (let month = currentMonth; recent.length < target; month = previousMonth(month)) {
      const chunk = await read(month)
      const newer = normalizeRows(chunk.filter((row) => !last || row.date > last.date), { until })
      recent = normalizeRows([...newer, ...recent])
      if (!last && recent.length) break
      if (month === last?.date.slice(0, 7)) {
        if (recent.length && matchesLast(normalizeRows(chunk, { until }), last, recent[0])) {
          rows = normalizeRows([...primary, ...recent], { until })
        }
        break
      }
      if (!newer.length && (month !== currentMonth || exchange.warning)) break
    }
    usedExchange = recent.length > 0
    if (rows === primary && recent.length) {
      rows = recent
      includesPrimary = false
    }
  }

  // 先以同價重疊日補回可驗證的快取前綴，避免已足年線卻截短既有長歷史。
  if (rows.length && (!last || rows.at(-1).date === until)) {
    const cached = withCachedHistory(rows, previousRows)
    usedCache = cached !== rows
    rows = cached.length < target && (!last || includesPrimary) ? await withEarlierMonths(cached, read) : cached
    if (rows !== cached) usedExchange = true
  }
  return { rows, includesPrimary, usedExchange, usedCache }
}
