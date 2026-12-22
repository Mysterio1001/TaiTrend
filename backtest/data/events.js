import { applyAdjustments, isDate, number } from '../../js/api/rows.js'
import { advance } from './store.js'

// 比價採交易所提供的公告參考價。每股配息與無償配股另讀股利表，避免把除權價差重複入帳。
function distribution(event, payouts) {
  const kind = event.stock_or_cache_dividend || ''
  const hasCash = kind.includes('息')
  const hasRights = kind.includes('權')
  if (!hasCash && !hasRights) return null
  let dividend = 0,
    split = 1,
    subscription = false
  if (hasCash) {
    const detail = payouts.find((row) => row.CashExDividendTradingDate === event.date)
    if (detail) {
      const income = number(detail.CashEarningsDistribution)
      const reserves = number(detail.CashStatutorySurplus)
      if (income === null || reserves === null || income < 0 || reserves < 0) return null
      dividend = income + reserves
    } else if (!hasRights) {
      dividend = number(event.stock_and_cache_dividend)
    }
    if (!(dividend > 0)) return null
  }
  if (hasRights) {
    const detail = payouts.find((row) => row.StockExDividendTradingDate === event.date)
    if (!detail) return null
    const income = number(detail.StockEarningsDistribution)
    const reserves = number(detail.StockStatutorySurplus)
    if (income === null || reserves === null || income < 0 || reserves < 0) return null
    // 台股每股股票股利以 10 元面額換算。假設不自行出資參與現金增資認購。
    split += (income + reserves) / 10
    subscription = number(detail.CashIncreaseSubscriptionRate) > 0
    if (split === 1 && !subscription) return null
  }
  if (!subscription && Math.abs((event.before_price - dividend) / split - event.after_price) > 0.01001)
    return null
  return { split, dividend, capitalReturn: 0, subscription }
}

// 參考價會四捨五入或截位，不能直接用前收除以參考價當換股比例。
// 以事件附近實際發行股數的變動交叉驗證。股本異動延後刊登也只用來核帳。
function shareChange(event, shares, previousDate) {
  const recent = shares.filter((r) => r.date >= advance(event.date, -120) && r.date <= advance(event.date, 4))
  const before = event.before_price
  const after = event.after_price
  const cash = event.ReasonforCapitalReduction === 'Cash refund'
  const loss = event.ReasonforCapitalReduction === 'Making up losses'
  if (event.ReasonforCapitalReduction && !cash && !loss) return null
  const matches = new Map()
  for (let i = 1; i < recent.length; i++) {
    const current = recent[i]
    if (current.date <= previousDate) continue
    const prior = recent[i - 1].NumberOfSharesIssued
    const delta = current.NumberOfSharesIssued - prior
    if (!delta) continue
    // 彌補虧損減資前若有私募，核銷基數可為私募前流通股數。需與公告參考價唯一吻合。
    const bases = loss ? new Set(recent.slice(0, i).map((r) => r.NumberOfSharesIssued)) : [prior]
    for (const base of bases) {
      if (!(base > 0)) continue
      const split = Number((1 + delta / base).toFixed(8))
      if (!(split > 0) || split === 1 || ((cash || loss) && split > 1)) continue
      const capitalReturn = cash ? Number(((1 - split) * 10).toFixed(8)) : 0
      if (Math.abs((before - capitalReturn) / split - after) > 0.01001) continue
      matches.set(split, { split, capitalReturn, dividend: 0 })
    }
  }
  return matches.size === 1 ? [...matches.values()][0] : null
}

function byDate(raw) {
  const events = new Map()
  for (const event of [...raw.DividendResult, ...raw.SplitPrice, ...raw.CapitalReductionReferencePrice]) {
    const date = event.date
    const normalized = {
      ...event,
      before_price: number(event.before_price ?? event.ClosingPriceonTheLastTradingDay),
      after_price: number(event.after_price ?? event.PostReductionReferencePrice)
    }
    // 同日同筆只處理一次。不同記錄不自行推測合併方式。
    if (events.has(date) && JSON.stringify(events.get(date)) !== JSON.stringify(normalized)) {
      events.set(date, null)
    } else events.set(date, normalized)
  }
  return events
}

export function checkEvents(code, rows, raw, issues, noPrice, sessions) {
  const events = byDate(raw)
  const adjusted = []
  const subscriptions = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const prior = rows[i - 1]
    // 公告日遇全市場未交易。只允許單一現金除息，且需同時吻合前收、配息和復市比價。
    if (
      sessions &&
      prior &&
      sessions.has(prior.date) &&
      sessions.has(row.date) &&
      !events.has(row.date) &&
      Number.isFinite(row.spread)
    ) {
      const between = [...events.keys()].filter((day) => day > prior.date && day < row.date)
      const day = between[0]
      const delayed = events.get(day)
      if (
        between.length === 1 &&
        !sessions.has(day) &&
        /^除?息$/.test(delayed?.stock_or_cache_dividend) &&
        Math.abs(delayed.before_price - prior.close) < 0.0001 &&
        Math.abs(row.close - row.spread - delayed.after_price) <= 0.01001 &&
        distribution(delayed, raw.Dividend)
      ) {
        events.delete(day)
        events.set(row.date, delayed)
        issues.push(code + ' 公告除息日 ' + day + ' 大盤無交易，依參考價核對後於 ' + row.date + ' 認列')
      }
    }
    const event = events.get(row.date)
    const reported = events.has(row.date)
    events.delete(row.date)
    if (!prior && !reported) continue
    const changed = prior && row.close - prior.close
    if (!reported && row.spread != null && Math.abs(changed - row.spread) <= 0.0001) continue
    // 無價日後的漲跌欄會被填 0。保留可交易的兩天，不把空白日當成分割或平盤。
    if (!reported && row.spread === 0 && noPrice.has(row.date) && Math.abs(changed / prior.close) < 0.15) {
      row.spread = null
      row.resumed = true
      continue
    }
    row.nonComparable = true
    const reference = event?.after_price
    const valid =
      prior && reference > 0 && event.before_price > 0 && Math.abs(prior.close - event.before_price) <= 0.0001
    const action =
      valid &&
      (event.stock_or_cache_dividend
        ? distribution(event, raw.Dividend)
        : shareChange(event, raw.Shareholding, prior.date))
    if (!action) {
      row.spread = null
      issues.push(code + ' ' + row.date + ' 無法確認比價或股數變動，須排除跨事件報酬')
      continue
    }
    if (action.subscription) subscriptions.push(row.date)
    row.referencePrice = reference
    row.dividend = action.dividend
    row.split = action.split
    row.capitalReturn = action.capitalReturn
    adjusted.push({ ...event, date: row.date })
  }
  for (const date of events.keys()) {
    if (!isDate(date)) continue
    issues.push(code + ' ' + date + ' 公司行動缺少對應交易日')
    // 即使復牌收盤巧合地吻合普通漲跌，也不能忽略區間內未配對的公司行動。
    if (date > rows[0].date) {
      const next = rows.find((row) => row.date > date)
      if (next) next.unresolvedAction = date
    }
  }
  if (subscriptions.length) issues.push(code + ' ' + subscriptions.join('、') + ' 現金增資按不參與認購處理')
  applyAdjustments(rows, adjusted)
}
