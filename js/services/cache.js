import { normalizeRows } from '../api/rows.js'
import { symbolPattern } from '../store/state.js'

const FAVORITES = 'tw-stock-favorites-v1'
const QUOTE = 'taitrend-quote-v2:'
const NOTICES = 'taitrend-alerts-v1'

export function createCache(storage) {
  function read(key) {
    try {
      return JSON.parse(storage.getItem(key))
    } catch {
      return null
    }
  }
  function write(key, value) {
    try {
      storage.setItem(key, JSON.stringify(value))
      return true
    } catch {
      return false
    }
  }
  function favorites() {
    const saved = read(FAVORITES)
    const codes = Array.isArray(saved) ? saved : saved?.favorites
    if (!Array.isArray(codes)) return []
    return [...new Set(codes.filter((c) => typeof c === 'string' && symbolPattern.test(c)))]
  }

  function quote(code, now) {
    const raw = read(QUOTE + code)
    if (
      !raw ||
      raw.code !== code ||
      !Number.isFinite(raw.fetchedAt) ||
      raw.fetchedAt > now ||
      raw.fetchedAt <= 0 ||
      typeof raw.source !== 'string' ||
      !raw.source
    )
      return null
    const rows = normalizeRows(raw.rows)
    if (!rows.length || rows.length !== raw.rows.length) return null
    const warning = typeof raw.warning === 'string' ? raw.warning : ''
    return { source: raw.source, fetchedAt: raw.fetchedAt, warning, rows, needsRefresh: !!raw.needsRefresh }
  }

  function markFailed(code, fetchedAt) {
    if (!fetchedAt) return
    const key = QUOTE + code
    const raw = read(key)
    if (raw?.fetchedAt === fetchedAt) write(key, { ...raw, needsRefresh: true })
  }

  // 空間不足時只淘汰本站較早的行情，保留收藏與其他網站設定。
  function saveQuote(code, { source, fetchedAt, rows, warning = '' }) {
    const key = QUOTE + code
    const data = { code, source, fetchedAt, rows, warning }
    if (write(key, data)) return true
    try {
      const old = Object.keys(storage)
        .filter((k) => k.startsWith(QUOTE) && k !== key)
        .map((k) => ({ k, time: read(k)?.fetchedAt || 0 }))
        .sort((a, b) => a.time - b.time)
      for (const { k } of old.slice(0, 2)) {
        storage.removeItem(k)
        if (write(key, data)) return true
      }
    } catch {
      /* 停用網站儲存時繼續使用記憶體。 */
    }
    return false
  }

  const notices = new Set()
  function firstNotice({ code, date, signal }) {
    const id = code + ':' + signal
    const saved = read(NOTICES)
    const sent = saved?.date === date && Array.isArray(saved.sent) ? saved.sent : []
    if (notices.has(date + id) || sent.includes(id)) return false
    notices.add(date + id)
    write(NOTICES, { date, sent: [...sent, id] })
    return true
  }
  return {
    favorites,
    saveFavorites: (list) => write(FAVORITES, { v: 3, favorites: list }),
    quote,
    markFailed,
    saveQuote,
    firstNotice
  }
}
