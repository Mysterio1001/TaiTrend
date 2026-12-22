import { request } from './request.js'
import { isDate, number } from './rows.js'

// 日估值、季報、月報及股利分別由不同資料表提供。一張表只取一次，跨期比較共用同一批回應。
const datasets = [
  ['PER', '估值', 1],
  ['FinancialStatements', '損益表', 8],
  ['BalanceSheet', '資產負債表', 12],
  ['MonthRevenue', '月營收', 16],
  ['CashFlowsStatement', '現金流量表', 8],
  ['Dividend', '股利紀錄', 24]
]

const format = new Intl.NumberFormat('zh-TW', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const percent = (n) => format.format(n * 100) + '%'
const quarterEnd = (row) => /-(03-31|06-30|09-30|12-31)$/.test(row.date)
const previousQuarter = (quarter) => shiftMonth(quarter, -2, 0)

function shiftMonth(date, months, day = 1) {
  const year = Number(date.slice(0, 4))
  const month = Number(date.slice(5, 7)) - 1 + months
  return new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10)
}

async function query(code, dataset, months, expectedDate, signal) {
  const params = new URLSearchParams({
    dataset: 'TaiwanStock' + dataset,
    data_id: code,
    start_date: shiftMonth(expectedDate, -months),
    end_date: expectedDate
  })
  const result = await request('FinMind', 'https://api.finmindtrade.com/api/v4/data?' + params, signal)
  if (!Array.isArray(result?.data)) throw new Error('來源格式異常')
  return result.data
    .filter((r) => r && String(r.stock_id) === code && isDate(r.date) && r.date <= expectedDate)
    .sort((a, b) => b.date.localeCompare(a.date))
}

function report(rows, date = rows.find(quarterEnd)?.date) {
  const fields = new Map()
  for (const row of rows) {
    if (row.date === date) fields.set(row.type, number(row.value))
  }
  return { date, get: (key) => fields.get(key) ?? null }
}

// 月營收的 date 是資料月份的索引，實際營收月份以 revenue_year / revenue_month 為準。
function monthlyGrowth(rows, until) {
  const values = new Map()
  for (const row of rows) {
    const amount = number(row.revenue)
    const month = String(row.revenue_year) + '-' + String(row.revenue_month).padStart(2, '0')
    if (!isDate(month + '-01') || month >= until.slice(0, 7) || amount === null) continue
    if (row.create_time && (!isDate(row.create_time) || row.create_time > until)) continue
    if (!values.has(month)) values.set(month, amount)
  }
  const date = [...values.keys()].sort().at(-1)
  if (!date) return null
  const previous = values.get(shiftMonth(date, -12).slice(0, 7))
  return previous > 0 ? { date, growth: values.get(date) / previous - 1 } : null
}

function paidDividends(rows, until) {
  const payments = new Map()
  for (const row of rows) {
    const date = row.CashDividendPaymentDate
    if (!isDate(date) || date > until || payments.has(date)) continue
    if (row.AnnouncementDate && (!isDate(row.AnnouncementDate) || row.AnnouncementDate > until)) continue
    const earnings = number(row.CashEarningsDistribution)
    const reserves = number(row.CashStatutorySurplus)
    if (earnings === null || reserves === null || earnings < 0 || reserves < 0 || earnings + reserves <= 0)
      continue
    payments.set(date, format.format(earnings + reserves) + ' 元／股')
  }
  return [...payments].sort(([a], [b]) => b.localeCompare(a)).slice(0, 3)
}

function summarize(data, expectedDate) {
  const items = []
  function add(label, value, date, note) {
    items.push({ label, value, date, note })
  }

  // FinMind 綜合損益表已是單季值。EPS 遇股本變動不可直接相加推算年度每股盈餘。
  const income = report(data.FinancialStatements)
  const eps = income.get('EPS')
  if (eps !== null) {
    add('每股盈餘 EPS', format.format(eps) + ' 元／股', income.date, '當季每股賺或虧多少，負數表示虧損。')
  }
  const valuation = data.PER[0]
  const pe = number(valuation?.PER)
  const pb = number(valuation?.PBR)
  if (pe > 0) {
    add(
      '本益比 P/E',
      format.format(pe) + ' 倍',
      valuation.date,
      '股價相當於每股盈餘的幾倍。虧損或無有效倍數時不列。'
    )
  }
  if (pb > 0) {
    add(
      '股價淨值比 P/B',
      format.format(pb) + ' 倍',
      valuation.date,
      '股價相當於每股帳面淨值的幾倍，宜與同業比較。'
    )
  }

  // 兩張表的同名欄位分別代表歸母淨利及母公司權益，分子、分母都排除非控制權益。
  const ownerField = 'EquityAttributableToOwnersOfParent'
  const net = income.get(ownerField)
  if (net !== null) {
    const end = report(data.BalanceSheet, income.date).get(ownerField)
    const begin = report(data.BalanceSheet, previousQuarter(income.date)).get(ownerField)
    if (begin > 0 && end > 0) {
      add(
        '股東權益報酬率 ROE',
        percent(net / ((begin + end) / 2)),
        income.date,
        '單季歸屬母公司淨利除以季初與季末的平均母公司權益，未年化。'
      )
    }
  }
  const revenue = monthlyGrowth(data.MonthRevenue, expectedDate)
  if (revenue) {
    add('月營收年增率', percent(revenue.growth), revenue.date, '與去年同月營收相比的增減幅度。')
  }
  const gross = income.get('GrossProfit')
  const sales = income.get('Revenue')
  if (gross !== null && sales > 0) {
    add('毛利率', percent(gross / sales), income.date, '單季營業毛利占營收的比例，尚未扣除營業費用。')
  }
  // 現金流量表是年度累計，金額單位是新台幣元。
  const flows = report(data.CashFlowsStatement)
  const cash = flows.get('CashFlowsFromOperatingActivities')
  if (cash !== null) {
    const amount =
      Math.abs(cash) >= 100000000
        ? format.format(cash / 100000000) + ' 億元'
        : cash.toLocaleString('zh-TW') + ' 元'
    add('營業現金流', amount, flows.date, '年初至該季末，營業活動累計收到或支出的淨現金。負數表示淨流出。')
  }
  const payments = paidDividends(data.Dividend, expectedDate)
  if (payments.length) {
    const [[date, value], ...previous] = payments
    const history = previous.map(([day, amount]) => day + ' ' + amount).join('、')
    add('現金股利', value, date, '依發放日列出每股金額。' + (history ? '前次紀錄有 ' + history + '。' : ''))
  }
  const balance = report(data.BalanceSheet)
  const liabilities = balance.get('Liabilities')
  const assets = balance.get('TotalAssets')
  if (liabilities !== null && liabilities >= 0 && assets > 0) {
    add(
      '負債比率',
      percent(liabilities / assets),
      balance.date,
      '季末負債總額占資產總額的比例，金融業宜單獨比較。'
    )
  }
  return items
}

export async function fetchFundamentals(info, { expectedDate, signal } = {}) {
  if (!isDate(expectedDate)) throw new Error('預期交易日格式不正確')
  if (!/^\d{4}$/.test(info.code) || /^00/.test(info.code) || ['ETF', '特別股', '指數'].includes(info.type)) {
    return { items: [], source: '', warning: '此商品不適用一般個股財報。' }
  }
  const data = {}
  const failed = new Map()
  // 限制同一份詳情最多兩個基本面請求並行。取消時不再發出尚未開始的請求。
  const queue = datasets.values()
  async function worker() {
    for (const [key, label, months] of queue) {
      signal?.throwIfAborted()
      try {
        data[key] = await query(info.code, key, months, expectedDate, signal)
      } catch (error) {
        signal?.throwIfAborted()
        data[key] = []
        if (!failed.has(error.message)) failed.set(error.message, [])
        failed.get(error.message).push(label)
      }
    }
  }
  await Promise.all([worker(), worker()])
  signal?.throwIfAborted()
  const items = summarize(data, expectedDate)
  const warnings = []
  for (const [message, labels] of failed) {
    warnings.push('無法讀取' + labels.join('、') + '（' + message + '）。')
  }
  if (data.PER.length && data.PER[0].date < expectedDate)
    warnings.push('本益比及淨值比尚未更新至預期交易日。')
  if (!items.length) warnings.push('目前沒有可核實的個股基本面資料。')
  else if (items.length < 9) warnings.push('缺少可比數據或不適用的項目未列出。')
  return { items, source: 'FinMind', warning: warnings.join('') }
}
