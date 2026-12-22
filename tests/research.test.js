import test from 'node:test'
import assert from 'node:assert/strict'
import { createResearch } from '../js/services/research.js'

const today = '2026-12-22'
const tomorrow = '2026-12-23'
const stock = { code: '2330', type: '股票' }
const innovation = { code: '2237', type: '創新板' }
const etf = { code: '0050', type: 'ETF' }

// 故意讓被取消的請求也能回覆，驗證服務會忽略過期結果。
function setup() {
  const calls = []
  let changes = 0
  const fetcher = (kind) => (info, options) =>
    new Promise((resolve, reject) => calls.push({ kind, info, ...options, resolve, reject }))
  const { update } = createResearch({
    changed: () => changes++,
    stock: fetcher('stock'),
    etf: fetcher('etf')
  })
  const open = (info, date = today, force = false) => update(info, 'longTerm', date, force)
  return { calls, update, open, changes: () => changes }
}

test('只有中長期詳情才查詢，股票、創新板及 ETF 各走對應來源', () => {
  const { update, open, calls } = setup()
  assert.equal(update(stock, 'shortTerm', today), null)
  assert.equal(update(stock, 'swing', today), null)
  assert.equal(open(null), null)
  assert.equal(open({ code: 'TAIEX', type: '指數' }), null)
  assert.equal(open({ code: '2887Z1', type: '特別股' }), null)
  assert.equal(calls.length, 0)
  for (const info of [stock, innovation, etf]) {
    assert.deepEqual(open(info), { loading: true })
    open(null)
  }
  assert.deepEqual(
    calls.map(({ kind, info }) => [kind, info.code]),
    [
      ['stock', '2330'],
      ['stock', '2237'],
      ['etf', '0050']
    ]
  )
})

test('同檔同日重繪只查一次，關閉重開和切換模式後都能使用快取', async () => {
  const { calls, open, update, changes } = setup()
  const result = { items: [{ label: 'EPS', value: '29.43 元／股' }], source: 'FinMind' }
  open(stock)
  assert.deepEqual(open(stock), { loading: true })
  assert.equal(calls.length, 1)
  calls[0].resolve(result)
  await Promise.resolve()
  assert.equal(changes(), 1)
  assert.deepEqual(open(stock), result)
  open(null)
  assert.deepEqual(open(stock), result)
  update(stock, 'shortTerm', today)
  assert.deepEqual(open(stock), result)
  assert.equal(calls.length, 1)
})

test('切換股票後舊回應晚到不重繪、不寫入快取，且不覆蓋新商品', async () => {
  const { calls, open, changes } = setup()
  open(stock)
  open(etf)
  assert.equal(calls[0].signal.aborted, true)
  assert.equal(calls[1].signal.aborted, false)
  const current = { items: [{ label: '每單位配息', value: '1 元' }] }
  calls[1].resolve(current)
  await Promise.resolve()
  calls[0].resolve({ items: [{ label: '過期結果' }] })
  await Promise.resolve()
  assert.equal(changes(), 1)
  assert.deepEqual(open(etf), current)
  assert.deepEqual(open(stock), { loading: true })
  assert.equal(calls.length, 3)
  open(null)
})

test('關閉詳情與離開中長期模式都會取消查詢，取消錯誤不顯示為查詢失敗', async () => {
  const { calls, update, open, changes } = setup()
  open(stock)
  open(null)
  open(stock)
  update(stock, 'swing', today)
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.signal.aborted, true)
    call.reject(call.signal.reason)
  }
  await Promise.resolve()
  assert.equal(changes(), 0)
  assert.deepEqual(open(stock), { loading: true })
  open(null)
})

test('換交易日清掉已完成的快取並作廢未完成的舊請求', async () => {
  const { calls, open, changes } = setup()
  open(stock)
  calls[0].resolve({ items: [{ date: today }] })
  await Promise.resolve()
  open(etf)
  open(etf, tomorrow)
  assert.equal(calls[1].signal.aborted, true)
  assert.equal(calls[2].expectedDate, tomorrow)
  calls[1].resolve({ items: [{ date: today }] })
  await Promise.resolve()
  assert.deepEqual(open(etf, tomorrow), { loading: true })
  const current = { items: [{ date: tomorrow }] }
  calls[2].resolve(current)
  await Promise.resolve()
  assert.deepEqual(open(etf, tomorrow), current)
  assert.equal(changes(), 2)
  assert.deepEqual(open(stock, tomorrow), { loading: true })
  assert.equal(calls[3].expectedDate, tomorrow)
  open(null, tomorrow)
})

test('查詢失敗後不因重繪連續請求，手動重試成功後更新結果', async () => {
  const { calls, open, changes } = setup()
  open(stock)
  calls[0].reject(new Error('連線逾時'))
  await Promise.resolve()
  assert.deepEqual(open(stock), { items: [], warning: '連線逾時' })
  assert.equal(calls.length, 1)
  assert.deepEqual(open(stock, today, true), { loading: true })
  const result = { items: [{ label: '每股盈餘', value: '2 元' }], warning: '' }
  calls[1].resolve(result)
  await Promise.resolve()
  assert.equal(changes(), 2)
  assert.deepEqual(open(stock), result)
  assert.equal(calls.length, 2)
})
