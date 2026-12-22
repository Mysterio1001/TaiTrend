import test from 'node:test'
import assert from 'node:assert/strict'
import { auditFills, liquidSignals } from '../../backtest/validation/liquidity.js'

const code = '006208'
const day = (n) => '2025-01-' + String(n).padStart(2, '0')
const history = (volumes) => volumes.map((volume, i) => ({ date: day(i + 1), volume }))
const entry = { signalKey: 'entry', score: 82 }
const exit = { signalKey: 'exit' }
const weak = { signalKey: 'weak' }

test('依原始買進及換股後賣出股數事後查核，超全日量與零股分開標示', () => {
  const result = {
    trades: [{ code, entryDate: day(1), entryShares: 3000, exitDate: day(2), shares: 1500 }],
    openPositions: [{ code, entryDate: day(3), entryShares: 1000, shares: 4000 }]
  }
  const original = structuredClone(result)
  const flags = auditFills(result, { [code]: history([2000, 1000, 800]) })
  assert.deepEqual(flags, [
    { code, date: day(1), side: 'buy', shares: 3000, volume: 2000, reason: 'over-volume' },
    { code, date: day(2), side: 'sell', shares: 1500, volume: 1000, reason: 'over-volume' },
    { code, date: day(2), side: 'sell', shares: 1500, volume: 1000, reason: 'odd-lot' },
    { code, date: day(3), side: 'buy', shares: 1000, volume: 800, reason: 'over-volume' }
  ])
  assert.deepEqual(result, original)
})

test('等於全日量及整張換股的浮點尾差不誤報，未平倉部位只查買進', () => {
  const result = {
    trades: [{ code, entryDate: day(1), entryShares: 1000, exitDate: day(2), shares: 2000 + 1e-10 }],
    openPositions: [{ code, entryDate: day(3), entryShares: 1000, shares: 1100 }]
  }
  assert.deepEqual(auditFills(result, { [code]: history([1000, 2000, 1000]) }), [])
})

test('20 筆含當日的中位數達 100 張才可進場，視窗依交易日移動且不引用未來量', () => {
  const rows = history([...Array(10).fill(110000), ...Array(11).fill(90000), 5000000])
  const signals = { [code]: { [day(19)]: entry, [day(20)]: entry, [day(21)]: entry } }
  const original = structuredClone(signals)
  // 第 20 日中間兩項為 90,000、110,000，隔日移出首筆後中位數降至 90,000。
  const expected = { [code]: { [day(20)]: entry } }
  assert.deepEqual(liquidSignals({ [code]: rows }, signals), expected)
  assert.deepEqual(liquidSignals({ [code]: rows.slice(0, 21) }, signals), expected)
  assert.deepEqual(signals, original)
})

test('缺量、零量與停牌日不計入有效日線，訊號日缺資料時禁止進場並保留出場', () => {
  const rows = history([...Array(19).fill(100000), null, 0, 100000, 100000])
  rows[21].suspended = true
  const signals = {
    [code]: {
      [day(1)]: exit,
      [day(20)]: entry,
      [day(21)]: entry,
      [day(22)]: entry,
      [day(23)]: entry,
      [day(24)]: entry,
      [day(25)]: weak
    },
    '0050': { [day(23)]: entry, [day(25)]: exit }
  }
  const result = liquidSignals({ [code]: rows }, signals)
  assert.deepEqual(result, {
    [code]: { [day(1)]: exit, [day(23)]: entry, [day(25)]: weak },
    '0050': { [day(25)]: exit }
  })
})
