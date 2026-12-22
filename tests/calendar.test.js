import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { marketSession, loadCalendar } from '../js/services/tradingCalendar.js'

const calendar = JSON.parse(readFileSync(new URL('../data/holidays.json', import.meta.url), 'utf8'))
const at = (local) => Date.parse(local + '+08:00')
const session = (time) => marketSession(at(time), calendar)

test('TT-004 台北交易時段以 09:00、13:30 分界，尚未收盤只預期前一交易日', () => {
  for (const [time, phase] of [
    ['08:59', 'preopen'],
    ['09:00', 'intraday'],
    ['13:29', 'intraday']
  ]) {
    assert.deepEqual(session('2026-12-22T' + time), {
      today: '2026-12-22',
      phase,
      expectedDate: '2026-12-21',
      previousDate: '2026-12-18',
      verified: true
    })
  }
  assert.deepEqual(marketSession(Date.parse('2026-12-22T05:30:00Z'), calendar), {
    today: '2026-12-22',
    phase: 'closed',
    expectedDate: '2026-12-22',
    previousDate: '2026-12-21',
    verified: true
  })
  assert.equal(marketSession(Date.parse('2026-12-22T16:00:00Z'), calendar).today, '2026-12-23')
})

test('TT-004 春節封關後的結算日、連假和例假皆無交易，復市後的第一天收盤才換日', () => {
  for (const [date, last] of [
    ['2025-01-23', '2025-01-22'],
    ['2025-01-31', '2025-01-22'],
    ['2026-02-12', '2026-02-11'],
    ['2026-02-13', '2026-02-11'],
    ['2026-02-15', '2026-02-11'],
    ['2026-02-20', '2026-02-11'],
    ['2027-02-02', '2027-02-01'],
    ['2027-02-10', '2027-02-01']
  ]) {
    const result = session(date + 'T14:00')
    assert.equal(result.verified, true)
    assert.equal(result.phase, 'holiday')
    assert.equal(result.expectedDate, last)
  }
  assert.equal(session('2026-02-23T11:30').expectedDate, '2026-02-11')
  assert.equal(session('2026-02-23T13:30').expectedDate, '2026-02-23')
  assert.equal(session('2026-02-23T13:30').previousDate, '2026-02-11')
})

test('TT-004 元旦、週末及補假跨年度查前一交易日，不把年初開始交易日當休市', () => {
  for (const time of ['2027-01-01T14:00', '2027-01-02T13:30', '2027-01-03T22:10']) {
    assert.equal(session(time).phase, 'holiday')
    assert.equal(session(time).expectedDate, '2026-12-31')
    assert.equal(session(time).previousDate, '2026-12-30')
  }
  assert.equal(session('2027-01-04T13:30').phase, 'closed')
  assert.equal(session('2027-12-31T14:00').expectedDate, '2027-12-30')
  assert.equal(session('2026-04-06T14:00').expectedDate, '2026-04-02')
  assert.equal(session('2026-12-25T15:00').expectedDate, '2026-12-24')
})

test('TT-004 已知年度完全離線，未收錄年份和跨年資料缺口皆標示未核實', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('離線')
  })
  assert.equal(await loadCalendar(at('2026-12-25T14:00'), calendar), calendar)
  assert.equal(fetch.mock.callCount(), 0)
  const future = at('2028-04-01T13:30')
  assert.equal(await loadCalendar(future, calendar), calendar)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(marketSession(future, calendar).verified, false)
  assert.equal(session('2025-01-02T14:00').verified, false)
})

function responseFor2027() {
  return {
    queryYear: 2027,
    data: [
      ...calendar[2027].closed.map((d) => [d, '休市', '']),
      ['2027-01-04', '國曆新年開始交易日', ''],
      ['2027-02-01', '農曆春節前最後交易日', '2月2日及2月3日市場無交易，僅辦理結算交割作業。'],
      ['2027-02-11', '農曆春節後開始交易日', '']
    ]
  }
}

test('TT-004 補抓尚未載入的公告，依名稱區分封關日、結算日及開始交易日', async (t) => {
  const base = { 2026: calendar[2026] }
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: responseFor2027 }))
  const now = at('2027-02-02T14:00')
  const loaded = await loadCalendar(now, base)
  assert.equal(fetch.mock.callCount(), 1)
  assert.match(fetch.mock.calls[0].arguments[0], /date=20270101/)
  assert.equal(base[2027], undefined)
  assert.equal(marketSession(now, loaded).verified, true)
  assert.equal(marketSession(now, loaded).expectedDate, '2027-02-01')
})

test('TT-004 錯年、資料缺漏或不合法的日期不能當作已確認的交易日曆', async (t) => {
  const base = { 2026: calendar[2026] }
  const now = at('2027-02-01T14:00')
  let response
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true, json: () => response }))
  const valid = responseFor2027()
  for (response of [
    { ...valid, queryYear: 2026 },
    { ...valid, total: valid.data.length + 1 },
    { ...valid, stat: 'error' },
    { ...valid, data: [...valid.data, {}] },
    { ...valid, data: [...valid.data, ['2027-05-02', '', '']] },
    { ...valid, data: [] },
    { ...valid, data: [...valid.data, ['2027-02-30', '休市', '']] },
    { ...valid, data: [...valid.data, ['2026-01-01', '休市', '']] }
  ]) {
    const result = await loadCalendar(now, base)
    assert.equal(result, base)
    assert.equal(marketSession(now, result).verified, false)
  }
})

test('TT-004 元旦逢週末且前一年補假，補抓年度後可追溯至真正的跨年交易日', async (t) => {
  const year = {
    queryYear: 2028,
    data: [
      ['2028-01-03', '國曆新年開始交易日'],
      ['2028-01-20', '農曆春節前最後交易日'],
      ['2028-01-21', '市場無交易，僅辦理結算交割作業'],
      ['2028-01-31', '農曆春節後開始交易日'],
      ['2028-05-01', '勞動節'],
      ['2028-10-10', '國慶日']
    ]
  }
  const fetch = t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: () => (url.endsWith('20280101') ? year : responseFor2027())
  }))
  const now = at('2028-01-03T08:00')
  const loaded = await loadCalendar(now, {})
  assert.equal(fetch.mock.callCount(), 2)
  assert.deepEqual(marketSession(now, loaded), {
    today: '2028-01-03',
    phase: 'preopen',
    expectedDate: '2027-12-30',
    previousDate: '2027-12-29',
    verified: true
  })
})
