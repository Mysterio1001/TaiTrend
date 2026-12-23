import { fetchHistory, normalizeRows } from '../api/index.js'
import { analyze } from '../analysis/index.js'
import { strategies } from '../analysis/strategies.js'

const MINUTE = 60_000
const TTL = 4 * 60 * MINUTE

export function freshness(date, session) {
  if (!session.verified) return 'cached'
  if (date === session.expectedDate) return 'current'
  return session.phase === 'closed' && date === session.previousDate ? 'pending' : 'stale'
}

export function shouldCheck(record, session, now) {
  if (!record || record.expectedDate !== session.expectedDate) return true
  if (record.status === 'current') return now - record.fetchedAt >= (record.warning ? 30 * MINUTE : TTL)
  const interval = record.status === 'pending' ? 10 * MINUTE : 30 * MINUTE
  return !record.checkedAt || now - record.checkedAt >= interval
}

// 同一個股票與交易日共用進行中的請求。跨交易日則作廢舊工作，包括還在排隊的項目。
export function createMarket({
  state,
  info,
  cache,
  changed,
  notify,
  history = fetchHistory,
  now = Date.now,
  getSession = () => state.session,
  onRollover = () => {}
}) {
  const jobs = new Map()
  const queue = []
  let running = 0

  function setMode(mode) {
    if (typeof mode !== 'string' || !Object.hasOwn(strategies, mode) || state.mode === mode) return false
    synchronize()
    state.mode = mode
    for (const [code, record] of Object.entries(state.records)) {
      if (!record.analysis) continue
      record.analysis = analyze(code, record.analysis.rows, info(code), mode)
      // 排隊時保留的舊資料，在取消或失敗時也必須使用目前的週期。
      const previous = jobs.get(code)?.previous
      if (previous) previous.analysis = record.analysis
    }
    return true
  }

  function loadCache(code) {
    if (state.records[code]) return
    const saved = cache.quote(code, now())
    const session = state.session
    if (!saved || saved.rows.at(-1).date > session.expectedDate) return
    const { source, fetchedAt, rows, warning } = saved
    const analysis = analyze(code, rows, info(code), state.mode)
    const status = freshness(analysis.date, session)
    state.records[code] = {
      analysis,
      source,
      fetchedAt,
      warning,
      expectedDate: session.expectedDate,
      fromCache: true,
      status: !saved.needsRefresh && status === 'current' && now() - fetchedAt < TTL ? 'current' : 'cached'
    }
  }

  function setSession(session) {
    const previous = state.session
    state.session = session
    if (previous.expectedDate === session.expectedDate && previous.verified === session.verified) {
      if (previous.phase !== session.phase) {
        for (const record of Object.values(state.records)) {
          if (record.status === 'pending') record.status = freshness(record.analysis.date, session)
        }
      }
      return false
    }
    for (const job of jobs.values()) job.controller.abort()
    jobs.clear()
    for (const record of Object.values(state.records)) {
      record.status = record.analysis ? freshness(record.analysis.date, session) : 'stale'
      record.checkedAt = null
      record.error = ''
    }
    return true
  }

  function keepQueued(scope) {
    const active = new Set(scope)
    for (let i = queue.length - 1; i >= 0; i--) {
      const job = queue[i]
      if (active.has(job.code)) continue
      queue.splice(i, 1)
      if (jobs.get(job.code) === job) {
        jobs.delete(job.code)
        if (job.previous) state.records[job.code] = job.previous
        else delete state.records[job.code]
      }
      job.resolve()
    }
  }

  // 在請求送出與回應採用前都核對時段，避免計時器兩次檢查間跨過收盤。
  function synchronize() {
    if (setSession(getSession())) queueMicrotask(onRollover)
  }

  async function run(job) {
    const { code, expectedDate, controller } = job
    const previous = state.records[code]
    try {
      const old = previous.analysis
      const result = await history(info(code), {
        expectedDate,
        signal: controller.signal,
        previousRows: old?.rows
      })
      synchronize()
      if (jobs.get(code) !== job) return
      const rows = normalizeRows(result.rows, { until: expectedDate })
      if (!rows.length) throw new Error('未取得有效日線')
      if (old && rows.at(-1).date < old.date) throw new Error('來源行情早於既有資料，已保留較新的行情')
      // 跨日備援有完整波段資料時仍應顯示新收盤，中長期會自行檢查年線是否足夠。
      const required = old?.date === rows.at(-1).date ? strategies.longTerm.minDays : strategies.swing.minDays
      if (old && rows.length < Math.min(required, old.rows.length)) {
        throw new Error('來源回傳的歷史資料不完整，已保留原行情')
      }
      const analysis = analyze(code, rows, info(code), state.mode)
      if (
        old?.date === analysis.date &&
        result.warning &&
        ((old.ready && !analysis.ready) ||
          analysis.comparableCount < Math.min(old.comparableCount, strategies.longTerm.minDays))
      ) {
        throw new Error(result.warning + '。已保留上次驗證的資料')
      }
      const status = freshness(analysis.date, state.session)
      const fetchedAt = now()
      const data = { rows, source: result.source, fetchedAt, warning: result.warning }
      const persisted = cache.saveQuote(code, data)
      const unchanged = old?.date === analysis.date && JSON.stringify(old.rows) === JSON.stringify(rows)
      state.records[code] = {
        status,
        expectedDate,
        analysis,
        source: result.source,
        fetchedAt,
        checkedAt: fetchedAt,
        unchanged,
        persisted,
        warning: result.warning || ''
      }
      if (
        status === 'current' &&
        state.favorites.includes(code) &&
        analysis.ready &&
        analysis.signalKey !== 'neutral' &&
        cache.firstNotice(analysis)
      ) {
        notify(analysis)
      }
    } catch (error) {
      synchronize()
      if (jobs.get(code) !== job) return
      cache.markFailed(code, previous.fetchedAt)
      state.records[code] = {
        ...previous,
        expectedDate,
        status: 'error',
        checkedAt: now(),
        warning: '',
        error: error.message || '無法取得日線資料'
      }
    }
  }

  function drain() {
    while (running < 4 && queue.length) {
      const job = queue.shift()
      if (jobs.get(job.code) !== job) {
        job.resolve()
        continue
      }
      running++
      run(job).finally(() => {
        running--
        const relevant = jobs.get(job.code) === job
        if (relevant) jobs.delete(job.code)
        job.resolve(relevant ? state.records[job.code] : undefined)
        changed()
        drain()
      })
    }
  }

  function request(code, { force = false, priority = false } = {}) {
    synchronize()
    const existing = jobs.get(code)
    if (existing) {
      const position = priority ? queue.indexOf(existing) : -1
      if (position > 0) queue.unshift(...queue.splice(position, 1))
      return existing.promise
    }
    loadCache(code)
    const previous = state.records[code]
    if (!force && !shouldCheck(previous, state.session, now())) return Promise.resolve(previous)
    const { expectedDate } = state.session
    const job = { code, expectedDate, previous, controller: new AbortController() }
    job.promise = new Promise((resolve) => {
      job.resolve = resolve
    })
    jobs.set(code, job)
    state.records[code] = { ...previous, expectedDate, status: 'loading', error: '', warning: '' }
    if (priority) queue.unshift(job)
    else queue.push(job)
    drain()
    return job.promise
  }

  return { setSession, setMode, request, loadCache, keepQueued }
}

export function updateSummary(records, session) {
  const total = records.length
  const count = (status) => records.filter((record) => record?.status === status).length
  const failed = count('error')
  const waiting = count('pending')
  const stale = count('stale')
  const current = count('current')
  const loading = count('loading')
  const index = records[0]
  const suffix = total > 1 ? ` · 符合交易日 ${current}／${total} 檔（含大盤）` : ''
  const phases = {
    intraday: '盤中，顯示上一交易日收盤',
    preopen: '盤前，顯示上一交易日收盤',
    holiday: '休市，顯示最近交易日收盤',
    closed: '當日收盤資料已更新'
  }
  let status = phases[session.phase]
  let tone = 'ok'
  if (!session.verified) {
    status = '交易日曆尚未核實，暫停訊號'
    tone = 'pending'
  } else if (loading || !index) {
    status = '正在取得行情資料…'
    tone = 'loading'
  } else if (failed) {
    status = failed === total ? '行情更新失敗' : '部分行情更新失敗'
    if (records.some((record) => record.status === 'error' && record.analysis)) status += '，保留上次資料'
    tone = 'error'
  } else if (waiting || stale) {
    status = waiting ? '等待盤後資料發布' : '部分行情未達預期交易日'
    tone = 'pending'
  } else if (current !== total) {
    status = '快取待確認'
    tone = 'pending'
  } else if (records.every((r) => r.fromCache)) {
    status = (session.phase === 'closed' ? '當日收盤' : phases[session.phase]) + ' · 使用快取'
  }
  return { status: status + suffix, tone, failed }
}
