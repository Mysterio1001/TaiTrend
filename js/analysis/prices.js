// 無價差、還原價等可比依據時，這個門檻只用來發現異常，不推定公司行動的種類。
const unverifiedJump = 0.15

function positive(n) {
  return Number.isFinite(n) && n > 0
}

// 來源標示不比價，或用 0 代替無法比較的漲跌時，不可把它當成平盤。
function cannotCompare(prev, curr) {
  return (
    curr.nonComparable ||
    (Number.isFinite(curr.spread) &&
      (!positive(curr.close - curr.spread) || (curr.spread === 0 && curr.close !== prev?.close)))
  )
}

// 還原價只用於相鄰日的比例。歷史價格全部換算到最新收盤的尺度。
function priceLink(prev, curr) {
  if (!positive(prev.close)) return { gap: '缺少有效收盤價' }
  if (positive(prev.adjustedClose) && positive(curr.adjustedClose)) {
    return { ratio: prev.adjustedClose / curr.adjustedClose, basis: '還原收盤價' }
  }
  if (cannotCompare(prev, curr)) return { gap: '無可用比價或還原依據' }
  if (Number.isFinite(curr.spread)) {
    const reference = curr.close - curr.spread
    return {
      ratio: reference / curr.close,
      basis: Math.abs(reference - prev.close) > 1e-7 ? '參考價換算' : '收盤價'
    }
  }
  if (Math.abs(curr.close - prev.close) >= prev.close * unverifiedJump) {
    return { gap: '價格大幅跳動，無法確認是否可比' }
  }
  return { ratio: prev.close / curr.close, basis: '收盤價' }
}

export function comparablePrices(rows) {
  const last = rows.at(-1)
  const closes = Array(rows.length).fill(null)
  let change = null,
    changePct = null,
    count = 0,
    gap = ''
  const bases = new Set()
  if (positive(last.close)) {
    closes[rows.length - 1] = last.close
    count = 1
  } else {
    gap = last.date + ' 缺少有效收盤價。'
  }
  for (let i = rows.length - 1; count && i > 0; i--) {
    const link = priceLink(rows[i - 1], rows[i])
    if (link.gap) {
      gap = rows[i].date + ' 前後' + link.gap + '，只使用該日起的資料。'
      break
    }
    bases.add(link.basis)
    closes[i - 1] = Number((closes[i] * link.ratio).toPrecision(12))
    count++
  }

  // 日漲跌先採公布的價差，不能用未還原前收覆蓋它。
  const verifiedReference =
    last.nonComparable &&
    count >= 2 &&
    positive(last.adjustedClose) &&
    positive(rows.at(-2).adjustedClose) &&
    Number.isFinite(last.spread) &&
    positive(last.close - last.spread)
  if (count && (verifiedReference || !cannotCompare(rows.at(-2), last))) {
    if (Number.isFinite(last.spread)) change = last.spread
    else if (count >= 2) change = Number((last.close - closes.at(-2)).toFixed(8))
    if (change !== null) changePct = (change / (last.close - change)) * 100
  }
  const priceBasis = bases.has('還原收盤價')
    ? '還原收盤價'
    : bases.has('參考價換算')
      ? '參考價換算'
      : '收盤價'
  const details = []
  if (gap) details.push(gap)
  if (verifiedReference) details.push('本日漲跌依已核實的事件參考價計算。')
  if (bases.has('還原收盤價')) details.push('相鄰兩日有還原價時，依其比例換算至最新收盤價。')
  if (bases.has('參考價換算')) details.push('依公布的漲跌價差推算參考價，再換算先前的價格。')
  if (bases.has('收盤價')) details.push('未還原的收盤價會受除權息等事件影響。')
  return {
    price: closes.at(-1),
    change,
    changePct,
    closes,
    comparableCount: count,
    discontinuity: Boolean(gap),
    priceBasis,
    dataNote: details.join('')
  }
}
