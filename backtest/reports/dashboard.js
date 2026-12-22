const byId = (id) => document.getElementById(id)
const data = JSON.parse(byId('dataset').textContent)
const { setup, runs, studies } = data
const esc = (value) =>
  String(value ?? '—')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const n = (v, d = 2) =>
  Number.isFinite(v) ? v.toLocaleString('zh-TW', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—'
const pct = (v, signed = false) => (Number.isFinite(v) ? (signed && v > 0 ? '+' : '') + n(v) + '%' : '—')
const ret = (v) => `<span class="${v > 0 ? 'pos' : v < 0 ? 'neg' : ''}">${pct(v, true)}</span>`
const ci = (v) => (v ? pct(v[0]) + ' ～ ' + pct(v[1]) : '—')
const count = (v) => (v < 30 ? `<span class="flag">${n(v, 0)} *</span>` : n(v, 0))
const table = (
  head,
  rows
) => `<div class="scroll" tabindex="0"><table><thead><tr>${head.map((label) => '<th scope="col">' + label + '</th>').join('')}</tr></thead>
 <tbody>${rows.map((row) => '<tr>' + row.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('')}</tbody></table></div>`
const colors = ['#66768a', '#bb462c', '#086dc2', '#8f56bf', '#008373']
const describe = {
  'no-open': '無開盤報價',
  'no-close': '無收盤報價',
  'below-lot': '未足一張',
  'insufficient-cash': '可用資金不足',
  'over-volume': '超出當日總量',
  'limit-up': '漲停',
  'limit-down': '跌停',
  'slots-full': '持股滿額',
  suspended: '停牌'
}
byId('date').textContent = setup.actualStart + '  —  ' + setup.actualEnd
byId('scope').textContent =
  `固定 ${setup.universe.length} 檔樣本，${n(setup.days, 0)} 個交易日。初始資金 ${n(setup.capital, 0)} 元，每檔預算 10%，最多 10 檔，僅買整張。`
byId('legend').innerHTML = runs
  .map(
    (r, i) => `<label><input type="checkbox" checked style="accent-color:${colors[i]}">${esc(r.name)}</label>`
  )
  .join('')
byId('main-table').innerHTML = table(
  ['策略', '累積報酬', '年化報酬', '最大回撤', '平均持股', '平倉筆數', '勝率', '期末資產（元）'],
  runs.map(({ name, stats: s, id }) => [
    esc(name),
    ret(s.totalReturn),
    ret(s.cagr),
    pct(s.maxDrawdown),
    pct(s.exposure),
    id === 'hold' ? '—' : count(s.tradeCount),
    pct(s.winRate),
    n(s.finalValue, 0)
  ])
)
byId('limitations').innerHTML =
  '<b>固定樣本的歷史模擬</b><p>樣本由現有標的選出，未涵蓋歷史下市公司，存在存活偏差。已扣一般情境交易成本，整張預算限制會排除高價股。* 表示不足 30 筆。下方另列成交限制與敏感度測試。</p>'
let cursor
function draw() {
  const plot = byId('plot')
  const width = Math.max(260, plot.clientWidth)
  const h = window.innerWidth <= 760 ? 235 : 290
  const count = runs[0].points.length
  const left = 55,
    right = width - 12,
    top = 18,
    bottom = h - 27
  const x = (i) => left + ((right - left) * i) / (count - 1)
  const selected = [...byId('legend').querySelectorAll('input')].map((box) => box.checked)
  const lines = runs
    .map((r, i) => {
      let peak = setup.capital
      const values = r.points.map(([, value]) => {
        peak = Math.max(peak, value)
        return (value / (byId('line').value === 'wealth' ? setup.capital : peak) - 1) * 100
      })
      return { values, name: r.name, color: colors[i] }
    })
    .filter((_, i) => selected[i])
  if (!lines.length) {
    plot.innerHTML = '<p>請勾選至少一條曲線。</p>'
    byId('hint').textContent = ''
    return
  }
  const values = lines.flatMap((l) => l.values)
  const low = Math.floor(Math.min(0, ...values) / 5) * 5
  let high = Math.ceil(Math.max(0, ...values) / 5) * 5
  if (high === low) high += 5
  const y = (v) => top + ((high - v) * (bottom - top)) / (high - low)
  const ticks = Array.from({ length: 5 }, (_, i) => low + (i * (high - low)) / 4)
  const grid = ticks
    .map(
      (v) =>
        `<path d="M${left} ${y(v)}H${right}" stroke="#dce5ed"/><text x="${left - 7}" y="${y(v) + 4}" text-anchor="end">${+v.toFixed(1)}%</text>`
    )
    .join('')
  const axis = Array.from({ length: Math.min(count, width < 480 ? 3 : 6) }, (_, i) => i)
  const dates = axis
    .map((i) => {
      const j = Math.round(((count - 1) * i) / (axis.length - 1))
      return `<text x="${x(j)}" y="${h - 6}" text-anchor="${i === 0 ? 'start' : i === axis.length - 1 ? 'end' : 'middle'}">${esc(runs[0].points[j][0].slice(0, 7))}</text>`
    })
    .join('')
  const paths = lines
    .map(
      (l) =>
        `<polyline points="${l.values.map((v, i) => x(i).toFixed(2) + ',' + y(v).toFixed(2)).join(' ')}" stroke="${l.color}" stroke-width="1.9" fill="none" stroke-linejoin="round"/>`
    )
    .join('')
  plot.innerHTML = `<svg viewBox="0 0 ${width} ${h}" tabindex="0" role="img" aria-label="策略走勢比較，使用左右鍵逐日檢視" font-size="11" fill="currentColor">${grid}${dates}${paths}<g id="cross"></g></svg>`
  const svg = plot.firstElementChild
  function mark(i) {
    cursor = Math.max(0, Math.min(count - 1, i))
    byId('cross').innerHTML =
      `<path d="M${x(cursor)} ${top}V${bottom}" stroke="#263754" stroke-dasharray="4 4"/>` +
      lines
        .map(
          (l) =>
            `<circle cx="${x(cursor)}" cy="${y(l.values[cursor])}" r="3.7" fill="${l.color}" stroke="white"/>`
        )
        .join('')
    byId('hint').textContent =
      runs[0].points[cursor][0] +
      '　' +
      lines.map((l) => l.name + ' ' + pct(l.values[cursor], true)).join('　')
  }
  svg.onpointermove = (e) =>
    mark(Math.round(((e.clientX - svg.getBoundingClientRect().left - left) * (count - 1)) / (right - left)))
  svg.onkeydown = (e) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    mark(
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? count - 1
          : (cursor ?? count - 1) + (e.key === 'ArrowLeft' ? -1 : 1)
    )
  }
  mark(cursor ?? count - 1)
}
byId('line').onchange = byId('legend').onchange = draw
window.addEventListener('resize', draw)
draw()

const select = byId('strategy')
select.innerHTML = runs
  .slice(1)
  .map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`)
  .join('')
select.value = 'swing'
const current = () => runs.find((r) => r.id === select.value)
function showStudy() {
  const mode = current().mode
  const study = studies[mode][byId('period').value]
  const h = Number(byId('horizon').value)
  const rows = (series, key) =>
    table(
      [
        key === 'bucket' ? '多空溫度' : '訊號',
        '觀察數',
        '平均漲跌',
        '中位數',
        '上漲比率',
        '平均漲跌 95% 區間'
      ],
      series
        .filter((s) => s.horizon === h)
        .map((s) => [esc(s[key]), count(s.count), ret(s.mean), ret(s.median), pct(s.winRate), ci(s.ci)])
    )
  byId('study').innerHTML =
    '<p>從隔日開盤算到第 ' +
    h +
    ' 個交易日收盤。以下為標的本身的含息漲跌，未扣成本，與投資組合的勝率分開閱讀。</p>' +
    rows(study.byScore, 'bucket') +
    rows(study.byReason, 'reason') +
    '<p>' +
    esc(study.method) +
    '</p>'
}
function compare() {
  const r = current()
  const s = r.stats
  const periods = studies[r.mode]
  byId('period').innerHTML =
    '<option value="full">全期</option>' + (periods.holdout ? '<option value="holdout">保留期</option>' : '')
  byId('horizon').innerHTML = periods.full.horizons
    .map((h) => `<option value="${h}">${h} 個交易日</option>`)
    .join('')
  byId('horizon').value = { shortTerm: '5', swing: '20', longTerm: '120' }[r.mode]
  showStudy()
  const stats = [
    ['平均每筆報酬', pct(s.expectancy, true)],
    ['獲利因子', n(s.profitFactor)],
    ['盈虧比', n(s.payoffRatio)],
    ['夏普比率', n(s.sharpe)],
    ['最長連虧', n(s.longestLosingStreak, 0) + ' 筆'],
    ['最大回撤谷底至回本', s.recovered ? s.recoveryDays + ' 日' : '尚未回本'],
    ['成本占本金', pct(s.costPct)],
    ['期末仍持有', s.openCount + ' 檔']
  ]
  const regimeNames = { bull: '多頭', bear: '空頭', flat: '盤整', unknown: '未分類' }
  const riskRows = (arr) =>
    arr.map((v) => [
      esc(v.year ?? v.name),
      n(v.days, 0),
      ret(v.totalReturn),
      pct(v.maxDrawdown),
      count(v.tradeCount),
      pct(v.winRate)
    ])
  const riskLabels = ['日數', '累積報酬', '最大回撤', '平倉筆數', '勝率']
  const hold = runs[0]
  const neverTraded = setup.universe.filter((code) => !r.tradedCodes.includes(code))
  const stress = [
    { ...s, name: '一般成本' },
    ...r.stress,
    ...r.groups.map((v) => ({ ...v, name: '僅' + v.name + ' · ' + v.count + ' 檔' }))
  ]
  byId('review').innerHTML = `
  <section><h2>${esc(r.name)}的交易與風險</h2>
  <div class="metrics">${stats.map(([name, value]) => '<div>' + name + '<b>' + value + '</b></div>').join('')}</div>
  <p>勝率 95% 區間 ${ci(s.winRateCI)}，平均每筆報酬 95% 區間 ${ci(s.expectancyCI)}。空白代表無法估計。</p>
  <p>交易成本 ${n(r.totalCosts, 0)} 元，包含手續費 ${n(r.costs.commission, 0)} 元、交易稅 ${n(r.costs.tax, 0)} 元、滑價 ${n(r.costs.slippage, 0)} 元。</p>
  <p>固定這批交易的日期和股數，將成本加回現金後，累積報酬為 ${ret(s.totalReturn + s.costPct)}，扣除成本後為 ${ret(s.totalReturn)}。下方「不計成本」會重新計算可買張數，結果可與這裡不同。</p>
  <p>組合模擬成交 ${r.tradedCodes.length} 檔。${neverTraded.length ? '全期沒有買進的標的有 ' + esc(neverTraded.join('、')) + '。' : ''}</p>
  <p>未成交或延後 ${n(s.skippedCount, 0)} 次。${r.skippedReasons.length ? r.skippedReasons.map(([key, c]) => (describe[key] || esc(key)) + ' ' + n(c, 0) + ' 次').join('、') + '。' : ''}另有 ${r.audit.length} 次成交需核對換股後零碎股或成交量，詳見 audit.csv。</p>
  <h3>市場環境</h3>
  ${table(
    ['環境', ...riskLabels],
    riskRows(
      Object.entries(s.byRegime)
        .filter(([, v]) => v.days)
        .map(([k, v]) => ({ ...v, name: regimeNames[k] }))
    )
  )}
  <p>依前一交易日大盤收盤及 240 日均線方向判定。高於上升年線屬多頭，低於下降年線屬空頭，其餘屬盤整。分組績效只串接同一環境的交易日，交易歸類依進場日。</p>
  <details><summary>展開連續持倉的逐年報酬</summary>${table(['年度', ...riskLabels], riskRows(s.years))}</details>
  </section>
  <section id="tests"><h2>分期驗證</h2><p>每段重新從現金開始。保留期未用於滾動選參，既有規則仍有接觸歷史行情的風險。</p>
  ${table(
    ['區間', '起訖日', '策略報酬', '0050 報酬', '策略回撤', '平倉筆數'],
    r.segments.map((v, i) => [
      esc(v.name),
      v.start + ' － ' + v.end,
      ret(v.totalReturn),
      ret(hold.segments[i].totalReturn),
      pct(v.maxDrawdown),
      count(v.tradeCount)
    ])
  )}
  <h3>滾動驗證</h3><p>僅用前三年挑選持有天數上限，在下一年與固定規則比較。2023 年起不參與本實驗。</p>
  ${
    r.walk.length
      ? table(
          ['測試年', '前三年選出上限', '測試年報酬', '固定規則報酬', '最大回撤', '平倉筆數'],
          r.walk.map((v) => [
            v.testStart.slice(0, 4),
            v.selectedDays + ' 日',
            ret(v.testReturn),
            ret(v.baseReturn),
            pct(v.testDrawdown),
            count(v.tradeCount)
          ])
        )
      : '<p>所選期間未涵蓋 2016 至 2022 年間連續四個完整年度。</p>'
  }
  <h3>調整交易條件會差多少？</h3>
  ${table(
    ['情境', '累積報酬', '年化報酬', '最大回撤', '平均持股', '平倉筆數'],
    stress.map((v) => [
      esc(v.name),
      ret(v.totalReturn),
      ret(v.cagr),
      pct(v.maxDrawdown),
      pct(v.exposure),
      count(v.tradeCount)
    ])
  )}
  <p>每次只調整一個條件。各情境依自身資產重算可買股數，績效差距也反映成交筆數與部位大小的變化。</p></section>`
  byId('singles').innerHTML = table(
    ['標的', '起始日', '策略報酬', '持有報酬', '策略回撤', '平均持股', '平倉', '勝率', '需核對'],
    data.singles
      .filter((v) => v.id === r.id)
      .map((v) => [
        esc(v.code + ' ' + data.coverage.find((c) => c.code === v.code).name),
        v.start,
        ret(v.stats.totalReturn),
        ret(v.hold.totalReturn),
        pct(v.stats.maxDrawdown),
        pct(v.stats.exposure),
        count(v.stats.tradeCount),
        pct(v.stats.winRate),
        v.audit
      ])
  )
}
select.onchange = compare
byId('period').onchange = byId('horizon').onchange = showStudy
compare()
byId('notes-body').innerHTML =
  `<p>FinMind · 資料版本 ${esc(data.version.slice(0, 12))} · 研究版本 ${esc(data.runId.slice(0, 12))}</p>
${table(
  ['標的', '首筆', '末筆', '期間筆數', '前置日線', '期間缺價', '備註'],
  data.coverage.map((c) => [
    esc(c.code + ' ' + c.name),
    esc(c.first),
    esc(c.last),
    n(c.days, 0),
    n(c.warmup, 0),
    n(c.missing, 0),
    esc(c.excluded || (c.benchmarkOnly ? '基準' : c.product))
  ])
)}
<ul>${data.issues.map((note) => '<li>' + esc(note) + '</li>').join('')}</ul>
<p>逐日重算網站指標，短線、波段及中長期持有上限依序為 10、60、240 個交易日。偏弱出場，短線、波段與中長期 A 也在過熱出場。收盤出訊號，隔日開盤成交。每日計算淨值，期末未強制賣出。</p>
<p>每筆手續費 0.1425% × ${n(setup.discount, 4)}，最低 ${n(setup.minFee, 0)} 元。賣出稅股票 0.3%、股票型 ETF 0.1%。一般單邊滑價 0.05%，高滑價 0.2%。買進受限則取消，賣出延至下個可成交開盤。全日量僅用於否決無法全額成交的委託，無法還原開盤排隊或部分成交。</p>
<p>除權息日認列股息、股數與減資退現，未模擬實際交割與配股等待時間。換股後的零股按整張開盤價估算。0050 買進持有組的股息留作現金。分割及減資比例以參考價及事後發行股數變動核帳。歷史財報缺少可靠的當時公告版本，未參與選股。</p>
<details><summary>績效算法與信賴區間</summary><p>${esc(data.method)}</p></details>`
