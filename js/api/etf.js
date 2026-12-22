import { request } from './request.js'
import { isDate, number } from './rows.js'

const TWSE = 'https://www.twse.com.tw'
const TPEX = 'https://info.tpex.org.tw/ETF/zh'
const FINMIND = 'https://api.finmindtrade.com/api/v4/data'

function officialLinks(code, otc) {
  return otc
    ? [
        { label: '櫃買中心 · ETF 配息行事曆', url: TPEX + '/dividend-calendar.html' },
        { label: '櫃買中心 · ETF 篩選器', url: TPEX + '/filter.html' }
      ]
    : [
        { label: '證交所 · ETF 收益分配', url: TWSE + '/zh/ETF/etfDiv' },
        { label: '證交所 · 商品資訊及公開說明書', url: TWSE + '/zh/ETFortune/etfInfo/' + code }
      ]
}

function rocDate(text) {
  const parts = /^(\d{3})年(\d{1,2})月(\d{1,2})日$/.exec(String(text).trim())
  if (!parts) return ''
  return [Number(parts[1]) + 1911, parts[2].padStart(2, '0'), parts[3].padStart(2, '0')].join('-')
}

function distribution(row, code, otc) {
  if (otc) {
    // FinMind 同時收錄除權與除息，不把分割或股票股利算成現金。
    if (row?.stock_id !== code || row.stock_or_cache_dividend !== '除息') return null
    return { date: row.date, amount: number(row.stock_and_cache_dividend) }
  }
  if (!Array.isArray(row) || String(row[0]).trim() !== code) return null
  return { date: rocDate(row[2]), payment: rocDate(row[4]), amount: number(row[5]) }
}

function summarize(rows, code, otc, start, end) {
  const byDate = new Map()
  for (const raw of rows) {
    const row = distribution(raw, code, otc)
    // 證交所會回傳所選年度整年的紀錄，另以除息日截取區間，排除未來公告。
    if (!row || !isDate(row.date) || row.date < start || row.date > end || !(row.amount > 0)) continue
    const other = byDate.get(row.date)
    if (other && (other.amount !== row.amount || other.payment !== row.payment)) {
      throw new Error('同一除息日的資料不一致，請核對官方公告')
    }
    byDate.set(row.date, row)
  }
  const records = [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date))
  if (!records.length) return []
  // 歷史單位數可能因分割而異，顯示各次公告金額，不相加或年化。
  const items = records.slice(0, 2).map(({ date, amount, payment }, index) => {
    const payDate =
      isDate(payment) && payment >= date
        ? `公告${payment > end ? '預計' : ''}發放日 ${payment}。`
        : '實際發放日請查官方公告。'
    return {
      label: index ? '前次每單位配息' : '最近每單位配息',
      value: `${amount} 元／單位`,
      date: `除息日 ${date}`,
      note: payDate + (index ? '若期間有分割，兩次金額不能直接比較。' : '配息會影響淨值，不代表額外報酬。')
    }
  })
  items.push({
    label: '近 365 日除息紀錄',
    value: `${records.length} 次`,
    date: `${start} 至 ${end}`,
    note: '依除息交易日計算，未來配息頻率與金額均無保證。'
  })
  return items
}

export async function fetchETF(info, { expectedDate, signal } = {}) {
  const { code, type, market, name = '' } = info
  if (type !== 'ETF' || !/^[0-9]{4}[A-Z0-9]{0,2}$/.test(code) || !['上市', '上櫃'].includes(market)) {
    return { items: [], source: '', links: [], warning: '僅提供清單內上市、上櫃 ETF 的配息資料。' }
  }
  if (!isDate(expectedDate)) throw new Error('預期交易日格式不正確')
  signal?.throwIfAborted()
  const otc = market === '上櫃'
  const links = officialLinks(code, otc)
  const guide =
    '請從基金月報查持股或持債集中度，再核對年度費用率與配息組成公告。' +
    (name.includes('主動') ? '主動式 ETF 可對照投資策略與績效基準。' : '追蹤指數的 ETF 另看追蹤誤差。')
  if (/[KC]$/.test(code)) {
    return { items: [], source: '', links, warning: '外幣交易櫃檯的配息幣別與單位請查投信公告。' + guide }
  }

  const start = new Date(Date.parse(expectedDate) - 364 * 86400000).toISOString().slice(0, 10)
  const source = otc ? 'FinMind 除權息結果' : '臺灣證券交易所 ETF 收益分配'
  const url = otc
    ? FINMIND +
      '?' +
      new URLSearchParams({
        dataset: 'TaiwanStockDividendResult',
        data_id: code,
        start_date: start,
        end_date: expectedDate
      })
    : TWSE +
      '/rwd/zh/ETF/etfDiv?' +
      new URLSearchParams({
        response: 'json',
        stkNo: code,
        startDate: start.replaceAll('-', ''),
        endDate: expectedDate.replaceAll('-', '')
      })
  try {
    const payload = await request(otc ? 'FinMind' : 'TWSE', url, signal)
    if (!Array.isArray(payload?.data) || (!otc && payload.status !== 'ok')) {
      throw new Error('配息資料格式異常')
    }
    const items = summarize(payload.data, code, otc, start, expectedDate)
    const warning = items.length ? guide : '近 365 日查無可核對的配息紀錄，不能據此判定不配息。' + guide
    return { items, source, links, warning }
  } catch (error) {
    signal?.throwIfAborted()
    return { items: [], source, links, warning: `無法取得配息紀錄（${error.message}）。${guide}` }
  }
}
