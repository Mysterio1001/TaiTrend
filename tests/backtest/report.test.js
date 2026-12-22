import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { availableReports } from '../../backtest/validation/disclosures.js'
import { evaluate } from '../../backtest/validation/plan.js'
import { exportResults, csv } from '../../backtest/reports/export.js'

test('季末日不代表公告日。晚到資料與更正版本都只能在實際收錄並公開後使用', () => {
  const base = {
    code: '2330',
    source: '公告表',
    period: '2025-03-31',
    announced: '2025-05-10',
    received: '2025-05-12',
    eps: 10
  }
  const updated = { ...base, announced: '2025-05-14', received: '2025-05-15', eps: 8 }
  const all = [
    updated,
    { ...base, announced: null },
    { ...base, received: '2025-05-01' },
    base,
    { ...updated, source: null, eps: 9 }
  ]
  assert.deepEqual(availableReports(all, '2025-05-12'), [])
  assert.deepEqual(availableReports(all, '2025-05-15'), [base])
  assert.deepEqual(availableReports(all, '2025-05-16'), [updated])
  assert.throws(() => availableReports(all, '錯誤格式'))
})

test('同一輸入可離線重現報表、資金與欄位，額外網站摘要不含交易明細', (t) => {
  const rows = Array.from({ length: 320 }, (_, i) => {
    const date = new Date(Date.UTC(2023, 0, 1 + i)).toISOString().slice(0, 10)
    const close = 50 + (i % 8)
    return { date, close, open: close, high: close, low: close, spread: i % 8 ? 1 : -7, volume: 1500000 }
  })
  const data = {
    histories: { TAIEX: rows, '0050': rows },
    sources: [],
    issues: ['</script>'],
    version: 'sample'
  }
  const setup = {
    codes: ['0050'],
    start: rows[240].date,
    end: rows.at(-1).date,
    capital: 1000000,
    discount: 1,
    minFee: 20
  }
  const result = evaluate(data, setup)
  assert.deepEqual(evaluate(data, setup), result)
  assert.equal(result.runs.length, 5)
  assert.equal(result.runs[0].stats.days, 80)
  assert.equal(result.runs[0].stats.openCount, 1)
  assert.equal(result.runs[1].segments[0].id, 'holdout')
  assert.equal(result.runs[2].stress.length, 7)
  assert.equal(result.runs[3].walk.length, 0)
  assert.equal(
    result.instruments['0050'].longTerm.stats.totalReturn,
    result.singles.find((s) => s.id === 'longTermB').stats.totalReturn
  )
  const dir = mkdtempSync(join(tmpdir(), 'taitrend-report-'))
  t.after(() => {
    for (const file of readdirSync(dir)) unlinkSync(join(dir, file))
    rmdirSync(dir)
  })
  exportResults({ ...result, runId: 'run1' }, dir, false)
  const read = (file) => readFileSync(join(dir, file), 'utf8')
  const site = JSON.parse(read('backtest.json'))
  assert.equal(site.version, 'run1')
  assert.equal(
    site.instruments['0050'].swing.stats.tradeCount,
    result.instruments['0050'].swing.stats.tradeCount
  )
  assert.ok(!read('backtest.json').includes('equity'))
  assert.equal(read('equity.csv').trim().split('\n').length, 401)
  assert.equal(read('summary.csv').trim().split('\n').length, 6)
  assert.ok(read('index.html').includes('\\u003c/script>'))
  assert.doesNotMatch(read('index.html'), /\/\* dashboard \*\//)
  assert.ok(csv([{ name: '=A1' }], ['name']).includes("'=A1"))
})
