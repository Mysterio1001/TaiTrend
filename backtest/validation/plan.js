import { readFileSync } from 'node:fs'
import { createCatalog } from '../../js/store/state.js'
import { strategies } from '../../js/analysis/strategies.js'
import { simulate } from '../engine/index.js'
import { metrics, study } from '../metrics/index.js'
import { walkForward } from './walk.js'
import { prepare } from './signals.js'
import { auditFills, liquidSignals } from './liquidity.js'

const stocks = JSON.parse(readFileSync(new URL('../../data/stocks.json', import.meta.url)))
const { info } = createCatalog(stocks, {})
export const plans = [
  { id: 'shortTerm', mode: 'shortTerm', name: '短線交易', maxDays: 10 },
  { id: 'swing', mode: 'swing', name: '波段操作', maxDays: 60 },
  { id: 'longTermA', mode: 'longTerm', variant: 'A', name: '中長期 A · 過熱出場', maxDays: 240 },
  { id: 'longTermB', mode: 'longTerm', variant: 'B', name: '中長期 B · 過熱續抱', maxDays: 240 }
]
const periods = [
  ['research', '研究期', '2016-01-01', '2020-12-31'],
  ['validation', '驗證期', '2021-01-01', '2022-12-31'],
  ['holdout', '保留期', '2023-01-01', '2025-12-31'],
  ['recent', '近期觀察', '2026-01-01', '2099-12-31']
]
const subset = (histories, codes) => Object.fromEntries(codes.map((code) => [code, histories[code]]))

function run(input) {
  const result = simulate(input)
  const audit = auditFills(result, input.histories)
  const stats = metrics(result, input.capital, input.regimes)
  const { method, ...values } = stats
  const equity = result.equity
  const openProfit = result.openPositions.reduce((sum, t) => sum + t.profit, 0)
  const realized = result.trades.reduce((sum, t) => sum + t.profit, 0)
  if (
    Math.abs(stats.finalValue - input.capital - realized - openProfit) > 0.01 ||
    equity.some((day) => day.cash < -0.01 || !Number.isFinite(day.value))
  )
    throw new Error('資金與交易紀錄對帳失敗')
  return { ...result, audit, method, stats: values, start: equity[0].date, end: equity.at(-1).date }
}

function compact({ stats, start, end }) {
  const { years, byRegime, ...brief } = stats
  return { start, end, ...brief }
}

// 固定規則的切段實驗一律重新建倉。市場環境、年度報酬另外使用連續持有的淨值序列。
function segments(input) {
  const parts = []
  for (const [id, name, start, end] of periods) {
    const calendar = input.calendar.filter((date) => date >= start && date <= end)
    if (calendar.length < 2) continue
    parts.push({
      id,
      name,
      ...compact(run({ ...input, calendar, start: calendar[0], end: calendar.at(-1) }))
    })
  }
  return parts
}

function stressTests(input) {
  const tests = [
    ['ideal', '不計成本', { cost: 'ideal' }],
    ['stress', '高滑價', { cost: 'stress' }],
    ['code', '按代號排序', { ranking: 'code' }],
    ['liquid', '近 20 日成交量中位數 ≥ 100 張', { signals: liquidSignals(input.histories, input.signals) }],
    ['shorter', '持有上限 × 0.8', { maxDays: Math.round(input.maxDays * 0.8) }],
    ['longer', '持有上限 × 1.2', { maxDays: Math.round(input.maxDays * 1.2) }],
    ['larger', '本金 × 10', { capital: input.capital * 10 }]
  ]
  return tests.map(([id, name, options]) => ({ id, name, ...compact(run({ ...input, ...options })) }))
}

export function evaluate(data, options) {
  const { start, end, capital, discount, minFee, codes, log = () => {} } = options
  const { histories, coverage, universe, signals, calendar, regimes } = prepare({
    histories: data.histories,
    info,
    codes,
    start,
    end,
    log
  })
  const common = { calendar, regimes, start, end, capital, discount, minFee, cost: 'standard' }
  const tradable = subset(histories, universe)
  const benchmark = { ...common, histories: subset(histories, ['0050']), mode: 'buyHold' }
  const { method, ...hold } = run(benchmark)
  const runs = [{ id: 'hold', name: '0050 買進持有', ...hold, segments: segments(benchmark) }]
  const studies = {}
  const instruments = {}
  const singles = []
  const groups = [
    ['stocks', '個股', universe.filter((c) => !c.startsWith('00'))],
    ['etfs', '股票型 ETF', universe.filter((c) => c.startsWith('00'))]
  ]
  for (const plan of plans) {
    const { mode, variant } = plan
    log('回測 ' + plan.name)
    const input = { ...common, ...plan, histories: tradable, signals: signals[mode] }
    const { method: description, ...primary } = run(input)
    runs.push({
      ...plan,
      ...primary,
      segments: segments(input),
      stress: stressTests(input),
      groups: groups
        .filter(([, , codes]) => codes.length)
        .map(([id, name, codes]) => ({
          id,
          name,
          count: codes.length,
          ...compact(run({ ...input, histories: subset(histories, codes) }))
        })),
      walk: walkForward(input)
    })
    if (!studies[mode]) {
      const held = calendar.filter((d) => d >= '2023-01-01' && d <= '2025-12-31')
      studies[mode] = { full: study(input) }
      if (held.length > 1) studies[mode].holdout = study({ ...input, calendar: held })
    }
    for (const code of universe) {
      const first = coverage.find((r) => r.code === code).firstSignal[mode]
      if (!first || first >= calendar.at(-1)) continue
      // 以第一個有訊號的收盤日作第零天，兩者從下一個開盤開始承擔風險。
      const solo = { ...input, start: first, histories: subset(histories, [code]), slots: 1, allocation: 1 }
      const own = run(solo)
      const firstOpen = own.equity[1].date
      const passive = run({ ...solo, mode: 'buyHold', start: firstOpen })
      // 補入相同的第零日，以便兩者年化分母一致。
      passive.equity.unshift({ date: first, value: capital, cash: capital, exposure: 0 })
      const passiveStats = metrics(passive, capital, regimes)
      const holdStats = compact({ ...passive, start: first, stats: passiveStats })
      const result = {
        start: first,
        end: own.end,
        stats: compact(own),
        hold: holdStats,
        audit: own.audit.length + passive.audit.length
      }
      singles.push({ code, id: plan.id, ...result })
      if (variant !== 'A') {
        instruments[code] ??= {}
        instruments[code][mode] = result
      }
    }
  }
  return {
    version: data.version,
    sources: data.sources,
    issues: data.issues,
    setup: {
      start,
      end,
      actualStart: calendar[0],
      actualEnd: calendar.at(-1),
      days: calendar.length,
      capital,
      discount,
      minFee,
      slots: 10,
      allocation: 0.1,
      lotSize: 1000,
      universe,
      strategies
    },
    method,
    coverage,
    runs,
    studies,
    singles,
    instruments
  }
}
