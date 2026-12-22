import { fetchFundamentals } from '../api/fundamentals.js'
import { fetchETF } from '../api/etf.js'

// 公司財報與 ETF 公告依各自的公開日期呈現，不參與行情的新鮮度或技術評分。
export function createResearch({ changed, stock = fetchFundamentals, etf = fetchETF }) {
  const saved = new Map()
  let active
  let tradingDate

  function update(info, mode, expectedDate, force = false) {
    const fetchData = ['股票', '創新板'].includes(info?.type) ? stock : info?.type === 'ETF' ? etf : null
    const code = mode === 'longTerm' && fetchData ? info.code : null
    if (tradingDate !== expectedDate) {
      saved.clear()
      tradingDate = expectedDate
    }
    if (active && (active.code !== code || active.date !== expectedDate)) {
      active.controller.abort()
      active = null
    }
    if (!code) return null
    if (active) return { loading: true }
    if (!force && saved.has(code)) return saved.get(code)

    const job = { code, date: expectedDate, controller: new AbortController() }
    active = job
    async function load() {
      let result
      try {
        result = await fetchData(info, { expectedDate, signal: job.controller.signal })
      } catch (error) {
        result = { items: [], warning: error.message || '查詢失敗，請稍後再試。' }
      }
      if (active !== job) return
      active = null
      saved.set(code, result)
      changed()
    }
    load()
    return { loading: true }
  }
  return { update }
}
