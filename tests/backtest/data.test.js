import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, unlinkSync, rmdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadHistory } from '../../backtest/data/index.js'
import { datasets, missingRanges, openDatabase, storeBatch } from '../../backtest/data/store.js'

function database(t) {
  const directory = mkdtempSync(join(tmpdir(), 'taitrend-data-'))
  const path = join(directory, 'history.sqlite')
  const db = openDatabase(path)
  t.after(() => {
    db.close()
    unlinkSync(path)
    rmdirSync(directory)
  })
  function save(code, data, start = '2025-01-01', end = '2025-12-31') {
    const tables = code === 'TAIEX' ? ['Price'] : [...datasets, 'Shareholding']
    for (const key of tables) {
      const rows = (data[key] ?? []).map((row) => ({ ...row, stock_id: code }))
      storeBatch(db, code, key, start, end, rows)
    }
  }
  return { db, path, save }
}

function bar(date, close, spread = 0) {
  return { date, open: close, max: close, min: close, close, spread, Trading_Volume: 1000 }
}

test('持久化後離線讀取與版本校驗，重複匯入同批資料不改變版本', (t) => {
  const { db, path, save } = database(t)
  const sample = { Price: [bar('2025-01-03', 105, 5), bar('2025-01-02', 100)] }
  save('2330', sample)
  const first = loadHistory(path)
  assert.deepEqual(
    first.histories['2330'].map((row) => row.close),
    [100, 105]
  )
  assert.equal(first.sources.length, 6)
  assert.match(first.sources[0].url, /api\.finmindtrade\.com/)
  assert.equal(first.version.length, 64)
  save('2330', sample)
  assert.equal(loadHistory(path).version, first.version)
  assert.throws(() => save('2330', { Price: [bar('2025-01-02', 5)] }), /保留既有版本/)
  db.exec("UPDATE history_sources SET body = '[]' WHERE dataset = 'Price'")
  assert.throws(() => loadHistory(path), /校驗失敗/)
})

test('按代號讀取與增量補齊，首尾及中間缺口不重複查詢', (t) => {
  const { db, path, save } = database(t)
  const first = '2025-01-02'
  const last = '2025-01-06'
  save('TAIEX', { Price: [bar(first, 24000)] }, first, first)
  save('TAIEX', { Price: [bar(last, 24002, 1)] }, last, last)
  assert.throws(() => loadHistory(path), /不連續/)
  assert.deepEqual(missingRanges(db, 'TAIEX', 'Price', '2025-01-01', '2025-01-10'), [
    ['2025-01-01', '2025-01-01'],
    ['2025-01-03', '2025-01-05'],
    ['2025-01-07', '2025-01-10']
  ])
  save('TAIEX', { Price: [bar('2025-01-03', 24001, 1)] }, '2025-01-03', '2025-01-05')
  save('2330', { Price: [bar(first, 100)] })
  assert.deepEqual(missingRanges(db, 'TAIEX', 'Price', first, last), [])
  assert.deepEqual(Object.keys(loadHistory(path, 'TAIEX').histories), ['TAIEX'])
  assert.equal(loadHistory(path, ['TAIEX']).histories.TAIEX.length, 3)
  assert.throws(() => loadHistory(path, 'TAIEX', { start: first, end: '2025-01-07' }), /超出行情下載期間/)
  assert.throws(() => loadHistory(path, 'TAIEX', { start: '2024-12-31', end: last }), /超出行情下載期間/)
  assert.throws(() => loadHistory(path, ['2603']), /尚未下載/)
})

test('缺少事件資料的半成品不可回測，錯誤代碼或日期不可寫入', (t) => {
  const { db, path } = database(t)
  const save = (rows) => storeBatch(db, '2330', 'Price', '2025-01-01', '2025-12-31', rows)
  assert.throws(() => save([]), /無可用行情/)
  assert.throws(() => save([{ ...bar('2025-02-29', 10), stock_id: '2330' }]), /日期不符/)
  assert.throws(() => save([{ ...bar('2025-01-03', 10), stock_id: '0050' }]), /代號/)
  save([{ ...bar('2025-01-03', 10), stock_id: '2330' }])
  assert.throws(() => loadHistory(path), /尚未完整下載/)
})

test('去除無價及重複行，復牌日無漲跌欄位不等於零元或假除息', (t) => {
  const { path, save } = database(t)
  save('2317', {
    Price: [
      bar('2025-07-29', 171.5),
      bar('2025-07-29', 171.5),
      bar('2025-07-30', 0),
      bar('2025-07-31', 178),
      { ...bar('2025-08-01', 100), min: 190 }
    ]
  })
  const { histories, issues } = loadHistory(path)
  const rows = histories['2317']
  assert.equal(rows.length, 2)
  assert.equal(rows[1].nonComparable, false)
  assert.equal(rows[1].spread, null)
  assert.match(issues.join(), /1 筆無公告成交價/)
  assert.match(issues.join(), /1 筆無效價量/)
})

test('0050 分割須有股數驗證，交易原價與調整價分離，後續配息只計一次', (t) => {
  const { path, save } = database(t)
  const split = { date: '2025-06-18', type: '分割', before_price: 188.65, after_price: 47.16 }
  const dividend = {
    date: '2025-07-21',
    stock_or_cache_dividend: '息',
    stock_and_cache_dividend: 0.36,
    before_price: 51.45,
    after_price: 51.09
  }
  save('0050', {
    Price: [
      bar('2025-06-10', 188.65),
      bar('2025-06-18', 47.57, 0.41),
      bar('2025-07-18', 51.45, 3.88),
      bar('2025-07-21', 51.2)
    ],
    DividendResult: [dividend, dividend],
    Dividend: [
      {
        date: '2025-07-25',
        CashExDividendTradingDate: '2025-07-21',
        CashEarningsDistribution: 0.36,
        CashStatutorySurplus: 0
      }
    ],
    SplitPrice: [split, split],
    Shareholding: [
      { date: '2025-06-10', NumberOfSharesIssued: 3487500000 },
      { date: '2025-06-17', NumberOfSharesIssued: 13950000000 }
    ]
  })
  const { histories, issues } = loadHistory(path)
  assert.deepEqual(issues, [])
  const rows = histories['0050']
  assert.equal(rows[0].close, 188.65)
  assert.ok(Math.abs(rows[0].adjustedClose - (47.16 * 51.09) / 51.45) < 1e-8)
  assert.equal(rows[1].referencePrice, 47.16)
  assert.equal(rows[1].spread, 0.41)
  assert.equal(rows[1].split, 4)
  assert.equal(rows[3].dividend, 0.36)
  assert.equal(rows[3].spread, 0.11)
})

test('同日除權息分拆每原股的現金與配股，不能把調整價差當作現金', (t) => {
  const { path, save } = database(t)
  save('2891', {
    Price: [bar('2025-08-05', 23.95), bar('2025-08-06', 21.5)],
    DividendResult: [
      {
        date: '2025-08-06',
        stock_or_cache_dividend: '權息',
        stock_and_cache_dividend: 2.543895,
        before_price: 23.95,
        after_price: 21.4
      }
    ],
    Dividend: [
      {
        date: '2025-08-12',
        StockExDividendTradingDate: '2025-08-06',
        CashExDividendTradingDate: '2025-08-06',
        StockEarningsDistribution: 0.81,
        StockStatutorySurplus: 0,
        CashEarningsDistribution: 0.81,
        CashStatutorySurplus: 0
      }
    ]
  })
  const row = loadHistory(path).histories['2891'][1]
  assert.equal(row.dividend, 0.81)
  assert.equal(row.split, 1.081)
  assert.equal(row.capitalReturn, 0)
})

test('現金減資用發行股數核對退還股款，無可靠股數時標記不可比', (t) => {
  const { path, save } = database(t)
  const data = {
    Price: [bar('2025-09-06', 80.8), bar('2025-09-19', 169, -18)],
    CapitalReductionReferencePrice: [
      {
        date: '2025-09-19',
        ClosingPriceonTheLastTradingDay: 80.8,
        PostReductionReferencePrice: 187,
        ReasonforCapitalReduction: 'Cash refund'
      }
    ]
  }
  save('2603', {
    ...data,
    Shareholding: [
      { date: '2025-09-06', NumberOfSharesIssued: 5291050204 },
      { date: '2025-09-20', NumberOfSharesIssued: 2116420082 }
    ]
  })
  save('2609', data)
  const { histories, issues } = loadHistory(path)
  const verified = histories['2603'][1]
  assert.equal(verified.capitalReturn, 6)
  assert.equal(verified.split, 0.4)
  assert.equal(verified.dividend, 0)
  const unknown = histories['2609'][1]
  assert.equal(unknown.nonComparable, true)
  assert.equal(unknown.adjustedClose, null)
  assert.equal(unknown.spread, null)
  assert.equal(unknown.referencePrice, null)
  assert.match(issues[0], /2609.*無法確認/)
})

test('彌補虧損減資以股數變化及參考價交叉驗證，不能列作股利或退還現金', (t) => {
  const { path, save } = database(t)
  save(
    '2609',
    {
      Price: [bar('2017-04-19', 6.15), bar('2017-05-04', 13.3, 0.14)],
      CapitalReductionReferencePrice: [
        {
          date: '2017-05-04',
          ClosingPriceonTheLastTradingDay: 6.15,
          PostReductionReferencePrice: 13.16,
          ReasonforCapitalReduction: 'Making up losses'
        }
      ],
      Shareholding: [
        { date: '2017-01-04', NumberOfSharesIssued: 3004440135 },
        { date: '2017-03-20', NumberOfSharesIssued: 3165770135 },
        { date: '2017-05-03', NumberOfSharesIssued: 1565271349 }
      ]
    },
    '2017-01-01',
    '2017-12-31'
  )
  const row = loadHistory(path).histories['2609'][1]
  assert.equal(row.referencePrice, 13.16)
  assert.equal(row.split, 0.46728884)
  assert.equal(row.capitalReturn, 0)
  assert.equal(row.dividend, 0)
})

test('沒有認購的現增只作還原基準，不送股、不加現金', (t) => {
  const { path, save } = database(t)
  save(
    '2603',
    {
      Price: [bar('2017-11-06', 17.5), bar('2017-11-07', 17.3)],
      DividendResult: [
        {
          date: '2017-11-07',
          stock_or_cache_dividend: '權',
          stock_and_cache_dividend: 0.274154,
          before_price: 17.5,
          after_price: 17.22
        }
      ],
      Dividend: [
        {
          date: '2017-11-13',
          StockExDividendTradingDate: '2017-11-07',
          StockEarningsDistribution: 0,
          StockStatutorySurplus: 0,
          CashIncreaseSubscriptionRate: 11.3883672
        }
      ]
    },
    '2017-01-01',
    '2017-12-31'
  )
  const { histories, issues } = loadHistory(path)
  const row = histories['2603'][1]
  assert.equal(row.referencePrice, 17.22)
  assert.equal(row.split, 1)
  assert.equal(row.dividend, 0)
  assert.match(issues[0], /不參與認購/)
})

test('前收不符或官方事件衝突不可自行推估換算比例', (t) => {
  const { path, save } = database(t)
  const event = {
    date: '2025-06-16',
    stock_or_cache_dividend: '息',
    stock_and_cache_dividend: 1,
    before_price: 100,
    after_price: 99
  }
  save('2330', { Price: [bar('2025-06-13', 120), bar('2025-06-16', 99)], DividendResult: [event] })
  save('2454', {
    Price: [bar('2025-06-13', 100), bar('2025-06-16', 99)],
    DividendResult: [event, { ...event, after_price: 98 }]
  })
  const { histories, issues } = loadHistory(path)
  for (const rows of Object.values(histories)) {
    assert.equal(rows[1].adjustedClose, null)
    assert.equal(rows[1].referencePrice, null)
    assert.equal(rows[1].nonComparable, true)
  }
  assert.equal(issues.length, 2)
})

test('遇全市場休市，現金除息僅在前收和復市參考價均吻合時順延一次', (t) => {
  const { path, save } = database(t)
  save('TAIEX', { Price: [bar('2025-07-09', 20000), bar('2025-07-11', 20000)] })
  const event = {
    date: '2025-07-10',
    stock_or_cache_dividend: '息',
    stock_and_cache_dividend: 2.5,
    before_price: 69.9,
    after_price: 67.39
  }
  const input = { Price: [bar('2025-07-09', 69.9), bar('2025-07-11', 66.5, -0.9)], DividendResult: [event] }
  save('2891', input)
  save('2881', { ...input, Price: [input.Price[0], bar('2025-07-11', 65, -0.9)] })
  save('2330', { ...input, Price: [input.Price[0], bar('2025-07-11', 69.9, 0)] })
  const { histories, issues } = loadHistory(path)
  const next = histories['2891'][1]
  assert.equal(next.dividend, 2.5)
  assert.equal(next.referencePrice, 67.39)
  assert.ok(next.adjustedClose)
  assert.equal(histories['2881'][1].adjustedClose, null)
  assert.equal(histories['2330'][1].unresolvedAction, event.date)
  assert.equal(next.unresolvedAction, undefined)
  assert.ok(issues.some((msg) => msg.includes('大盤無交易')))
})
