const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => entities[ch])
}

const decimal = new Intl.NumberFormat('zh-TW', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2
})
const taipeiTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
})

export const number = (value) => (Number.isFinite(value) ? decimal.format(value) : '—')
export const percent = (value) => (Number.isFinite(value) ? `${value > 0 ? '+' : ''}${number(value)}%` : '—')
export const directionOf = (value) => (value > 0 ? 'up' : value < 0 ? 'down' : 'flat')

export function nameCode({ name, code }) {
  const label = name && name !== code ? escape(name) + ' ' : ''
  return `${label}<span class="code-inline num">${escape(code)}</span>`
}

export function changeText({ change, changePct }, market = false) {
  if (!Number.isFinite(change)) return '<span>無可比漲跌</span>'
  const direction = directionOf(change)
  const arrow = change > 0 ? '▲' : change < 0 ? '▼' : '平盤'
  const css = market ? direction + '-t' : 'chg ' + direction
  const ratio = Number.isFinite(changePct) ? `（${percent(changePct)}）` : ''
  return `<span class="num ${css}">${arrow} ${number(Math.abs(change))}${ratio}</span>`
}

const labels = {
  loading: '載入中…',
  current: '已更新',
  pending: '待公布',
  unconfirmed: '資料待確認',
  stale: '資料過期',
  cached: '快取待確認',
  error: '更新失敗'
}

export const canSignal = (record) => record?.status === 'current' && record.analysis?.ready === true
export const statusLabel = (record) => labels[record?.status] || '待查詢'

export function metadata(record) {
  const { status, source, fetchedAt, analysis } = record ?? {}
  const parts = []
  if (status === 'current' && record.fromCache) parts.push('使用快取')
  if (status === 'current' && record.warning) parts.push('已取得收盤價，部分資料待補查')
  if (!parts.length) parts.push(statusLabel(record))
  if (analysis?.date) parts.push(`交易日 ${analysis.date}`)
  if (source) parts.push(source)
  if (Number.isFinite(fetchedAt) && Number.isFinite(new Date(fetchedAt).getTime())) {
    parts.push(`${taipeiTime.format(fetchedAt)} 取得（台北）`)
  }
  return `<span class="data-meta">${parts.map((part) => `<span>${escape(part)}</span>`).join(' · ')}</span>`
}

export function unavailable(record, expectedDate) {
  if (record?.error) return escape(record.error)
  const date = expectedDate ? escape(expectedDate) + ' ' : ''
  switch (record?.status) {
    case 'loading':
      return '正在取得日線資料。'
    case 'pending':
      return `尚未取得 ${date}收盤資料，請稍後再查。${record.analysis ? '舊行情僅供回顧。' : ''}`
    case 'unconfirmed': {
      const reason = escape(record.pendingReason || '收盤資料尚未核實')
      return `${reason}。${record.analysis ? '顯示上次核對的行情，' : ''}暫停評分與訊號。`
    }
    case 'cached':
      return '尚未確認快取是否為最新交易日，暫停訊號。'
    case 'stale':
      return `尚未取得 ${date}收盤資料，舊行情僅供回顧。`
    case 'error':
      return '無法更新行情，請稍後重試。'
    default:
      return '點開分析查詢日線資料。'
  }
}

export function retry(code, record) {
  const incomplete =
    record?.status === 'current' &&
    record.analysis?.indicatorsReady === false &&
    (record.warning || record.analysis.discontinuity)
  if (!incomplete && !['error', 'stale', 'pending', 'unconfirmed'].includes(record?.status)) return ''
  return `<button type="button" class="tab" data-retry="${escape(code)}"
    aria-label="重新查詢 ${escape(code)}">重新查詢</button>`
}

export function signalTag(analysis) {
  return `<span class="tag ${escape(analysis.signalKey)}">${escape(analysis.signal)}</span>`
}

const starIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
  stroke-linejoin="round" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z"/></svg>`

export function star(info, favorite, pill = false) {
  const action = favorite ? '從我的最愛移除' : '加入我的最愛'
  const caption = pill ? `<span class="star-label">${favorite ? '已在最愛' : '加入最愛'}</span>` : ''
  return `<button type="button" class="star${pill ? ' pill' : ''}${favorite ? ' on' : ''}"
    data-star="${escape(info.code)}" aria-pressed="${favorite}"
    aria-label="${action} ${escape(info.name || info.code)}">${starIcon}${caption}</button>`
}
