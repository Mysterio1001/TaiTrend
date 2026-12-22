// 另開終端機執行 npm start，再以已安裝 Playwright 的 Node 執行
// node scripts/browser-check.cjs http://127.0.0.1:8000/
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const holidays = require('../data/holidays.json')

const tradingDay = '2026-12-22'
const frozenTime = new Date(tradingDay + 'T18:00:00+08:00')

function history(code, price, published) {
  const base = code === 'TAIEX' ? 23456.78 : 100
  const rows = []
  for (let time = Date.parse(published); rows.length < 90; time -= 86400000) {
    const day = new Date(time)
    const date = day.toISOString().slice(0, 10)
    if ([0, 6].includes(day.getUTCDay()) || holidays[2026].closed.includes(date)) continue
    const close = code === '2330' && date === published ? price : base
    rows.unshift({
      date,
      stock_id: code,
      open: close,
      max: close + 1,
      min: close - 1,
      close,
      spread: close - base,
      Trading_Volume: 1000000
    })
  }
  return rows
}

function fixtures(origin) {
  const holds = new Map()
  const api = {
    price: 101,
    published: tradingDay,
    empty: false,
    calls: [],
    backups: 0,
    async route(route) {
      const url = new URL(route.request().url())
      const reply = (json) => route.fulfill({ json, headers: { 'Access-Control-Allow-Origin': '*' } })
      // 本機也只放行網站檔案。攔截 /api/tpex，避免測試經本機服務連到外網。
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
      if (url.hostname === 'api.finmindtrade.com') {
        const code = url.searchParams.get('data_id')
        const priceQuery = url.searchParams.get('dataset') === 'TaiwanStockPrice'
        const data = priceQuery && !api.empty ? history(code, api.price, api.published) : []
        if (priceQuery) {
          api.calls.push(code)
          await holds.get(code)
        }
        return reply({ status: 200, msg: 'success', data })
      }
      if (url.origin === origin || ['www.twse.com.tw', 'www.tpex.org.tw'].includes(url.hostname)) {
        api.backups++
        return reply({ data: [], tables: [{ data: [] }] })
      }
      return route.abort()
    },
    // 等待實際請求發出才操作畫面，最後才放行回應，避免依賴固定延遲。
    async hold(page, code, trigger, during) {
      let release
      holds.set(
        code,
        new Promise((resolve) => {
          release = resolve
        })
      )
      try {
        await Promise.all([
          page.waitForRequest((request) => {
            const url = new URL(request.url())
            return (
              url.hostname === 'api.finmindtrade.com' &&
              url.searchParams.get('dataset') === 'TaiwanStockPrice' &&
              url.searchParams.get('data_id') === code
            )
          }),
          trigger()
        ])
        await during()
      } finally {
        holds.delete(code)
        release()
      }
      await page.waitForLoadState('networkidle')
    }
  }
  return api
}

async function checkWidth(page, selector) {
  const { width, content } = await page.locator(selector).evaluate((el) => ({
    width: el.clientWidth,
    content: el.scrollWidth
  }))
  assert.ok(width > 0 && content <= width + 1, `${selector} 水平溢出，內容 ${content}px，寬度 ${width}px`)
}

async function createSession(browser, url) {
  const context = await browser.newContext({
    timezoneId: 'Asia/Taipei',
    locale: 'zh-TW',
    reducedMotion: 'reduce',
    serviceWorkers: 'block'
  })
  const api = fixtures(url.origin)
  await context.route('**/*', api.route)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(12000)
  return { context, page, api, errors }
}

async function checkFocus(page, selector) {
  assert.equal(
    await page.locator(selector).evaluate((el) => el === document.activeElement),
    true,
    `鍵盤焦點應位於 ${selector}`
  )
}

async function checkPages(page) {
  const pagination = page.locator('#grid .pagination')
  const list = page.locator('#grid .card [data-open]')
  const codes = async (n) => {
    await pagination.locator(`[aria-current="page"][data-page="${n}"]`).waitFor()
    await page.locator('#grid .card .price').nth(11).waitFor()
    const result = await list.evaluateAll((buttons) => buttons.map((b) => b.dataset.open))
    assert.equal(result.length, 12)
    assert.equal(new Set(result).size, 12)
    return result.sort()
  }
  await page.locator('[data-tab="全部股票"]').click()
  const first = await codes(1)
  await pagination.getByRole('button', { name: '下一頁' }).click()
  const second = await codes(2)
  assert.equal(new Set([...first, ...second]).size, 24, '前兩頁不應顯示重複標的')
  await pagination.getByRole('button', { name: '上一頁' }).click()
  assert.deepEqual(await codes(1), first)
  await checkWidth(page, 'html')
  console.log('✓ 全部股票前兩頁各 12 檔，切頁無重複，返回保留相同頁面')
}

async function checkDates(browser, url) {
  const { context, page, api, errors } = await createSession(browser, url)
  const dayBefore = '2026-12-21'
  const dayAfter = '2026-12-23'
  api.published = dayBefore
  await page.clock.install({ time: new Date(tradingDay + 'T13:29:00+08:00') })
  await page.goto(url.href)
  const status = page.locator('#data-status')
  const card = page.locator('#grid .card:has([data-open="2330"])')
  const alerts = page.locator('#alert-list [data-open="2330"]')
  const expectDay = async (message, expected, actual, amount) => {
    await status.filter({ hasText: message }).waitFor()
    assert.ok((await page.locator('#data-time').innerText()).includes('預期交易日 ' + expected))
    for (const el of [page.locator('#market'), card]) {
      assert.ok((await el.locator('.data-meta').first().innerText()).includes('交易日 ' + actual))
    }
    assert.equal(await card.locator('.price').innerText(), amount)
  }
  await status.filter({ hasText: '盤中' }).waitFor()
  await page.locator('#search-input').fill('2330')
  await page.locator('#search-list [data-star="2330"]').click()
  await alerts.waitFor()
  await expectDay('盤中', dayBefore, dayBefore, '101.00')
  await page.clock.fastForward(120000)
  await expectDay('等待盤後資料發布', tradingDay, dayBefore, '101.00')
  assert.match(await card.innerText(), /待公布/)
  assert.equal(await alerts.count(), 0)
  assert.equal(await card.locator('.verdict').count(), 0)
  assert.ok(api.backups > 0, '收盤後主來源仍為前日行情時需查詢備援')

  api.published = tradingDay
  api.price = 99
  await page.locator('#refresh-btn').click()
  await expectDay('當日收盤資料已更新', tradingDay, tradingDay, '99.00')
  assert.match(await alerts.innerText(), /趨勢偏弱/)
  api.published = dayAfter
  api.price = 103
  await page.clock.fastForward(86400000)
  await page.locator('#data-time').filter({ hasText: dayAfter }).waitFor()
  await expectDay('當日收盤資料已更新', dayAfter, dayAfter, '103.00')
  assert.match(await alerts.innerText(), /過熱留意出場/)
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 13:29 以前日收盤為準，推進到 13:31 待公布，發布與隔日均更新交易日及訊號')
}

async function run(browser, url) {
  const { context, page, api, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  await page.goto(url.href)

  const input = page.locator('#search-input')
  const result = page.locator('#search-list [data-open="2330"]')
  const sheet = page.locator('#sheet')
  const card = page.locator('#grid .card:has([data-open="2330"])')
  const refresh = page.locator('#refresh-btn')
  const price = (scope, amount) => scope.locator('.price').filter({ hasText: amount }).waitFor()
  const close = async () => {
    await page.locator('#close-sheet').click()
    await sheet.waitFor({ state: 'hidden' })
  }

  await page.locator('#market').filter({ hasText: '23,456.78' }).waitFor()
  await input.fill('0051')
  await api.hold(
    page,
    '0051',
    () => page.locator('#search-list [data-open="0051"]').click(),
    async () => {
      await sheet.locator('h2').filter({ hasText: '0051' }).waitFor()
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      await input.fill('台積電')
      await result.click()
      await price(sheet, '101.00')
    }
  )
  assert.match(await sheet.locator('h2').innerText(), /台積電.*2330/)
  assert.equal(await page.locator('#alert-list [data-open]').count(), 0)
  console.log('✓ 依代號及名稱搜尋，晚到的 0051 回應未覆蓋 2330')

  await sheet.locator('[data-star="2330"]').click()
  await page.locator('#close-sheet').focus()
  await page.keyboard.press('Tab')
  await checkFocus(page, '#sheet [data-star="2330"]')
  await page.keyboard.press('Shift+Tab')
  await checkFocus(page, '#close-sheet')
  await page.keyboard.press('Escape')
  await sheet.waitFor({ state: 'hidden' })
  await checkFocus(page, '#search-list [data-open="2330"]')
  console.log('✓ 詳情支援 Tab 與 Shift+Tab 循環，關閉後焦點回到原搜尋結果')
  await price(card, '101.00')
  await page.reload()
  await card.locator('[data-star="2330"][aria-pressed="true"]').waitFor()
  await page.locator('#alert-list [data-open="2330"]').waitFor()
  await input.fill('2330')
  await result.locator('.sprice').filter({ hasText: '101.00' }).waitFor()
  console.log('✓ 重載後保留最愛與對應通知')

  api.price = 99
  await api.hold(
    page,
    '2330',
    () => refresh.click(),
    async () => {
      await result.click()
      await sheet.locator('h2').filter({ hasText: '2330' }).waitFor()
    }
  )
  await price(sheet, '99.00')
  await price(card, '99.00')
  await result.locator('.sprice').filter({ hasText: '99.00' }).waitFor()
  for (const panel of [sheet, card, result]) {
    assert.doesNotMatch(await panel.innerText(), /101\.00|過熱留意出場/)
    assert.match(await panel.innerText(), /趨勢偏弱/)
  }
  await close()
  console.log('✓ 更新中的詳情、搜尋與卡片同步顯示新價格及訊號')

  api.empty = true
  const before = api.backups
  await refresh.click()
  const retry = card.locator('[data-retry="2330"]')
  await retry.waitFor()
  await page.locator('#refresh-btn:enabled').waitFor()
  assert.ok(api.backups > before, '主來源回空時應查詢備援')
  assert.match(await card.innerText(), /更新失敗/)
  assert.doesNotMatch(await card.innerText(), /已更新|趨勢偏弱/)
  assert.doesNotMatch(await page.locator('#data-status').innerText(), /已更新到最新|全部更新成功/)
  assert.equal(await page.locator('#alert-list [data-open]').count(), 0)
  api.empty = false
  api.price = 103
  const start = api.calls.length
  await retry.click()
  await price(card, '103.00')
  assert.deepEqual(api.calls.slice(start), ['2330'])
  assert.equal(await retry.count(), 0)
  console.log('✓ 來源皆無資料時停發通知，重試只查詢失敗單股')

  await page.setViewportSize({ width: 375, height: 812 })
  await checkWidth(page, 'html')
  const lightBackground = await page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(
    (light) => getComputedStyle(document.body).backgroundColor !== light,
    lightBackground
  )
  const dark = await page.locator('body').evaluate((el) => {
    const style = getComputedStyle(el)
    const sum = (rgb) =>
      rgb
        .match(/\d+/g)
        .slice(0, 3)
        .reduce((s, n) => s + Number(n), 0)
    return sum(style.backgroundColor) < sum(style.color)
  })
  assert.equal(dark, true, '深色模式的背景應暗於字色')
  await result.click()
  await price(sheet, '103.00')
  await checkWidth(page, '#sheet')
  await checkWidth(page, 'html')
  await close()
  await checkPages(page)
  assert.deepEqual(errors, [], '頁面不應有未處理例外')
  await context.close()
  console.log('✓ 手機寬度 375px 支援深色模式，頁面與詳情無水平溢出')
}

async function main() {
  const usage = '請執行 node scripts/browser-check.cjs http://127.0.0.1:8000/'
  if (!process.argv[2]) throw new Error(usage)
  const url = new URL(process.argv[2])
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(usage)
  const browser = await chromium.launch()
  try {
    await run(browser, url)
    await checkDates(browser, url)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
