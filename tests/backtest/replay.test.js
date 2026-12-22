import test from 'node:test'
import assert from 'node:assert/strict'
import { marketRegimes, prepare, replay } from '../../backtest/validation/signals.js'
import { analyze } from '../../js/analysis/index.js'
import { applyAdjustments, normalizeRows } from '../../js/api/rows.js'

const modes = ['shortTerm', 'swing', 'longTerm']
const stock = { code: '2330', name: '台積電', type: '股票' }
const info = (code) => (code === '0050' ? { code, name: '元大台灣50', type: 'ETF' } : stock)

function history(n, price = (i) => 100 + (i % 7) - (i % 4)) {
  return Array.from({ length: n }, (_, i) => {
    const date = new Date(Date.UTC(2020, 0, i + 1)).toISOString().slice(0, 10)
    const close = price(i)
    return {
      date,
      close,
      open: close,
      high: close,
      low: close,
      volume: i % 3 ? 1000 : 2000,
      spread: i ? close - price(i - 1) : null,
      adjustedClose: null,
      nonComparable: false
    }
  })
}

// 另外走前端的逐日還原及分析流程，輸入只含截至當日已知的行情與公告。
function sameAsApp(result, rows, i, events = []) {
  const day = rows[i].date
  const prefix = rows.slice(Math.max(0, i - 719), i + 1).map((row) => ({ ...row }))
  applyAdjustments(
    prefix,
    events.filter((e) => e.date <= day)
  )
  for (const mode of modes) {
    const a = analyze(stock.code, prefix, stock, mode)
    const { score, signal, signalKey, reasonCodes } = a
    const expected = a.ready ? { score, signal, signalKey, reasonCodes } : undefined
    assert.deepEqual(result[mode][day], expected, mode + ' ' + day)
  }
}

test('三週期逐日結果與前端同日分析一致，保留開始前暖機資料並依 720 筆窗口向前移', () => {
  const rows = history(730)
  const result = replay(rows, stock, rows[712].date, rows[724].date)
  for (let i = 712; i <= 724; i++) sameAsApp(result, rows, i)
  for (const mode of modes) {
    assert.deepEqual(
      Object.keys(result[mode]),
      rows.slice(712, 725).map((row) => row.date)
    )
  }
})

test('新上市標的各自累積日線，不能以大盤交易日或其他股票的資料提前開始評分', () => {
  const index = history(310)
  const listed = index.slice(60)
  const params = {
    histories: { TAIEX: index, '0050': index, 2330: listed },
    info,
    codes: ['2330'],
    start: index[20].date,
    end: index.at(-1).date
  }
  const { signals, coverage, universe } = prepare(params)
  assert.deepEqual(universe, ['2330'])
  const record = coverage.find((r) => r.code === stock.code)
  assert.equal(record.warmup, 0)
  assert.equal(record.first, listed[0].date)
  for (const [mode, count] of [
    ['shortTerm', 21],
    ['swing', 60],
    ['longTerm', 240]
  ]) {
    assert.equal(record.firstSignal[mode], listed[count - 1].date)
    assert.equal(Object.keys(signals[mode][stock.code]).length, listed.length - count + 1)
    assert.equal(signals[mode]['0050'], undefined)
  }
})

test('追加未來大漲、放量或分割不能改變先前訊號，也不能讀入事後預先還原的價格', () => {
  const rows = history(270)
  const start = rows[239].date
  const cutoff = rows[249].date
  const prefix = replay(rows.slice(0, 250), stock, start, cutoff)
  for (const [i, row] of rows.entries()) {
    row.adjustedClose = i % 2 ? 1000 : 1
    if (i < 250) continue
    row.close = 26 + i - 250
    row.spread = i === 250 ? 26 - rows[249].close / 4 : 1
    row.volume = 9000000
  }
  Object.assign(rows[250], { nonComparable: true, split: 4, referencePrice: rows[249].close / 4 })
  const original = structuredClone(rows)
  const entire = replay(rows, stock, start, rows.at(-1).date)
  assert.deepEqual(replay(rows, stock, start, cutoff), prefix)
  for (const mode of modes) {
    const known = Object.entries(entire[mode]).filter(([date]) => date <= cutoff)
    assert.deepEqual(Object.fromEntries(known), prefix[mode])
  }
  assert.deepEqual(rows, original)
})

test('連續除息、分割及反分割按事件日換算，不能造成非經濟性的超跌或突破', () => {
  const rows = history(260, (i) => (i < 242 ? 100 : i < 247 ? 96 : i < 251 ? 24 : 48))
  const events = []
  for (const [i, split, dividend] of [
    [242, 1, 4],
    [247, 4, 0],
    [251, 0.5, 0]
  ]) {
    const row = rows[i]
    const before = rows[i - 1].close
    const after = (before - dividend) / split
    Object.assign(row, { nonComparable: true, referencePrice: after, spread: null, split, dividend })
    events.push({ date: row.date, before_price: before, after_price: after })
  }
  const result = replay(rows, stock, rows[239].date, rows.at(-1).date)
  for (let i = 239; i < rows.length; i++) {
    sameAsApp(result, rows, i, events)
    for (const mode of modes) {
      assert.equal(result[mode][rows[i].date].score, 50)
      assert.equal(result[mode][rows[i].date].signalKey, 'neutral')
    }
  }
})

test('還原後續已核實的除息不得消除更早無價差、無法核實的跳空斷點', () => {
  const rows = history(260, (i) => (i < 250 ? 100 : i < 255 ? 50 : 49))
  rows[250].spread = null
  Object.assign(rows[255], { nonComparable: true, dividend: 1, referencePrice: 49, spread: 0 })
  const events = [{ date: rows[255].date, before_price: 50, after_price: 49 }]
  const result = replay(rows, stock, rows[248].date, rows.at(-1).date)
  for (const i of [249, 250, 254, 255, 259]) sameAsApp(result, rows, i, events)
  for (const mode of modes) assert.equal(result[mode][rows.at(-1).date], undefined)
})

test('除息前一筆復牌收盤缺少漲跌價差時，不能自行補成平盤來跨越事件', () => {
  const rows = history(260, (i) => (i < 255 ? 100 : 98))
  const events = [{ date: rows[255].date, before_price: 100, after_price: 98 }]
  Object.assign(rows[255], { nonComparable: true, referencePrice: 98, dividend: 2, spread: 0 })
  for (const spread of [null, 0]) {
    rows[254].spread = spread
    const result = replay(rows, stock, rows[254].date, rows.at(-1).date)
    for (const i of [254, 255, 259]) sameAsApp(result, rows, i, events)
    for (const mode of modes) {
      const latest = result[mode][rows.at(-1).date]
      if (spread === null) assert.equal(latest, undefined)
      else assert.equal(latest.score, 50)
    }
  }
})

test('006208 無價日後價差填零且隔日除息，須與前端一樣從除息日重新累積可比日線', () => {
  const rows = history(320, (i) => (i < 254 ? 48.68 : i === 254 ? 48.6 : 48.03))
  rows[254].spread = 0
  rows[255].spread = 0.43
  const daily = normalizeRows(rows)
  const exDate = rows[255].date
  const events = [{ date: exDate, before_price: 48.6, after_price: 47.6 }]
  const imported = structuredClone(daily)
  Object.assign(imported[254], { resumed: true, nonComparable: false, spread: null })
  Object.assign(imported[255], { referencePrice: 47.6, dividend: 1 })
  const result = replay(imported, stock, rows[253].date, rows.at(-1).date)
  for (const i of [253, 254, 255, 275, 313, 314]) sameAsApp(result, daily, i, events)
  assert.equal(result.swing[exDate], undefined)
  assert.ok(result.swing[rows[314].date])
})

test('不比價日可由官方價差還原，缺少參考依據或出現倒序時拒絕重播', () => {
  const rows = history(65, (i) => (i < 61 ? 100 : 98))
  Object.assign(rows[61], { nonComparable: true, spread: 0 })
  const run = () => replay(rows, stock, rows[60].date, rows.at(-1).date)
  assert.equal(run().swing[rows[61].date].score, 50)
  rows[61].spread = null
  assert.throws(run, /參考價/)
  rows[61].date = rows[60].date
  assert.throws(run, /日線錯誤/)
})

test('市場多空環境必須延後一日才生效，當日價格不能決定當日標籤', () => {
  const index = history(8, (i) => [100, 100, 100, 103, 97, 100, 100, 100][i])
  const actual = marketRegimes(index, 3)
  assert.deepEqual(Object.values(actual), [
    'unknown',
    'unknown',
    'unknown',
    'unknown',
    'bull',
    'bear',
    'flat',
    'flat'
  ])
  index[4].close = 105
  const changed = marketRegimes(index, 3)
  assert.equal(changed[index[4].date], actual[index[4].date])
  assert.equal(changed[index[5].date], 'bull')
})

test('預設年線需 240 筆且斜率需前期均線，最早第 242 筆才有可用的市場環境', () => {
  const index = history(243, (i) => 100 + i)
  const regimes = Object.values(marketRegimes(index))
  assert.ok(regimes.slice(0, 241).every((r) => r === 'unknown'))
  assert.deepEqual(regimes.slice(241), ['bull', 'bull'])
})

test('若標的缺期末報價或有未核實公司行動，不得默默剔除整檔再回報績效', () => {
  const index = history(72)
  const base = {
    info,
    codes: ['2330', '0050'],
    start: index[58].date,
    end: index.at(-1).date
  }
  const prepareWith = (rows) => prepare({ ...base, histories: { TAIEX: index, '0050': index, 2330: rows } })
  assert.deepEqual(prepareWith(index).universe, ['2330', '0050'])
  assert.throws(() => prepareWith(index.slice(0, -1)), /2330/)
  const unresolved = structuredClone(index)
  Object.assign(unresolved[68], {
    nonComparable: true,
    spread: null,
    referencePrice: null,
    adjustedClose: null
  })
  assert.throws(() => prepareWith(unresolved), /2330/)
  const missingEvent = structuredClone(index)
  missingEvent[68].unresolvedAction = '2020-03-07'
  assert.throws(() => prepareWith(missingEvent), /2330.*2020-03-07/)
})

test('大盤交易日、研究期間及基準資料必須完整，限制商品與無觀察資料者另列原因', () => {
  const index = history(64)
  const input = {
    histories: { TAIEX: index, '0050': index, 2330: index, '00632R': index },
    info: (code) => (code === '00632R' ? { code, type: 'ETF', name: '元大台灣50反1' } : info(code)),
    codes: ['TAIEX', '00632R', '1101', '2330'],
    start: index[59].date,
    end: index.at(-1).date
  }
  const result = prepare(input)
  assert.deepEqual(result.universe, ['2330'])
  assert.match(result.coverage.find((r) => r.code === '00632R').excluded, /不適用/)
  assert.match(result.coverage.find((r) => r.code === '1101').excluded, /沒有報價/)
  assert.throws(() => prepare({ ...input, start: input.end }), /起訖/)
  assert.throws(() => prepare({ ...input, codes: ['00632R'] }), /沒有符合/)
  assert.throws(() => prepare({ ...input, histories: {} }), /TAIEX/)
  assert.throws(() => prepare({ ...input, histories: { TAIEX: index, 2330: index } }), /0050/)
  assert.throws(() => prepare({ ...input, histories: { TAIEX: [...index].reverse() } }), /TAIEX/)
  assert.throws(() => prepare({ ...input, histories: { TAIEX: index.slice(-1) } }), /兩個交易日/)
  const misaligned = { ...input.histories, TAIEX: index.filter((_, i) => i !== 61) }
  assert.throws(() => prepare({ ...input, histories: misaligned }), /交易日/)
})
