const HOUR = 3600000
const LIMIT = 300
const TIMEOUT = 10000
const pauses = new Map()
const finmindCalls = []

function error(kind, message) {
  return Object.assign(new Error(message), { kind })
}

function reserve(provider) {
  if (globalThis.navigator?.onLine === false) throw error('offline', '裝置目前離線')
  const now = Date.now()
  if (provider === 'FinMind') {
    while (finmindCalls.length && finmindCalls[0] <= now - HOUR) finmindCalls.shift()
    if (finmindCalls.length >= LIMIT)
      pauses.set(provider, Math.max(pauses.get(provider) || 0, finmindCalls[0] + HOUR))
  }
  if (now < pauses.get(provider)) {
    const minutes = Math.ceil((pauses.get(provider) - now) / 60000)
    throw error('rate-limit', provider + ' 已達請求上限，請在 ' + minutes + ' 分鐘後再試')
  }
  if (provider === 'FinMind') finmindCalls.push(now)
}

function statusError(provider, status, retryAfter) {
  // FinMind 免費額度用盡時亦會回傳 402。
  if (status === 429 || (provider === 'FinMind' && status === 402)) {
    const now = Date.now()
    const seconds = Number(retryAfter)
    const until = seconds > 0 ? now + seconds * 1000 : Date.parse(retryAfter)
    pauses.set(provider, Math.max(pauses.get(provider) || 0, until > now ? until : now + 60000))
    throw error('rate-limit', provider + ' 目前限制請求頻率（' + status + '），請稍後再試')
  }
  const kind = [502, 503, 504].includes(status) ? 'temporary' : 'http'
  throw error(kind, provider + ' 回應錯誤（' + status + '）')
}

async function getJson(provider, url, signal) {
  signal?.throwIfAborted()
  reserve(provider)
  const controller = new AbortController()
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, TIMEOUT)
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
    if (!response.ok) statusError(provider, response.status, response.headers?.get?.('Retry-After'))
    const body = await response.json()
    if (provider === 'FinMind' && body?.status != null && Number(body.status) !== 200) {
      statusError(provider, Number(body.status))
    }
    return body
  } catch (cause) {
    signal?.throwIfAborted()
    if (controller.signal.aborted) throw error('timeout', provider + ' 連線逾時')
    if (cause.kind) throw cause
    if (cause instanceof SyntaxError) throw error('format', provider + ' 回傳格式異常')
    throw error('network', provider + ' 連線失敗，請檢查網路或跨域限制')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

// 只有暫時性伺服器故障才重試一次。限流、離線及跨域失敗不重送相同請求。
export async function request(provider, url, signal) {
  try {
    return await getJson(provider, url, signal)
  } catch (cause) {
    if (cause.kind !== 'temporary') throw cause
    await new Promise((resolve) => setTimeout(resolve, 500))
    return getJson(provider, url, signal)
  }
}
