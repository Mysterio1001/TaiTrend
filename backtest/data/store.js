import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { isDate } from '../../js/api/rows.js'

export const source = 'https://api.finmindtrade.com/api/v4/data'
export const datasets = [
  'Price',
  'DividendResult',
  'Dividend',
  'SplitPrice',
  'CapitalReductionReferencePrice'
]
export const symbols = 'TAIEX,0050,2330,2317,2454,2881,2891,1301,2603,2609,006208,0056,00878'.split(',')
export const hash = (data) => createHash('sha256').update(data).digest('hex')

export function openDatabase(path, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly })
  if (!readOnly) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS history_sources (
        id INTEGER PRIMARY KEY, code TEXT NOT NULL, dataset TEXT NOT NULL,
        start TEXT NOT NULL, end TEXT NOT NULL, retrieved TEXT NOT NULL,
        url TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
        UNIQUE (code, dataset, start, end, digest)
      ) STRICT;
    `)
  }
  return db
}

export function urlFor(code, dataset, start, end) {
  const query = new URLSearchParams({
    dataset: 'TaiwanStock' + dataset,
    data_id: code,
    start_date: start,
    end_date: end
  })
  return source + '?' + query
}

export function storeBatch(db, code, dataset, start, end, rows) {
  if (![...datasets, 'Shareholding'].includes(dataset) || !isDate(start) || !isDate(end) || end < start) {
    throw new Error('資料集或期間錯誤')
  }
  if (!Array.isArray(rows) || (dataset === 'Price' && !rows.length)) throw new Error(code + ' 無可用行情')
  if (rows.some((r) => !isDate(r?.date) || r.date < start || r.date > end || r.stock_id !== code)) {
    throw new Error(code + ' ' + dataset + ' 代號或日期不符')
  }
  const url = urlFor(code, dataset, start, end)
  const body = JSON.stringify(rows)
  const digest = hash(body)
  const older = db
    .prepare(
      `SELECT digest FROM history_sources
    WHERE code=? AND dataset=? AND start=? AND end=?`
    )
    .get(code, dataset, start, end)
  if (older && older.digest !== digest) throw new Error(code + ' 來源已修改，請另設資料庫以保留既有版本')
  db.prepare(
    `INSERT OR IGNORE INTO history_sources (code,dataset,start,end,retrieved,url,digest,body)
    VALUES (?,?,?,?,?,?,?,?)`
  ).run(code, dataset, start, end, new Date().toISOString(), url, digest, body)
}

export function advance(date, days) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
}

// 原始回應不可變。再次下載時只補齊未覆蓋區段，停牌日與上市前日期不重複請求。
export function missingRanges(db, code, dataset, start, end) {
  const saved = db
    .prepare(
      `SELECT start,end FROM history_sources
    WHERE code=? AND dataset=? AND end>=? AND start<=? ORDER BY start`
    )
    .all(code, dataset, start, end)
  const result = []
  let from = start
  for (const period of saved) {
    if (period.start > from) result.push([from, advance(period.start, -1)])
    if (period.end >= from) from = advance(period.end, 1)
  }
  if (from <= end) result.push([from, end])
  return result
}
