import { chart } from './chart.js'
import { symbolPattern } from '../store/state.js'
import {
  canSignal,
  changeText,
  escape,
  metadata,
  nameCode,
  number,
  percent,
  retry,
  signalTag,
  star,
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

function priceRow(a) {
  if (!a) return ''
  return `<div class="price-row"><span class="price num">${number(a.price)}</span>${changeText(a)}</div>`
}

function verdict(record, expectedDate) {
  const a = record?.analysis
  if (record?.status !== 'current' || !a) {
    return `<p class="plain">${unavailable(record, expectedDate)}</p>`
  }
  const score = canSignal(record)
    ? `
    <span class="trend ${escape(a.trendKey)}">${escape(a.trend)}</span>
    <span class="meter" aria-hidden="true"><i style="width:${Number(a.score)}%"></i></span>
    <span class="score-txt">多空溫度 ${escape(a.score)}</span>`
    : ''
  return `<div class="verdict">${signalTag(a)}${score}</div><p class="plain">${escape(a.plain)}</p>`
}

function stats(a, detail = false) {
  if (!a) return ''
  const items = [
    ['月線 MA20', number(a.ma20)],
    ['RSI', number(a.rsi)],
    ['量能', Number.isFinite(a.volRatio) ? number(a.volRatio) + ' 倍' : '—'],
    ['近 20 日漲跌', percent(a.ret20)]
  ]
  if (!detail) {
    return `<div class="mini-stats">${items
      .map(([k, v]) => `<span>${k} <b class="num">${v}</b></span>`)
      .join('')}</div>`
  }
  items.splice(1, 0, ['季線 MA60', number(a.ma60)])
  const range =
    Number.isFinite(a.lo60) && Number.isFinite(a.hi60) ? `${number(a.lo60)} ～ ${number(a.hi60)}` : '—'
  items.push(['近 60 日收盤區間', range])
  return `<div class="stat-grid">${items
    .map(([k, v]) => `<div class="stat"><div class="k">${k}</div><div class="v num">${v}</div></div>`)
    .join('')}</div>`
}

export function card(info, favorite, record, expectedDate) {
  const a = record?.analysis
  const action = a ? '看完整分析' : record ? '查看資料狀態' : '查詢並看分析'
  return `<article class="card">
    <div class="card-top">${heading(info)}${star(info, favorite)}</div>
    ${metadata(record)}${priceRow(a)}${a ? chart(a, true) : ''}
    ${verdict(record, expectedDate)}${stats(a)}
    <div class="card-actions">${retry(info.code, record)}
      <button type="button" class="detail-btn" data-open="${escape(info.code)}">${action}</button>
    </div></article>`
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
    </div><div class="sheet-content"></div>`
}

function signalBox(style, title, text) {
  return `<div class="signal-box ${style}"><b class="head">${title}</b>${escape(text)}</div>`
}

export function sheetContent(code, record, expectedDate) {
  const a = record?.analysis
  const status = `<p class="desc">${metadata(record)}</p>${priceRow(a)}
    ${verdict(record, expectedDate)}${retry(code, record)}`
  if (!a) return status
  const decisions = canSignal(record)
    ? `
    <h3>判斷依據</h3><ul class="reasons">${a.reasons.map((r) => `<li>${escape(r)}</li>`).join('')}</ul>
    <h3>進出場觀察</h3>
    ${signalBox(a.signalKey === 'entry' ? 'entry' : 'neutral', '進場條件', a.entryText)}
    ${signalBox(a.signalKey === 'exit' ? 'exit' : 'neutral', '出場條件', a.exitText)}`
    : ''
  const note =
    a.dataNote && !(record.status === 'current' && a.plain.includes(a.dataNote))
      ? `<p class="data-meta">${escape(a.dataNote)}</p>`
      : ''
  return `${status}${chart(a)}${note}${stats(a, true)}${decisions}
    ${signalBox('neutral', escape(a.product) + '風險提醒', a.riskText)}`
}
