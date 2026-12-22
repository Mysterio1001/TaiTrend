import { escape } from './format.js'
import { modeNote, modeTabs } from './modes.js'
import { strategies } from '../analysis/strategies.js'
import { alertItem, alertNote, market, summarize } from './overview.js'
import { card, noMatches, searchItem, sheetContent, sheetHeader, stockRow } from './stock.js'
import { performanceSection } from './performance.js'

const previous = new WeakMap()
const byId = (id) => document.getElementById(id)

// 各區只更新有變動的內容。更新行情、排序或切頁後，鍵盤焦點仍在原本操作的按鈕。
function preserveFocus(container, update) {
  const active = document.activeElement
  const restore = active && container.contains(active)
  update()
  if (!restore || document.activeElement === active) return
  const buttons = [...container.querySelectorAll('button:not(:disabled)')]
  const key = ['open', 'star', 'retry', 'page', 'tab', 'mode'].find((k) => active.dataset[k])
  const replacement =
    (active.id && byId(active.id)) ||
    buttons.find((b) => key && b.dataset[key] === active.dataset[key]) ||
    buttons.find((b) => b.getAttribute('aria-current') === 'page' && key === 'page') ||
    (container.classList.contains('sheet-content') ? byId('close-sheet') : buttons[0]) ||
    byId('search-input')
  replacement?.focus({ preventScroll: true })
}

function updateContent(container, html) {
  if (previous.get(container) === html) return
  preserveFocus(container, () => {
    container.innerHTML = html
  })
  previous.set(container, html)
}

// 保留其他股票的 DOM，避免每次單檔回應都清空整頁卡片、通知或搜尋結果。
function updateList(container, entries) {
  preserveFocus(container, () => {
    const items = new Map([...container.children].map((node) => [node.dataset.uiKey, node]))
    entries.forEach(([key, html], index) => {
      let node = items.get(key)
      if (!node || previous.get(node) !== html) {
        const template = document.createElement('template')
        template.innerHTML = html.trim()
        const next = template.content.firstElementChild
        next.dataset.uiKey = key
        previous.set(next, html)
        if (node) node.replaceWith(next)
        node = next
      }
      items.delete(key)
      if (container.children[index] !== node) {
        container.insertBefore(node, container.children[index] ?? null)
      }
    })
    for (const node of items.values()) node.remove()
  })
}

export function pagination({ page, totalPages }) {
  const begin = Math.max(1, Math.min(page - 2, totalPages - 4))
  const end = Math.min(totalPages, begin + 4)
  const button = (target, label, disabled = false) =>
    `<button type="button" class="tab" data-page="${target}"${disabled ? ' disabled' : ''}
      ${label === page ? 'aria-current="page"' : ''}>${label}</button>`
  const pages = []
  if (begin > 1) pages.push(button(1, 1))
  if (begin > 2) pages.push('…')
  for (let n = begin; n <= end; n++) pages.push(button(n, n))
  if (end < totalPages - 1) pages.push('…')
  if (end < totalPages) pages.push(button(totalPages, totalPages))
  return `<nav class="pagination" aria-label="股票分頁">
    ${button(Math.max(1, page - 1), '上一頁', page === 1)}
    ${pages.join('')}
    ${button(Math.min(totalPages, page + 1), '下一頁', page === totalPages)}</nav>`
}

function renderSearch(state, view, favorites) {
  const query = state.query.trim()
  byId('search-results').hidden = !query
  const entries = query
    ? view.matches.map((code) => [
        code,
        searchItem(view.info(code), favorites.has(code), state.records[code])
      ])
    : []
  if (query && !entries.length) {
    entries.push(['empty', `<div>${noMatches(query)}</div>`])
  } else if (query && view.matchCount > entries.length) {
    entries.push([
      'more',
      `<p class="search-empty">共 ${view.matchCount} 檔符合，先顯示前 ${entries.length} 檔。請輸入更完整的名稱或代號。</p>`
    ])
  }
  updateList(byId('search-list'), entries)
}

function renderGrid(state, view, favorites) {
  const { total, page, totalPages, expectedDate } = view
  const paged = totalPages > 1
  const count = `<span class="stock-count">共 ${total} 檔</span>`
  const note = paged
    ? `${count} <span class="page-count">· 第 ${page}／${totalPages} 頁。</span>`
    : `${escape(state.tab)}${count}。<span class="stock-hint">點星星加入或移除最愛，點開分析查看指標與資料來源。</span>`
  updateContent(
    byId('section-note'),
    `<b>${strategies[state.mode].name}</b> · ${note} <a href="#temperature">多空溫度是什麼？</a>`
  )
  const list = state.stockView === 'list' && view.codes.length > 0
  for (const button of byId('view-switch').querySelectorAll('[data-view]')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === state.stockView))
  }
  const renderStock = list ? stockRow : card
  const entries = view.codes.map((code) => [
    code,
    renderStock(view.info(code), favorites.has(code), state.records[code], expectedDate)
  ])
  if (!entries.length) {
    const message =
      state.tab === '我的最愛'
        ? '最愛清單是空的。到其他分類或搜尋股票，點星星加入追蹤。'
        : '這個分類目前沒有標的。'
    entries.push(['empty', `<div class="card span-full"><p class="empty-note">${message}</p></div>`])
  }
  byId('stock-cards').hidden = list
  byId('stock-list').hidden = !list
  updateList(byId('stock-cards'), list ? [] : entries)
  updateList(byId('stock-rows'), list ? entries : [])
  updateContent(byId('stock-pages'), paged ? pagination(view) : '')
}

function renderSheet(state, view, favorites) {
  const code = state.activeCode
  const sheet = byId('sheet')
  if (!code) {
    if (sheet.dataset.code) {
      sheet.replaceChildren()
      delete sheet.dataset.code
    }
    return
  }
  const favorite = favorites.has(code)
  const info = view.info(code)
  if (sheet.dataset.code !== code) {
    sheet.innerHTML = sheetHeader(info, favorite)
    sheet.dataset.code = code
    sheet.scrollTop = 0
  } else {
    const star = sheet.querySelector('[data-star]')
    if (star.classList.contains('on') !== favorite) {
      star.classList.toggle('on', favorite)
      star.setAttribute('aria-pressed', String(favorite))
      star.setAttribute('aria-label', (favorite ? '從我的最愛移除 ' : '加入我的最愛 ') + (info.name || code))
      star.querySelector('.star-label').textContent = favorite ? '已在最愛' : '加入最愛'
    }
  }
  updateContent(sheet.querySelector('.mode-tabs'), modeTabs(state.mode, 'detail', view.trends))
  const content = sheet.querySelector('.sheet-content')
  content.setAttribute('aria-labelledby', 'detail-' + state.mode)
  updateContent(
    content,
    sheetContent(code, state.records[code], view.expectedDate, {
      research: view.research,
      isETF: info.type === 'ETF',
      chartInterval: state.chartInterval
    })
  )
  updateContent(sheet.querySelector('.sheet-history'), performanceSection(view.backtest, code, state.mode))
}

export function render(state, view) {
  const favorites = new Set(state.favorites)
  const summary = summarize(state)
  updateContent(byId('mode-tabs'), modeTabs(state.mode))
  updateContent(byId('mode-note'), modeNote(state.mode))
  byId('market').setAttribute('aria-labelledby', 'market-' + state.mode)
  const entry = state.mode === 'longTerm' ? '長期趨勢符合觀察條件' : '留意進場'
  byId('alert-hint').textContent =
    `${strategies[state.mode].name} · 只統計最愛中符合交易日且資料完整的標的。紅色代表${entry}，黃色代表過熱，綠色代表趨勢偏弱。點通知查看判斷依據。`
  updateContent(byId('market'), market(state, summary, view.expectedDate))
  updateList(byId('alert-list'), [
    ['note', `<p class="empty-note span-full">${alertNote(summary, favorites.size)}</p>`],
    ...summary.alerts.map((code) => [code, alertItem(view.info(code), state.records[code])])
  ])
  updateContent(
    byId('tabs'),
    view.tabs
      .map(
        (tab) =>
          `<button type="button" class="tab" role="tab" aria-controls="grid"
      data-tab="${escape(tab)}" aria-selected="${state.tab === tab}" tabindex="${state.tab === tab ? 0 : -1}">${escape(tab)}</button>`
      )
      .join('')
  )
  renderSearch(state, view, favorites)
  renderGrid(state, view, favorites)
  renderSheet(state, view, favorites)
}
