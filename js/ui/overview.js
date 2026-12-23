import {
  canSignal,
  changeText,
  escape,
  metadata,
  nameCode,
  number,
  retry,
  signalTag,
  unavailable
} from './format.js'

const priority = { exit: 0, entry: 1, weak: 2 }

// 同一來源的錯誤只說明一次，並指出哪些標的受影響。
export function quoteNotice(scope, records) {
  const groups = new Map()
  for (const code of scope) {
    const record = records[code]
    const message = record?.status === 'unconfirmed'
      ? record.pendingReason || '收盤資料尚未核實，暫停評分與訊號'
      : record?.error || record?.warning
    if (!message) continue
    if (!groups.has(message)) groups.set(message, [])
    groups.get(message).push(code === 'TAIEX' ? '大盤' : code)
  }
  const lines = []
  for (const [message, codes] of groups) {
    const label = codes.slice(0, 3).join('、') + (codes.length > 3 ? ` 等 ${codes.length} 檔` : '')
    lines.push(`${label}｜${message.replace(/。$/, '')}。`)
    if (lines.length === 3) break
  }
  if (scope.some((code) => records[code]?.persisted === false))
    lines.push('瀏覽器無法寫入行情快取，本次資料僅保留在記憶體。')
  return { body: lines.join(' '), retry: groups.size > 0 }
}

export function refreshResult(records) {
  const groups = new Map()
  for (const record of records) {
    let label
    if (record.status === 'current') {
      if (record.warning) label = '已取得收盤價，部分資料待補查'
      else label = record.unchanged ? '資料未變' : '取得新資料'
    } else if (record.status === 'pending') label = '待公布'
    else if (record.status === 'error') label = '更新失敗'
    else if (record.status === 'stale') label = '資料過期'
    else label = '資料待確認'
    groups.set(label, (groups.get(label) || 0) + 1)
  }
  return [...groups].map(([label, count]) => `${count} 檔${label}`).join('、')
}

// 總覽、通知與未列入檔數使用相同的篩選結果，每檔只屬於一個類別。
export function summarize({ favorites, records }) {
  const omitted = { 待載入: 0, 待公布: 0, 待確認: 0, 資料不足: 0, 僅顯示指標: 0, 過期: 0, 更新失敗: 0 }
  const alerts = []
  let count = 0,
    up = 0,
    entry = 0,
    exit = 0,
    weak = 0
  for (const code of new Set(favorites)) {
    const record = records[code]
    if (!canSignal(record)) {
      switch (record?.status) {
        case 'current':
          if (record.analysis?.restricted && record.analysis.indicatorsReady) omitted.僅顯示指標++
          else omitted.資料不足++
          break
        case 'pending':
          omitted.待公布++
          break
        case 'unconfirmed':
          omitted.待確認++
          break
        case 'stale':
          omitted.過期++
          break
        case 'error':
          omitted.更新失敗++
          break
        default:
          omitted.待載入++
      }
      continue
    }
    const a = record.analysis
    count++
    if (a.change > 0) up++
    if (a.signalKey === 'entry') entry++
    if (a.signalKey === 'exit') exit++
    if (a.signalKey === 'weak') weak++
    if (Object.hasOwn(priority, a.signalKey)) alerts.push(code)
  }
  alerts.sort((x, y) => {
    const a = records[x].analysis,
      b = records[y].analysis
    return priority[a.signalKey] - priority[b.signalKey] || b.score - a.score
  })
  return { count, up, entry, exit, weak, alerts, omitted }
}

function stat(label, value, detail) {
  return `<div class="mstat"><div class="label">${label}</div>
    <div class="big">${value}</div><div class="small">${detail}</div></div>`
}

export function market({ records, favorites, mode }, summary, expectedDate) {
  const long = mode === 'longTerm'
  const index = records.TAIEX
  const a = index?.analysis
  const { count, up, entry, exit, weak } = summary
  const mood = canSignal(index) ? escape(a.trend) : '暫無判斷'
  const quote = Number.isFinite(a?.price)
    ? `<span class="num">${number(a.price)}</span>`
    : index?.status === 'loading'
      ? '載入中…'
      : '暫無行情'
  const explanation = !index
    ? '正在準備指數資料。'
    : index.status === 'current'
      ? a?.ready
        ? ''
        : escape(a?.plain)
      : unavailable(index, expectedDate)
  const indexInfo = [
    Number.isFinite(a?.price) ? changeText(a, true) : '',
    metadata(index),
    explanation,
    retry('TAIEX', index)
  ]
    .filter(Boolean)
    .join('<br>')
  const scope = favorites.length
    ? `最愛共 ${favorites.length} 檔，納入分析 ${count} 檔${count ? `，其中 ${up} 檔上漲` : ''}`
    : '點星星加入我的最愛'
  const total = (n) => (count ? `${n} 檔` : '—')
  return (
    stat('加權指數（大盤）', quote, indexInfo) +
    stat('市場氣氛', mood, scope) +
    stat(
      long ? '長期趨勢觀察' : '留意進場',
      total(entry),
      count ? (long ? '我的最愛中符合長期觀察條件' : '我的最愛中符合進場條件') : '尚無可分析的最愛'
    ) +
    stat(
      long ? '長期過熱／偏弱' : '留意出場／偏弱',
      total(exit + weak),
      count ? `${long ? '過熱' : '出場'} ${exit} 檔 · 偏弱 ${weak} 檔` : '尚無可分析的最愛'
    )
  )
}

export function alertNote(summary, total) {
  if (!total) return '尚未加入最愛。搜尋股票後點星星，即可在這裡查看趨勢通知。'
  const { alerts, count, omitted } = summary
  const excluded = Object.entries(omitted)
    .filter(([, n]) => n)
    .map(([reason, n]) => `${reason} ${n} 檔`)
    .join('、')
  const summaryText = count
    ? `已分析 ${count} 檔最愛，${alerts.length ? `共 ${alerts.length} 則通知` : '目前沒有訊號'}。`
    : '尚無可計算訊號的最愛。'
  return summaryText + (excluded ? `另有 ${total - count} 檔未列入（${excluded}）。` : '')
}

export function alertItem(info, record) {
  const a = record.analysis
  return `<button type="button" class="alert-item" data-open="${escape(info.code)}">
    ${signalTag(a)}<span><b>${nameCode(info)}　${number(a.price)}</b>
    ${changeText(a)}<span class="txt">${escape(a.plain)}</span>${metadata(record)}</span></button>`
}
