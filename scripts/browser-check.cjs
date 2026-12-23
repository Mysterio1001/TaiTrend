// 另開終端機執行 npm start，再以已安裝 Playwright 的 Node 執行
// node scripts/browser-check.cjs http://127.0.0.1:8000/
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const holidays = require('../data/holidays.json')

const tradingDay = '2026-12-22'
const frozenTime = new Date(tradingDay + 'T18:00:00+08:00')

function history(code, price, published, priorCloses = {}) {
  const base = code === 'TAIEX' ? 23456.78 : 100
  const rows = []
  for (let time = Date.parse(published); rows.length < 320; time -= 86400000) {
    const day = new Date(time)
    const date = day.toISOString().slice(0, 10)
    if ([0, 6].includes(day.getUTCDay()) || holidays[day.getUTCFullYear()].closed.includes(date)) continue
    const close = code === '2330' ? (date === published ? price : priorCloses[date] ?? base) : base
    if (rows.length) rows[0].spread = rows[0].close - close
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

function indexMonth(month, api) {
  const data = api.empty ? [] : history('TAIEX', null, api.indexPublished || api.published)
    .filter(({ date }) => date.replaceAll('-', '').startsWith(month))
    .map(({ date, Trading_Volume, close, spread }) => {
      const [year, m, d] = date.split('-')
      if (date === api.published) {
        spread = api.indexClose - close
        close = api.indexClose
      }
      return [`${year - 1911}/${m}/${d}`, Trading_Volume, '110000000', '2000', close.toFixed(2), spread.toFixed(2)]
    })
  return {
    stat: 'OK',
    fields: ['日期', '成交股數', '成交金額', '成交筆數', '發行量加權股價指數', '漲跌點數'],
    data
  }
}

function fixtures(origin) {
  const holds = new Map()
  const api = {
    price: 101,
    priorCloses: {},
    indexClose: 23456.78,
    published: tradingDay,
    empty: false,
    calls: [],
    research: [],
    summaries: 0,
    backups: 0,
    async route(route) {
      const url = new URL(route.request().url())
      const reply = (json) => route.fulfill({ json, headers: { 'Access-Control-Allow-Origin': '*' } })
      // 本機也只放行網站檔案。攔截 /api/tpex，避免測試經本機服務連到外網。
      if (url.origin === origin && url.pathname.endsWith('/data/backtest.json')) {
        api.summaries++
        const example = (totalReturn) => {
          const stats = {
            totalReturn,
            cagr: 1,
            maxDrawdown: -15,
            exposure: 32,
            tradeCount: 12,
            winRate: 50,
            openCount: 0,
            skippedCount: 1,
            totalCosts: 1500
          }
          return { start: '2016-01-04', end: '2025-12-31', stats, hold: { ...stats, totalReturn: 40 } }
        }
        return reply({
          capital: 1000000,
          instruments: { 2330: { shortTerm: example(-1), swing: example(2), longTerm: example(3) } }
        })
      }
      if (url.origin === origin && !url.pathname.startsWith('/api/')) return route.continue()
      if (url.hostname === 'api.finmindtrade.com') {
        const code = url.searchParams.get('data_id')
        const dataset = url.searchParams.get('dataset')
        const priceQuery = dataset === 'TaiwanStockPrice'
        let data = []
        if (priceQuery) {
          if (!api.empty) data = history(code, api.price, api.published, api.priorCloses)
          if (code === api.zeroVolumeCode && data.length) data.at(-1).Trading_Volume = 0
          api.calls.push(code)
          await holds.get(code)
        } else if (!['TaiwanStockDividendResult', 'TaiwanStockSplitPrice'].includes(dataset)) {
          // 除權息與分割結果是既有日線校正請求，不屬於個股基本面。
          api.research.push([dataset, code])
          if (dataset === 'TaiwanStockPER') {
            data = [{ date: tradingDay, stock_id: code, PER: 18.5, PBR: 3.17 }]
          } else if (dataset === 'TaiwanStockFinancialStatements') {
            data = [{ date: '2026-09-30', stock_id: code, type: 'EPS', value: 7.15 }]
          }
        }
        return reply({ status: 200, msg: 'success', data })
      }
      if (url.hostname === 'www.twse.com.tw' && url.pathname.endsWith('/FMTQIK')) {
        return reply(indexMonth(url.searchParams.get('date').slice(0, 6), api))
      }
      if (url.hostname === 'www.twse.com.tw' && url.pathname.endsWith('/ETF/etfDiv')) {
        const code = url.searchParams.get('stkNo')
        api.research.push(['etfDiv', code])
        return reply({
          status: 'ok',
          data: [[code, '元大台灣50', '115年07月21日', '115年07月27日', '115年08月10日', '0.6']]
        })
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

async function checkSignalGuideAndSticky(page) {
  const guide = page.locator('#section-note + .signal-guide')
  await guide.waitFor()
  const tags = await guide
    .locator('.tag')
    .evaluateAll((elements) => elements.map((element) => element.textContent.trim()))
  assert.deepEqual(tags, ['進場觀察', '過熱提醒', '趨勢偏弱', '觀望'])
  const order = await guide.evaluate(
    (element) =>
      element.compareDocumentPosition(document.querySelector('#grid')) & Node.DOCUMENT_POSITION_FOLLOWING
  )
  assert.ok(order, '訊號說明應位於股票清單之前')

  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 812 })
    await page.evaluate(() => window.scrollTo(0, 0))
    const aligned = await page.locator('.hero-brand .wrap').evaluate((wrap) => {
      const title = wrap.querySelector('h1').getBoundingClientRect()
      const button = wrap.querySelector('#theme-toggle').getBoundingClientRect()
      const right = wrap.getBoundingClientRect().right - parseFloat(getComputedStyle(wrap).paddingRight)
      return (
        Math.abs(button.right - right) < 1 &&
        Math.abs(button.y + button.height / 2 - title.y - title.height / 2) < 1
      )
    })
    assert.ok(aligned, `${width}px 主題按鈕應在主標題同列最右側`)
    const mode = page.locator('#mode-tabs')
    await page.evaluate(() => window.scrollTo(0, 260))
    const rect = await mode.boundingBox()
    assert.ok(
      rect && rect.y >= -1 && rect.y <= 72 && rect.y + rect.height > 0,
      `${width}px 捲動後投資模式列應仍在頁面頂端可用`
    )
  }
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.setViewportSize({ width: 1280, height: 720 })
  console.log('✓ 四大訊號說明在清單前，桌面與手機捲動後投資模式列仍可用')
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
  const note = page.locator('#section-note')
  assert.doesNotMatch(await note.innerText(), /切頁會查詢當頁行情|多空溫度與漲跌幅只比較當頁標的/)
  await pagination.getByRole('button', { name: '下一頁' }).click()
  const second = await codes(2)
  assert.equal(new Set([...first, ...second]).size, 24, '前兩頁不應顯示重複標的')
  await pagination.getByRole('button', { name: '上一頁' }).click()
  assert.deepEqual(await codes(1), first)
  const [modeBeforeGlossary, heading] = await Promise.all([
    page.locator('#mode-tabs').boundingBox(),
    page.locator('#stock-heading').boundingBox()
  ])
  assert.ok(
    modeBeforeGlossary && heading && heading.y >= modeBeforeGlossary.y + modeBeforeGlossary.height - 1,
    '換頁後清單標題不應被模式列遮住'
  )
  await page.locator('#section-note a[href="#temperature"]').click()
  const glossary = page.locator('#temperature')
  await glossary.waitFor()
  assert.ok(await glossary.evaluate((element) => element.open), '多空溫度連結應展開辭典')
  const [modeRect, glossaryRect] = await Promise.all([
    page.locator('#mode-tabs').boundingBox(),
    glossary.boundingBox()
  ])
  assert.ok(
    modeRect && glossaryRect && glossaryRect.y >= modeRect.y + modeRect.height - 1,
    '多空溫度辭典展開後不應被投資模式列遮住'
  )
  await checkWidth(page, 'html')
  console.log('✓ 全部股票前兩頁各 12 檔，切頁文案精簡，辭典與卡片不被模式列遮住')
}

async function checkCardTemperature(page) {
  const positions = await page.locator('#grid .card .verdict').evaluateAll((groups) =>
    groups.map((group) => {
      const rect = (selector) => group.querySelector(selector).getBoundingClientRect()
      const center = (box) => box.y + box.height / 2
      const meter = rect('.meter')
      const score = rect('a.score-txt[href="#temperature"]')
      return {
        below: Math.min(meter.top, score.top) > Math.max(rect('.tag').bottom, rect('.trend').bottom),
        aligned: meter.right < score.left && Math.abs(center(meter) - center(score)) < 1,
        right:
          Math.abs(group.getBoundingClientRect().right - score.right) < 1 && group.scrollWidth <= group.clientWidth
      }
    })
  )
  assert.equal(positions.length, 3)
  for (const { below, aligned, right } of positions) {
    assert.ok(below && aligned && right, '溫度條與分數標籤應在訊號下方同一列，標籤靠右且不溢出')
  }
  const studio = page.locator('footer .dev-en')
  assert.equal(await studio.innerText(), 'Handle by Me Tech Studio 2026')
  assert.ok(
    await studio.evaluate((el) => el.clientHeight <= parseFloat(getComputedStyle(el).lineHeight) + 1),
    '工作室英文名稱與年份應在同一行'
  )
}

async function checkStockViews(browser, url) {
  const { context, page, api, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  await page.goto(url.href)
  const view = (key) => page.locator(`#view-switch [data-view="${key}"]`)
  const stock = page.locator('#grid :is(.card,.stock-row):has([data-open="2330"])')
  const price = stock.locator('.price')
  const color = (target) => target.evaluate((el) => getComputedStyle(el).color)
  await page.locator('[data-tab="權值股"]').click()
  await stock.locator('.price.up').waitFor()
  assert.equal(await view('card').getAttribute('aria-pressed'), 'true')
  assert.equal(await stock.locator('.data-meta').count(), 0)
  assert.equal(await color(price), await color(stock.locator('.chg.up')))
  await page.locator('#grid .card .price').nth(2).waitFor()
  await checkCardTemperature(page)
  const before = api.calls.slice()
  await view('list').click()
  assert.equal(await view('list').getAttribute('aria-pressed'), 'true')
  assert.equal(await view('card').getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('#grid .stock-row').count(), 3)
  assert.match(await page.locator('#stock-list thead').innerText(), /近 5 日漲跌/)
  assert.equal(await color(price), await color(stock.locator('.chg.up')))
  assert.equal(await stock.locator('.return-5d').innerText(), '+1.00%')
  assert.match(await stock.locator('.tag').innerText(), /過熱留意出場/)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.locator('#mode-tabs [data-mode="shortTerm"]').click()
  assert.equal(await stock.locator('.return-5d').innerText(), '+1.00%')
  assert.match(await stock.locator('.tag').innerText(), /短線過熱觀察/)
  assert.match(await stock.locator('.score-txt').innerText(), /分/)
  await checkWidth(page, 'html')
  await stock.locator('[data-open]').click()
  assert.match(await page.locator('#sheet .data-meta').first().innerText(), /FinMind/)
  await page.keyboard.press('Escape')
  await view('card').click()
  assert.equal(await stock.locator('.data-meta').count(), 0)
  await checkCardTemperature(page)
  await stock.locator('a.score-txt').click()
  assert.ok(await page.locator('#temperature').evaluate((el) => el.open), '點擊分數標籤應展開新手小辭典')
  console.log('✓ 桌機與手機的卡片溫度標籤在第二行靠右，可展開辭典，頁尾工作室名稱與年份同一行')
  assert.deepEqual(api.calls, before)
  api.price = 99
  await page.locator('#refresh-btn').click()
  await stock.locator('.price.down').waitFor()
  assert.equal(await color(price), await color(stock.locator('.chg.down')))
  await view('list').click()
  await stock.locator('[data-star]').click()
  await page.reload()
  await page.locator('.stock-row [data-open="2330"]').waitFor()
  assert.equal(await color(price), await color(stock.locator('.chg.down')))
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 卡片和條列共用漲紅跌綠的現價，手機條列固定近 5 日漲跌，詳情保留來源，重載還原檢視')
}

async function checkIncompleteHistory(browser, url) {
  const { context, page, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  const data = history('0056', 100, tradingDay)
  for (const row of data.slice(-42)) Object.assign(row, { open: 97, max: 98, min: 96, close: 97 })
  const date = data.at(-42).date
  const [y, m, d] = date.split('-')
  let published = false
  let attempts = 0
  const reply = (route, json) => route.fulfill({ json, headers: { 'Access-Control-Allow-Origin': '*' } })
  await page.route('https://api.finmindtrade.com/**', (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('data_id') !== '0056') return route.fallback()
    if (params.get('dataset') === 'TaiwanStockPrice') return reply(route, { data })
    return route.abort()
  })
  await page.route('https://www.twse.com.tw/rwd/zh/exRight/TWT49U**', (route) => {
    attempts++
    return reply(route, {
      stat: 'OK',
      fields: ['資料日期', '股票代號', '股票名稱', '除權息前收盤價', '除權息參考價'],
      data: published ? [[`${y - 1911}年${m}月${d}日`, '0056', '元大高股息', '100', '97']] : []
    })
  })
  await page.goto(url.href)
  await page.locator('#search-input').fill('0056')
  await page.locator('#search-list [data-star="0056"]').click()
  const card = page.locator('#grid .card:has([data-open="0056"])')
  await card.locator('[data-retry]').waitFor()
  assert.match(await card.innerText(), /除權息或分割資料待確認.*42 筆可用，還差 18 筆/)
  assert.equal(await card.locator('.score-txt').count(), 0)
  await page.setViewportSize({ width: 320, height: 812 })
  await page.locator('#view-switch [data-view="list"]').click()
  const row = page.locator('#grid .stock-row:has([data-open="0056"])')
  assert.match(await row.innerText(), /除權息或分割資料待確認/)
  await checkWidth(page, 'html')
  await row.locator('[data-open]').click()
  const sheet = page.locator('#sheet')
  assert.match(await sheet.innerText(), /還差 18 筆/)
  published = true
  await sheet.locator('[data-retry]').click()
  await sheet.locator('.score-txt').waitFor()
  assert.match(await sheet.innerText(), /收盤價與月線同為 97/)
  assert.match(await sheet.innerText(), /證交所除權息/)
  assert.equal(await row.locator('[data-retry]').count(), 0)
  assert.equal(await row.locator('.score-txt').innerText(), '50 分')
  assert.equal(attempts, 2)
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 資料不足顯示斷點與缺少筆數，單檔補查後條列與詳情同步恢復評分及觀望原因')
}

async function checkConfirmation(browser, url) {
  const { context, page, api, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  api.indexPublished = '2026-12-21'
  await page.goto(url.href)
  const index = page.locator('#market .mstat').first()
  const status = page.locator('#data-status')
  const alert = page.locator('#api-alert')
  await index.locator('[data-retry="TAIEX"]').waitFor()
  assert.match(await index.innerText(), /資料待確認/)
  assert.doesNotMatch(await status.innerText(), /已更新|更新失敗/)
  assert.match(await alert.innerText(), /大盤/)
  assert.match(await page.locator('#market').innerText(), /暫無判斷/)
  api.indexPublished = tradingDay
  api.indexClose = 23469.78
  await page.locator('#api-retry-btn').click()
  await index.filter({ hasText: '23,469.78' }).waitFor()
  assert.match(await index.innerText(), /TWSE/)
  assert.match(await index.innerText(), /13\.00/)
  assert.equal(await index.locator('[data-retry]').count(), 0)
  console.log('✓ 官方大盤尚未公布時暫停判斷，重新查詢後使用證交所收盤及漲跌點數')

  await page.locator('#search-input').fill('2330')
  await page.locator('#search-list [data-star="2330"]').click()
  const card = page.locator('#grid .card:has([data-open="2330"])')
  await card.locator('.score-txt').waitFor()
  assert.equal(await card.locator('.price').innerText(), '101.00')
  api.zeroVolumeCode = '2330'
  api.price = 106
  await page.locator('#refresh-btn').click()
  await card.filter({ hasText: '資料待確認' }).waitFor()
  assert.equal(await card.locator('.price').innerText(), '101.00')
  assert.match(await card.innerText(), /成交量/)
  assert.equal(await card.locator('.score-txt').count(), 0)
  assert.equal(await page.locator('#alert-list [data-open="2330"],[data-signal-code="2330"]').count(), 0)
  assert.doesNotMatch(await page.locator('#search-list').innerText(), /106\.00|過熱留意出場/)
  api.zeroVolumeCode = ''
  await card.locator('[data-retry]').click()
  await card.locator('.score-txt').waitFor()
  assert.equal(await card.locator('.price').innerText(), '106.00')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 當日零成交量時保留已核對的價格並移除舊訊號，重查後恢復')
}

async function checkHistoryWarning(browser, url) {
  const { context, page, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  const code = '00998A'
  const data = history(code, 100, tradingDay).slice(-173)
  await page.route('https://api.finmindtrade.com/**', (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get('data_id') !== code || params.get('dataset') !== 'TaiwanStockPrice') return route.fallback()
    return route.fulfill({ json: { data }, headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.route('https://www.tpex.org.tw/**', (route) => route.abort())
  await page.route('**/api/tpex?**', (route) => route.abort())
  await page.goto(url.href)
  await page.locator('#search-input').fill(code)
  await page.locator(`#search-list [data-open="${code}"]`).click()
  const sheet = page.locator('#sheet')
  await sheet.locator('.score-txt').waitFor()
  assert.match(await sheet.innerText(), /歷史行情補查失敗/)
  await sheet.locator('[data-mode="longTerm"]').click()
  assert.match(await sheet.innerText(), /173 筆可用，還差 67 筆/)
  assert.equal(await sheet.locator('.score-txt').count(), 0)
  await page.keyboard.press('Escape')
  await page.locator('#data-status').filter({ hasText: '部分資料待補查' }).waitFor()
  assert.match(await page.locator('#api-alert').innerText(), /00998A.*歷史行情補查失敗/)
  assert.doesNotMatch(await page.locator('#data-status').innerText(), /收盤資料已更新|更新失敗/)
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 上櫃歷史補查失敗可繼續波段分析，僅中長期顯示可用及不足筆數')
}

async function checkModes(browser, url) {
  const { context, page, api, errors } = await createSession(browser, url)
  await page.clock.setFixedTime(frozenTime)
  await page.goto(url.href)
  const input = page.locator('#search-input')
  const sheet = page.locator('#sheet')
  const card = page.locator('#grid .card:has([data-open="2330"])')
  const research = sheet.locator('.research')
  const comparison = sheet.locator('.performance')
  const selected = async (scope, key) => {
    const tabs = page.locator(scope + ' [role="tab"][data-mode]')
    await tabs.nth(2).waitFor()
    assert.deepEqual(
      await tabs.evaluateAll((elements) =>
        elements.filter((el) => el.ariaSelected === 'true' && el.tabIndex === 0).map((el) => el.dataset.mode)
      ),
      [key]
    )
  }
  const assertStats = async (period, message) => {
    const stats = await card.locator('.mini-stats').innerText()
    assert.match(stats, new RegExp('RSI\\s*' + period + '\\b'))
    for (const area of [card, page.locator('#alert-list'), page.locator('#search-list')]) {
      assert.match(await area.innerText(), message)
    }
  }
  const assertLegend = async (periods, days) => {
    const labels = await sheet.locator('.legend').innerText()
    assert.ok(labels.includes(`近 ${days} 個交易日`))
    assert.deepEqual(labels.match(/MA\d+/g)?.sort(), periods.map((n) => 'MA' + n).sort())
  }
  const checkMobileTabs = async (selector) => {
    const tabs = page.locator(selector + ' [data-mode]')
    const weights = await tabs.evaluateAll((buttons) => buttons.map((el) => getComputedStyle(el).fontWeight))
    assert.deepEqual(weights, ['900', '900', '900'], '三個投資週期標籤都應套用粗體')
    await checkWidth(page, selector)
    for (const mode of ['shortTerm', 'swing', 'longTerm']) {
      await checkWidth(page, `${selector} [data-mode="${mode}"]`)
    }
  }
  await selected('#mode-tabs', 'swing')
  await input.fill('2330')
  await page.locator('#search-list [data-star="2330"]').click()
  await page.locator('#alert-list [data-open="2330"]').waitFor()
  await assertStats(14, /過熱留意出場/)
  const before = api.calls.slice()
  await page.locator('#mode-tabs [data-mode="swing"]').press('ArrowLeft')
  await selected('#mode-tabs', 'shortTerm')
  await checkFocus(page, '#mode-tabs [data-mode="shortTerm"]')
  await assertStats(6, /短線過熱觀察/)
  await page.keyboard.press('End')
  await selected('#mode-tabs', 'longTerm')
  await assertStats(21, /長期過熱觀察/)
  assert.deepEqual(api.research, [], '僅看列表時不查財報或配息')
  await page.keyboard.press('Home')
  await selected('#mode-tabs', 'shortTerm')
  assert.equal(api.summaries, 0)
  await card.locator('[data-open="2330"]').click()
  await selected('#sheet', 'shortTerm')
  await assertLegend([5, 10, 20], 60)
  await comparison.filter({ hasText: '歷史樣本回測 · 短線交易' }).waitFor()
  assert.match(await comparison.innerText(), /-1\.00%/)
  await sheet.locator('[data-mode="shortTerm"]').press('ArrowRight')
  await selected('#sheet', 'swing')
  await selected('#mode-tabs', 'swing')
  await assertLegend([20, 60, 120], 180)
  assert.match(await comparison.innerText(), /波段操作[\s\S]*\+2\.00%/)
  assert.deepEqual(api.research, [], '短線及波段詳情不需基本面請求')
  await sheet.locator('[data-mode="longTerm"]').click()
  await selected('#sheet', 'longTerm')
  await selected('#mode-tabs', 'longTerm')
  await assertLegend([60, 120, 240], 320)
  assert.match(await comparison.innerText(), /中長期投資[\s\S]*\+3\.00%[\s\S]*樣本不足/)
  assert.equal(api.summaries, 1)
  console.log('✓ 第一次開啟詳情才載入回測摘要，切換週期同步更新單檔比較與樣本警告')
  await assertStats(21, /長期過熱觀察/)
  await research.filter({ hasText: '7.15 元／股' }).waitFor()
  assert.match(await research.innerText(), /18\.50 倍/)
  assert.ok(api.research.every(([, code]) => code === '2330'))
  const savedResearch = api.research.length
  const frequency = sheet.locator('#chart-interval')
  await frequency.focus()
  for (const value of ['week', 'month', 'day']) {
    await frequency.selectOption(value)
    assert.equal(await frequency.inputValue(), value)
    await checkFocus(page, '#chart-interval')
    await assertLegend([60, 120, 240], 320)
    const count = await sheet
      .locator('.chart polyline')
      .first()
      .evaluate((el) => el.points.length)
    assert.ok(value === 'day' ? count === 320 : value === 'month' ? count < 20 : count > 50 && count < 80)
  }
  await sheet.locator('[data-mode="swing"]').click()
  assert.equal(await research.count(), 0)
  await sheet.locator('[data-mode="longTerm"]').click()
  await research.filter({ hasText: '7.15 元／股' }).waitFor()
  assert.equal(api.research.length, savedResearch, '同交易日切回中長期須沿用已取得的財報')
  assert.deepEqual(api.calls, before, '切換週期應重算現有行情，不需重抓日線')
  console.log('✓ 預設波段，鍵盤和詳情可同步切換週期，重新計算圖表、卡片、搜尋與通知，不重抓日線')

  await page.keyboard.press('Escape')
  await page.reload()
  await selected('#mode-tabs', 'longTerm')
  await card
    .locator('.mini-stats')
    .filter({ hasText: /RSI\s*21/ })
    .waitFor()
  await page.setViewportSize({ width: 375, height: 812 })
  await checkMobileTabs('#mode-tabs')
  await checkWidth(page, 'html')
  await page.locator('#section-note a[href="#temperature"]').click()
  const glossary = page.locator('details#temperature')
  await glossary.waitFor()
  assert.ok(await glossary.evaluate((el) => el.open), '點擊多空溫度連結後應自動展開說明')
  assert.match(await glossary.innerText(), /多空溫度/)
  assert.match(await glossary.innerText(), /短線/)
  assert.match(await glossary.innerText(), /波段/)
  assert.match(await glossary.innerText(), /長期/)
  await checkWidth(page, 'html')

  const calls = api.research.length
  await input.fill('0050')
  await page.locator('#search-list [data-open="0050"]').click()
  await selected('#sheet', 'longTerm')
  await research.filter({ hasText: '0.6 元／單位' }).waitFor()
  assert.match(await research.innerText(), /2026-07-21/)
  assert.doesNotMatch(await research.innerText(), /7\.15 元／股|18\.50 倍/)
  assert.deepEqual(api.research.slice(calls), [['etfDiv', '0050']])
  await checkMobileTabs('#sheet .mode-tabs')
  await checkWidth(page, '#sheet')
  await checkWidth(page, 'html')
  assert.deepEqual(errors, [])
  await context.close()
  console.log('✓ 長期模式重載還原，個股與 ETF 分別呈現財報與配息，手機粗體及多空溫度辭典可用')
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
    for (const el of [page.locator('#market'), page.locator('#search-list [data-open="2330"]')]) {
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

  api.priorCloses[dayBefore] = api.price
  api.published = tradingDay
  api.price = 99
  await page.locator('#refresh-btn').click()
  await expectDay('當日收盤資料已更新', tradingDay, tradingDay, '99.00')
  assert.match(await alerts.innerText(), /趨勢偏弱/)
  api.priorCloses[tradingDay] = api.price
  api.published = dayAfter
  api.price = 104
  await page.clock.fastForward(86400000)
  await page.locator('#data-time').filter({ hasText: dayAfter }).waitFor()
  await expectDay('當日收盤資料已更新', dayAfter, dayAfter, '104.00')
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
  await checkSignalGuideAndSticky(page)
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
  await checkFocus(page, '#sheet [data-mode="swing"]')
  await page.keyboard.press('Tab')
  await checkFocus(page, '#sheet [data-star="2330"]')
  await page.keyboard.press('Shift+Tab')
  await checkFocus(page, '#sheet [data-mode="swing"]')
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
  const toggle = page.locator('#theme-toggle')
  const background = () => page.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor)
  const lightBackground = await background()
  assert.equal(await toggle.getAttribute('aria-label'), '切換至深色模式')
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
  const darkBackground = await background()
  assert.equal(await toggle.getAttribute('aria-label'), '切換至淺色模式')
  await result.click()
  await price(sheet, '103.00')
  await checkWidth(page, '#sheet')
  await checkWidth(page, 'html')
  await close()
  await checkPages(page)
  await toggle.click()
  assert.equal(await background(), lightBackground, '手動切換應立即覆蓋系統深色設定')
  assert.equal(await toggle.getAttribute('aria-label'), '切換至深色模式')
  await page.reload()
  assert.equal(await background(), lightBackground, '重載後應保留手動選擇的淺色模式')
  await toggle.press('Enter')
  assert.equal(await background(), darkBackground, '鍵盤操作應能切回深色模式')
  assert.equal(await toggle.getAttribute('aria-label'), '切換至淺色模式')
  console.log('✓ 桌機與手機主題按鈕靠右，預設跟隨系統，手動切換立即生效且重載後保留')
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
    await checkStockViews(browser, url)
    await checkIncompleteHistory(browser, url)
    await checkConfirmation(browser, url)
    await checkHistoryWarning(browser, url)
    await checkModes(browser, url)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
