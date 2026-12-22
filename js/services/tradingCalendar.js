const DAY = 86_400_000
const TWSE = 'https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json&date='
const taipei = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hourCycle: 'h23',
  hour: '2-digit',
  minute: '2-digit'
})

function validYear(year, schedule) {
  if (!Array.isArray(schedule?.closed) || !Array.isArray(schedule.open)) return false
  // 元旦逢週末時可於前一年補假。其餘年份的元旦須明列休市。
  const newYear = year + '-01-01'
  if (![0, 6].includes(new Date(newYear).getUTCDay()) && !schedule.closed.includes(newYear)) return false
  // 年度表應含國曆開市、農曆封關與開市，並涵蓋年初、年中及年末休市。
  if (
    schedule.open.length < 3 ||
    !schedule.open.some((date) => String(date) < year + '-01-10') ||
    !schedule.closed.some((date) => String(date) > newYear && String(date) < year + '-03-01') ||
    !schedule.closed.some((date) => String(date) >= year + '-04-01' && String(date) < year + '-07-01') ||
    !schedule.closed.some((date) => String(date) >= year + '-10-01')
  )
    return false
  const dates = [...schedule.closed, ...schedule.open]
  return (
    new Set(dates).size === dates.length &&
    dates.every(
      (date) =>
        typeof date === 'string' &&
        date.startsWith(year + '-') &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date
    )
  )
}

export function marketSession(now, calendar = {}) {
  const parts = Object.fromEntries(taipei.formatToParts(now).map((p) => [p.type, p.value]))
  const today = [parts.year, parts.month, parts.day].join('-')
  const minutes = Number(parts.hour) * 60 + Number(parts.minute)
  let verified = true
  const checked = new Map()
  function isOpen(date) {
    const year = date.slice(0, 4)
    if (!checked.has(year)) checked.set(year, validYear(year, calendar[year]))
    if (!checked.get(year)) verified = false
    else {
      const schedule = calendar[year]
      if (schedule.open.includes(date)) return true
      if (schedule.closed.includes(date)) return false
    }
    const weekday = new Date(date).getUTCDay()
    return weekday !== 0 && weekday !== 6
  }
  // 使用 UTC 推移日曆上的日期，不受執行裝置的時區及夏令時間影響。
  function previousSession(date) {
    let time = Date.parse(date)
    let day
    do {
      time -= DAY
      day = new Date(time).toISOString().slice(0, 10)
    } while (!isOpen(day))
    return day
  }
  const phase = !isOpen(today) ? 'holiday' : minutes < 540 ? 'preopen' : minutes < 810 ? 'intraday' : 'closed'
  const expectedDate = phase === 'closed' ? today : previousSession(today)
  const previousDate = previousSession(expectedDate)
  return { today, expectedDate, previousDate, phase, verified }
}

async function fetchYear(year) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 5000)
  try {
    const response = await fetch(TWSE + year + '0101', { signal: ctrl.signal })
    if (!response.ok) throw new Error('無法取得交易日曆')
    const json = await response.json()
    if (
      (json.stat && json.stat !== 'ok') ||
      String(json.queryYear) !== year ||
      !Array.isArray(json.data) ||
      (json.total != null && json.total !== json.data.length)
    )
      throw new Error('公告年份或筆數不符')
    const schedule = { open: [], closed: [] }
    for (const row of json.data) {
      if (!Array.isArray(row)) throw new Error('交易日曆格式錯誤')
      const [date, title] = row
      if (!title || typeof title !== 'string') throw new Error('缺少開休市說明')
      // 封關日說明也會提及「市場無交易」，須依該列名稱判斷。
      const days = /(開始|最後)交易日/.test(title) ? schedule.open : schedule.closed
      days.push(date)
    }
    if (!validYear(year, schedule)) throw new Error('交易日曆不完整')
    return schedule
  } finally {
    clearTimeout(timer)
  }
}

export async function loadCalendar(now, base = {}) {
  let calendar = base
  try {
    // 跨年才需要前一年度。當年日曆補齊後，元旦前後的預期交易日需重算。
    for (let i = 0; i < 2; i++) {
      const session = marketSession(now, calendar)
      if (session.verified) break
      const year = [session.today, session.expectedDate, session.previousDate]
        .map((date) => date.slice(0, 4))
        .find((y) => !validYear(y, calendar[y]))
      if (!year) break
      calendar = { ...calendar, [year]: await fetchYear(year) }
    }
    return calendar
  } catch {
    // 無法取得公告時僅推算週末，由 verified=false 告知畫面尚未核實。
    return base
  }
}
