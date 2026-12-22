// 一般股票及台股股票型 ETF 的整股交易單位。價差模型按原始開盤成交額另計。
const brokerRate = 0.001425
const slippageRate = { ideal: 0, standard: 0.0005, stress: 0.002 }
const isETF = (code) => code.startsWith('00')
const positive = (value) => Number.isFinite(value) && value > 0

export function costModel(cost, discount, minFee) {
  if (!Object.hasOwn(slippageRate, cost)) throw new RangeError('未知成本情境')
  if (!positive(discount) || discount > 1) throw new RangeError('手續費折扣須大於 0 且不超過 1')
  if (!Number.isFinite(minFee) || minFee < 0) throw new RangeError('最低手續費不得為負')
  function charges(code, amount, side) {
    if (cost === 'ideal') return { commission: 0, tax: 0, slippage: 0, fees: 0 }
    // 每筆委託獨立計算。示範採無條件捨去至整元，實際折扣與最低收費由券商決定。
    const commission = Math.max(minFee, Math.floor(amount * brokerRate * discount + 1e-8))
    const tax = side === 'sell' ? Math.floor(amount * (isETF(code) ? 0.001 : 0.003) + 1e-8) : 0
    const slippage = amount * slippageRate[cost]
    return { commission, tax, slippage, fees: commission + tax + slippage }
  }
  return charges
}

function tick(code, price) {
  if (isETF(code)) return price < 50 ? 0.01 : 0.05
  if (price < 10) return 0.01
  if (price < 50) return 0.05
  if (price < 100) return 0.1
  if (price < 500) return 0.5
  return price < 1000 ? 1 : 5
}

// 僅依開盤時能取得的參考價與公司行動推算漲跌停，絕不以日內最高、最低或收盤推斷開盤排隊狀況。
export function unavailableReason(code, row, previousClose, side) {
  if (!row || !positive(row.open)) return 'no-open'
  if (row.volume === 0 || row.suspended) return 'suspended'
  if (row.nonComparable && !positive(row.adjustedClose)) return 'unverified-action'
  const reference =
    row.referencePrice ?? (previousClose - (row.dividend ?? 0) - (row.capitalReturn ?? 0)) / (row.split ?? 1)
  if (!positive(reference)) return null
  const limit = reference * (side === 'buy' ? 1.1 : 0.9)
  const step = tick(code, limit)
  const upper = Math.floor(limit / step + 1e-8) * step
  const lower = Math.ceil(limit / step - 1e-8) * step
  if (side === 'buy' && row.open >= Math.max(upper, reference + step) - 1e-8) return 'limit-up'
  if (side === 'sell' && row.open <= Math.min(lower, reference - step) + 1e-8) return 'limit-down'
  return null
}

// 計入最低手續費後找出可負擔的最大整張數。
export function sizeOrder(code, price, budget, lotSize, charges) {
  let high = Math.floor(budget / (price * lotSize))
  if (!Number.isSafeInteger(high)) throw new RangeError('委託張數超出可計算範圍')
  let low = 0
  while (low < high) {
    const lots = Math.ceil((low + high) / 2)
    const amount = lots * lotSize * price
    if (amount + charges(code, amount, 'buy').fees <= budget) low = lots
    else high = lots - 1
  }
  return low * lotSize
}
