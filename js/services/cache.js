import { normalizeRows, HISTORY_LENGTH } from '../api/rows.js'
import { strategies } from '../analysis/strategies.js'
import { symbolPattern } from '../store/state.js'

const FAVORITES = 'tw-stock-favorites-v1'
const QUOTE = 'taitrend-quote-v2:'
const NOTICES = 'taitrend-alerts-v1'
const MODE = 'taitrend-mode-v1'
const STOCK_VIEW = 'taitrend-stock-view-v1'

// 三年行情以陣列保存，讀取時仍以物件格式驗證，並相容舊版 120 日快取。
function unpack(row) {
  if (!Array.isArray(row)) return row
  const [date, open, high, low, close, volume, spread, adjustedClose, nonComparable, adjustmentPending] = row
  return { date, open, high, low, close, volume, spread, adjustedClose, nonComparable, adjustmentPending }
}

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
    if (!Array.isArray(raw.rows)) return null
    const rows = normalizeRows(raw.rows.map(unpack))
    if (!rows.length || rows.length !== raw.rows.length) return null
    const warning = typeof raw.warning === 'string' ? raw.warning : ''
    // 升級時只重查舊版沒補過的短歷史或年線內的斷點，完整行情不需集體重抓。
    const target = strategies.longTerm.minDays
    const unchecked =
      !raw.historyChecked &&
      (rows.length < target || rows.slice(1 - target).some((r) => r.nonComparable && !r.adjustedClose))
    // 舊版大盤曾直接採用 FinMind。保留歷史供銜接，首次開啟立即向證交所核對。
    const uncheckedIndex = code === 'TAIEX' && raw.indexVerified !== true
    const needsRefresh = !!raw.needsRefresh || raw.historyLength !== HISTORY_LENGTH || unchecked || uncheckedIndex
    return { source: raw.source, fetchedAt: raw.fetchedAt, warning, rows, needsRefresh, uncheckedIndex }
  }

  function markFailed(code, fetchedAt) {
    if (!fetchedAt) return
    const key = QUOTE + code
    const raw = read(key)
    if (raw?.fetchedAt === fetchedAt) write(key, { ...raw, needsRefresh: true })
  }

  // 空間不足時只淘汰本站較早的行情，保留收藏與其他網站設定。
  function saveQuote(code, { source, fetchedAt, rows, warning = '', indexVerified = false }) {
    const key = QUOTE + code
    const packed = rows.map((r) => [
      r.date,
      r.open,
      r.high,
      r.low,
      r.close,
      r.volume,
      r.spread,
      r.adjustedClose,
      r.nonComparable,
      ...(r.adjustmentPending ? [true] : [])
    ])
    const data = {
      code, source, fetchedAt, rows: packed, warning,
      historyLength: HISTORY_LENGTH,
      historyChecked: true,
      ...(code === 'TAIEX' ? { indexVerified } : {})
    }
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
  function firstNotice({ code, date, signal, mode = 'swing' }) {
    const id = code + ':' + mode + ':' + signal
    const saved = read(NOTICES)
    const sent = saved?.date === date && Array.isArray(saved.sent) ? saved.sent : []
    if (notices.has(date + id) || sent.includes(id)) return false
    notices.add(date + id)
    write(NOTICES, { date, sent: [...sent, id] })
    return true
  }
  return {
    mode() {
      const value = read(MODE)
      return typeof value === 'string' && Object.hasOwn(strategies, value) ? value : 'swing'
    },
    saveMode: (mode) => typeof mode === 'string' && Object.hasOwn(strategies, mode) && write(MODE, mode),
    stockView: () => (read(STOCK_VIEW) === 'list' ? 'list' : 'card'),
    saveStockView: (view) => ['card', 'list'].includes(view) && write(STOCK_VIEW, view),
    favorites,
    saveFavorites: (list) => write(FAVORITES, { v: 3, favorites: list }),
    quote,
    markFailed,
    saveQuote,
    firstNotice
  }
}
