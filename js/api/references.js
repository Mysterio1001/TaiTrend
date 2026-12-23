import { strategies } from '../analysis/strategies.js'
import { request } from './request.js'
import { number } from './rows.js'

// 僅重用同股、同日、前後收盤都吻合的已核實事件。上次整段還原價格的基準不能直接沿用。
function previousEvent(previous, row, past, index) {
  const event = past[index]
  const before = past[index - 1]
  if (
    !event?.nonComparable ||
    !(event.adjustedClose > 0 && before?.adjustedClose > 0) ||
    before.date !== previous.date ||
    before.close !== previous.close ||
    event.close !== row.close ||
    !Number.isFinite(event.spread)
  ) return null
  const after = Number((event.close - event.spread).toFixed(8))
  const implied = (event.close * before.adjustedClose) / event.adjustedClose
  if (!(after > 0) || !Number.isFinite(implied) || Math.abs(after - implied) > 0.0001) return null
  if (row.spread && Math.abs(row.spread - event.spread) > 0.0001) return null
  return { date: row.date, before_price: previous.close, after_price: after }
}

// 證交所公布整個市場的除權息結果，只取缺漏日期及同一代號，逐筆檢查前收價。
async function listedDividends(code, dates, signal) {
  const params = new URLSearchParams({
    response: 'json',
    startDate: dates[0].replaceAll('-', ''),
    endDate: dates.at(-1).replaceAll('-', '')
  })
  const result = await request('TWSE', 'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?' + params, signal)
  if (result?.stat !== 'OK' || !Array.isArray(result.data)) return []
  const expected = ['資料日期', '股票代號', '股票名稱', '除權息前收盤價', '除權息參考價']
  if (!expected.every((name, i) => result.fields?.[i] === name)) return []
  const events = []
  for (const item of result.data) {
    if (!Array.isArray(item) || String(item[1]).trim() !== code) continue
    const match = /^(\d{3})年(\d{1,2})月(\d{1,2})日$/.exec(item[0])
    if (!match) continue
    const date = [Number(match[1]) + 1911, match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-')
    if (dates.includes(date)) events.push({ date, before_price: number(item[3]), after_price: number(item[4]) })
  }
  return events
}

export async function supplementReferences({ code, market, rows, previousRows, adjustments, failed, signal }) {
  const known = new Set(adjustments.map((event) => event.date))
  const sources = new Set()
  const missing = []
  const past = new Map(previousRows.map((row, i) => [row.date, i]))
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i]
    if (known.has(row.date) || (!row.nonComparable && !(failed && row.spread === 0))) continue
    const previous = rows[i - 1]
    const saved = past.has(row.date) && previousEvent(previous, row, previousRows, past.get(row.date))
    if (saved) {
      row.nonComparable = true
      adjustments.push(saved)
      sources.add('已核對的參考價快取')
    } else if (row.nonComparable && i > rows.length - strategies.longTerm.minDays) {
      missing.push({ row, previous })
    }
  }

  // 優先補足年線。月配息集中查詢，季配息只查事件日，避免下載全市場整季資料。
  if (market === '上市') {
    for (let n = 0; n < 4 && missing.length; n++) {
      const latest = Date.parse(missing.at(-1).row.date)
      const start = missing.findIndex(({ row }) => latest - Date.parse(row.date) <= 70 * 86400000)
      const batch = missing.splice(start)
      let events
      try {
        events = await listedDividends(code, batch.map(({ row }) => row.date), signal)
      } catch (error) {
        signal?.throwIfAborted()
        return { references: [...sources].join(' + '), error: error.message }
      }
      let complete = true
      for (const { row, previous } of batch) {
        const matches = events.filter((event) => event.date === row.date)
        const event = matches[0]
        if (
          matches.length !== 1 ||
          !(event.before_price > 0 && event.after_price > 0) ||
          Math.abs(event.before_price - previous.close) > 0.0001 ||
          (row.spread && Math.abs(row.close - row.spread - event.after_price) > 0.0001)
        ) {
          complete = false
          continue
        }
        adjustments.push(event)
        sources.add('證交所除權息')
      }
      if (!complete) break
    }
  }
  return { references: [...sources].join(' + ') }
}
