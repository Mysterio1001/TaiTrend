const fmt = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 }).format
const compare = (x, y) => (x > y ? '高於' : x < y ? '低於' : '等於')

function trendOf(a) {
  const { mode, price, ma5, ma10, ma20, ma60, ma120, ma240 } = a
  if (mode === 'longTerm') {
    if (price < ma240 || (ma60 < ma120 && price < ma120)) {
      return { trend: '長期趨勢偏弱', trendKey: 'down' }
    }
    if (price > ma60 && ma60 >= ma120 && ma120 >= ma240) {
      return { trend: '長期趨勢向上', trendKey: 'up' }
    }
    return { trend: '長期方向未明', trendKey: 'flat' }
  }
  if (mode === 'shortTerm') {
    if (price > ma10 && ma5 > ma10 && ma10 >= ma20) return { trend: '短線向上', trendKey: 'up' }
    if (price < ma10) return { trend: '短線偏弱', trendKey: 'down' }
    return { trend: '短線整理', trendKey: 'flat' }
  }
  if (price > ma20 && ma20 >= ma60) return { trend: '上升趨勢', trendKey: 'up' }
  if (price > ma20 && a.change > 0) return { trend: '短線反彈', trendKey: 'up' }
  if (price < ma20 && a.change < 0) return { trend: '下降趨勢', trendKey: 'down' }
  if (price < ma20) return { trend: '月線下整理', trendKey: 'flat' }
  return { trend: '盤整', trendKey: 'flat' }
}

function scoreOf(a) {
  const cap = (value, limit) => Math.max(-limit, Math.min(limit, value))
  const [fast, middle, slow] = a.strategy.ma.map((n) => a['ma' + n])
  const long = a.mode === 'longTerm'
  const short = a.mode === 'shortTerm'
  let score = 50
  score += Math.sign(a.price - (long ? a.ma240 : a.reference)) * 12
  score += fast > middle ? 10 : fast < middle ? -6 : 0
  // 波段使用 MA120 作補充，資料足夠後才計入。
  if (slow !== null) score += Math.sign(middle - slow) * (long ? 12 : 6)
  score += cap((a.rsi - 50) * (long ? 0.2 : short ? 0.45 : 0.35), 10)
  score += cap(a.periodReturn * (long ? 0.2 : short ? 1 : 0.5), 8)
  if (!long && a.volRatio >= a.strategy.volume && a.change !== null) score += Math.sign(a.change) * 5
  return Math.max(4, Math.min(96, Math.round(score)))
}

function volumeNote(a, strongVolume) {
  const ratio = fmt(a.volRatio)
  const threshold = a.strategy.volume
  // 避免小數進位後顯示「1.3 倍未達 1.3 倍」。
  if (!strongVolume && ratio === fmt(threshold)) return `成交量略低於前 20 日均量的 ${threshold} 倍。`
  if (ratio === '0') return `成交量不到前 20 日均量的 0.01 倍，未達 ${threshold} 倍放量門檻。`
  return `成交量為前 20 日均量的 ${ratio} 倍，${strongVolume ? '達到' : '未達'} ${threshold} 倍放量門檻。`
}

function describe(a) {
  const s = a.strategy
  const referenceName = a.mode === 'swing' ? '月線' : 'MA' + s.referenceDays
  const heat = {}
  if (a.rsi >= s.hot) heat.HIGH_RSI = 'RSI ' + fmt(a.rsi) + ' 達過熱門檻 ' + s.hot
  if (a.referenceBias >= s.extended) {
    heat.HIGH_BIAS =
      '收盤高出' + referenceName + ' ' + fmt(a.referenceBias) + '%，達乖離門檻 ' + s.extended + '%'
  }

  const reasons = [
    '收盤 ' +
      fmt(a.price) +
      ' ' +
      compare(a.price, a.reference) +
      referenceName +
      ' ' +
      fmt(a.reference) +
      '。',
    s.ma
      .map((n) =>
        a['ma' + n] === null ? `MA${n} 還差 ${n - a.comparableCount} 筆收盤價` : `MA${n} ${fmt(a['ma' + n])}`
      )
      .join('、') + '。',
    'RSI（' +
      s.rsiPeriod +
      ' 日）' +
      fmt(a.rsi) +
      '，' +
      referenceName +
      '乖離 ' +
      fmt(a.referenceBias) +
      '%。'
  ]
  const high = a.price > a.priorHigh
  const nearHigh = !high && a.hi20 > a.lo20 && a.price >= a.priorHigh * 0.995
  const strongVolume = s.volume !== undefined && a.volRatio >= s.volume
  if (a.mode !== 'longTerm') {
    reasons.push(volumeNote(a, strongVolume))
    if (high || nearHigh) {
      reasons.push(
        (high ? '收盤突破' : '接近') +
          '前 ' +
          s.referenceDays +
          ' 日最高收盤 ' +
          fmt(a.priorHigh) +
          (high ? '。' : '，尚未突破。')
      )
    }
  } else {
    reasons.push('長期趨勢以季線、半年線、年線的相對位置判斷，單日放量不列入評分。')
  }
  if (a.macd) {
    const { dif, signal } = a.macd
    const direction = fmt(dif) === fmt(signal) ? '接近' : compare(dif, signal)
    reasons.push(
      `MACD（12、26、9）的 DIF ${fmt(dif)} ${direction}訊號線 ${fmt(signal)}，僅供觀察動能，不計入評分。`
    )
  }
  return { heat, high, nearHigh, strongVolume, reasons, referenceName }
}

// 已判定為觀望才解釋原因，沿用該週期的指標與門檻。
function explainWait(a, trendKey, { high, strongVolume }) {
  const s = a.strategy
  const line = { 10: ' 10 日均線', 20: '月線', 60: '季線' }[s.referenceDays]
  const notes = []
  if (s.volume !== undefined && high && !strongVolume) {
    notes.push(`股價突破前 ${s.referenceDays} 日最高收盤價，但${volumeNote(a, strongVolume)}`)
  }
  if (a.referenceBias > s.nearMA) {
    const gap = fmt(a.referenceBias)
    notes.push(
      gap === fmt(s.nearMA)
        ? `收盤高出${line}的幅度略超過 ${s.nearMA}% 的觀察範圍。`
        : `收盤高出${line} ${gap}%，超過 ${s.nearMA}% 的觀察範圍。`
    )
  }
  if (notes.length) return notes.join('')
  if (a.price === a.reference) return `收盤價與${line}同為 ${fmt(a.reference)}，走勢暫時沒有明確方向。`
  if (a.price < a.reference) return `收盤價低於${line} ${fmt(a.reference)}，長期方向尚未明朗。`
  if (trendKey !== 'up') {
    if (a.mode === 'shortTerm') {
      return a.ma5 <= a.ma10
        ? '5 日均線尚未高於 10 日均線，短線仍在整理。'
        : '10 日均線仍低於月線，短線仍在整理。'
    }
    if (a.mode === 'longTerm') {
      const pair = a.ma60 < a.ma120 ? '季線仍低於半年線' : '半年線仍低於年線'
      return `${pair}，長期方向尚未明朗。`
    }
    return a.change > 0
      ? '股價反彈至月線上方，但月線仍低於季線，上升趨勢尚未確認。'
      : '收盤價已高於月線，但月線仍低於季線，股價仍在盤整。'
  }
  const limit = a.rsi < s.minRSI ? s.minRSI : s.maxRSI
  const rsi = fmt(a.rsi) === fmt(limit) ? '' : ` ${fmt(a.rsi)}`
  return `收盤價接近${line}，但 RSI${rsi} 不在 ${s.minRSI}～${s.maxRSI} 的觀察範圍內。`
}

function decision(a, trendKey, facts) {
  const { heat, high, strongVolume, nearHigh, referenceName } = facts
  const s = a.strategy
  const long = a.mode === 'longTerm'
  const swing = a.mode === 'swing'
  const watch = long
    ? '請持續檢視長期趨勢、基本面與估值。'
    : '目前未達過熱門檻，後續可留意收盤與' + referenceName + '的相對位置。'
  const aboveMA = '收盤高於' + referenceName + ' ' + fmt(a.reference)
  const reasonCodes = Object.keys(heat)
  if (reasonCodes.length) {
    const explanation = Object.values(heat).join('，且')
    return {
      signal: swing ? '過熱留意出場' : long ? '長期過熱觀察' : '短線過熱觀察',
      signalKey: 'exit',
      reasonCodes,
      plain: explanation + '。需留意價格回落風險。',
      entryText: long ? '價格偏熱，請先核對基本面及估值。' : '過熱條件仍成立，暫不列為進場觀察。',
      exitText:
        explanation +
        (long ? '。單一技術條件無法判定長期價值。' : '。若有持股，可依自身成本與風險承受度評估部位。')
    }
  }
  if (long && trendKey === 'down') {
    const belowYear = a.price < a.ma240
    return {
      signal: '長期偏弱觀察',
      signalKey: 'weak',
      reasonCodes: [belowYear ? 'BELOW_MA240' : 'BELOW_DECLINING_MA_PAIR'],
      plain: belowYear
        ? '收盤低於年線 ' + fmt(a.ma240) + '，長期趨勢偏弱。'
        : '季線與收盤價都低於半年線 ' + fmt(a.ma120) + '，長期趨勢偏弱。',
      entryText: '先觀察均線排列是否改善，並核對營運或資產結構的變化。',
      exitText: '請檢視原有投資理由與風險承受能力，技術走勢無法解釋價格變動的原因。'
    }
  }
  if (!long && a.price < a.reference) {
    return {
      signal: swing ? '趨勢偏弱' : '短線偏弱觀察',
      signalKey: 'weak',
      reasonCodes: ['BELOW_MA' + s.referenceDays],
      plain: '收盤低於' + referenceName + ' ' + fmt(a.reference) + '，先觀察能否站回' + referenceName + '。',
      entryText: '目前不列為進場觀察，等' + aboveMA + ' 再重新判斷。',
      exitText: '收盤已低於' + referenceName + '，若有持股，可重新檢視可承受的風險。'
    }
  }
  if (!long && high && strongVolume) {
    return {
      signal: swing ? '突破帶量' : '短線帶量突破觀察',
      signalKey: 'entry',
      reasonCodes: ['BREAKOUT', 'HIGH_VOLUME'],
      plain: '收盤突破前 ' + s.referenceDays + ' 日最高收盤 ' + fmt(a.priorHigh) + '，成交量也達到放量門檻。',
      entryText: '觀察後續收盤能否維持在前高 ' + fmt(a.priorHigh) + ' 之上，突破後仍有回落風險。',
      exitText: watch
    }
  }
  if (swing && a.rsi <= s.cold && a.price > a.ma20) {
    return {
      signal: '跌深留意反彈',
      signalKey: 'entry',
      reasonCodes: ['LOW_RSI', 'ABOVE_MA20'],
      plain: 'RSI ' + fmt(a.rsi) + ' 低於或等於 ' + s.cold + '，但' + aboveMA + '，可觀察反彈。',
      entryText: '留意後續收盤能否保持在月線 ' + fmt(a.ma20) + ' 之上。RSI 偏低不保證反彈。',
      exitText: watch
    }
  }
  if (trendKey === 'up' && a.referenceBias <= s.nearMA && a.rsi >= s.minRSI && a.rsi <= s.maxRSI) {
    const band = aboveMA + ' 且不超過 ' + fmt(a.reference * (1 + s.nearMA / 100))
    return {
      signal: swing ? '月線附近留意進場' : long ? '長期趨勢觀察' : '短線均線支撐觀察',
      signalKey: 'entry',
      reasonCodes: ['NEAR_MA' + s.referenceDays, 'MODERATE_RSI'],
      plain: '趨勢向上，' + band + '，RSI 在 ' + s.minRSI + ' 至 ' + s.maxRSI + ' 之間。',
      entryText:
        '目前符合觀察條件，' +
        band +
        '（正乖離不超過 ' +
        s.nearMA +
        '%）。' +
        (long ? '仍需另行核對基本面與估值。' : ''),
      exitText: watch
    }
  }
  if (!long && nearHigh) {
    return {
      signal: '接近前高',
      signalKey: 'neutral',
      reasonCodes: ['NEAR_HIGH'],
      plain: '收盤接近前 ' + s.referenceDays + ' 日最高收盤，尚未突破。',
      entryText: '暫無突破，繼續觀察價格與成交量的變化。',
      exitText: watch
    }
  }
  return {
    signal: '觀望',
    signalKey: 'neutral',
    reasonCodes: ['NO_SIGNAL'],
    plain: explainWait(a, trendKey, facts),
    entryText: long ? '暫無明確的長期技術訊號。' : '暫無進場訊號，繼續觀察價格與成交量的變化。',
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
