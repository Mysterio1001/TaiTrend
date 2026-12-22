import { isDate } from '../../js/api/rows.js'

// 最新財報 API 的季末日期不能證明公開可用時間。僅接受可溯源、含公告及收錄日的資料版本。
// 日線沒有盤中時間戳，當天發布一律從下個交易日才可用；更正版本不得覆蓋原始發布日。
export function availableReports(revisions, date) {
  if (!isDate(date)) throw new Error('交易日期格式錯誤')
  const latest = new Map()
  for (const item of revisions) {
    const { code, period, announced, received, source } = item
    if (
      !code ||
      !source ||
      ![period, announced, received].every(isDate) ||
      period > announced ||
      announced > received ||
      received >= date
    )
      continue
    const key = code + '/' + period
    const old = latest.get(key)
    if (!old || old.announced < announced || (old.announced === announced && old.received < received))
      latest.set(key, item)
  }
  return [...latest.values()]
}
