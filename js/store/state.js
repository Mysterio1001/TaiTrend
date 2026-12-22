import { analyze } from '../analysis/index.js'
import { strategies } from '../analysis/strategies.js'

export const symbolPattern = /^\d{4}[A-Z0-9]{0,2}$/
export const pageSize = 12

export function createCatalog({ stocks, date }, categories) {
  const entries = new Map()
  const groups = new Map(
    Object.entries(categories).flatMap(([group, list]) => list.map((code) => [code, group]))
  )
  for (const line of stocks) {
    const [code, name, market, type, industry] = line.split('|')
    entries.set(code, {
      code,
      name,
      market,
      type,
      industry,
      group: groups.get(code) || (type === '股票' ? market : type),
      desc: [market, industry || type].join(' · ')
    })
  }
  const codes = [...entries.keys()]
  const tabs = ['我的最愛', ...Object.keys(categories), '全部股票']
  const index = { code: 'TAIEX', name: '加權指數', type: '指數', market: '上市' }
  function info(code) {
    if (code === index.code) return index
    return entries.get(code) || { code, name: code, type: '', group: '自訂', desc: '尚未收錄於股票清單' }
  }
  return { entries, codes, info, categories, tabs, date }
}

export function createState(favorites, session, mode = 'swing', stockView = 'card') {
  return {
    favorites,
    session,
    mode,
    stockView,
    tab: '我的最愛',
    page: 1,
    sort: 'score',
    query: '',
    activeCode: '',
    chartInterval: 'day',
    records: Object.create(null)
  }
}

const normalize = (s) => s.trim().toUpperCase().replaceAll('臺', '台')

function matchOrder(code, name, query) {
  if (code === query) return 0
  if (name === query) return 1
  if (code.startsWith(query)) return 2
  if (name.startsWith(query)) return 3
  if (code.includes(query)) return 4
  return name.includes(query) ? 5 : -1
}

export function search(query, catalog, extra = []) {
  const q = normalize(query)
  if (!q) return []
  const results = []
  for (const code of new Set([...catalog.codes, ...extra])) {
    const name = normalize(catalog.info(code).name)
    const order = matchOrder(code, name, q)
    if (order >= 0) results.push({ code, order })
  }
  return results
    .sort((a, b) => a.order - b.order || a.code.localeCompare(b.code))
    .map((result) => result.code)
}

// 只在打開個股詳情時比較三種週期。相同的日線不因其他股票更新而重算。
const comparisons = new WeakMap()
function trendsOf(record) {
  if (record?.status !== 'current' || !record.analysis) return
  const a = record.analysis
  if (!comparisons.has(a.rows)) {
    const trends = {}
    for (const mode of Object.keys(strategies)) {
      const result = a.mode === mode ? a : analyze(a.code, a.rows, a.info, mode)
      trends[mode] = result.ready ? result.trend : result.signal
    }
    comparisons.set(a.rows, trends)
  }
  return comparisons.get(a.rows)
}

export function viewOf(state, catalog) {
  const { tab, sort, favorites, query, records } = state
  const { categories, info, tabs } = catalog
  const list = tab === '我的最愛' ? favorites : categories[tab] || catalog.codes
  const totalPages = tab === '全部股票' ? Math.ceil(list.length / pageSize) : 1
  const page = Math.max(1, Math.min(state.page, totalPages))
  const codes = totalPages > 1 ? list.slice((page - 1) * pageSize, page * pageSize) : list.slice()
  const value = (code) =>
    records[code]?.status === 'current'
      ? (records[code].analysis?.[sort === 'score' ? 'score' : 'changePct'] ?? -Infinity)
      : -Infinity
  if (sort === 'code') codes.sort()
  else codes.sort((a, b) => value(b) - value(a) || a.localeCompare(b))
  const results = search(query, catalog, favorites)
  return {
    codes,
    trends: trendsOf(records[state.activeCode]),
    tabs,
    info,
    page,
    totalPages,
    total: list.length,
    matches: results.slice(0, 15),
    matchCount: results.length,
    expectedDate: state.session.expectedDate
  }
}

export function activeSymbols(state, view) {
  return [
    ...new Set(
      [
        'TAIEX',
        state.activeCode,
        ...state.favorites,
        ...view.codes,
        ...view.matches.filter((code) => state.records[code])
      ].filter(Boolean)
    )
  ]
}
