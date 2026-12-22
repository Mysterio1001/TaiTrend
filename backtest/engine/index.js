import { costModel, sizeOrder, unavailableReason } from './orders.js'

export { unavailableReason }

const holdingLimit = { shortTerm: 10, swing: 60, longTerm: 240 }
const positive = (n) => Number.isFinite(n) && n > 0

function validate({ mode, variant, ranking, calendar, capital, slots, allocation, lotSize, maxDays }) {
  if (mode !== 'buyHold' && !Object.hasOwn(holdingLimit, mode)) throw new RangeError('未知投資週期')
  if (!['A', 'B'].includes(variant)) throw new RangeError('未知策略版本')
  if (!['score', 'code'].includes(ranking)) throw new RangeError('未知排名方式')
  if (!positive(capital) || !positive(allocation) || allocation > 1)
    throw new RangeError('初始資金或配置比例無效')
  for (const n of [slots, lotSize, ...(mode === 'buyHold' ? [] : [maxDays])]) {
    if (!Number.isSafeInteger(n) || n <= 0) throw new RangeError('持股上限、交易單位與持倉日數須為正整數')
  }
  if (!calendar.length || calendar.some((day, i) => i && day <= calendar[i - 1])) {
    throw new RangeError('回測交易日須嚴格遞增且不可為空')
  }
}

// 每舊股的現金、退還股款及換股比例均於除權息日開盤前入帳，當天買入者無權領取。
function applyAction(position, row) {
  if (!row) return 0
  const { dividend = 0, capitalReturn = 0, split = 1 } = row
  if (
    (row.nonComparable && !positive(row.adjustedClose)) ||
    !positive(split) ||
    ![dividend, capitalReturn].every((amount) => Number.isFinite(amount) && amount >= 0)
  ) {
    throw new Error(position.code + ' ' + row.date + ' 公司行動未核實，無法計算持倉損益')
  }
  const cash = position.shares * (dividend + capitalReturn)
  position.dividends += position.shares * dividend
  position.capitalReturn += position.shares * capitalReturn
  position.shares *= split
  position.mark = (position.mark - dividend - capitalReturn) / split
  return cash
}

function summarize(position, mark, exitCosts) {
  const { shares, dividends, capitalReturn, invested } = position
  // 捨去浮點尾差，避免理論損益為零的換股交易被歸入勝負。
  const profit = Number(
    (shares * mark + dividends + capitalReturn - invested - (exitCosts?.fees || 0)).toFixed(8)
  )
  const { entryCosts, ...details } = position
  return {
    ...details,
    mark,
    profit,
    returnPct: (profit / invested) * 100,
    commission: entryCosts.commission + (exitCosts?.commission || 0),
    tax: exitCosts?.tax || 0,
    slippage: entryCosts.slippage + (exitCosts?.slippage || 0),
    fees: entryCosts.fees + (exitCosts?.fees || 0)
  }
}

function exitReason(signal, held, mode, variant, maxDays) {
  if (mode === 'buyHold') return null
  if (signal?.signalKey === 'weak') return 'weak'
  if (signal?.signalKey === 'exit' && (mode !== 'longTerm' || variant === 'A')) return 'exit'
  return held >= maxDays ? 'maxDays' : null
}

export function simulate({
  histories,
  signals = {},
  calendar,
  start = calendar[0],
  end = calendar.at(-1),
  mode = 'swing',
  variant = 'B',
  cost = 'standard',
  capital = 1_000_000,
  slots = 10,
  allocation = 0.1,
  ranking = 'score',
  maxDays = holdingLimit[mode],
  discount = 1,
  minFee = 20,
  lotSize = 1000
}) {
  validate({ mode, variant, ranking, calendar, capital, slots, allocation, lotSize, maxDays })
  const charges = costModel(cost, discount, minFee)
  const days = calendar.filter((date) => date >= start && date <= end)
  if (!days.length) throw new RangeError('此期間沒有交易日')
  const codes = Object.keys(histories).sort()
  const buyHold = mode === 'buyHold'
  if (buyHold && codes.length !== 1) throw new RangeError('買進持有基準只接受單一標的')
  const quotes = new Map()
  const previous = new Map()
  for (const code of codes) {
    const rows = new Map()
    for (const row of histories[code]) {
      if (row.date < days[0]) {
        if (positive(row.close)) previous.set(code, row.close)
      } else if (row.date <= end) {
        if (rows.has(row.date)) throw new Error(code + ' 重複交易日 ' + row.date)
        rows.set(row.date, row)
      }
    }
    quotes.set(code, rows)
  }

  const positions = new Map()
  const trades = []
  const equity = []
  const skipped = []
  let cash = capital
  let buys = []
  const costs = { commission: 0, tax: 0, slippage: 0 }
  function recordCosts(order) {
    costs.commission += order.commission
    costs.tax += order.tax
    costs.slippage += order.slippage
  }

  for (const [i, date] of days.entries()) {
    const rowOf = (code) => quotes.get(code).get(date)
    // 昨收時尚未取得今日賣款與股息。開盤買單僅能動用原有現金。
    let buyingPower = cash
    for (const [code, pos] of positions) {
      const row = rowOf(code)
      cash += applyAction(pos, row)
      if (!pos.exitReason) continue
      const reason =
        unavailableReason(code, row, previous.get(code), 'sell') ||
        (row.volume < pos.shares - 1e-7 ? 'over-volume' : null)
      if (reason) {
        skipped.push({ code, date, side: 'sell', reason, signalDate: pos.exitSignalDate })
        continue // 賣單延至下一個可成交開盤，仍保留原始出場原因
      }
      const amount = pos.shares * row.open
      const fees = charges(code, amount, 'sell')
      recordCosts(fees)
      cash += amount - fees.fees
      trades.push({ ...summarize(pos, row.open, fees), exitDate: date, exitPrice: row.open })
      positions.delete(code)
    }

    // 買進持有基準採首個可成交開盤，用同一套交易單位與成本，以全額現金一次投入。
    if (buyHold) buys = positions.size ? [] : [{ code: codes[0], signalDate: null, entrySignal: 'buyHold' }]
    for (const order of buys) {
      const { code, signalDate } = order
      const row = rowOf(code)
      const reason = unavailableReason(code, row, previous.get(code), 'buy')
      if (reason) {
        skipped.push({ code, date, side: 'buy', reason, signalDate })
        continue
      }
      const shares = buyHold ? sizeOrder(code, row.open, buyingPower, lotSize, charges) : order.shares
      const amount = shares * row.open
      const entryCosts = charges(code, amount, 'buy')
      const invested = amount + entryCosts.fees
      if (!shares || invested > buyingPower) {
        skipped.push({
          code,
          date,
          side: 'buy',
          reason: shares ? 'insufficient-cash' : 'below-lot',
          signalDate
        })
        continue
      }
      buyingPower -= invested
      // 委託量在昨收已固定。全日成交量僅供事後否決不可能的全額成交，不重新選股，
      // 不把未成交釋放的資金用在當日其他開盤買單。賣單則延至下一可成交開盤。
      if (row.volume < shares) {
        skipped.push({ code, date, side: 'buy', reason: 'over-volume', signalDate })
        continue
      }
      cash -= invested
      recordCosts(entryCosts)
      positions.set(code, {
        ...order,
        entryDate: date,
        entryPrice: row.open,
        entryShares: shares,
        shares,
        invested,
        entryCosts,
        mark: row.open,
        dividends: 0,
        capitalReturn: 0,
        holdingDays: 0
      })
    }

    // 每日以原始收盤估值。停牌延用前值，期末不補作平倉，未實現損益只計入淨值。
    let marketValue = 0,
      stale = 0
    for (const [code, pos] of positions) {
      const row = rowOf(code)
      if (positive(row?.close) && row.volume !== 0 && !row.suspended) pos.mark = row.close
      else stale++
      marketValue += pos.shares * pos.mark
      pos.holdingDays++
      if (!pos.exitReason) {
        const signal = signals[code]?.[date]
        const reason = exitReason(
          signal?.ready === false ? null : signal,
          pos.holdingDays,
          mode,
          variant,
          maxDays
        )
        if (reason) {
          pos.exitReason = reason
          pos.exitSignalDate = date
        }
      }
    }
    const value = cash + marketValue
    equity.push({ date, value, cash, exposure: value ? marketValue / value : 0, stale })
    for (const code of codes) {
      const row = rowOf(code)
      if (positive(row?.close) && row.volume !== 0 && !row.suspended) previous.set(code, row.close)
    }
    if (buyHold || i === days.length - 1) continue

    // 只使用訊號日可得的收盤、權益和餘額。尚未成交的賣單不釋放名額。
    const candidates = codes.filter((code) => {
      const signal = signals[code]?.[date]
      return !positions.has(code) && signal?.signalKey === 'entry' && signal.ready !== false
    })
    if (ranking === 'score') {
      candidates.sort((a, b) => (signals[b][date].score ?? 0) - (signals[a][date].score ?? 0))
    }
    buys = []
    let available = cash
    for (const code of candidates) {
      const row = rowOf(code)
      const budget = Math.min(value * allocation, available)
      const shares = positive(row?.close) ? sizeOrder(code, row.close, budget, lotSize, charges) : 0
      let reason
      if (positions.size + buys.length >= slots) reason = 'slots-full'
      else if (!positive(row?.close)) reason = 'no-close'
      else if (row.volume === 0 || row.suspended) reason = 'suspended'
      else if (!shares) reason = available < value * allocation ? 'insufficient-cash' : 'below-lot'
      if (reason) {
        skipped.push({ code, date, side: 'buy', reason, signalDate: date })
        continue
      }
      const amount = shares * row.close
      available -= amount + charges(code, amount, 'buy').fees
      const { score, signal, reasonCodes } = signals[code][date]
      buys.push({ code, shares, signalDate: date, entryScore: score, entrySignal: signal, reasonCodes })
    }
  }

  return {
    equity,
    trades,
    skipped,
    openPositions: [...positions.values()].map((pos) => summarize(pos, pos.mark)),
    costs,
    totalCosts: costs.commission + costs.tax + costs.slippage
  }
}
