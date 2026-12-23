import { chart } from './chart.js'
import { symbolPattern } from '../store/state.js'
import {
  canSignal,
  changeText,
  directionOf,
  escape,
  metadata,
  nameCode,
  number,
  percent,
  retry,
  signalTag,
  star,
  statusLabel,
  unavailable
} from './format.js'

function description(info) {
  return escape(info.desc || [info.market, info.industry || info.type].filter(Boolean).join(' · '))
}

function heading(info, detail = false) {
  const tag = detail ? 'h2' : 'div'
  const group = info.group ? `<span class="group-tag">${escape(info.group)}</span>` : ''
  return `<div><${tag} class="name">${nameCode(info)}${group}</${tag}>
    <div class="desc">${description(info)}</div></div>`
}

function priceText(a) {
  return `<span class="price num ${directionOf(a?.change)}">${number(a?.price)}</span>`
}

function priceRow(a) {
  if (!a) return ''
  return `<div class="price-row">${priceText(a)}${changeText(a)}</div>`
}

function temperature(score, detail) {
  const meter = `<span class="meter" aria-hidden="true"><i style="width:${score}%"></i></span>`
  if (detail) return `${meter}<span class="score-txt">多空溫度 ${score} 分</span>`
  return `<div class="card-temperature">
    ${meter}
    <a class="score-txt" href="#temperature" aria-label="多空溫度 ${score} 分，查看新手小辭典">
      多空溫度 <strong>${score}</strong> 分
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none"
        stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
        <circle cx="10" cy="10" r="8.5"/>
        <path d="M7.5 7.2c.3-3.3 5.7-3.1 5.3.3-.2 1.8-2.8 1.8-2.8 4"/>
        <circle cx="10" cy="14.5" r="1" stroke="none" fill="currentColor"/>
      </svg>
    </a>
  </div>`
}

function verdict(record, expectedDate, detail = false) {
  const a = record?.analysis
  if (record?.status !== 'current' || !a) {
    return `<p class="plain">${unavailable(record, expectedDate)}</p>`
  }
  let content = signalTag(a)
  if (canSignal(record)) {
    content += `<span class="trend ${escape(a.trendKey)}">${escape(a.trend)}</span>`
    content += temperature(Number(a.score), detail)
  }
  return `<div class="verdict">${content}</div><p class="plain">${escape(a.plain)}</p>`
}

function stats(a, detail = false) {
  if (!a) return ''
  const s = a.strategy
  const reference = s.referenceDays
  const items = [
    ['MA' + reference, number(a.reference)],
    ['RSI' + s.rsiPeriod, number(a.rsi)],
    ['量比', Number.isFinite(a.volRatio) ? number(a.volRatio) + ' 倍' : '—'],
    [`近 ${a.returnDays} 日漲跌`, percent(a.periodReturn)]
  ]
  if (!detail) {
    return `<div class="mini-stats">${items
      .map(([k, v]) => `<span>${k} <b class="num">${v}</b></span>`)
      .join('')}</div>`
  }
  const names = { 5: '週線', 10: '雙週線', 20: '月線', 60: '季線', 120: '半年線', 240: '年線' }
  items.splice(0, 1, ...s.ma.map((n) => [names[n] + ' MA' + n, number(a['ma' + n])]))
  const range =
    Number.isFinite(a.rangeLow) && Number.isFinite(a.rangeHigh)
      ? `${number(a.rangeLow)} ～ ${number(a.rangeHigh)}`
      : '—'
  items.push(
    [`MA${reference} 乖離率`, percent(a.referenceBias)],
    ['MACD 柱狀值', number(a.macd?.histogram)],
    [`近 ${a.rangeDays} 日收盤區間`, range]
  )
  return `<div class="stat-grid">${items
    .map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v num">${v}</div></div>`)
    .join('')}</div>`
}

export function card(info, favorite, record, expectedDate) {
  const a = record?.analysis
  const action = a ? '看完整分析' : record ? '查看資料狀態' : '查詢並看分析'
  return `<article class="card">
    <div class="card-top">${heading(info)}${star(info, favorite)}</div>
    ${record?.status === 'current' ? '' : quoteWarning(record)}${priceRow(a)}${a ? chart(a, true) : ''}
    ${verdict(record, expectedDate)}${stats(a)}
    <div class="card-actions">${retry(info.code, record)}
      <button type="button" class="detail-btn" data-open="${escape(info.code)}">${action}</button>
    </div></article>`
}

// 僅在行情待確認時提示狀態及舊價格日期，完整來源與取得時間留在詳情。
function quoteWarning(record) {
  const date = record?.analysis?.date
  return `<span class="quote-warning">${statusLabel(record)}${date ? ' · ' + escape(date) : ''}</span>`
}

export function stockRow(info, favorite, record) {
  const a = record?.analysis
  const current = record?.status === 'current' && a
  const hint = current && a.dataHint ? `<small class="row-hint">${escape(a.dataHint)}</small>` : ''
  const five = a?.ret5
  const score = canSignal(record)
    ? `<a class="score-txt" href="#temperature" aria-label="多空溫度 ${a.score} 分">${a.score} 分</a>`
    : '—'
  return `<tr class="stock-row">
    <th scope="row"><div class="row-name">${star(info, favorite)}<span>${nameCode(info)}</span></div></th>
    <td class="row-price">${priceText(a)}</td>
    <td class="row-change">${a ? changeText(a) : '—'}</td>
    <td class="row-five"><span class="row-label">近 5 日</span><span class="num return-5d ${directionOf(five)}">${percent(five)}</span></td>
    <td class="row-signal">${current ? signalTag(a) : quoteWarning(record)}${hint}</td>
    <td class="row-temp"><span class="row-label">溫度</span>${score}</td>
    <td class="row-actions">${retry(info.code, record)}
      <button type="button" class="row-detail" data-open="${escape(info.code)}"
        aria-label="查看完整分析 ${escape(info.name)} ${escape(info.code)}">查看完整分析</button>
    </td>
  </tr>`
}

export function searchItem(info, favorite, record) {
  const a = record?.analysis
  const signal = record?.status === 'current' && a ? signalTag(a) : ''
  const price = Number.isFinite(a?.price) ? `${number(a.price)} ${changeText(a)}` : record ? '' : '點看分析'
  return `<div class="search-item">
    <button type="button" class="search-main" data-open="${escape(info.code)}">
      <span class="sname">${nameCode(info)}</span><span class="smeta">${description(info)}</span>
      ${signal}<span class="sprice num">${price}</span>${record ? metadata(record) : ''}
    </button>${retry(info.code, record)}${star(info, favorite)}</div>`
}

export function noMatches(query) {
  const code = query.trim().toUpperCase()
  const lookup = symbolPattern.test(code)
    ? `<button type="button" class="search-btn" data-open="${code}">向公開資料源查詢 ${code}</button>`
    : ''
  return `<p class="search-empty">清單中找不到「${escape(query)}」，請確認名稱或代號。</p>${lookup}`
}

export function sheetHeader(info, favorite) {
  return `<div class="sheet-head">${heading(info, true)}${star(info, favorite, true)}
    <button type="button" class="close-btn" id="close-sheet" aria-label="關閉">✕</button>
    </div>
    <div class="sheet-mode">
      <div class="mode-tabs" role="tablist" aria-label="比較週期，切換會同步套用至全站"></div>
    </div>
    <div class="sheet-content" id="detail" role="tabpanel"></div>
    <div class="sheet-history"></div>`
}

function signalBox(style, title, text) {
  return `<div class="signal-box ${style}"><b class="head">${title}</b>${escape(text)}</div>`
}

function researchSection(data, isETF) {
  if (!data) return ''
  const title = isETF ? 'ETF 配息與基金資料' : '公司獲利與估值'
  if (data.loading)
    return `<section class="research" role="status"><h3>${title}</h3>正在查詢公開資料…</section>`
  const items = data.items
    .map(
      ({ label, value, date, note }) =>
        `<div class="stat"><div class="k">${escape(label)}</div><div class="v num">${escape(value)}</div>
     <div class="data-meta">${escape(date)}</div><p>${escape(note)}</p></div>`
    )
    .join('')
  const links = (data.links || [])
    .filter(({ url }) => /^https:\/\//.test(url))
    .map(
      ({ label, url }) =>
        `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)} ↗</a>`
    )
    .join('')
  const note = isETF ? '配息與基金費用需分開看。' : '季報標示季末日期，月營收標示所屬月份。'
  return `<section class="research"><h3>${title}</h3>
    <p class="data-meta">${data.source ? escape(data.source) + ' · ' : ''}${note}以下資料不計入技術評分。</p>
    ${items ? `<div class="stat-grid">${items}</div>` : ''}
    ${data.warning ? `<p>${escape(data.warning)}</p>` : ''}
    <div class="research-actions">${links}
      <button type="button" class="tab" data-research>${items ? '更新' : '重新查詢'}${isETF ? '配息' : '財報'}</button>
    </div></section>`
}

export function sheetContent(code, record, expectedDate, { research, isETF, chartInterval } = {}) {
  const a = record?.analysis
  const long = a?.mode === 'longTerm'
  const supplement = researchSection(research, isETF)
  const warning = record?.status === 'current' && record.warning
    ? `<p class="quote-warning">${escape(record.warning)}</p>`
    : ''
  const status = `<p class="desc">${metadata(record)}</p>${priceRow(a)}
    ${warning}${verdict(record, expectedDate, true)}${retry(code, record)}`
  if (!a) return status + supplement
  const decisions = canSignal(record)
    ? `
    <h3>判斷依據</h3><ul class="reasons">${a.reasons.map((r) => `<li>${escape(r)}</li>`).join('')}</ul>
    <h3>${long ? '長期趨勢與風險' : '進出場觀察'}</h3>
    ${signalBox(a.signalKey === 'entry' ? 'entry' : 'neutral', long ? '趨勢觀察' : '進場條件', a.entryText)}
    ${signalBox(a.signalKey === 'exit' ? 'exit' : 'neutral', long ? '風險檢視' : '出場條件', a.exitText)}`
    : ''
  const note =
    a.dataNote && !(record.status === 'current' && a.plain.includes(a.dataNote))
      ? `<p class="data-meta">${escape(a.dataNote)}</p>`
      : ''
  return `<p class="detail-mode"><b>${a.strategy.name} · ${a.strategy.holding}</b>　切換週期會同步更新全站</p>
    ${status}${chart(a, false, chartInterval)}${note}${stats(a, true)}${supplement}${decisions}
    ${signalBox('neutral', escape(a.product) + '風險提醒', a.riskText)}`
}
