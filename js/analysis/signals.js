// 摘要、圖卡與明細共用同一次判斷。門檻只定義於此，乖離以百分點表示。
const rules = {
  hot: 72,
  cold: 32,
  extended: 9,
  nearMA: 2,
  minRSI: 40,
  maxRSI: 66,
  volume: 1.3,
  nearHigh: 0.005
}

function trendOf({ price, ma5, ma20, ma60 }) {
  if (price > ma20 && ma20 >= ma60) return { trend: '上升趨勢', trendKey: 'up' }
  if (price > ma20 && price > ma5) return { trend: '短線反彈修復', trendKey: 'up' }
  if (price < ma20 && price < ma5) return { trend: '下降趨勢', trendKey: 'down' }
  if (price < ma20) return { trend: '月線下整理', trendKey: 'flat' }
  return { trend: '盤整整理', trendKey: 'flat' }
}

function scoreOf(a) {
  const cap = (value, limit) => Math.max(-limit, Math.min(limit, value))
  let score = 50
  score += Math.sign(a.price - a.ma20) * 12
  score += a.ma20 > a.ma60 ? 10 : a.ma20 < a.ma60 ? -6 : 0
  score += Math.sign(a.ma5 - a.ma20) * 6
  score += cap((a.rsi - 50) * 0.35, 10)
  score += cap(a.ret20 * 0.5, 8)
  if (a.volRatio >= rules.volume && a.change !== null) score += Math.sign(a.change) * 5
  return Math.max(4, Math.min(96, Math.round(score)))
}

const fmt = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format

function describe(a) {
  const high = a.price > a.priorHigh20
  const strongVolume = a.volRatio >= rules.volume
  const nearHigh = !high && a.hi20 > a.lo20 && a.price >= a.priorHigh20 * (1 - rules.nearHigh)
  const heat = {}
  if (a.rsi >= rules.hot) heat.HIGH_RSI = 'RSI ' + fmt(a.rsi) + ' 達過熱門檻 ' + rules.hot
  if (a.bias20 >= rules.extended)
    heat.HIGH_BIAS = '收盤高出月線 ' + fmt(a.bias20) + '%，達乖離門檻 ' + rules.extended + '%'

  const compare = (x, y) => (x > y ? '高於' : x < y ? '低於' : '等於')
  const reasons = [
    '收盤 ' +
      fmt(a.price) +
      ' ' +
      compare(a.price, a.ma20) +
      '月線 ' +
      fmt(a.ma20) +
      '，月線' +
      compare(a.ma20, a.ma60) +
      '季線 ' +
      fmt(a.ma60) +
      '。',
    'RSI ' + fmt(a.rsi) + '，月線乖離 ' + fmt(a.bias20) + '%。',
    '成交量為前 20 日均量的 ' +
      fmt(a.volRatio) +
      ' 倍，' +
      (strongVolume ? '達到 ' : '未達 ') +
      rules.volume +
      ' 倍放量門檻。'
  ]
  if (high) reasons.push('收盤突破前 20 日最高收盤 ' + fmt(a.priorHigh20) + '。')
  if (nearHigh) reasons.push('接近前 20 日最高收盤 ' + fmt(a.priorHigh20) + '，尚未突破。')
  return { heat, high, nearHigh, strongVolume, reasons }
}

function decision(a, trendKey, facts) {
  const { heat, high, strongVolume, nearHigh } = facts
  const watch = '目前未達過熱門檻，後續可留意收盤與月線的相對位置。'
  const aboveMA = '收盤高於月線 ' + fmt(a.ma20)
  const reasonCodes = Object.keys(heat)
  if (reasonCodes.length) {
    const explanation = Object.values(heat).join('，且')
    return {
      signal: '過熱留意出場',
      signalKey: 'exit',
      reasonCodes,
      plain: explanation + '。需留意價格回落風險。',
      entryText: '過熱條件仍成立，暫不列為進場觀察。',
      exitText: explanation + '。若有持股，可依自身成本與風險承受度評估部位。'
    }
  }
  if (a.price < a.ma20) {
    return {
      signal: '趨勢偏弱',
      signalKey: 'weak',
      reasonCodes: ['BELOW_MA20'],
      plain: '收盤低於月線 ' + fmt(a.ma20) + '，先觀察能否站回月線。',
      entryText: '目前不列為進場觀察，等' + aboveMA + ' 再重新判斷。',
      exitText: '收盤已低於月線，若有持股，可重新檢視可承受的風險。'
    }
  }
  if (high && strongVolume) {
    return {
      signal: '突破帶量',
      signalKey: 'entry',
      reasonCodes: ['BREAKOUT', 'HIGH_VOLUME'],
      plain: '收盤突破前 20 日最高收盤 ' + fmt(a.priorHigh20) + '，成交量也達到放量門檻。',
      entryText: '觀察後續收盤能否維持在前高 ' + fmt(a.priorHigh20) + ' 之上，突破後仍有回落風險。',
      exitText: watch
    }
  }
  if (a.rsi <= rules.cold && a.price > a.ma20) {
    return {
      signal: '跌深留意反彈',
      signalKey: 'entry',
      reasonCodes: ['LOW_RSI', 'ABOVE_MA20'],
      plain: 'RSI ' + fmt(a.rsi) + ' 低於或等於 ' + rules.cold + '，但' + aboveMA + '，可觀察反彈。',
      entryText: '留意後續收盤能否保持在月線 ' + fmt(a.ma20) + ' 之上。RSI 偏低不保證反彈。',
      exitText: watch
    }
  }
  if (trendKey === 'up' && a.bias20 <= rules.nearMA && a.rsi >= rules.minRSI && a.rsi <= rules.maxRSI) {
    const band = aboveMA + ' 且不超過 ' + fmt(a.ma20 * (1 + rules.nearMA / 100))
    return {
      signal: '月線附近留意進場',
      signalKey: 'entry',
      reasonCodes: ['NEAR_MA20', 'MODERATE_RSI'],
      plain: '趨勢向上，' + band + '，RSI 在 ' + rules.minRSI + ' 至 ' + rules.maxRSI + ' 之間。',
      entryText: '目前符合觀察條件，' + band + '（正乖離不超過 ' + rules.nearMA + '%）。',
      exitText: watch
    }
  }
  return {
    signal: nearHigh ? '接近前高' : '觀望',
    signalKey: 'neutral',
    reasonCodes: [nearHigh ? 'NEAR_HIGH' : 'NO_SIGNAL'],
    plain: nearHigh ? '收盤接近前 20 日最高收盤，尚未突破。' : '目前未達進出場觀察條件。',
    entryText: '暫無進場訊號，繼續觀察價格與成交量的變化。',
    exitText: watch
  }
}

export function signals(a) {
  const trend = trendOf(a)
  const facts = describe(a)
  return {
    ...trend,
    score: scoreOf(a),
    reasons: facts.reasons,
    ...decision(a, trend.trendKey, facts)
  }
}
