import { fetchHistory, normalizeRows } from '../api/index.js'
import { HISTORY_LENGTH, latestIssue } from '../api/rows.js'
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
  const interval = ['pending', 'unconfirmed'].includes(record.status) ? 10 * MINUTE : 30 * MINUTE
  return !record.checkedAt || now - record.checkedAt >= interval
}

// 只缺開頭的舊資料時，較短週期仍可使用。已知交易日中途消失或失去比價依據時，暫停訊號。
function historyChange(previous, rows) {
  if (!previous?.length) return ''
  const byDate = new Map(rows.map((row) => [row.date, row]))
  const first = rows[0].date
  for (const old of previous) {
    if (old.date < first) continue
    const next = byDate.get(old.date)
    if (!next || (old.volume > 0 && next.volume === 0)) return 'gap'
    if (next.nonComparable && !next.adjustedClose && (!old.nonComparable || old.adjustedClose)) return 'gap'
  }
  // 滿 720 筆時允許歷史視窗隨新收盤自然向前移動。
  return rows.length < HISTORY_LENGTH && first > previous[0].date ? 'shorter' : ''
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
    if (!saved || saved.rows.at(-1).date > session.expectedDate || latestIssue(code, saved.rows)) return
    const { source, fetchedAt, rows, warning } = saved
    if (saved.uncheckedIndex) {
      // 舊版大盤未經官方核對，僅供歷史銜接，不能在驗證失敗時顯示成已核對的價格。
      state.records[code] = { status: 'cached', retainedRows: rows, expectedDate: session.expectedDate }
      return
    }
    const analysis = analyze(code, rows, info(code), state.mode)
    const usable = !saved.needsRefresh && freshness(analysis.date, session) === 'current'
    state.records[code] = {
      analysis,
      source,
      fetchedAt,
      warning,
      expectedDate: session.expectedDate,
      fromCache: true,
      status: usable && now() - fetchedAt < (warning ? 30 * MINUTE : TTL) ? 'current' : 'cached'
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
      // 日曆更正不能把先前未核對的行情重新標成「已更新」。
      const status = record.analysis ? freshness(record.analysis.date, session) : 'stale'
      record.status = status === 'current' ? 'cached' : status
      record.checkedAt = null
      record.error = ''
      record.pendingReason = ''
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
    function unconfirmed(reason) {
      cache.markFailed(code, previous.fetchedAt)
      state.records[code] = {
        ...previous,
        expectedDate,
        status: 'unconfirmed',
        checkedAt: now(),
        pendingReason: reason
      }
    }
    try {
      const old = previous.analysis
      const previousRows = previous.retainedRows || old?.rows
      const result = await history(info(code), {
        expectedDate,
        previousDate: state.session.previousDate,
        signal: controller.signal,
        previousRows
      })
      synchronize()
      if (jobs.get(code) !== job) return
      const rows = normalizeRows(result.rows, { until: expectedDate })
      if (result.pendingReason) return unconfirmed(result.pendingReason)
      if (rows.at(-1)?.date !== expectedDate && result.rows?.some((row) => row?.date === expectedDate))
        return unconfirmed('當日價格或成交量欄位不完整')
      if (!rows.length) throw new Error('未取得有效日線')
      if (old && rows.at(-1).date < old.date) throw new Error('來源行情早於既有資料，已保留較新的行情')
      const issue = latestIssue(code, rows)
      if (issue) return unconfirmed(issue)
      const date = rows.at(-1).date
      const status = freshness(date, state.session)
      // 當日尚未公布時，不以備援回傳的昨日價格覆蓋已核對的前收。
      if (status !== 'current' && old?.date === date) {
        state.records[code] = { ...previous, status, checkedAt: now(), warning: result.warning || '' }
        return
      }
      const change = historyChange(old && previousRows, rows)
      if (change === 'gap') return unconfirmed('歷史行情中斷或價格基準尚未核對')
      const shorter = change === 'shorter'
      if (shorter && (date <= previousRows.at(-1).date || rows.length < strategies.swing.minDays))
        return unconfirmed('歷史行情尚未補齊')
      const analysis = analyze(code, rows, info(code), state.mode)
      if (analysis.discontinuity && analysis.comparableCount === 1)
        return unconfirmed('最新兩筆收盤價尚無法核對')
      if (old && analysis.comparableCount < Math.min(old.comparableCount, rows.length))
        return unconfirmed('可比較的歷史行情減少，價格基準尚未核對')
      // 跨日備援足以做波段時仍可顯示新收盤，但不得取代已核對的長歷史。
      const warning = [result.warning, shorter && '部分歷史行情尚未補齊，已保留原有歷史資料'].filter(Boolean).join('。')
      const fetchedAt = now()
      let persisted
      if (!shorter && status === 'current') {
        persisted = cache.saveQuote(code, {
          rows, source: result.source, fetchedAt, warning, indexVerified: code === 'TAIEX'
        })
      }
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
        warning,
        ...(shorter ? { retainedRows: previousRows } : {})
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
    state.records[code] = { ...previous, expectedDate, status: 'loading', error: '', warning: '', pendingReason: '' }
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
  const unconfirmed = count('unconfirmed')
  const warnings = records.filter((record) => record?.status === 'current' && record.warning).length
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
  } else if (unconfirmed) {
    status = unconfirmed === total ? '收盤資料待確認' : '部分收盤資料待確認'
    tone = 'pending'
  } else if (waiting || stale) {
    status = waiting ? '等待盤後資料發布' : '部分行情未達預期交易日'
    tone = 'pending'
  } else if (current !== total) {
    status = '快取待確認'
    tone = 'pending'
  } else if (warnings) {
    status = (session.phase === 'closed' ? '當日行情已取得' : phases[session.phase]) + '，部分資料待補查'
    tone = 'pending'
  } else if (records.every((r) => r.fromCache)) {
    status = (session.phase === 'closed' ? '當日收盤' : phases[session.phase]) + ' · 使用快取'
  }
  return { status: status + suffix, tone, failed, unconfirmed, warnings }
}
