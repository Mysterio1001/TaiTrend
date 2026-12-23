import { comparablePrices } from './prices.js'
import { indicators } from './indicators.js'
import { classifyProduct, productRisk } from './products.js'
import { signals } from './signals.js'
import { strategies } from './strategies.js'

export { maSeries } from './indicators.js'
export { classifyProduct }

function volumeIssue(rows) {
  if (rows.at(-1).volume === 0) return '最新交易日成交量為零'
  const missing = rows.slice(-21).filter(({ volume }) => !Number.isFinite(volume) || volume < 0).length
  return missing ? `成交量缺 ${missing} 筆` : '前 20 日均量為零'
}

function unavailable(a) {
  const reasonCodes = [],
    reasons = []
  let dataHint = ''
  if (a.comparableCount < a.strategy.minDays) {
    const missing = a.strategy.minDays - a.comparableCount
    dataHint = `收盤價還差 ${missing} 筆`
    if (a.discontinuity) {
      reasonCodes.push('PRICE_DISCONTINUITY')
      // 最近一段可比行情的第一天，才是目前阻礙分析的分界。
      const start = a.comparableCount ? a.rows.at(-a.comparableCount) : null
      if (!start) {
        dataHint = '缺少最新收盤價'
        reasons.push('最新交易日缺少有效收盤價。')
      } else {
        dataHint = start.adjustmentPending ? '除權息或分割資料待確認' : '前後價格無法比較'
        reasons.push(`${dataHint}，目前只能使用 ${start.date} 起的收盤價。`)
      }
    }
    reasonCodes.push('SHORT_HISTORY')
    reasons.push(
      `${a.strategy.name}需要 ${a.strategy.minDays} 筆收盤價，目前有 ${a.comparableCount} 筆可用，還差 ${missing} 筆。`
    )
  } else if (!a.indicatorsReady) {
    reasonCodes.push('VOLUME_UNAVAILABLE')
    dataHint = volumeIssue(a.rows)
    reasons.push(dataHint + '。')
  }
  if (a.restricted) {
    reasonCodes.push('PRODUCT_RESTRICTED')
    reasons.push(a.product + ' 不適用一般股票的進出場策略。')
  }
  return {
    dataHint,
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
