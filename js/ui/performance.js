import { strategies } from '../analysis/strategies.js'
import { isDate } from '../api/rows.js'
import { escape, number, percent } from './format.js'

const ratio = (n) => (Number.isFinite(n) ? number(n) + '%' : '—')
const amount = (n) => Math.round(n).toLocaleString('zh-TW') + ' 元'
const count = (n) => Number.isSafeInteger(n) && n >= 0

function validStats(stats) {
  return (
    Number.isFinite(stats?.totalReturn) &&
    stats.totalReturn >= -100 &&
    Number.isFinite(stats.maxDrawdown) &&
    stats.maxDrawdown >= -100 &&
    stats.maxDrawdown <= 0 &&
    Number.isFinite(stats.exposure) &&
    stats.exposure >= 0 &&
    stats.exposure <= 100.000001
  )
}

function sampleNote(stats) {
  if (!stats.tradeCount) {
    return stats.openCount
      ? '樣本不足。期末仍有持股，尚無已平倉交易可計算勝率。'
      : '樣本不足。策略在這段期間沒有成交，無法評估交易表現。'
  }
  if (stats.tradeCount < 30) return '樣本不足 30 筆，少數交易就能大幅改變勝率，請勿據此推估下次勝算。'
  return ''
}

export function performanceSection(data, code, mode) {
  const result = data?.instruments?.[code]?.[mode]
  if (!result || !Object.hasOwn(strategies, mode) || !(Number.isFinite(data.capital) && data.capital > 0))
    return ''
  const { start, end, stats, hold } = result
  if (!isDate(start) || !isDate(end) || end < start || !validStats(stats) || !validStats(hold)) return ''
  if (![stats.tradeCount, stats.openCount, stats.skippedCount].every(count)) return ''
  if (!Number.isFinite(stats.totalCosts) || stats.totalCosts < 0) return ''
  const warning = [
    result.audit > 0 ? '含超過全日成交量或換股後不足整張的模擬成交，實際交易無法保證以此價格完成。' : '',
    sampleNote(stats),
    hold.exposure === 0 ? '買進持有也未成交，基準報酬只反映現金。' : ''
  ]
    .filter(Boolean)
    .join('')
  const winRate =
    stats.tradeCount && Number.isFinite(stats.winRate) && stats.winRate >= 0 && stats.winRate <= 100
      ? ratio(stats.winRate)
      : '—'
  const rows = [
    ['累積報酬', 'totalReturn', percent],
    ['年化報酬', 'cagr', percent],
    ['最大回撤', 'maxDrawdown', percent],
    ['平均持股比重', 'exposure', ratio]
  ]
    .map(
      ([label, key, format]) =>
        `<tr><th scope="row">${label}</th><td class="num">${format(stats[key])}</td>
      <td class="num">${format(hold[key])}</td></tr>`
    )
    .join('')
  const exits =
    mode === 'longTerm'
      ? '中長期採 B 版，只有趨勢偏弱或持有滿 240 個交易日才安排賣出。'
      : `過熱、偏弱或持有滿 ${mode === 'shortTerm' ? 10 : 60} 個交易日就安排賣出。`
  const version = typeof data.version === 'string' ? ` · 版本 ${escape(data.version.slice(0, 10))}` : ''

  return `<section class="performance" aria-labelledby="performance-title">
    <h3 id="performance-title">歷史樣本回測 · ${strategies[mode].name}</h3>
    <p class="data-meta">回測期間 ${start} 至 ${end}${version}</p>
    <p>假設用 ${amount(data.capital)} 只買這一檔。回測首日為第一個有效訊號日，買進持有組從首日收盤後的下一個可成交開盤買進並持有。</p>
    <table aria-label="同期間單檔策略與買進持有比較">
      <thead><tr><th scope="col">比較項目</th><th scope="col">依訊號交易</th>
      <th scope="col">買進持有</th></tr></thead><tbody>${rows}</tbody>
    </table>
    <p>最大回撤指資產從先前高點到後續低點跌得最深的一次。平均持股比重越低，留在現金的比例越高。</p>
    <p>策略已平倉 <b>${stats.tradeCount} 筆</b>，勝率 <b>${winRate}</b>。期末未平倉 ${stats.openCount} 筆，未成交紀錄 ${stats.skippedCount} 筆，交易成本共 ${amount(stats.totalCosts)}。</p>
    ${warning ? `<p class="sample-warning">${warning}</p>` : ''}
    <p class="data-meta">每次依訊號日全部資產估算可買的整張數，次一交易日開盤買進，跳空使資金不足就取消。${exits}兩種結果都含股息與期末持股市值，已扣手續費、交易稅及滑價。</p>
    <p class="data-meta">歷史樣本獨立於上方行情，不隨每日報價更新。模擬結果不保證未來報酬。</p>
  </section>`
}
