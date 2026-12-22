import { strategies } from '../analysis/strategies.js'
import { escape } from './format.js'

const descriptions = {
  shortTerm: '觀察近期價格與成交量變化，使用收盤價，不適用當沖。',
  swing: '看股價能否站穩月線，再觀察成交量和趨勢。',
  longTerm: '看半年線與年線。點開個股看財報，點開 ETF 看配息。'
}

export function modeTabs(mode, panel = 'market', trends) {
  return Object.entries(strategies)
    .map(([key, strategy]) => {
      const selected = key === mode
      const note = trends?.[key] || strategy.holding
      return `<button type="button" role="tab" id="${panel}-${key}" aria-controls="${panel}"
      aria-selected="${selected}" tabindex="${selected ? 0 : -1}" data-mode="${key}">
      ${strategy.name}<span>${escape(note)}</span></button>`
    })
    .join('')
}

export function modeNote(mode) {
  return `<strong>目前模式 · ${strategies[mode].name}</strong>${descriptions[mode]}`
}
