import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'
import { isDate } from '../js/api/rows.js'
import { loadHistory } from '../backtest/data/index.js'
import {
  advance,
  datasets,
  symbols,
  openDatabase,
  missingRanges,
  storeBatch,
  urlFor
} from '../backtest/data/store.js'

const { values } = parseArgs({
  options: {
    db: { type: 'string', default: '.backtest/history.sqlite' },
    from: { type: 'string', default: '2015-01-01' },
    to: { type: 'string', default: '2025-12-31' },
    codes: { type: 'string', default: symbols.join(',') }
  }
})
const { db: path, from, to } = values
const codes = [...new Set(values.codes.split(',').map((code) => code.trim().toUpperCase()))]
if (!isDate(from) || !isDate(to) || to < from) throw new Error('請使用 YYYY-MM-DD 指定有效起訖日期')
if (codes.some((code) => !/^(?:TAIEX|\d{4}[A-Z\d]{0,2})$/.test(code))) throw new Error('代號格式錯誤')

let requests = 0
async function fetchBatch(url) {
  if (requests++ >= 250) throw new Error('本次請求達上限，請一小時後重跑以接續下載')
  if (requests > 1) await wait(650)
  // 使用系統 curl，沿用本機 HTTP(S) 代理。只讀取固定的 FinMind 公開 API。
  const output = execFileSync('curl', ['-sS', '--max-time', '45', '-w', '\n%{http_code}', url], {
    encoding: 'utf8',
    maxBuffer: 24 * 1024 * 1024
  })
  const status = Number(output.slice(-3))
  if (status !== 200) throw new Error('FinMind HTTP ' + status + '，已停止下載。請稍後再試')
  const json = JSON.parse(output.slice(0, -4))
  if (json?.status !== 200 || !Array.isArray(json.data)) throw new Error('FinMind 回應異常，已停止下載')
  return json.data
}

mkdirSync(dirname(path), { recursive: true })
const db = openDatabase(path)
async function collect(code, dataset, first, last) {
  for (const [start, end] of missingRanges(db, code, dataset, first, last)) {
    const rows = await fetchBatch(urlFor(code, dataset, start, end))
    storeBatch(db, code, dataset, start, end, rows)
    console.log(code, dataset, start, end, rows.length + ' 筆')
  }
}

try {
  for (const code of codes) {
    for (const dataset of code === 'TAIEX' ? ['Price'] : datasets) {
      await collect(code, dataset, from, to)
    }
    // 只對有分割或減資的標的核對股數。後補的股本公告只用於查證，不進入交易訊號。
    const actions = db
      .prepare(
        "SELECT body FROM history_sources WHERE code=? AND dataset IN ('SplitPrice','CapitalReductionReferencePrice')"
      )
      .all(code)
    for (const { body } of actions) {
      for (const { date } of JSON.parse(body)) {
        if (date >= from && date <= to)
          await collect(code, 'Shareholding', advance(date, -120), advance(date, 4))
      }
    }
  }
} finally {
  db.close()
}

const { histories, issues, version } = loadHistory(path, codes)
const count = Object.values(histories).reduce((sum, rows) => sum + rows.length, 0)
console.log('已完成 ' + codes.length + ' 檔，共 ' + count + ' 筆有效日線，新增請求 ' + requests + ' 次')
console.log('資料庫 ' + path + '，選定資料版本 ' + version)
for (const message of issues) console.warn(message)
