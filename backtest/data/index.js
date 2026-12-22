import { normalizeRows } from '../../js/api/rows.js'
import { checkEvents } from './events.js'
import { datasets, hash, missingRanges, openDatabase, urlFor } from './store.js'

function buildRows(code, raw, issues, sessions) {
  const values = new Map()
  const noPrice = new Set()
  let invalid = 0,
    empty = 0,
    afterEmpty = false
  for (const entry of raw.Price) {
    const { date, open, max: high, min: low, close, Trading_Volume: volume, spread } = entry
    if (open === 0 && high === 0 && low === 0 && close === 0) {
      empty++
      afterEmpty = true
      continue
    }
    const [row] = normalizeRows([{ date, open, high, low, close, volume, spread }])
    if (!row || !(row.open > 0) || row.volume === 0) {
      invalid++
      continue
    }
    if (values.has(date)) {
      if (JSON.stringify(values.get(date)) !== JSON.stringify(row)) {
        throw new Error(code + ' ' + date + ' 重複日線內容不一致')
      }
      continue
    }
    if (afterEmpty) noPrice.add(date)
    afterEmpty = false
    values.set(date, row)
  }
  if (!values.size) throw new Error(code + ' 無有效日線')
  if (empty) issues.push(code + ' 跳過 ' + empty + ' 筆無公告成交價日，未補價')
  if (invalid) issues.push(code + ' 排除 ' + invalid + ' 筆無效價量')
  const rows = [...values.values()].map((row) => ({
    ...row,
    referencePrice: null,
    dividend: 0,
    split: 1,
    capitalReturn: 0
  }))
  checkEvents(code, rows, raw, issues, noPrice, sessions)
  return rows
}

// 僅讀取本機 SQLite，回測過程不連線。可透過第二個參數指定只讀取的代號。
export function loadHistory(path, codes, period) {
  const db = openDatabase(path, true)
  const histories = {}
  const issues = []
  const sources = []
  try {
    const available = db
      .prepare("SELECT DISTINCT code FROM history_sources WHERE dataset='Price' ORDER BY code")
      .all()
      .map((row) => row.code)
    const selected = codes ? [...new Set([codes].flat())].sort() : available
    if (!selected.length) throw new Error('回測資料庫沒有行情')
    const query = db.prepare('SELECT * FROM history_sources WHERE code=? ORDER BY dataset,start,end,digest')
    // 先讀大盤，交叉核對公告除息日是否有實際交易。
    const order = selected.includes('TAIEX') ? ['TAIEX', ...selected.filter((c) => c !== 'TAIEX')] : selected
    let sessions
    for (const code of order) {
      if (!available.includes(code)) throw new Error(code + ' 尚未下載回測資料')
      const raw = Object.fromEntries([...datasets, 'Shareholding'].map((key) => [key, []]))
      const ranges = []
      for (const { dataset, start, end, url, digest, retrieved, body } of query.all(code)) {
        if (
          !Object.hasOwn(raw, dataset) ||
          urlFor(code, dataset, start, end) !== url ||
          hash(body) !== digest
        ) {
          throw new Error(code + ' ' + dataset + ' 來源或資料校驗失敗')
        }
        const rows = JSON.parse(body)
        if (dataset === 'Price') ranges.push([start, end])
        raw[dataset].push(...rows)
        sources.push({ code, dataset, start, end, url, digest, retrieved, count: rows.length })
      }
      if (code !== 'TAIEX') {
        const missing = datasets.filter((key) =>
          ranges.some(([start, end]) => missingRanges(db, code, key, start, end).length > 0)
        )
        if (missing.length) throw new Error(code + ' 尚未完整下載 ' + missing.join('、'))
      }
      const start = ranges[0][0]
      const end = ranges
        .map((range) => range[1])
        .sort()
        .at(-1)
      if (missingRanges(db, code, 'Price', start, end).length) {
        throw new Error(code + ' 行情下載期間不連續，請補齊中間的資料')
      }
      if (period && (period.start < start || period.end > end)) {
        throw new Error(code + ' 超出行情下載期間 ' + start + ' 至 ' + end + '，請先補齊資料')
      }
      for (const entries of Object.values(raw)) entries.sort((a, b) => a.date.localeCompare(b.date))
      histories[code] = buildRows(code, raw, issues, sessions)
      if (code === 'TAIEX') sessions = new Set(histories[code].map((row) => row.date))
    }
  } finally {
    db.close()
  }
  const version = hash(JSON.stringify(sources.map(({ url, digest }) => [url, digest])))
  return { histories, issues, sources, version }
}
