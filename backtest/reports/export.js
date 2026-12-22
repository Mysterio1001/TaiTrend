import { mkdirSync, writeFileSync, renameSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + process.pid + '.tmp'
  writeFileSync(tmp, content)
  renameSync(tmp, path)
}

export function csv(input, keys) {
  function cell(value) {
    if (value == null) return ''
    if (typeof value === 'number') return String(Number(value.toFixed(8)))
    const text = Array.isArray(value) ? value.join(' / ') : String(value)
    const safe = /^[=+@\-\t\r]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const lines = [keys.join(','), ...input.map((r) => keys.map((key) => cell(r[key])).join(','))]
  return '\ufeff' + lines.join('\r\n') + '\r\n'
}

function summary(data) {
  const filter = ({ totalReturn, cagr, maxDrawdown, exposure }) => ({
    totalReturn,
    cagr,
    maxDrawdown,
    exposure
  })
  const instruments = {}
  for (const [code, modes] of Object.entries(data.instruments)) {
    instruments[code] = {}
    for (const [mode, { start, end, stats, hold, audit }] of Object.entries(modes)) {
      const { tradeCount, openCount, skippedCount, winRate, totalCosts } = stats
      instruments[code][mode] = {
        start,
        end,
        audit,
        stats: { ...filter(stats), tradeCount, openCount, skippedCount, winRate, totalCosts },
        hold: filter(hold)
      }
    }
  }
  return { version: data.runId, capital: data.setup.capital, instruments }
}

const tradeFields = [
  'id',
  'code',
  'signalDate',
  'entryDate',
  'entrySignal',
  'entryScore',
  'reasonCodes',
  'entryPrice',
  'entryShares',
  'invested',
  'exitSignalDate',
  'exitDate',
  'exitReason',
  'exitPrice',
  'shares',
  'mark',
  'holdingDays',
  'dividends',
  'capitalReturn',
  'commission',
  'tax',
  'slippage',
  'fees',
  'profit',
  'returnPct'
]

export function exportResults(data, dir, site) {
  const writeLocal = (file, body) => write(join(dir, file), body)
  writeLocal('results.json', JSON.stringify(data))
  function combine(key) {
    return data.runs.flatMap((r) => r[key].map((item) => ({ id: r.id, ...item })))
  }
  writeLocal(
    'summary.csv',
    csv(
      data.runs.map((r) => ({ id: r.id, ...r.stats })),
      [
        'id',
        'totalReturn',
        'cagr',
        'winRate',
        'tradeCount',
        'openCount',
        'skippedCount',
        'maxDrawdown',
        'payoffRatio',
        'profitFactor',
        'expectancy',
        'sharpe',
        'volatility',
        'longestLosingStreak',
        'recoveryDays',
        'recovered',
        'totalCosts',
        'costPct',
        'exposure',
        'finalValue'
      ]
    )
  )
  writeLocal('trades.csv', csv(combine('trades'), tradeFields))
  writeLocal('positions.csv', csv(combine('openPositions'), tradeFields))
  writeLocal('skipped.csv', csv(combine('skipped'), ['id', 'code', 'signalDate', 'date', 'side', 'reason']))
  writeLocal('audit.csv', csv(combine('audit'), ['id', 'code', 'date', 'side', 'shares', 'volume', 'reason']))
  writeLocal('equity.csv', csv(combine('equity'), ['id', 'date', 'value', 'cash', 'exposure', 'stale']))
  const studies = []
  for (const [mode, periods] of Object.entries(data.studies)) {
    for (const [period, study] of Object.entries(periods)) {
      for (const group of ['bySignal', 'byScore', 'byReason'])
        for (const row of study[group])
          studies.push({ mode, period, group, ...row, low: row.ci?.[0], high: row.ci?.[1] })
    }
  }
  writeLocal(
    'signals.csv',
    csv(studies, [
      'mode',
      'period',
      'group',
      'signalKey',
      'bucket',
      'reason',
      'horizon',
      'count',
      'mean',
      'median',
      'winRate',
      'low',
      'high'
    ])
  )
  const web =
    JSON.stringify(summary(data), (_, v) => (typeof v === 'number' ? Number(v.toFixed(6)) : v), 2) + '\n'
  writeLocal('backtest.json', web)
  // 報告自包含。HTML 不必透過伺服器，也不再載入遠端資料。
  const view = {
    ...data,
    instruments: undefined,
    sources: undefined,
    runs: data.runs.map(({ trades, skipped, openPositions, equity, ...rest }) => ({
      ...rest,
      tradedCodes: [...new Set([...trades, ...openPositions].map(({ code }) => code))],
      skippedReasons: Object.entries(Object.groupBy(skipped, (t) => t.reason)).map(([key, items]) => [
        key,
        items.length
      ]),
      points: equity.map((day) => [day.date, Math.round(day.value * 100) / 100])
    }))
  }
  const asset = (file) => readFileSync(new URL(file, import.meta.url), 'utf8')
  const html = asset('index.html')
    .replace('/* theme */', () => asset('report.css'))
    .replace('/* data */', () => JSON.stringify(view).replaceAll('<', '\\u003c'))
    .replace('/* dashboard */', () => asset('dashboard.js'))
  writeLocal('index.html', html)
  if (site) write('data/backtest.json', web)
}
