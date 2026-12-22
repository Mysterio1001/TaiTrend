import { comparablePrices } from './prices.js'
import { indicators } from './indicators.js'
import { classifyProduct, productRisk } from './products.js'
import { signals } from './signals.js'
import { strategies } from './strategies.js'

export { maSeries } from './indicators.js'
export { classifyProduct }

function unavailable(a) {
  const reasonCodes = [],
    reasons = []
  if (a.comparableCount < a.strategy.minDays) {
    if (a.discontinuity) {
      reasonCodes.push('PRICE_DISCONTINUITY')
      reasons.push(a.dataNote)
    }
    reasonCodes.push('SHORT_HISTORY')
    reasons.push(
      `目前有 ${a.comparableCount} 筆可比收盤價，${a.strategy.name}需要 ${a.strategy.minDays} 筆，還差 ${a.strategy.minDays - a.comparableCount} 筆。`
    )
  } else if (!a.indicatorsReady) {
    reasonCodes.push('VOLUME_UNAVAILABLE')
    reasons.push(a.volRatio === 0 ? '最新交易日成交量為零。' : '成交量資料不完整或前 20 日平均成交量為零。')
  }
  if (a.restricted) {
    reasonCodes.push('PRODUCT_RESTRICTED')
    reasons.push(a.product + ' 不適用一般股票的進出場策略。')
  }
  return {
    plain: reasons.join('') + '暫不提供評分與進出場訊號。',
    entryText: '暫不提供進場參考。',
    exitText: '暫不提供出場參考。',
    signal: a.indicatorsReady ? '僅顯示指標' : '資料不足',
    signalKey: 'neutral',
    score: null,
    trend: '未判定',
    trendKey: 'flat',
    reasonCodes,
    reasons
  }
}

// rows 已按交易日升序排列。所有畫面使用同一份結果，不再推導另一套進出場條件。
export function analyze(code, rows, info = { code, name: code }, mode = 'swing') {
  if (!rows?.length) return null
  if (typeof mode !== 'string' || !Object.hasOwn(strategies, mode)) mode = 'swing'
  const strategy = strategies[mode]
  const product = classifyProduct(info)
  const restricted = ['槓桿 ETF', '反向 ETF', '期貨 ETF'].includes(product)
  const prices = comparablePrices(rows)
  const stats = indicators(rows, prices, strategy)
  const indicatorsReady = prices.comparableCount >= strategy.minDays && stats.volRatio > 0
  const a = {
    mode,
    strategy,
    code,
    rows,
    info,
    product,
    date: rows.at(-1).date,
    riskText: productRisk(product) + strategy.risk,
    restricted,
    indicatorsReady,
    ready: indicatorsReady && !restricted,
    ...prices,
    ...stats
  }
  return { ...a, ...(a.ready ? signals(a) : unavailable(a)) }
}
