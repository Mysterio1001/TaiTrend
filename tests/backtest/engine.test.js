import test from 'node:test'
import assert from 'node:assert/strict'
import { simulate, unavailableReason } from '../../backtest/engine/index.js'

const calendar = ['2025-06-16', '2025-06-17', '2025-06-18', '2025-06-19', '2025-06-20', '2025-06-23']
const [d0, d1, d2, d3, d4, d5] = calendar
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-7, x + ' ≠ ' + y)
const quote = (price = 40) =>
  calendar.map((date) => ({
    date,
    open: price,
    high: price,
    low: price,
    close: price,
    volume: 2000000
  }))
const entry = (score = 70) => ({ signalKey: 'entry', signal: '突破帶量', score, reasonCodes: ['BREAKOUT'] })
const weak = { signalKey: 'weak' }
const exit = { signalKey: 'exit' }

function run(rows, daily, options = {}) {
  return simulate({ histories: { 2330: rows }, signals: { 2330: daily }, calendar, ...options })
}

function reconcile(result, initial = 1_000_000) {
  const positions = [...result.trades, ...result.openPositions]
  near(result.equity.at(-1).value, initial + positions.reduce((sum, p) => sum + p.profit, 0))
  near(
    result.totalCosts,
    positions.reduce((sum, p) => sum + p.fees, 0)
  )
  for (const row of result.equity) {
    assert.ok(row.cash >= 0)
    assert.ok(row.exposure >= 0 && row.exposure <= 1)
    near(row.value * (1 - row.exposure), row.cash)
  }
}

test('手算股票整張買賣，開盤成交價與滑價分開，稅和佣金捨去至元', () => {
  const rows = quote()
  rows[2].close = 41
  rows[3].open = 42
  const r = run(rows, { [d0]: entry(), [d1]: entry(), [d2]: weak })
  assert.equal(r.trades.length, 1)
  const trade = r.trades[0]
  assert.equal(trade.entryDate, d1)
  assert.equal(trade.exitDate, d3)
  assert.equal(trade.entryPrice, 40)
  assert.equal(trade.exitPrice, 42)
  assert.equal(trade.shares, 2000)
  assert.equal(trade.holdingDays, 2)
  assert.equal(trade.entrySignal, '突破帶量')
  assert.deepEqual(trade.reasonCodes, ['BREAKOUT'])
  // 買 80,000 + 114 + 40，賣 84,000 - 119 - 252 - 42。
  assert.deepEqual(r.costs, { commission: 233, tax: 252, slippage: 82 })
  assert.equal(trade.profit, 3433)
  near(trade.returnPct, (3433 / 80154) * 100)
  assert.equal(r.totalCosts, 567)
  assert.deepEqual(
    r.equity.map((day) => day.value),
    [1000000, 999846, 1001846, 1003433, 1003433, 1003433]
  )
  reconcile(r)
})

test('台股 ETF 賣出稅千分之一，折扣不得低於單筆最低費用，三種情境分開', () => {
  const histories = { '0050': quote(9) }
  const signals = { '0050': { [d0]: entry(), [d1]: exit } }
  for (const [cost, expected] of [
    ['ideal', 0],
    ['standard', 58],
    ['stress', 85]
  ]) {
    const r = simulate({ histories, signals, calendar, allocation: 0.01, discount: 0.6, cost })
    assert.equal(r.trades[0].shares, 1000)
    assert.equal(r.costs.tax, cost === 'ideal' ? 0 : 9)
    assert.equal(r.costs.commission, cost === 'ideal' ? 0 : 40)
    assert.equal(r.totalCosts, expected)
    assert.equal(r.trades[0].profit, 0 - expected)
    reconcile(r)
  }
  const half = run(quote(), { [d0]: entry(), [d1]: exit }, { discount: 0.5 })
  assert.equal(half.costs.commission, 114)
  assert.equal(half.costs.tax, 240)
})

test('除權息、減資退現日按舊持股分派，改股數後以原始開盤價賣出，不重算還原價', () => {
  const rows = quote()
  Object.assign(rows[1], { adjustedClose: 18 })
  Object.assign(rows[2], {
    split: 2,
    dividend: 1,
    capitalReturn: 3,
    open: 18,
    close: 18,
    adjustedClose: 18,
    nonComparable: true
  })
  const r = run(rows, { [d0]: entry(), [d1]: exit }, { cost: 'ideal' })
  const trade = r.trades[0]
  assert.equal(trade.entryShares, 2000)
  assert.equal(trade.shares, 4000)
  assert.equal(trade.dividends, 2000)
  assert.equal(trade.capitalReturn, 6000)
  assert.equal(trade.exitPrice, 18)
  assert.equal(trade.profit, 0)
  reconcile(r)
})

test('買進當天沒有股息請求權，反分割與退還股款後按新股數保留期末未實現損益', () => {
  const rows = quote()
  rows[1].dividend = 1
  Object.assign(rows[2], { split: 0.5, capitalReturn: 5 })
  for (const r of rows.slice(2)) Object.assign(r, { open: 70, close: 72 })
  const result = run(rows, { [d0]: entry() }, { cost: 'ideal' })
  const p = result.openPositions[0]
  assert.equal(result.trades.length, 0)
  assert.equal(p.dividends, 0)
  assert.equal(p.capitalReturn, 10000)
  assert.equal(p.shares, 1000)
  assert.equal(p.profit, 2000)
  reconcile(result)
})

test('未核實事件不得靜默穿越，買入前跳過，持有中停止回測', () => {
  const rows = quote()
  rows[2].nonComparable = true
  const r = run(rows, { [d1]: entry() })
  assert.equal(r.skipped[0].reason, 'unverified-action')
  assert.throws(() => run(rows, { [d0]: entry() }), /公司行動未核實/)
  rows[2].nonComparable = false
  rows[2].split = 0
  assert.throws(() => run(rows, { [d0]: entry() }), /公司行動未核實/)
})

test('不以當日高低、收盤及未來訊號決定買入，隔日跳空也不會重算下單股數', () => {
  const rows = quote(48)
  rows[1].open = 52
  rows[1].close = 49
  const first = run(rows, { [d0]: entry() }, { end: d1 })
  Object.assign(rows[1], { high: 999, low: 10, close: 51 })
  Object.assign(rows[4], { split: 2, dividend: 1, adjustedClose: 50 })
  const later = run(rows, { [d0]: entry(), [d1]: weak, [d4]: entry() })
  const a = first.openPositions[0]
  const b = later.trades[0]
  assert.equal(a.entryShares, 2000)
  assert.equal(a.invested, b.invested)
  assert.equal(b.entryShares, 2000)
  assert.equal(b.entryDate, d1)
  assert.equal(b.exitDate, d2)
  assert.equal(first.equity[1].cash, later.equity[1].cash)
  assert.equal(first.equity[0].exposure, 0)
  reconcile(first)
  reconcile(later)
})

test('開盤達漲停不追價，下單當天缺價或停牌取消，次日不自行重下', () => {
  for (const [patch, reason] of [
    [{ open: 44 }, 'limit-up'],
    [{ open: null }, 'no-open'],
    [{ volume: 0 }, 'suspended']
  ]) {
    const rows = quote()
    Object.assign(rows[1], patch)
    const r = run(rows, { [d0]: entry() })
    assert.equal(r.skipped[0].reason, reason)
    assert.equal(r.openPositions.length, 0)
    assert.equal(r.totalCosts, 0)
    reconcile(r)
  }
  // 50.5 × 1.1 = 55.55，股票跳動 0.1，ETF 跳動 0.05。
  assert.equal(unavailableReason('2330', { open: 55.5 }, 50.5, 'buy'), 'limit-up')
  assert.equal(unavailableReason('0050', { open: 55.5 }, 50.5, 'buy'), null)
  assert.equal(unavailableReason('0050', { open: 55.55 }, 50.5, 'buy'), 'limit-up')
  assert.equal(unavailableReason('2330', { open: 1095 }, 997, 'buy'), 'limit-up')
  assert.equal(unavailableReason('2330', { open: 550 }, 500, 'buy'), 'limit-up')
  assert.equal(unavailableReason('2330', { open: 44 }, 40, 'sell'), null)
})

test('跌停賣單與缺漏停牌日依序順延，延用上次估值且記錄原始出場原因', () => {
  const rows = quote()
  Object.assign(rows[2], { open: 36, close: 37 })
  rows.splice(3, 1)
  const r = run(rows, { [d0]: entry(), [d1]: exit, [d2]: entry() })
  assert.deepEqual(
    r.skipped.map((s) => s.reason),
    ['limit-down', 'no-open']
  )
  assert.equal(r.trades[0].exitDate, d4)
  assert.equal(r.trades[0].exitSignalDate, d1)
  assert.equal(r.trades[0].holdingDays, 3)
  assert.equal(r.equity[3].value, r.equity[2].value)
  assert.equal(r.equity[3].stale, 1)
  reconcile(r)
})

test('無有效訊號時不買賣，停牌與缺價日不採用無成交的帳面新價', () => {
  const rows = quote()
  Object.assign(rows[2], { close: 80, volume: 0 })
  const a = run(rows, { [d0]: { ...entry(), ready: false }, [d2]: entry() })
  assert.equal(a.openPositions.length, 0)
  assert.equal(a.skipped[0].reason, 'suspended')
  const b = run(rows, { [d0]: entry(), [d1]: { ...weak, ready: false } })
  assert.equal(b.trades.length, 0)
  assert.equal(b.equity[2].value, b.equity[1].value)
  assert.equal(b.equity[2].stale, 1)
  rows[1].close = null
  assert.equal(run(rows, { [d1]: entry() }).skipped[0].reason, 'no-close')
})

test('短線、波段、長期 A 遇過熱離場，長期 B 保留到偏弱。到期在下一開盤賣出', () => {
  const daily = { [d0]: entry(), [d1]: exit, [d3]: weak }
  for (const mode of ['shortTerm', 'swing', 'longTerm']) {
    const r = run(quote(), daily, { mode, variant: 'A' })
    assert.equal(r.trades[0].exitDate, d2)
    assert.equal(r.trades[0].exitReason, 'exit')
  }
  const b = run(quote(), daily, { mode: 'longTerm' })
  assert.equal(b.trades[0].exitDate, d4)
  assert.equal(b.trades[0].exitReason, 'weak')
  const deadline = run(quote(), daily, { mode: 'longTerm', maxDays: 2 })
  assert.equal(deadline.trades[0].exitDate, d3)
  assert.equal(deadline.trades[0].exitReason, 'maxDays')
  const last = run(quote(), { [d0]: entry(), [d5]: weak }, { maxDays: 5 })
  assert.equal(last.trades.length, 0)
  assert.equal(last.openPositions[0].holdingDays, 5)
})

test('同日按分數或代號排隊，同分先取代號小者，當日賣出未成交前不釋放名額', () => {
  const histories = { 2330: quote(), 1101: quote(), '0050': quote() }
  const signals = {
    '0050': { [d0]: entry(40) },
    1101: { [d0]: entry(80), [d1]: exit },
    2330: { [d0]: entry(80), [d1]: entry(95), [d2]: entry(65) }
  }
  const r = simulate({ histories, signals, calendar, slots: 1 })
  assert.equal(r.trades[0].code, '1101')
  assert.equal(r.openPositions[0].code, '2330')
  assert.equal(r.openPositions[0].entryDate, d3)
  assert.deepEqual(
    r.skipped.map((s) => s.reason),
    ['slots-full', 'slots-full', 'slots-full']
  )
  reconcile(r)
  const alternate = simulate({ histories, signals, calendar, slots: 1, ranking: 'code' })
  assert.equal(alternate.openPositions[0].code, '0050')
})

test('配置不足一張不買，跳空超過可用現金整單取消，禁止同日用賣出款挪用額度', () => {
  const tooLarge = run(quote(100), { [d0]: entry() })
  assert.equal(tooLarge.skipped[0].reason, 'below-lot')
  const rows = quote(49)
  rows[1].open = 51
  const gap = run(rows, { [d0]: entry() }, { capital: 100000, allocation: 1 })
  assert.equal(gap.skipped[0].reason, 'insufficient-cash')
  assert.equal(gap.openPositions.length, 0)
  reconcile(gap, 100000)
  const r = simulate({
    histories: { 2330: quote(49), 1101: quote(40) },
    calendar,
    capital: 100000,
    allocation: 1,
    signals: { 2330: { [d0]: entry(), [d1]: weak }, 1101: { [d1]: entry(), [d2]: entry() } }
  })
  assert.equal(r.openPositions[0].entryDate, d3)
  assert.equal(r.skipped[0].reason, 'insufficient-cash')
  reconcile(r, 100000)
})

test('買進持有採測試區間第一個有效開盤，全額整張投入，股利不再投入，期末不強賣', () => {
  const rows = quote(40)
  rows[1].open = null
  rows[3].dividend = 2
  const r = run(rows, { [d2]: exit }, { mode: 'buyHold', start: d1, end: d4, cost: 'ideal' })
  const p = r.openPositions[0]
  assert.equal(r.equity.length, 4)
  assert.equal(p.entryDate, d2)
  assert.equal(p.shares, 25000)
  assert.equal(p.dividends, 50000)
  assert.equal(r.equity.at(-1).cash, 50000)
  assert.equal(r.trades.length, 0)
  reconcile(r)
})

test('交易日不可重複，無效輸入不得靜默執行', () => {
  for (const invalid of [
    { cost: 'never' },
    { mode: 'zero' },
    { variant: 'C' },
    { ranking: 'random' },
    { lotSize: 0 },
    { capital: 0 },
    { allocation: 2 },
    { minFee: -1 },
    { discount: 1.1 },
    { maxDays: -1 },
    { calendar: [d0, d0] },
    { start: d2, end: d0 }
  ])
    assert.throws(() => run(quote(), {}, invalid), RangeError)
  assert.throws(() => run([...quote(), quote()[2]], {}), /重複交易日/)
  assert.throws(() => run(quote(), {}, { mode: 'buyHold', histories: {} }), /單一標的/)
})

test('全日量不足時不能假設整筆成交，買單取消、賣單次日重試', () => {
  const rows = quote()
  rows[1].volume = 1000
  const missed = run(rows, { [d0]: entry() })
  assert.equal(missed.skipped[0].reason, 'over-volume')
  assert.equal(missed.equity.at(-1).value, 1000000)
  rows[1].volume = 2000
  rows[2].volume = 1000
  const delayed = run(rows, { [d0]: entry(), [d1]: weak })
  assert.equal(delayed.skipped[0].reason, 'over-volume')
  assert.equal(delayed.trades[0].exitDate, d3)
  reconcile(delayed)
})
