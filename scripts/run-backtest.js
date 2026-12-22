import { parseArgs } from 'node:util'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadHistory } from '../backtest/data/index.js'
import { hash, symbols } from '../backtest/data/store.js'
import { evaluate } from '../backtest/validation/plan.js'
import { exportResults } from '../backtest/reports/export.js'

const { values } = parseArgs({
  options: {
    db: { type: 'string', default: '.backtest/history.sqlite' },
    out: { type: 'string', default: '.backtest/report' },
    from: { type: 'string', default: '2016-01-01' },
    to: { type: 'string', default: '2025-12-31' },
    capital: { type: 'string', default: '1000000' },
    discount: { type: 'string', default: '1' },
    'min-fee': { type: 'string', default: '20' },
    codes: { type: 'string', default: symbols.join(',') },
    site: { type: 'boolean', default: false }
  }
})
const codes = [...new Set(values.codes.split(',').map((c) => c.trim().toUpperCase()))].filter(
  (c) => c !== 'TAIEX'
)
if (!codes.length || codes.some((code) => !/^\d{4}[A-Z0-9]{0,2}$/.test(code)))
  throw new Error('請填入有效的代號清單')
const settings = {
  capital: Number(values.capital),
  discount: Number(values.discount),
  minFee: Number(values['min-fee']),
  start: values.from,
  end: values.to,
  codes
}
if (
  !(
    settings.capital > 0 &&
    Number.isSafeInteger(settings.capital) &&
    settings.discount > 0 &&
    settings.discount <= 1 &&
    settings.minFee >= 0 &&
    Number.isFinite(settings.minFee)
  )
)
  throw new Error('本金、手續費折扣或最低手續費無效')
const dirs = ['js/analysis', 'backtest/engine', 'backtest/data', 'backtest/metrics', 'backtest/validation']
const files = [
  'js/api/rows.js',
  'js/store/state.js',
  'data/stocks.json',
  ...dirs.flatMap((dir) =>
    readdirSync(dir)
      .filter((file) => file.endsWith('.js'))
      .sort()
      .map((file) => dir + '/' + file)
  )
]
const implementation = hash(JSON.stringify(files.map((file) => [file, hash(readFileSync(file))])))
const data = loadHistory(values.db, ['TAIEX', '0050', ...codes], settings)
const runId = hash(JSON.stringify([data.version, implementation, settings]))
const report = evaluate(data, { ...settings, log: console.log })
Object.assign(report, { runId, implementation })
exportResults(report, values.out, values.site)
console.table(
  report.runs.map(({ name, stats }) => ({
    版本: name,
    累積報酬: stats.totalReturn.toFixed(2) + '%',
    年化: stats.cagr.toFixed(2) + '%',
    最大回撤: stats.maxDrawdown.toFixed(2) + '%',
    平倉筆數: stats.tradeCount,
    勝率: stats.tradeCount ? stats.winRate.toFixed(2) + '%' : '—',
    平均持股: stats.exposure.toFixed(2) + '%'
  }))
)
for (const row of report.coverage) if (row.excluded) console.warn('排除', row.code, row.excluded)
for (const issue of report.issues) console.warn(issue)
console.log('固定樣本研究結果', runId.slice(0, 12), resolve(values.out, 'index.html'))
