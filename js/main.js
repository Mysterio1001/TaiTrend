import { activeSymbols, createCatalog, createState, symbolPattern, viewOf } from './store/state.js'
import { createCache } from './services/cache.js'
import { createMarket, updateSummary } from './services/market.js'
import { loadCalendar, marketSession } from './services/tradingCalendar.js'
import { render } from './ui/index.js'

const byId = (id) => document.getElementById(id)

async function localData(file) {
  const response = await fetch(new URL('../data/' + file + '.json', import.meta.url))
  if (!response.ok) throw new Error('無法載入 ' + file)
  return response.json()
}

function toast(title, message, warn = false) {
  const container = byId('toasts')
  const el = document.createElement('div')
  el.className = warn ? 'toast warn' : 'toast'
  el.innerHTML = '<button type="button" aria-label="關閉通知">✕</button><b></b><span></span>'
  el.querySelector('b').textContent = title
  el.querySelector('span').textContent = message
  el.querySelector('button').onclick = () => el.remove()
  container.append(el)
  if (container.children.length > 3) container.firstElementChild.remove()
  setTimeout(() => el.remove(), 7000)
}

function showStatus(state, scope, dismissed) {
  const records = scope.map((code) => state.records[code])
  const { status, tone, failed } = updateSummary(records, state.session)
  const el = byId('data-status')
  const dot = document.createElement('span')
  dot.className = 'dot ' + tone
  el.replaceChildren(dot, status)
  byId('data-time').textContent =
    (state.session.verified ? '預期交易日 ' : '推估交易日 ') +
    state.session.expectedDate +
    ' · 台北時間 · 日線資料'
  const problems = records.filter((r) => r?.error || r?.warning)
  const warnings = [...new Set(problems.map((r) => r.error || r.warning))]
  if (records.some((r) => r?.persisted === false))
    warnings.push('瀏覽器無法寫入行情快取，本次資料僅保留在記憶體。')
  const title = failed ? `${failed} 檔更新失敗` : '資料來源提醒'
  const body = warnings.slice(0, 3).join('。')
  const key = title + body
  byId('api-alert-title').textContent = title
  byId('api-alert-body').textContent = body
  byId('api-alert').hidden = !body || dismissed === key
  byId('api-alert').dataset.key = key
  byId('api-retry-btn').hidden = !problems.length
}

async function start() {
  const [stocks, categories, dates] = await Promise.all([
    localData('stocks'),
    localData('categories'),
    localData('holidays')
  ])
  let calendar = await loadCalendar(Date.now(), dates)
  const catalog = createCatalog(stocks, categories)
  let storage
  try {
    storage = window.localStorage
  } catch {
    /* 私密瀏覽允許僅在本頁使用 */
  }
  const cache = createCache(storage)
  const state = createState(cache.favorites(), marketSession(Date.now(), calendar))
  let dismissed = ''
  let frame = null
  let opener
  const backdrop = byId('backdrop')
  const searchInput = byId('search-input')
  const view = () => viewOf(state, catalog)
  const market = createMarket({
    state,
    info: catalog.info,
    cache,
    getSession: () => marketSession(Date.now(), calendar),
    onRollover: () => refresh(),
    changed() {
      if (frame === null) frame = requestAnimationFrame(paint)
    },
    notify(a) {
      toast(a.info.name + ' ' + a.code + ' · ' + a.date, a.signal + '。' + a.plain, a.signalKey !== 'entry')
    }
  })

  function paint() {
    if (frame !== null) cancelAnimationFrame(frame)
    frame = null
    const current = view()
    render(state, current)
    showStatus(state, activeSymbols(state, current), dismissed)
  }

  function refresh({ force = false, retry = false } = {}) {
    market.setSession(marketSession(Date.now(), calendar))
    const scope = activeSymbols(state, view())
    market.keepQueued(scope)
    const targets = retry
      ? scope.filter((code) => {
          const r = state.records[code]
          return r?.error || r?.warning || r?.status === 'pending' || r?.status === 'stale'
        })
      : scope
    const jobs = targets.map((code) => market.request(code, { force: force || retry }))
    paint()
    return Promise.all(jobs)
  }

  async function manualRefresh(retry) {
    dismissed = ''
    const records = (await refresh({ force: !retry, retry })).filter(Boolean)
    if (records.length === 0) return
    const current = records.filter((r) => r.status === 'current')
    const same = current.filter((r) => r.unchanged).length
    const failed = records.filter((r) => r.status === 'error').length
    const other = records.length - current.length - failed
    toast(
      '查詢結果',
      [
        current.length > same && `${current.length - same} 檔取得新資料`,
        same && `${same} 檔資料未變`,
        other && `${other} 檔待確認`,
        failed && `${failed} 檔失敗`
      ]
        .filter(Boolean)
        .join('、'),
      failed > 0
    )
  }

  function selectStock(code, trigger) {
    if (!symbolPattern.test(code)) return
    if (!state.activeCode) {
      opener = { trigger, parent: trigger.closest('#grid,#search-list,#alert-list'), code }
    }
    state.activeCode = code
    market.request(code, { priority: true })
    paint()
    document.body.classList.add('detail-open')
    for (const el of document.querySelectorAll('header,main')) el.inert = true
    backdrop.classList.add('open')
    byId('close-sheet').focus({ preventScroll: true })
  }

  function closeStock() {
    if (!state.activeCode) return
    state.activeCode = ''
    backdrop.classList.remove('open')
    document.body.classList.remove('detail-open')
    for (const el of document.querySelectorAll('header,main')) el.inert = false
    paint()
    const target = opener.trigger.isConnected
      ? opener.trigger
      : opener.parent?.querySelector('[data-open="' + opener.code + '"]')
    const focusTarget = target || searchInput
    focusTarget.focus({ preventScroll: true })
  }

  function toggleFavorite(code) {
    if (!symbolPattern.test(code)) return
    const adding = !state.favorites.includes(code)
    state.favorites = adding ? [...state.favorites, code] : state.favorites.filter((c) => c !== code)
    const saved = cache.saveFavorites(state.favorites)
    const label = saved ? catalog.info(code).name : '瀏覽器無法儲存變更，重新載入後將不會保留。'
    toast(adding ? '已加入我的最愛' : '已移除最愛', label, !saved)
    if (adding) market.request(code, { priority: true })
    paint()
  }

  function updateSearch() {
    state.query = searchInput.value.trim()
    for (const code of view().matches) market.loadCache(code)
    paint()
  }

  searchInput.addEventListener('input', updateSearch)
  byId('search-clear').onclick = () => {
    searchInput.value = ''
    updateSearch()
    searchInput.focus()
  }
  byId('search-form').onsubmit = (event) => {
    event.preventDefault()
    updateSearch()
    const { matches, matchCount } = view()
    const q = state.query.toUpperCase()
    const exact = matches.find((code) => code === q || catalog.info(code).name.toUpperCase() === q)
    if (!q) return searchInput.focus()
    if (exact || matchCount === 1) selectStock(exact || matches[0], searchInput)
    else if (!matchCount && symbolPattern.test(q)) selectStock(q, searchInput)
    else byId('search-results').scrollIntoView({ block: 'nearest' })
  }

  document.addEventListener('click', (event) => {
    if (event.target === backdrop) return closeStock()
    const btn = event.target.closest('button')
    if (!btn) return
    if (btn.id === 'close-sheet') return closeStock()
    const { open, star, tab, page, retry } = btn.dataset
    if (open) selectStock(open, btn)
    else if (star) toggleFavorite(star)
    else if (retry) {
      dismissed = ''
      market.request(retry, { force: true, priority: true })
      paint()
    } else if (tab || page) {
      if (tab) state.tab = tab
      state.page = Number(page) || 1
      refresh()
      if (page) {
        byId('section-note').scrollIntoView({ block: 'start' })
        byId('grid').querySelector('[data-open]')?.focus({ preventScroll: true })
      }
    }
  })

  document.addEventListener('keydown', (event) => {
    if (state.activeCode) {
      if (event.key === 'Escape') closeStock()
      if (event.key === 'Tab') {
        const buttons = [...byId('sheet').querySelectorAll('button:not(:disabled)')]
        const first = buttons[0],
          last = buttons.at(-1)
        if (document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const target = event.shiftKey ? last : first
          target.focus()
        }
      }
    } else if (event.target.matches('[data-tab]') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault()
      const tabs = [...byId('tabs').children]
      const delta = event.key === 'ArrowLeft' ? -1 : 1
      const next = tabs[(tabs.indexOf(event.target) + delta + tabs.length) % tabs.length]
      next.focus()
      next.click()
    }
  })

  byId('sort').onchange = (event) => {
    state.sort = event.target.value
    paint()
  }
  byId('refresh-btn').onclick = () => manualRefresh(false)
  byId('api-retry-btn').onclick = () => manualRefresh(true)
  byId('api-alert-close').onclick = () => {
    dismissed = byId('api-alert').dataset.key
    byId('api-alert').hidden = true
  }
  byId('sources').textContent =
    '資料來源為 FinMind、臺灣證券交易所及證券櫃檯買賣中心。個別行情的交易日、來源和查詢時間列在該標的旁。' +
    '盤中使用上一交易日收盤資料，收盤後依發布情況更新。盤後查不到當日價格時暫停該檔訊號。' +
    `股票清單共 ${catalog.codes.length.toLocaleString('zh-TW')} 檔，整理於 ${catalog.date}。` +
    '最愛清單保存在此瀏覽器，查詢時會將個別證券代號送到行情提供者。'
  refresh()

  // 檢查時段切換及到期紀錄。隱藏分頁不輪詢，回到前景時立即確認。
  async function checkSession() {
    if (document.hidden) return
    const session = marketSession(Date.now(), calendar)
    if (!session.verified) calendar = await loadCalendar(Date.now(), calendar)
    refresh()
  }
  // 對齊整分鐘，開頁於 13:29:59 時仍能在 13:30 準時檢查。
  function schedule() {
    setTimeout(
      () => {
        checkSession()
        schedule()
      },
      60_000 - (Date.now() % 60_000)
    )
  }
  schedule()
  document.addEventListener('visibilitychange', checkSession)
  window.addEventListener('online', () => refresh({ retry: true }))
}

start().catch((error) => {
  console.error(error)
  byId('data-status').textContent = '網站初始化失敗，請重新載入。'
  byId('refresh-btn').textContent = '重新載入'
  byId('refresh-btn').onclick = () => location.reload()
})
