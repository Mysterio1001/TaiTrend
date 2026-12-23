const TPEX = 'https://www.tpex.org.tw/www/zh-tw/afterTrading/tradingStock'

function reply(status, body, headers = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

function validMonth(payload, code, month) {
  const table = payload?.tables?.[0]
  const date = month + '01'
  return (
    payload?.stat === 'ok' &&
    payload.code === code &&
    payload.date === date &&
    table?.date === date &&
    Array.isArray(table.fields) &&
    Array.isArray(table.data) &&
    table.data.every(Array.isArray) &&
    table.totalCount === table.data.length
  )
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    // Cloudflare 的路由萬用字元也會匹配路徑後綴，這裡只接受完整的同源端點。
    if (url.origin !== 'https://taitrend.handlebyme.com' || url.pathname !== '/api/tpex')
      return reply(404, { error: '查無此路徑。' })
    if (request.method !== 'GET') return reply(405, { error: '僅支援 GET。' }, { Allow: 'GET' })

    const code = url.searchParams.get('code') ?? ''
    const month = url.searchParams.get('month') ?? ''
    if (
      [...url.searchParams].length !== 2 ||
      !/^\d{4}[A-Z0-9]{0,2}$/.test(code) ||
      !/^(?!0000)\d{4}(0[1-9]|1[0-2])$/.test(month)
    ) {
      return reply(400, { error: '請提供正確的證券代號及年月（YYYYMM）。' })
    }

    const date = month.slice(0, 4) + '/' + month.slice(4) + '/01'
    const params = new URLSearchParams({ date, code, response: 'json' })
    const signal = AbortSignal.timeout(8000)
    try {
      const response = await fetch(TPEX + '?' + params, { signal, redirect: 'manual', cache: 'no-store' })
      if (response.status === 429) return reply(429, { error: '櫃買中心限制查詢次數，請稍後再試。' })
      if (!response.ok) return reply(502, { error: `櫃買中心回應異常（HTTP ${response.status}）。` })
      const payload = await response.json()
      if (validMonth(payload, code, month)) return reply(200, payload)
    } catch {
      if (signal.aborted) return reply(504, { error: '櫃買中心查詢逾時，請稍後再試。' })
    }
    return reply(502, { error: '無法取得有效的櫃買中心資料。' })
  }
}
