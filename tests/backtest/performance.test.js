import test from 'node:test'
import assert from 'node:assert/strict'
import { performanceSection } from '../../js/ui/performance.js'

function sample() {
  const stats = {
    totalReturn: 14.52,
    cagr: 4.61,
    maxDrawdown: -26.02,
    tradeCount: 26,
    winRate: 50,
    exposure: 36.5,
    skippedCount: 15,
    openCount: 1,
    totalCosts: 43690
  }
  const hold = { totalReturn: 43.86, cagr: 12.9, maxDrawdown: -31.5, exposure: 96 }
  const swing = { start: '2023-01-03', end: '2025-12-31', stats, hold }
  return {
    version: '0123456789abcdef',
    capital: 1000000,
    instruments: { 2330: { swing, longTerm: { ...swing, stats: { ...stats, totalReturn: -4.5 } } } }
  }
}

test('單檔歷史樣本與同期間買進持有分列，報酬、回撤與持股比重均使用百分點', () => {
  const html = performanceSection(sample(), '2330', 'swing')
  for (const term of [
    '波段操作',
    '2023-01-03 至 2025-12-31',
    '1,000,000 元',
    '買進持有',
    '+14.52%',
    '+43.86%',
    '-26.02%',
    '36.50%',
    '50.00%',
    '43,690 元',
    '樣本不足',
    '首日收盤後的下一個可成交開盤',
    '股息',
    '交易稅',
    '滑價',
    '60 個交易日',
    '不保證未來報酬'
  ]) {
    assert.ok(html.includes(term), term)
  }
  assert.doesNotMatch(html, /中長期|B 版|NaN|undefined/)
})

test('中長期展示 B 版出場條件，樣本至少 30 筆不顯示筆數警告', () => {
  const data = sample()
  data.instruments['2330'].longTerm.stats.tradeCount = 30
  const html = performanceSection(data, '2330', 'longTerm')
  assert.match(html, /B 版.*偏弱.*240 個交易日/)
  assert.match(html, /-4\.50%/)
  assert.doesNotMatch(html, /樣本不足|過熱、偏弱|14\.52%/)
})

test('未平倉交易不列入勝率，沒有成交時明確標註', () => {
  const data = sample()
  const { stats, hold } = data.instruments['2330'].swing
  stats.tradeCount = 0
  stats.winRate = null
  assert.match(performanceSection(data, '2330', 'swing'), /尚無已平倉/)
  stats.openCount = 0
  hold.exposure = 0
  const html = performanceSection(data, '2330', 'swing')
  assert.match(html, /勝率 <b>—/)
  assert.match(html, /沒有成交/)
  assert.match(html, /買進持有也未成交/)
})

test('沒有摘要、代號或模式不符、資料不完整時不顯示歷史樣本', () => {
  const data = sample()
  assert.equal(performanceSection(null, '2330', 'swing'), '')
  assert.equal(performanceSection(data, '2330', 'shortTerm'), '')
  assert.equal(performanceSection(data, '0050', 'swing'), '')
  const result = data.instruments['2330'].swing
  result.stats.maxDrawdown = 5
  assert.equal(performanceSection(data, '2330', 'swing'), '')
  result.stats.maxDrawdown = -5
  result.end = '2022-02-30'
  assert.equal(performanceSection(data, '2330', 'swing'), '')
})
