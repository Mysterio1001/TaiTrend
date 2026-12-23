import test from 'node:test'
import assert from 'node:assert/strict'
import { analyze, classifyProduct, maSeries } from '../js/analysis/index.js'

function history(values) {
  return values.map((close, i) => ({
    date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
    open: close,
    high: close,
    low: close,
    close,
    volume: 100
  }))
}
const flat = (n, value = 100) => Array(n).fill(value)
const range = (n, low = 94, high = 96) => Array.from({ length: n }, (_, i) => (i % 2 ? low : high))
const stock = (rows) => analyze('2330', rows, { code: '2330', type: '股票', name: '台積電' })
function result(closes, last = {}) {
  const rows = history(closes)
  Object.assign(rows.at(-1), last)
  return stock(rows)
}

test('TT-008 單筆與 59 筆可顯示現價，沒有足夠歷史不補齊季線、分數或訊號', () => {
  assert.equal(stock([]), null)
  for (const n of [1, 14, 15, 19, 20, 21, 25, 59]) {
    const a = result(flat(n))
    assert.equal(a.price, 100)
    assert.equal(a.ready, false)
    assert.equal(a.signalKey, 'neutral')
    assert.equal(a.score, null)
    assert.equal(a.ma60, null)
    assert.equal(a.hi60, null)
    assert.equal(a.lo60, null)
    assert.equal(a.ma20, n >= 20 ? 100 : null)
    assert.equal(a.rsi, n >= 15 ? 50 : null)
    assert.equal(a.ret20, n >= 21 ? 0 : null)
    assert.match(a.plain, /60 筆/)
  }
  assert.equal(result(flat(60)).ma60, 100)
})

test('TT-008 圖表均線保留空缺，不得跨越資料斷點', () => {
  assert.deepEqual(maSeries([1, 2, 3, null, 5, 6, 7, 8], 3), [null, null, 2, null, null, null, 6, 7])
  const a = result(range(60))
  for (const n of [5, 20, 60]) assert.equal(maSeries(a.closes, n).at(-1), a['ma' + n])
})

test('TT-008 Cutler RSI 只看 14 次變化，零漲跌為中性，純漲／純跌分別為 100／0', () => {
  const even = result(flat(60, 99.7))
  assert.equal(even.rsi, 50)
  assert.equal(even.signalKey, 'neutral')
  assert.equal(even.score, 50)
  assert.equal(even.pos20, 50)
  assert.match(even.reasons[0], /等於月線/)
  assert.equal(result([...flat(59), 101]).rsi, 100)
  assert.equal(result([...flat(59), 99]).rsi, 0)
  assert.equal(result([...flat(45, 110), ...flat(13), 103, 102]).rsi, 75)
})

test('TT-008 量比只用前 20 日，遇前期均量為零、缺量或今日無成交停發訊號', () => {
  const rows = history(flat(60))
  rows.at(-1).volume = 130
  assert.equal(stock(rows).volRatio, 1.3)
  for (const v of [null, NaN, -1]) {
    rows.at(-2).volume = v
    const a = stock(rows)
    assert.equal(a.volRatio, null)
    assert.equal(a.ready, false)
    assert.equal(a.score, null)
    assert.ok(a.reasonCodes.includes('VOLUME_UNAVAILABLE'))
  }
  for (const row of rows.slice(-21, -1)) row.volume = 0
  assert.equal(stock(rows).volRatio, null)
  assert.equal(stock(rows).signalKey, 'neutral')
  const zero = result(range(60), { volume: 0 })
  assert.equal(zero.volRatio, 0)
  assert.equal(zero.ready, false)
  assert.match(zero.plain, /成交量為零/)
})

test('TT-007 偏弱時只能觀察是否站回月線，不能同時看到較低的進場價位', () => {
  const a = result([...flat(55), 92, 91, 92, 93, 95])
  assert.equal(a.signalKey, 'weak')
  assert.equal(a.trendKey, 'flat')
  assert.match(a.plain, /站回月線/)
  assert.match(a.entryText, /不列為進場/)
  assert.match(a.exitText, /低於月線/)
})

test('TT-007 低 RSI 仍須站在月線上才進入反彈觀察', () => {
  const a = result([...flat(45, 90), ...flat(14), 99])
  assert.equal(a.rsi, 0)
  assert.equal(a.signal, '跌深留意反彈')
  assert.equal(a.signalKey, 'entry')
  assert.deepEqual(a.reasonCodes, ['LOW_RSI', 'ABOVE_MA20'])
  assert.match(a.entryText, /不保證反彈/)
  assert.equal(result([...flat(59), 99]).signalKey, 'weak')
})

test('TT-007 乖離過熱時不將正常的 RSI 當成觸發原因', () => {
  const a = result([...range(59, 99, 101), 111])
  assert.equal(a.signalKey, 'exit')
  assert.ok(a.rsi < 72)
  assert.ok(a.bias20 > 9)
  assert.deepEqual(a.reasonCodes, ['HIGH_BIAS'])
  assert.match(a.plain, /乖離/)
  assert.doesNotMatch(a.plain + a.exitText, /RSI/)
  assert.match(a.entryText, /不列為進場/)
})

test('波段觀望區分股價盤整與 RSI 未落在月線附近的觀察範圍', () => {
  const sideways = result([...flat(40, 102), ...range(19, 99, 101), 100.3])
  const momentum = result([...flat(40, 95), 103, ...flat(5), ...flat(5, 99), ...flat(8), 101])
  for (const a of [sideways, momentum]) {
    assert.deepEqual(a.reasonCodes, ['NO_SIGNAL'])
    assert.doesNotMatch(a.plain, /未達波段操作|資料不足/)
  }
  assert.match(sideways.plain, /月線仍低於季線.*盤整/)
  assert.match(momentum.plain, /RSI 66\.67.*40～66/)
})

test('TT-007 明細與摘要的月線附近門檻相同，正乖離 2% 可列入，多一點即不列入', () => {
  const make = (end) => result([...flat(40), 98, ...range(18, 99, 101), end])
  const a = make(102)
  assert.equal(a.ma20, 100)
  assert.equal(a.bias20, 2)
  assert.equal(a.signalKey, 'entry')
  assert.ok(a.reasonCodes.includes('NEAR_MA20'))
  assert.match(a.plain, /高於月線 100 且不超過 102/)
  assert.match(a.entryText, /高於月線 100 且不超過 102/)
  assert.equal(make(102.01).signalKey, 'neutral')
})

test('TT-009 成交放大且接近前高、等於前高都不能視為突破', () => {
  for (const price of [99.8, 100]) {
    const a = result([...range(58), 100, price], { volume: 200 })
    assert.equal(a.signal, '接近前高')
    assert.equal(a.signalKey, 'neutral')
    assert.equal(a.priorHigh20, 100)
    assert.match(a.plain, /尚未突破/)
  }
})

test('TT-009 前高包含往前第 20 日，突破帶量優先於月線附近，量比不足時不算帶量', () => {
  const data = [...range(39, 99, 101), 101.5, ...range(19, 99, 101)]
  const testAt = (price, volume) => result([...data, price], { volume })
  assert.equal(testAt(101.4, 130).priorHigh20, 101.5)
  assert.notEqual(testAt(101.4, 130).signal, '突破帶量')
  assert.equal(testAt(101.6, 130).signal, '突破帶量')
  assert.equal(testAt(101.6, 129).signal, '月線附近留意進場')
})

test('TT-009 突破且同時過熱時先提示過熱，列出所有觸發理由', () => {
  const a = result([...flat(59), 110], { volume: 140 })
  assert.equal(a.signalKey, 'exit')
  assert.deepEqual(a.reasonCodes, ['HIGH_RSI', 'HIGH_BIAS'])
  assert.match(a.plain, /RSI/)
  assert.match(a.plain, /乖離/)
})

test('TT-010 不比價且無還原依據的分割與反分割不顯示假漲跌，斷點前價格留空', () => {
  for (const [oldPrice, newPrice] of [
    [7800, 2610],
    [20, 100]
  ]) {
    for (const flag of [{}, { nonComparable: true, spread: 0 }, { spread: 0 }]) {
      const a = result([...flat(59, oldPrice), newPrice], flag)
      assert.equal(a.comparableCount, 1)
      assert.equal(a.price, newPrice)
      assert.equal(a.change, null)
      assert.equal(a.changePct, null)
      assert.equal(a.ret20, null)
      assert.equal(a.ma60, null)
      assert.equal(a.closes.at(-2), null)
      assert.equal(a.signalKey, 'neutral')
      assert.equal(a.ready, false)
      assert.ok(a.reasonCodes.includes('PRICE_DISCONTINUITY'))
    }
  }
})

test('TT-010 斷點後累積 60 筆即可恢復分析，不會永久擋住舊事件', () => {
  const a = result([...flat(30, 7800), ...flat(60, 2610)])
  assert.equal(a.comparableCount, 60)
  assert.equal(a.ma60, 2610)
  assert.equal(a.ready, true)
  assert.equal(a.changePct, 0)
  assert.match(a.dataNote, /大幅跳動/)
})

test('TT-010 以最新原始收盤為基準還原，行情不比價時仍不呈現官方漲跌', () => {
  const rows = history([...flat(59, 300), 101])
  rows.forEach((r) => {
    r.adjustedClose = r.close === 300 ? 50 : 50.5
  })
  rows.at(-1).nonComparable = true
  const a = stock(rows)
  assert.equal(a.price, 101)
  assert.equal(a.change, null)
  assert.equal(a.priceBasis, '還原收盤價')
  assert.equal(a.closes.at(-2), 100)
  assert.equal(rows.at(-2).close, 300)
  assert.ok(Math.abs(a.ret20 - 1) < 1e-8)
  assert.equal(a.ma20, 100.05)
})

test('TT-010 除息時依官方價差與參考價換算，不會把除息當成下跌', () => {
  const a = result([...flat(59, 100), 96], { spread: 1 })
  assert.equal(a.change, 1)
  assert.equal(a.changePct, (1 / 95) * 100)
  assert.equal(a.closes.at(-2), 95)
  assert.equal(a.priceBasis, '參考價換算')
  assert.equal(a.ma20, 95.05)
  assert.ok(Math.abs(a.ret20 - a.changePct) < 1e-8)
})

test('TT-010 已核實的分割日以事件參考價計算差額及百分比', () => {
  const rows = history([...flat(59, 188.64), 47.57])
  rows.forEach((r) => {
    r.adjustedClose = r.close === 188.64 ? 47.16 : 47.57
  })
  Object.assign(rows.at(-1), { nonComparable: true, spread: 0.41 })
  const a = stock(rows)
  assert.equal(a.change, 0.41)
  assert.ok(Math.abs(a.changePct - (0.41 / 47.16) * 100) < 1e-8)
  assert.equal(a.closes.at(-2), 47.16)
  assert.match(a.dataNote, /事件參考價/)
  rows.at(-1).adjustedClose = null
  assert.equal(stock(rows).change, null)
  assert.equal(stock(rows).ready, false)
})

test('TT-010 有官方漲跌時即使只收到單日也保留，非法參考價則停發', () => {
  const a = result([98], { spread: -2 })
  assert.equal(a.change, -2)
  assert.equal(a.changePct, -2)
  assert.equal(a.ready, false)
  const b = result(flat(60), { spread: 100 })
  assert.equal(b.change, null)
  assert.equal(b.comparableCount, 1)
  assert.equal(b.ready, false)
  const c = result([...flat(59), 99], { spread: -1 })
  assert.equal(c.change, -1)
  assert.equal(c.priceBasis, '收盤價')
  assert.equal(c.ready, true)
})

test('TT-010 缺失或無效收盤不能當 0 計算，不能跨缺口接線', () => {
  for (const value of [0, null, NaN, -1]) {
    const a = result([...flat(59), value])
    assert.equal(a.price, null)
    assert.equal(a.ready, false)
    assert.equal(a.comparableCount, 0)
    assert.equal(a.change, null)
    assert.equal(a.rsi, null)
    const after = result([...flat(50), value, ...flat(10)])
    assert.equal(after.comparableCount, 10)
    assert.equal(after.ma20, null)
    assert.equal(after.ma5, 100)
  }
})

test('TT-011 指數、個股、一般 ETF、債券 ETF、特別股與槓反商品分開處理', () => {
  assert.equal(classifyProduct({ code: 'TAIEX' }), '指數')
  assert.equal(classifyProduct({ code: '2330' }), '個股')
  assert.equal(classifyProduct({ code: '0050', type: 'ETF' }), '一般 ETF')
  assert.equal(classifyProduct({ code: '00679B', type: 'ETF' }), '債券 ETF')
  assert.equal(classifyProduct({ code: '1101B', type: '特別股' }), '特別股')
  for (const [code, product] of [
    ['00631L', '槓桿 ETF'],
    ['00632R', '反向 ETF'],
    ['00635U', '期貨 ETF']
  ]) {
    const a = analyze(code, history([...flat(59), 101]), { code, type: 'ETF' })
    assert.equal(a.product, product)
    assert.equal(a.indicatorsReady, true)
    assert.equal(a.restricted, true)
    assert.equal(a.ready, false)
    assert.equal(a.rsi, 100)
    assert.equal(a.score, null)
    assert.equal(a.signalKey, 'neutral')
    assert.ok(a.reasonCodes.includes('PRODUCT_RESTRICTED'))
    assert.doesNotMatch(a.riskText, /適合.*長期持有/)
    if (code !== '00635U') assert.match(a.riskText, /每日再平衡.*長期.*偏離/)
  }
})
