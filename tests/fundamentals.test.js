import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchFundamentals } from '../js/api/fundamentals.js'

const stock = { code: '2330', type: '股票' }
const options = { expectedDate: '2026-12-22' }
const owner = 'EquityAttributableToOwnersOfParent'

function mock(t, datasets) {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url).searchParams
    const key = params.get('dataset').replace('TaiwanStock', '')
    calls.push({ key, params })
    const data = datasets[key]
    if (data instanceof Error) throw data
    if (data instanceof Response) return data
    return Response.json({ status: 200, data: (data || []).map((r) => ({ stock_id: stock.code, ...r })) })
  })
  return calls
}

function statement(date, fields) {
  return Object.entries(fields).map(([type, value]) => ({ date, type, value }))
}

function revenue(year, month, amount, date, created = '') {
  return { revenue_year: year, revenue_month: month, revenue: amount, date, create_time: created }
}

function cash(date, payment, earnings, reserves) {
  return {
    date,
    CashDividendPaymentDate: payment,
    CashEarningsDistribution: earnings,
    CashStatutorySurplus: reserves
  }
}

test('台積電單季損益、季末權益、累計營業現金與實際月營收各採正確期間', async (t) => {
  const calls = mock(t, {
    PER: [
      { date: '2026-12-21', PER: 22, PBR: 8 },
      { date: '2026-12-22', PER: 21.83, PBR: 7.95 },
      { date: '2026-12-23', PER: 30, PBR: 2 }
    ],
    FinancialStatements: [
      ...statement('2026-06-30', { EPS: 27.25 }),
      ...statement('2026-09-30', {
        EPS: 29.43,
        [owner]: 763064422000,
        GrossProfit: 992378650000,
        Revenue: 1494243284000
      })
    ],
    BalanceSheet: [
      ...statement('2026-06-30', { [owner]: 6432518334000 }),
      ...statement('2026-09-30', {
        [owner]: 6997901424000,
        TotalAssets: 10052887514000,
        Liabilities: 3009660084000
      })
    ],
    MonthRevenue: [
      revenue(2025, 11, 343613802000, '2025-12-01'),
      revenue(2026, 11, 561906541000, '2026-12-01', '2026-12-10')
    ],
    CashFlowsStatement: [
      ...statement('2026-06-30', { CashFlowsFromOperatingActivities: 1482341242000 }),
      ...statement('2026-09-30', { CashFlowsFromOperatingActivities: 2402116725000 })
    ],
    Dividend: [
      cash('2026-06-17', '2026-07-09', 6.00003573, 0),
      cash('2026-09-22', '2026-10-08', 7.00000137, 0),
      cash('2026-12-16', '2027-01-07', 7.00000137, 0)
    ]
  })
  const { items, warning, source } = await fetchFundamentals(stock, options)
  assert.equal(source, 'FinMind')
  assert.equal(warning, '')
  assert.equal(calls.length, 6)
  assert.equal(new Set(calls.map((c) => c.key)).size, 6)
  for (const { params } of calls) {
    assert.equal(params.get('data_id'), stock.code)
    assert.equal(params.get('end_date'), options.expectedDate)
  }
  assert.deepEqual(
    items.map(({ label, value, date }) => [label, value, date]),
    [
      ['每股盈餘 EPS', '29.43 元／股', '2026-09-30'],
      ['本益比 P/E', '21.83 倍', '2026-12-22'],
      ['股價淨值比 P/B', '7.95 倍', '2026-12-22'],
      ['股東權益報酬率 ROE', '11.36%', '2026-09-30'],
      ['月營收年增率', '63.53%', '2026-11'],
      ['毛利率', '66.41%', '2026-09-30'],
      ['營業現金流', '24,021.17 億元', '2026-09-30'],
      ['現金股利', '7.00 元／股', '2026-10-08'],
      ['負債比率', '29.94%', '2026-09-30']
    ]
  )
  assert.match(items[7].note, /2026-07-09/)
  assert.match(items[6].note, /累計/)
  assert.match(items[3].note, /未年化/)
})

test('第一季 ROE 使用上年度十二月底權益，股利依發放日合計兩種現金來源', async (t) => {
  mock(t, {
    FinancialStatements: statement('2026-03-31', { EPS: -1.25, [owner]: -15 }),
    BalanceSheet: [
      ...statement('2025-12-31', { [owner]: 200 }),
      ...statement('2026-03-31', { [owner]: 100 })
    ],
    Dividend: [cash('2026-09-01', '2026-10-02', 0.75, 0.25)]
  })
  const { items } = await fetchFundamentals(stock, options)
  assert.deepEqual(
    items.map((item) => item.value),
    ['-1.25 元／股', '-10.00%', '1.00 元／股']
  )
})

test('不拿缺漏季度替代前一季，不用零分母、無效日期、其他公司或尚未入庫的月報', async (t) => {
  mock(t, {
    FinancialStatements: [
      ...statement('2026-09-30', { Revenue: 0, GrossProfit: 1, [owner]: 10, EPS: null }),
      { date: '2026-09-30', stock_id: '2317', type: 'EPS', value: 38 },
      { date: '2026-09-31', type: 'EPS', value: 38 }
    ],
    BalanceSheet: [
      ...statement('2026-03-31', { [owner]: 75 }),
      ...statement('2026-09-30', { [owner]: 100, TotalAssets: 0, Liabilities: 10 })
    ],
    MonthRevenue: [revenue(2025, 11, 200, '2025-12-01'), revenue(2026, 11, 240, '2026-12-01', '2026-12-23')],
    PER: [{ date: '2026-12-22', PER: 0, PBR: '-' }],
    Dividend: [cash('2026-07-01', '2026-08-02', 1, null)]
  })
  const { items, warning } = await fetchFundamentals(stock, options)
  assert.deepEqual(items, [])
  assert.match(warning, /沒有可核實/)
})

test('部分 API 失敗仍顯示其餘真實數據，零值及小額負現金流不省略', async (t) => {
  mock(t, {
    PER: [{ date: '2026-12-21', PER: 11, PBR: 0 }],
    FinancialStatements: statement('2026-09-30', { EPS: 0 }),
    BalanceSheet: new Error('network'),
    MonthRevenue: Response.json({ status: 200, data: 'invalid' }),
    CashFlowsStatement: statement('2026-09-30', { CashFlowsFromOperatingActivities: -999 })
  })
  const { items, warning } = await fetchFundamentals(stock, options)
  assert.deepEqual(
    items.map((item) => item.value),
    ['0.00 元／股', '11.00 倍', '-999 元']
  )
  assert.match(warning, /資產負債表/)
  assert.match(warning, /月營收/)
  assert.match(warning, /預期交易日/)
})

test('並行上限兩個，切換股票取消後不再送出剩餘請求', async (t) => {
  const controller = new AbortController()
  let count = 0
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    count++
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const job = fetchFundamentals(stock, { ...options, signal: controller.signal })
  controller.abort()
  await assert.rejects(job, { name: 'AbortError' })
  assert.equal(count, 2)
})

test('ETF、特別股、指數及無效日期不觸發個股財報請求', async (t) => {
  const calls = mock(t, {})
  for (const code of ['0050', '00631L', '2887Z1', 'TAIEX']) {
    const result = await fetchFundamentals({ code }, options)
    assert.deepEqual(result.items, [])
  }
  await assert.rejects(fetchFundamentals(stock, { expectedDate: '2026-02-30' }), /交易日/)
  assert.equal(calls.length, 0)
})
