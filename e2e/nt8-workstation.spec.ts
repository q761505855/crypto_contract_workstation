import { expect, test, type WebSocketRoute } from '@playwright/test'
import { connectFixture } from './ctrader-fixture'
import { installViewportProbe } from './viewport-probe'

test('NT8 live AddOn lists connected simulation accounts and picks a price without sending orders', async ({ page }) => {
  test.skip(process.env.NT8_LIVE !== '1', 'Requires the local NT8 gateway')
  await connectFixture(page)
  let posts = 0
  await page.route('http://127.0.0.1:18765/orders?*', route => { posts++; return route.abort() })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  const panel = page.getByRole('complementary', { name: 'NT8 下单面板' })
  const select = panel.getByLabel('NT8 交易账户')
  await expect(select).toHaveValue('')
  const simulations = select.locator('option').filter({ hasText: /模拟/ })
  await expect(simulations.first()).toBeAttached()
  const count = await simulations.count()
  for (let index = 0; index < count; index++) {
    await select.selectOption(await simulations.nth(index).getAttribute('value') as string)
    await expect(panel.getByLabel('NT8 账户摘要')).toContainText('当日盈亏')
    await expect(panel.getByLabel('NT8 账户摘要')).toContainText(/\d+\.\d\d/)
  }
  await expect(page.getByTestId('nt8-strip')).toContainText('上游已连接')
  await panel.getByRole('button', { name: '限价单' }).click()
  await panel.getByRole('button', { name: '图表选价' }).click()
  await page.getByTestId('limit-order-picker').click()
  await expect(panel.getByLabel('限价', { exact: true })).toHaveValue(/^\d+(\.\d+)?$/)
  expect(posts).toBe(0)
  console.log('NT8 simulation accounts checked', count)
})

test('NT8 live AddOn loads NQ history, pages backwards and switches periods', async ({ page }) => {
  test.skip(process.env.NT8_LIVE !== '1', 'Requires a running NT8 AddOn and a connected data feed')
  test.setTimeout(90000)
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto('/')
  const history = page.waitForResponse(response => response.url().startsWith('http://127.0.0.1:18765/history?'))
  await page.getByLabel('行情来源').selectOption('nt8')
  const response = await history
  expect(response.ok()).toBeTruthy()
  const data = await response.json()
  expect(data).toMatchObject({ mode: 'nt8', symbol: expect.stringMatching(/^NQ /), seconds: 60 })
  await expect.poll(async () => (await chart()).timestamps.length).toBeGreaterThan(400)
  const initial = await chart()
  const closed = data.rows.at(-2)
  expect(initial.timestamps).toContain(closed[0])
  if (initial.previous?.timestamp === closed[0]) {
    expect(initial.previous).toMatchObject({ open: closed[1], high: closed[2], low: closed[3], close: closed[4], volume: closed[5] })
  }
  await expect(page.getByTestId('nt8-strip')).toContainText('上游已连接')
  await expect(page.getByTestId('nt8-strip')).toContainText(/实时成交 [1-9]|历史逐笔补数.*补入成交 [1-9]/)
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToDataIndex(0, 0)
  })
  await expect.poll(async () => (await chart()).timestamps[0]).toBeLessThan(initial.timestamps[0])
  const older = await chart()
  expect(older.timestamps.every((t, i, times) => !i || times[i - 1] < t)).toBeTruthy()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 5m', exact: true }).click()
  await expect.poll(async () => {
    const view = await chart()
    return view.period === '5m' && view.timestamps.length > 200 && view.timestamps.every(time => time % 300000 === 0)
  }).toBeTruthy()
  console.log('NT8', data.symbol, '1m bars', initial.timestamps.length, 'after paging', older.timestamps.length, '5m bars', (await chart()).timestamps.length)
  expect(errors).toEqual([])
})

test('NT8 live ticks drive historical Footprint, Delta and CVD and only fetch more by request', async ({ page }) => {
  test.skip(process.env.NT8_LIVE !== '1', 'Needs real NQ history on the local NT8 gateway')
  test.setTimeout(105000)
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const ticks = 'http://127.0.0.1:18765/ticks?'
  const requests: string[] = []
  page.on('request', r => { if (r.url().startsWith(ticks)) requests.push(r.url()) })
  await page.goto('/')
  const automatic = page.waitForResponse(r => r.url().startsWith(ticks))
  await page.getByLabel('行情来源').selectOption('nt8')
  const response = await automatic
  expect(response.ok()).toBeTruthy()
  const values = new Float64Array(new Uint8Array(await response.body()).buffer)
  expect(values[0]).toBe(81001)
  const host = page.getByTestId('chart-host')
  await host.getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  for (const name of ['足迹图（Footprint）', '成交量 Delta', '累计成交量差（CVD）']) {
    await indicators.getByRole('button', { name, exact: true }).click()
  }
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const at = (await chart()).timestamps.at(-4)!
  let buy = 0, sell = 0, cumulative = 0
  const midnight = Math.floor(at / 86400000) * 86400000
  for (let i = 4; i < values.length; i += 5) {
    if (values[i] < midnight * 1000 || values[i] >= (at + 60000) * 1000) continue
    const price = values[i + 1], bid = values[i + 3], ask = values[i + 4]
    if (bid && ask && bid < ask) {
      if (price >= ask) cumulative += values[i + 2]
      else if (price <= bid) cumulative -= values[i + 2]
      if (values[i] < at * 1000) continue
      if (price >= ask) buy += values[i + 2]
      else if (price <= bid) sell += values[i + 2]
    }
  }
  expect(buy + sell).toBeGreaterThan(0)
  const inspect = (time: number) => page.evaluate(time => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const panes = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
    const get = (name: string) => [...panes.values()].find(pane => pane.has(name))?.get(name)?.extendData
    const foot = get('FOOTPRINT') as import('../src/chart/order-flow-indicators').FootprintDisplay
    const rows = foot?.rows?.get(time)
    const delta = (get('VOLUME_DELTA') as import('../src/chart/order-flow-indicators').VolumeDeltaDisplay)?.values?.get(time)
    const cvd = (get('CVD') as import('../src/chart/order-flow-indicators').CvdDisplay)?.values?.get(time)
    return { buy: rows?.reduce((n, r) => n + r.buy, 0), sell: rows?.reduce((n, r) => n + r.sell, 0),
      delta, change: cvd && cvd.close - cvd.open, cumulative: cvd?.close }
  }, time)
  await expect.poll(() => inspect(at)).toEqual({ buy, sell, delta: buy - sell, change: buy - sell, cumulative })
  // Observe a closed, visible candle across fresh real prints, not just at
  // polling intervals. A blank between two identical results is still a flash.
  const continuity = await page.evaluate(({ at, buy, sell, cumulative }) => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const last = () => coreChart.getDataList().at(-1)
    const before = { ...last() }
    const began = performance.now()
    let frames = 0, missing = 0, updated = false
    return new Promise<{ frames: number; missing: number; updated: boolean }>(resolve => {
      const sample = () => {
        const panes = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
        const get = (name: string) => [...panes.values()].find(pane => pane.has(name))?.get(name)?.extendData
        const rows = (get('FOOTPRINT') as import('../src/chart/order-flow-indicators').FootprintDisplay)?.rows?.get(at)
        const delta = (get('VOLUME_DELTA') as import('../src/chart/order-flow-indicators').VolumeDeltaDisplay)?.values?.get(at)
        const cvd = (get('CVD') as import('../src/chart/order-flow-indicators').CvdDisplay)?.values?.get(at)
        if (rows?.reduce((sum, r) => sum + r.buy + r.sell, 0) !== buy + sell || delta !== buy - sell || cvd?.close !== cumulative) missing++
        frames++
        updated ||= last()?.timestamp !== before.timestamp || last()?.volume !== before.volume
        const elapsed = performance.now() - began
        if ((elapsed > 4000 && updated) || elapsed > 15000) resolve({ frames, missing, updated })
        else requestAnimationFrame(sample)
      }
      sample()
    })
  }, { at, buy, sell, cumulative })
  console.log('NQ live indicator frames', continuity)
  expect(continuity).toMatchObject({ updated: true, missing: 0 })
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 5m', exact: true }).click()
  // Wait for the asynchronous history page, not just the period selector.
  await expect.poll(async () => {
    const view = await chart()
    return view.period === '5m' && view.timestamps.filter(t => t < values[1]).length >= 6 &&
      view.timestamps.every(t => t % 300000 === 0)
  }).toBe(true)
  const button = page.getByRole('button', { name: '下载成交数据', exact: true })
  await button.click()
  const dialog = page.getByRole('dialog', { name: '下载成交数据' })
  const anchor = dialog.getByLabel('锚点日期')
  const previousDate = new Date(await anchor.inputValue())
  do { previousDate.setUTCDate(previousDate.getUTCDate() - 1) } while ([0, 6].includes(previousDate.getUTCDay()))
  await anchor.fill(previousDate.toISOString().slice(0, 10))
  expect(requests).toHaveLength(1)
  const manual = page.waitForResponse(r => r.url().startsWith(ticks))
  await dialog.getByRole('button', { name: '下载', exact: true }).click()
  expect((await manual).ok()).toBeTruthy()
  await expect(button).toHaveAttribute('title', /2 天 ·/)
  const previous = (await chart()).timestamps.filter(t => t < values[1]).at(-6)!
  await page.evaluate(t => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToTimestamp(t, 0)
  }, previous)
  await expect.poll(async () => (await inspect(previous)).buy).toBeGreaterThan(0)
  const older = await inspect(previous)
  expect(older.change).toBe(older.delta)
  expect(older.delta).toBe(older.buy! - older.sell!)
  console.log('NT8 NQ tick count', values[3], 'older 5m', older, 'initial 1m', { buy, sell, delta: buy - sell, cumulative })
  expect(requests).toHaveLength(2)
  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const display = await page.evaluate(t => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16), previous)
  await jump.getByLabel('图表跳转时间').fill(display)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await chart()).rightmost).toBe(previous)
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await expect(controls).toContainText('第 1 步')
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(previous)
  await expect.poll(() => inspect(previous)).toEqual(older)
  expect(requests).toHaveLength(2)
  expect(errors).toEqual([])
})

for (const [root, multiplier, range] of [['NQ', 20, 40], ['MNQ', 2, 80]] as const) {
test('NT8 ' + root + ' Range replays downloaded ticks, simulates orders, restores a session and returns to live', async ({ page }) => {
  test.skip(root === 'MNQ' && process.env.NT8_MNQ !== '1', 'Optional second contract')
  test.skip(process.env.NT8_LIVE !== '1', 'Needs real NQ history on the local NT8 gateway')
  test.setTimeout(110000)
  page.setDefaultTimeout(8000)
  await connectFixture(page)
  let posts = 0
  await page.route('http://127.0.0.1:18765/orders?*', route => { posts++; return route.abort() })
  const chart = await installViewportProbe(page)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  if (root === 'MNQ') {
    await page.getByTestId('chart-host').getByText(/^NQ \d\d-\d\d$/).first().click()
    const picker = page.getByTestId('symbol-picker')
    await picker.getByLabel('搜索交易对').fill(root)
    await picker.getByRole('button', { name: /^选择 MNQ \d\d-\d\d$/ }).first().click()
    await expect(page.getByTestId('nt8-strip')).toContainText('MNQ ')
  }
  const ready = page.getByTitle(/NT8 历史逐笔 · 1 天/)
  await expect(ready).toBeVisible({ timeout: 30000 })
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 ' + range + ' Range', exact: true }).click()
  await expect.poll(async () => (await chart()).period).toBe(range + 'r')
  await expect.poll(async () => (await chart()).last).toHaveProperty('range')
  await expect.poll(async () => (await chart()).timestamps.length).toBeGreaterThan(5)
  const live = await chart()
  expect(live.previous!.high - live.previous!.low).toBeLessThanOrEqual(range * 0.25)
  await expect.poll(async () => {
    const latest = (await chart()).last
    return latest && (latest.timestamp > live.last!.timestamp || latest.volume! > live.last!.volume!)
  }).toBeTruthy()
  expect(live.timestamps.every((time, i) => !i || time > live.timestamps[i - 1])).toBeTruthy()
  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const target = live.timestamps[Math.floor(live.timestamps.length / 2)]
  const date = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60000).toISOString().slice(0, 16), target)
  await jump.getByLabel('图表跳转时间').fill(date)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await chart()).rightmost).toBeLessThan(live.timestamps.at(-2)!)
  await controls.getByLabel('回放模式').selectOption('tick')
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '回放会话设置' })
  await expect(settings).toContainText('每张每点 ' + multiplier + ' USD')
  await settings.getByLabel('初始资金').fill('100000')
  await settings.getByRole('button', { name: '开始历史回放', exact: true }).click()
  await expect(controls).toContainText('第 1 步')
  await expect.poll(async () => (await chart()).last?.timestamp).toBeLessThan(live.timestamps.at(-2)!)
  await expect(page.getByTestId('nt8-strip')).toBeHidden()
  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  await expect(order.getByLabel('回放临时账户')).toContainText('100,000.00')
  await expect(page.getByLabel('NT8 交易账户')).toHaveCount(0)
  await order.getByRole('spinbutton', { name: '合约张数' }).fill('1')
  await order.getByRole('button', { name: '开多', exact: true }).click()
  await expect(page.getByTestId('position-long')).toBeVisible()
  expect(posts).toBe(0)
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await expect(controls).not.toContainText('第 1 步')
  await controls.getByRole('button', { name: '暂停', exact: true }).click()
  await controls.getByLabel('回放模式').selectOption('kline')
  await controls.getByLabel('步进周期').selectOption('15s')
  const step = async () => Number((await controls.innerText()).match(/第 (\d+) 步/)?.[1])
  const previous = await step()
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect.poll(step).toBe(previous + 1)
  await page.reload()
  await expect(ready).toBeVisible({ timeout: 30000 })
  await controls.getByRole('button', { name: '会话管理', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '会话管理' })
  await expect(manager).toContainText('已记录 1 个 NT8 交易日')
  await manager.getByRole('button', { name: '加载会话', exact: true }).click()
  await expect.poll(step).toBe(previous + 1)
  await expect(page.getByTestId('position-long')).toBeVisible()
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  await page.getByRole('button', { name: '结束会话', exact: true }).click()
  await expect(page.getByTestId('nt8-strip')).toContainText('上游已连接')
  console.log('NT8', root, range, 'Range bars', live.timestamps.length, 'replay start', date)
  expect(errors).toEqual([])
})
}

test('NT8 submits sim and live entries directly, confirms cancellation and clears disconnected accounts', async ({ page }) => {
  await connectFixture(page)
  const base = 'http://127.0.0.1:18765'
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const requests: Record<string, unknown>[] = []
  const orders: Record<string, unknown>[] = []
  let sequence = 0, online = true
  await page.route(base + '/symbols', route => route.fulfill({ headers, json: {
    v: 1, mode: 'nt8', trading: true, ticks: true, symbols: [{ symbol, tickSize: 0.25, kind: 'Future', description: 'NQ', currency: 'USD', cme: true }],
  } }))
  await page.route(base + '/ticks?*', route => route.fulfill({ headers, status: 503 }))
  await page.route(base + '/accounts?*', route => route.fulfill({ headers, json: { symbol, accounts: online ?
    ['sim', 'paper', 'live'].map((kind, i) => ({ kind, name: 'Test' + i, connection: 'Test', id: kind, ticket: String(++sequence),
      currency: 'UsDollar', balance: 10000 + i, equity: 10100 + i, openingEquity: i ? 10000 : 0, enabled: true,
      realized: -10, unrealized: 22, position: 0, orders: i ? [] : orders })) : [] } }))
  await page.route(base + '/orders?*', route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    if (body.live) return route.fulfill({ headers, json: { id: 'CCW-' + body.ticket } })
    const id = body.cancel ?? 'CCW-' + body.ticket
    if (body.cancel) orders.length = 0
    else orders.push({ ...body, id, filled: 0, state: 'Working', canCancel: true })
    return route.fulfill({ headers, json: { id } })
  })
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  const account = page.getByLabel('NT8 交易账户')
  await expect(account).toHaveValue('')
  await account.selectOption('sim')
  const panel = page.getByRole('complementary', { name: 'NT8 下单面板' })
  await expect(panel).toContainText('12.00')
  await expect(panel.getByText('模拟 · 市价买入')).toBeDisabled()
  await expect.poll(() => sockets.length).toBeGreaterThan(0)
  const now = Date.now() * 1000
  sockets.at(-1)!.send(JSON.stringify({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'one',
    subscribed: true, upstream: 'connected', gap: false, events: [{ type: 'quote', seq: 1, timeUs: now, capturedUs: now,
      bid: 100, ask: 101, bidSize: 2, askSize: 3 }] }))
  await panel.getByText('限价单', { exact: true }).click()
  await panel.getByLabel('限价', { exact: true }).fill('98.1')
  await expect(panel.getByText('模拟 · 限价买入')).toBeDisabled()
  await panel.getByLabel('限价', { exact: true }).fill('98.25')
  await panel.getByText('模拟 · 限价买入').dblclick()
  await expect(panel).toContainText('挂单中')
  await expect(page.getByRole('dialog', { name: '模拟交易确认' })).toHaveCount(0)
  expect(requests).toHaveLength(1)
  expect(requests[0]).toMatchObject({ account: 'sim', live: false, kind: 'limit', price: 98.25, quantity: 1, action: 'buy' })
  await panel.getByRole('button', { name: '撤单' }).click()
  await expect(page.getByText('确认撤单')).toBeVisible()
  expect(requests).toHaveLength(1)
  await page.getByText('确认撤单').click()
  await expect(panel.getByText('挂单中')).toHaveCount(0)
  expect(requests[1]).toMatchObject({ account: 'sim', action: 'cancel', cancel: 'CCW-' + requests[0].ticket })
  await account.selectOption('paper')
  await expect(panel).toContainText('10,001.00')
  await expect(panel).toContainText('101.00')
  await account.selectOption('live')
  await panel.getByRole('button', { name: '空', exact: true }).click()
  await panel.getByText('实盘 · 市价卖出').click()
  await expect(panel).toContainText('已发送到 NT8')
  await expect(page.getByRole('dialog', { name: '实盘交易确认' })).toHaveCount(0)
  expect(requests[2]).toMatchObject({ live: true, account: 'live', kind: 'market', action: 'sell', price: 0 })
  online = false
  await expect(account).toHaveValue('')
  await expect(panel.getByText('实盘 · 市价卖出')).toHaveCount(0)
  expect(requests).toHaveLength(3)
})

test('NT8 aligns every fill and ledger row with its headers on desktop and mobile', async ({ page }) => {
  await connectFixture(page)
  const base = 'http://127.0.0.1:18765'
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const now = Date.now()
  const executions = [28078, 28078, 28069, 28068.75].map((price, i) => ({
    price, time: now - (3 - i) * 1000, quantity: 1, commission: 0, fee: 0,
    action: i < 2 ? 'buy' : 'sell', role: i < 2 ? 'entry' : 'stop',
  }))
  await page.route(base + '/symbols', route => route.fulfill({ headers, json: {
    v: 1, mode: 'nt8', trading: true, ticks: true, symbols: [{ symbol, tickSize: 0.25, kind: 'Future', description: 'NQ', currency: 'USD', cme: true }],
  } }))
  await page.route(base + '/ticks?*', route => route.fulfill({ headers, status: 503 }))
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, () => {})
  await page.route(base + '/accounts?*', route => route.fulfill({ headers, json: { symbol, accounts: [{
    kind: 'sim', name: 'Sim101', connection: 'Test', id: 'sim', ticket: 'test', currency: 'UsDollar',
    balance: 9635, equity: 9635, openingEquity: 10000, enabled: true, realized: -365, unrealized: 0, position: 0,
    mark: 28069, average: 0, openedAt: 0, quoteCurrency: 'UsDollar', pointValue: 20, positionPnl: 0, warning: '',
    executions, orders: [],
  }] } }))
  await page.setViewportSize({ width: 2240, height: 980 })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await page.getByLabel('NT8 交易账户').selectOption('sim')
  const dock = page.getByLabel('NT8 持仓与交易面板')
  for (const mobile of [false, true]) {
    if (mobile) {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.getByRole('navigation', { name: '工作台快捷操作' }).getByRole('button', { name: /持仓/ }).click()
    }
    for (const name of ['成交记录', '账户流水']) {
      await dock.getByRole('tab', { name }).click()
      const rows = dock.getByRole('row')
      await expect(rows).toHaveCount(5)
      const [header, ...data] = await rows.evaluateAll(items => items.map(row =>
        Array.from(row.children, (cell, i) => {
          const range = document.createRange()
          range.selectNodeContents(cell)
          const rect = range.getBoundingClientRect()
          return i === 0 ? rect.left : rect.right
        })))
      for (const row of data) expect(row).toEqual(header)
    }
  }
})

test('NT8 manages positions, OCO exits, chart actions, fills and stale close requests', async ({ page }) => {
  await connectFixture(page)
  const base = 'http://127.0.0.1:18765'
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const now = Date.now()
  const requests: Record<string, unknown>[] = []
  let position = 2, sequence = 0
  let exits: { takeProfit: number; stopLoss: number } = { takeProfit: 0, stopLoss: 0 }
  await page.route(base + '/symbols', route => route.fulfill({ headers, json: {
    v: 1, mode: 'nt8', trading: true, history: true, ticks: true,
    symbols: [{ symbol, tickSize: 0.25, kind: 'Future', description: 'NQ', currency: 'USD', cme: true }],
  } }))
  await page.route(base + '/ticks?*', route => route.fulfill({ headers, status: 503 }))
  await page.route(base + '/history?*', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'one', resume: 0, through: 0, before: now,
      rows: Array.from({ length: 300 }, (_, i) => [Math.floor(now / 60000) * 60000 - (299 - i) * 60000, 99, 110, 91, 101, 12]) } }))
  await page.route(base + '/accounts?*', route => route.fulfill({ headers, json: { symbol, accounts: ['sim', 'paper'].map(kind => ({
    kind, name: kind === 'sim' ? 'Sim101' : 'Paper', connection: 'Test', id: kind, ticket: String(++sequence), currency: 'UsDollar',
    balance: 10000, equity: 10040, openingEquity: 10000, enabled: true, realized: 0, unrealized: 40, position,
    mark: 101, average: 100, openedAt: now - 60000, quoteCurrency: 'UsDollar', pointValue: 20, positionPnl: 40, warning: '',
    executions: [{ time: now - 60000, price: 100, quantity: 2, commission: 1, fee: 0, action: 'buy', role: 'entry' }],
    orders: Object.entries(exits).filter(([, value]) => value).map(([key, price]) => ({
      id: key, price, role: key === 'takeProfit' ? 'target' : 'stop', quantity: position, filled: 0, type: key === 'takeProfit' ? 'Limit' : 'StopMarket',
      time: now, action: 'sell', active: true, average: 0, stopLoss: 0, takeProfit: 0, state: 'Working', canCancel: false,
    })),
  })) } }))
  await page.route(base + '/orders?*', route => {
    const body = route.request().postDataJSON()
    requests.push(body)
    if (body.action === 'buy') position = body.quantity
    if (body.action === 'risk') exits = { takeProfit: body.takeProfit, stopLoss: body.stopLoss }
    if (body.action === 'reduce') position -= body.quantity
    return route.fulfill({ headers, json: { id: 'CCW-' + body.ticket } })
  })
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => {
    const frame = { v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'one', subscribed: true, upstream: 'connected', gap: false }
    socket.send(JSON.stringify({ ...frame, events: [{ type: 'quote', seq: 1, timeUs: now * 1000, capturedUs: now * 1000,
      bid: 101, ask: 101.25, bidSize: 2, askSize: 3 }] }))
    const timer = setInterval(() => socket.send(JSON.stringify({ ...frame, events: [] })), 1000)
    socket.onClose(() => clearInterval(timer))
  })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await page.getByLabel('NT8 交易账户').selectOption('sim')
  const dock = page.getByLabel('NT8 持仓与交易面板')
  await expect(dock).toContainText('多仓 · 2 张')
  await expect(page.locator('#simulation-long-entry')).toBeVisible()
  await dock.getByText('止盈止损', { exact: true }).click()
  await page.getByLabel('止盈价格').fill('105')
  await page.getByLabel('止损价格').fill('97')
  await page.getByText('同时设置止盈止损').click()
  await page.getByText('确认调整保护').click()
  await expect(dock).toContainText('105 / 97')
  expect(requests[0]).toMatchObject({ action: 'risk', position: 2, takeProfit: 105, stopLoss: 97 })
  await dock.getByRole('tab', { name: '挂单 (2)' }).click()
  await expect(dock).toContainText('止损市价卖出')
  await expect(dock).toContainText('限价卖出')
  const line = page.locator('#simulation-long-stop-loss')
  await line.click()
  const box = (await line.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 28, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByRole('dialog', { name: '模拟交易确认' })).toContainText('止盈 105')
  await page.getByRole('button', { name: '返回', exact: true }).click()
  expect(requests).toHaveLength(1)
  await line.click()
  await page.getByLabel('撤销多仓止损').click()
  await page.getByText('确认调整保护').click()
  await expect(dock).toContainText('挂单 (1)')
  expect(requests[1]).toMatchObject({ action: 'risk', takeProfit: 105, stopLoss: 0 })
  for (const label of ['成交记录', '复盘统计', '账户流水']) {
    await dock.getByRole('tab', { name: label }).click()
    await expect(dock).toContainText('最近 1 笔成交')
  }
  await dock.getByRole('tab', { name: '持仓 (1)' }).click()
  await dock.getByText('减仓 / 平仓').click()
  await page.getByText('减 50%').click()
  await page.getByText('确认减仓 / 平仓').click()
  await expect(dock).toContainText('多仓 · 1 张')
  expect(requests[2]).toMatchObject({ action: 'reduce', quantity: 1, position: 2 })
  await dock.getByText('减仓 / 平仓').click()
  await page.getByText('全部平仓').click()
  position = 0
  await expect(page.getByText('确认减仓 / 平仓')).toBeDisabled()
  expect(requests).toHaveLength(3)
  await page.getByRole('button', { name: '返回', exact: true }).click()
  exits = { takeProfit: 0, stopLoss: 0 }
  await expect(dock).toContainText('挂单 (0)')
  const panel = page.getByRole('complementary', { name: 'NT8 下单面板' })
  await panel.getByText('限价单', { exact: true }).click()
  await panel.getByText('图表选价').click()
  await page.getByTestId('limit-order-picker').click()
  await expect(panel.getByLabel('限价', { exact: true })).not.toHaveValue('')
  expect(requests).toHaveLength(3)
  await panel.getByText('市价单', { exact: true }).click()
  const maxLoss = panel.getByLabel('最大风险金额', { exact: true })
  await maxLoss.fill('1000')
  await page.getByRole('button', { name: '固定风险开仓', exact: true }).click()
  const surface = page.getByTestId('fixed-risk-order-picker')
  const bounds = (await surface.boundingBox())!
  await surface.click({ position: { x: bounds.width / 2, y: bounds.height * .7 } })
  await expect.poll(() => requests.length).toBe(4)
  await expect(page.getByRole('dialog', { name: '模拟交易确认' })).toHaveCount(0)
  expect(requests[3]).toMatchObject({ account: 'sim', action: 'buy', kind: 'market', position: 0 })
  expect(requests[3].stopLoss).toBeGreaterThan(0)
  expect(requests[3].quantity).toBeGreaterThan(0)
  await expect(dock).toContainText('多仓 · ' + requests[3].quantity + ' 张')
  await expect(maxLoss).toBeHidden()
  position = 0
  await expect(dock).toContainText('当前无持仓')
  await expect(maxLoss).toHaveValue('1000')
  await panel.getByText('限价单', { exact: true }).click()
  await expect(maxLoss).toHaveValue('1000')
  const account = panel.getByLabel('NT8 交易账户')
  await account.selectOption('paper')
  await expect(maxLoss).toHaveValue('')
  await maxLoss.fill('75.5')
  await account.selectOption('sim')
  await expect(maxLoss).toHaveValue('')
  expect(requests).toHaveLength(4)
})

for (const history of [true, false]) {
test(`NT8 IVB follows MNQ across both Range charts with ${history ? 'minute history' : 'ticks only'}`, async ({ page }) => {
  await connectFixture(page)
  await installViewportProbe(page)
  const symbol = 'MNQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const host = 'http://127.0.0.1:18765'
  const open = Date.parse('2026-12-18T14:30:00Z')
  const minute = 60000
  await page.clock.setFixedTime(open + 25.5 * minute)
  const rows = Array.from({ length: 300 }, (_, i) =>
    [open + (i - 274) * minute, 26010, i >= 293 ? 26035 : 26030, 26000, i >= 293 ? 26031 : 26010, 4])
  await page.route(host + '/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', history, ticks: true,
      symbols: [{ symbol, tickSize: 0.25, description: 'MNQ', currency: 'USD', kind: 'Future', cme: true }] } }))
  await page.route(host + '/history?*', route => {
    const query = new URL(route.request().url()).searchParams
    return route.fulfill({ headers, json: { v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'a', through: 0,
      rows: rows.filter(([t]) => t >= Number(query.get('from')) && t <= Number(query.get('to'))) } })
  })
  await page.route(host + '/ticks?*', route => {
    const query = new URL(route.request().url()).searchParams
    const from = Number(query.get('from')), until = Number(query.get('until'))
    const ticks = rows.flatMap(([t, o, h, l, c]) => [o, h, l, c].map((p, i) =>
      [(t + i * 15000) * 1000, p, 1, p - 0.25, p])).filter(([t]) => t >= from * 1000 && t < until * 1000)
    const packet = new Float64Array([81001, from, until, ticks.length, ...ticks.flat()])
    return route.fulfill({ headers: { ...headers, 'Access-Control-Expose-Headers': 'X-NT8-Symbol', 'X-NT8-Symbol': encodeURIComponent(symbol) },
      body: Buffer.from(packet.buffer) })
  })
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, () => {})
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect(page.getByTitle(/NT8 历史逐笔 · 1 天/)).toBeVisible()
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: 'NQ / MNQ 开盘突破（IVB）', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  for (const period of history ? ['40 Range', '80 Range', '15m'] : ['40 Range', '80 Range']) {
    await page.getByRole('button', { name: '图表周期', exact: true }).click()
    await page.getByRole('button', { name: '选择周期 ' + period, exact: true }).click()
    await expect.poll(() => page.evaluate(() => {
      const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      const ivb = coreChart.getIndicatorByPaneId('candle_pane', 'IVB') as import('klinecharts').Indicator
      const data = coreChart.getDataList()
      return { period: data.at(-1)?.nqTimeframe, point: ivb?.result[data.length - 1] }
    })).toMatchObject({ period: period.replace(' Range', 'r'), point: { high: 26030, low: 26000, mid: 26015,
      breakout: { price: 26031, time: open + 20 * minute } } })
  }
})
}

for (const root of ['NQ', 'MNQ']) {
test(`NT8 ${root} IVB draws from minute history and confirms the live breakout only on rollover`, async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = root + ' 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const open = Date.parse('2026-12-18T14:30:00Z')
  const minute = 60000
  await page.clock.setFixedTime(open + 18.5 * minute)
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', history: true, symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future' }] } }))
  await page.route('http://127.0.0.1:18765/history?*', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'a', through: 0,
      rows: Array.from({ length: 300 }, (_, i) => [open + (i - 281) * minute, 105, 110, 100, 105, 12]) } }))
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(open + 18 * minute)
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: 'NQ / MNQ 开盘突破（IVB）', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const latest = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'IVB') as import('klinecharts').Indicator
    return indicator?.result[coreChart.getDataList().length - 1]
  })
  await expect.poll(latest).toMatchObject({ high: 110, low: 100, mid: 105 })
  const trade = (seq: number) => {
    const timeUs = (open + (18 + seq) * minute) * 1000
    sockets[0].send(JSON.stringify({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'a', subscribed: true,
      upstream: 'connected', gap: false, events: [{ type: 'trade', seq, price: 111, size: 1, timeUs,
        capturedUs: timeUs, bid: 110, ask: 111, side: 'buy', sideSource: 'quote' }] }))
  }
  trade(1)
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(open + 19 * minute)
  await expect.poll(latest).toMatchObject({ high: 110, low: 100 })
  expect((await latest()).breakout).toBeUndefined()
  trade(2)
  await expect.poll(latest).toMatchObject({ breakout: { direction: 1, price: 111, time: open + 20 * minute } })
})

test(`NT8 ${root} time effort alone uses tick history and waits for the next closed minute`, async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = root + ' 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const start = Date.parse('2026-12-18T10:00:00Z')
  const minute = 60000
  await page.clock.setFixedTime(start + 299.5 * minute)
  const host = 'http://127.0.0.1:18765'
  const rows = Array.from({ length: 300 }, (_, i) => {
    const low = 26000 + i
    const volume = i === 260 || i === 298 ? 205 : 10
    return [start + i * minute, low, low + 1, low, low + 1, volume]
  })
  await page.route(host + '/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', history: true, ticks: true,
      symbols: (root === 'NQ' ? [symbol, 'MNQ 03-27'] : [symbol]).map(name =>
        ({ symbol: name, tickSize: 0.25, description: name, currency: 'USD', kind: 'Future', cme: true })) } }))
  await page.route(host + '/history?*', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', symbol: new URL(route.request().url()).searchParams.get('symbol'), seconds: 60, streamId: 'a', through: 0, rows } }))
  await page.route(host + '/ticks?*', route => {
    const query = new URL(route.request().url()).searchParams
    const contract = query.get('symbol')!
    const ticks = rows.flatMap(([time, low, high, , , volume]) => {
      const sell = contract.startsWith('MNQ') && volume > 10 ? 10 : 5
      return [time * 1000, low, volume - sell, low - 0.25, low,
        (time + 1000) * 1000, high, sell, high, high + 0.25]
    })
    const packet = new Float64Array([81001, Number(query.get('from')), Number(query.get('until')), ticks.length / 5, ...ticks])
    return route.fulfill({ headers: { ...headers, 'Access-Control-Expose-Headers': 'X-NT8-Symbol', 'X-NT8-Symbol': encodeURIComponent(contract) },
      body: Buffer.from(packet.buffer) })
  })
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(start + 299 * minute)
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: 'NQ / MNQ 成交力度区', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const zones = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'RANGE_EFFORT') as import('klinecharts').Indicator
    return indicator?.result.flatMap((row, i) => row.zone ? [[i, row.zone.direction, row.zone.delta]] : [])
  })
  const delta = root === 'NQ' ? 195 : 185
  await expect.poll(zones).toEqual([[260, 'up', delta]])
  const timeUs = (start + 300 * minute) * 1000
  sockets[0].send(JSON.stringify({ v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'a', subscribed: true,
    upstream: 'connected', gap: false, events: [{ type: 'trade', seq: 1, price: 26300, size: 1, timeUs,
      capturedUs: timeUs, bid: 26299.75, ask: 26300, side: 'buy', sideSource: 'quote' }] }))
  await expect.poll(zones).toEqual([[260, 'up', delta], [298, 'up', delta]])
  if (root === 'NQ') {
    await page.getByTestId('chart-host').getByText(symbol, { exact: true }).first().click()
    await page.getByTestId('symbol-picker').getByRole('button', { name: '选择 MNQ 03-27' }).click()
    await expect.poll(zones).toEqual([[260, 'up', 185]])
  }
})
}

test('NT8 marks delayed recovery, excludes the covered tail and keeps equal fills at the cutoff', async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const before = Date.now() - 2000
  const at = Math.floor(before / 60000) * 60000
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', history: true, symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future' }] } }))
  await page.route('http://127.0.0.1:18765/history?*', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'a', resume: 0, through: 2, before,
      rows: Array.from({ length: 300 }, (_, i) => [at - (299 - i) * 60000, 99, 103, 98, 101, 12]) } }))
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(() => sockets.length).toBe(1)
  const frame = { v: 1, type: 'status', mode: 'nt8', symbol, streamId: 'a', subscribed: true, upstream: 'connected',
    gap: false, recovery: 'duplicate', rawLagMs: 79087,
    events: [before - 1, before, before].map((time, i) => ({ type: 'trade', seq: i + 1, price: 102, size: 3,
      timeUs: time * 1000, capturedUs: Date.now() * 1000, bid: 101, ask: 102, side: 'buy', sideSource: 'quote' })) }
  sockets[0].send(JSON.stringify(frame))
  sockets[0].send(JSON.stringify(frame))
  await expect.poll(async () => (await chart()).last).toMatchObject({ volume: 18, close: 102 })
  const strip = page.getByTestId('nt8-strip')
  await expect(strip).toContainText('历史逐笔补数')
  await expect(strip).toContainText('原始延迟 79087 ms')
  await expect(strip).not.toContainText('买一')
  sockets[0].send(JSON.stringify({ ...frame, failed: true, events: [] }))
  await expect(strip).toContainText('补数重试中')
})

test('NT8 keeps live trades on a history error and retries the snapshot without double counting', async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const at = Math.floor(Date.now() / 60000) * 60000
  let attempts = 0
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', history: true, symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future' }] } }))
  await page.route('http://127.0.0.1:18765/history?*', route => {
    if (++attempts === 1) return route.fulfill({ headers, status: 504 })
    return route.fulfill({ headers, json: { v: 1, mode: 'nt8', symbol, seconds: 60, streamId: 'a', resume: 0, through: 1,
      rows: Array.from({ length: 300 }, (_, i) => [at - (299 - i) * 60000, 99, 103, 98, 101, 12]) } })
  })
  const sockets: WebSocketRoute[] = []
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(() => sockets.length).toBe(1)
  const send = (seq: number, time = at) => sockets[0].send(JSON.stringify({ v: 1, type: 'status', mode: 'nt8', symbol,
    streamId: 'a', subscribed: true, upstream: 'connected', gap: false,
    events: [{ type: 'trade', seq, price: 101, size: 3, timeUs: time * 1000, capturedUs: at * 1000,
      bid: 100, ask: 101, side: 'buy', sideSource: 'quote' }] }))
  send(1)
  await expect.poll(async () => (await chart()).last?.volume).toBe(3)
  await page.getByRole('button', { name: '重试历史' }).click()
  await expect.poll(async () => (await chart()).timestamps.length).toBe(300)
  expect((await chart()).last).toMatchObject({ open: 99, volume: 12 })
  send(2)
  await expect.poll(async () => (await chart()).last?.volume).toBe(15)
  // A delayed feed can lag behind the history snapshot by more than a minute.
  send(3, at - 70000)
  send(4, at - 70100)
  send(5)
  await expect.poll(async () => (await chart()).last?.volume).toBe(18)
  await expect(page.getByTestId('nt8-strip')).toContainText('实时成交 5 笔')
  expect(attempts).toBe(2)
  expect(sockets).toHaveLength(1)
})

for (const range of [40, 80]) {
test(`NT8 ${range} Range keeps the dragged chart in place across delayed and reordered trades`, async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = 'NQ 03-27'
  const headers = { 'Access-Control-Allow-Origin': '*' }
  const sockets: WebSocketRoute[] = []
  let boundary = 0
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers,
    json: { v: 1, mode: 'nt8', ticks: true, symbols: [{ symbol, tickSize: 0.25, description: 'NQ', kind: 'Future', currency: 'USD', cme: true }] } }))
  await page.route('http://127.0.0.1:18765/ticks?*', route => {
    const query = new URL(route.request().url()).searchParams
    const from = Number(query.get('from')), until = Number(query.get('until'))
    boundary = until * 1000
    const rows = Array.from({ length: 600 }, (_, i) => [boundary - (600 - i) * 1000, i % 2 ? 100 : 125, 1, 99, 100])
    const packet = new Float64Array([81001, from, until, rows.length, ...rows.flat()])
    return route.fulfill({ headers: { ...headers, 'Access-Control-Expose-Headers': 'X-NT8-Symbol', 'X-NT8-Symbol': encodeURIComponent(symbol) },
      body: Buffer.from(packet.buffer) })
  })
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect(page.getByTitle(/NT8 历史逐笔 · 1 天/)).toBeVisible()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 ' + range + ' Range', exact: true }).click()
  await expect.poll(async () => (await chart()).timestamps.length).toBeGreaterThan(400)
  const mode = page.getByRole('button', { name: '自动价格范围', exact: true })
  await mode.click()
  const initial = await chart()
  const anchor = initial.timestamps.at(-50)!
  const position = () => page.evaluate(timestamp => {
    const core = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter.coreChart
    return core.convertToPixel({ timestamp, value: 100 }, { paneId: 'candle_pane' }) as { x: number; y: number }
  }, anchor)
  const before = await position()
  const box = (await page.locator('[k-line-chart-id] > div > div:first-child > div:first-child').boundingBox())!
  const x = box.x + box.width / 3, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 220, y + 40, { steps: 8 })
  await page.mouse.up()
  const dragged = await position()
  expect(dragged.x - before.x).toBeCloseTo(220, 0)
  expect(dragged.y - before.y).toBeCloseTo(40, 0)
  let seq = 0
  const send = (offset: number, price = 101) => sockets.at(-1)!.send(JSON.stringify({ v: 1, type: 'status', mode: 'nt8',
    symbol, streamId: 'one', subscribed: true, upstream: 'connected', gap: false, events: [{
      type: 'trade', seq: ++seq, timeUs: boundary + offset, capturedUs: Date.now() * 1000, bid: 99, ask: 100,
      price, size: 1, side: 'buy', sideSource: 'quote' }] }))
  send(-1000)
  send(-2000)
  send(100)
  send(50, 102)
  await expect.poll(async () => (await chart()).last?.volume).toBe(3)
  expect(await position()).toEqual(dragged)
  await expect(mode).toHaveAttribute('aria-pressed', 'false')
  expect((await chart()).debug.sequence).toBe(initial.debug.sequence)
  send(200, 125)
  await expect.poll(async () => (await chart()).last?.close).toBe(125)
  expect(await position()).toEqual(dragged)
  // Correct a closed bar and force a full reconstruction.
  send(150, 103)
  await expect.poll(async () => (await chart()).previous?.volume).toBe(4)
  expect(await position()).toEqual(dragged)
  await expect(mode).toHaveAttribute('aria-pressed', 'false')
  await page.getByRole('button', { name: '定位最新', exact: true }).click()
  await expect.poll(async () => (await chart()).rightmost).toBe(boundary / 1000 + 0.2)
})
}

test('NT8 discovers instruments, feeds candles and order flow, switches, and restores the selected contract', async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  const synthetic = process.env.NT8_SYNTHETIC === '1'
  if (!synthetic) {
    await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
      json: { v: 1, mode: 'synthetic', symbols: ['ES 03-27', 'NQ 03-27', 'GC 02-27'].map(symbol => ({
        symbol, tickSize: symbol.startsWith('GC') ? 0.1 : 0.25, kind: 'Future', currency: 'USD', description: 'Test',
      })) } }))
    await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => {
      const symbol = new URL(socket.url()).searchParams.get('symbol')!
      const price = symbol.startsWith('GC') ? 3500 : 22000
      const timeUs = (Date.now() - 1000) * 1000
      const trade = { type: 'trade', timeUs, capturedUs: timeUs, bid: price - 1, ask: price, price, size: 2, side: 'buy', sideSource: 'quote' }
      socket.send(JSON.stringify({ v: 1, type: 'status', mode: 'synthetic', symbol, streamId: 'sample', gap: false,
        subscribed: true, upstream: 'connected', events: [
          { ...trade, seq: 1 }, { ...trade, seq: 2 }, { ...trade, seq: 2 },
          { ...trade, seq: 3, price: price - 0.5, side: null, sideSource: 'unknown' },
        ] }))
    })
  }
  await page.goto('/')
  const source = page.getByLabel('行情来源')
  await source.selectOption('nt8')
  const strip = page.getByTestId('nt8-strip')
  await expect(strip).toContainText('NQ 03-27')
  await expect(strip).toContainText('合成行情')
  await expect.poll(async () => (await chart()).last?.close).toBeGreaterThan(21000)
  expect((await chart()).period).toBe('1m')
  if (!synthetic) expect((await chart()).last).toMatchObject({ volume: 6, open: 22000, close: 21999.5 })
  const host = page.getByTestId('chart-host')
  await host.getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  for (const name of ['足迹图（Footprint）', '成交量 Delta', '累计成交量差（CVD）']) {
    await indicators.getByRole('button', { name, exact: true }).click()
  }
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const flows = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const panes = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
    const get = (name: string) => [...panes.values()].find(pane => pane.has(name))?.get(name)
    const foot = get('FOOTPRINT')?.extendData as { rows?: Map<number, unknown[]> }
    return { delta: get('VOLUME_DELTA')?.result.at(-1)?.delta, cvd: get('CVD')?.result.at(-1)?.close,
      footprint: (foot?.rows?.size ?? 0) > 0 }
  })
  await expect.poll(flows).toMatchObject({ delta: synthetic ? expect.any(Number) : 4, cvd: synthetic ? expect.any(Number) : 4, footprint: true })
  await host.getByText('NQ 03-27', { exact: true }).first().click()
  const picker = page.getByTestId('symbol-picker')
  await picker.getByLabel('搜索交易对').fill('gc')
  await picker.getByRole('button', { name: '选择 GC 02-27' }).click()
  await expect(strip).toContainText('GC 02-27')
  await expect.poll(async () => (await chart()).last?.close).toBeLessThan(3600)
  await page.reload()
  await expect(source).toHaveValue('nt8')
  await expect(strip).toContainText('GC 02-27')
  await expect.poll(async () => (await chart()).last?.close).toBeLessThan(3600)
  await source.selectOption('databento-cme')
  await expect(strip).toHaveCount(0)
  expect(errors).toEqual([])
})

test('NT8 keeps indicators painted through delayed, tied and out-of-order live prints', async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = 'NQ 03-27'
  const sockets: WebSocketRoute[] = []
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
    json: { v: 1, mode: 'synthetic', symbols: [{ symbol, tickSize: 0.25, description: 'NQ', currency: 'USD', kind: 'Future', cme: true }] } }))
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(() => sockets.length).toBe(1)
  const start = Math.floor(Date.now() / 3600000) * 3600000 - 180000
  let seq = 0
  const send = (offsets: number[], price = 101) => sockets[0].send(JSON.stringify({ v: 1, type: 'status', mode: 'synthetic',
    symbol, streamId: 'one', subscribed: true, upstream: 'connected', gap: false, events: offsets.map(offset => ({
      type: 'trade', seq: ++seq, timeUs: (start + offset) * 1000, capturedUs: Date.now() * 1000, bid: 100, ask: 101,
      price, size: 1, side: 'buy', sideSource: 'quote' })) }))
  send([0, 60000])
  await expect.poll(async () => (await chart()).timestamps).toEqual([start, start + 60000])
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  for (const name of ['足迹图（Footprint）', '成交量 Delta', '累计成交量差（CVD）']) {
    await indicators.getByRole('button', { name, exact: true }).click()
  }
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const observe = (begin = false) => page.evaluate(({ start, begin }) => {
    const w = window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart }
      flowWatch: { frames: number; missing: string[] } }
    const read = () => {
      const panes = w.__viewportTestAdapter.coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
      const get = (name: string) => [...panes.values()].find(pane => pane.has(name))?.get(name)?.extendData
      const footprint = get('FOOTPRINT') as import('../src/chart/order-flow-indicators').FootprintDisplay
      const delta = get('VOLUME_DELTA') as import('../src/chart/order-flow-indicators').VolumeDeltaDisplay
      const cvd = get('CVD') as import('../src/chart/order-flow-indicators').CvdDisplay
      return [start, start + 60000].map(t => [footprint?.rows?.get(t)?.reduce((sum, r) => sum + r.buy, 0), delta?.values?.get(t), cvd?.values?.get(t)?.close])
    }
    if (begin) {
      w.flowWatch = { frames: 0, missing: [] }
      const frame = () => {
        const values = read()
        w.flowWatch.frames++
        if (values.flat().some(x => !x) && w.flowWatch.missing.length < 5) w.flowWatch.missing.push(JSON.stringify(values))
        requestAnimationFrame(frame)
      }
      frame()
    }
    return { values: read(), ...w.flowWatch }
  }, { start, begin })
  await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [1, 1, 2]])
  await observe(true)
  for (const offset of [60100, 60100, 60050]) {
    send([offset])
    await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [seq - 1, seq - 1, seq]])
  }
  // Pass the worker threshold on the open candle, then grow it again.
  for (let i = 0; i < 4; i++) send(Array.from({ length: 512 }, (_, j) => 61000 + i * 512 + j))
  await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [seq - 1, seq - 1, seq]])
  send([65000])
  await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [seq - 1, seq - 1, seq]])
  send([64000])
  await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [seq - 1, seq - 1, seq]])
  send([66000], 110)
  await expect.poll(async () => (await observe()).values).toEqual([[1, 1, 1], [seq - 1, seq - 1, seq]])
  const report = await observe()
  expect(report.frames).toBeGreaterThan(2)
  expect(report.missing).toEqual([])
})

test('NT8 requests a contiguous replay and clears stale candles on upstream reset', async ({ page }) => {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  const symbol = 'ES 06-27'
  const sockets: WebSocketRoute[] = []
  await page.route('http://127.0.0.1:18765/symbols', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' },
    json: { v: 1, mode: 'synthetic', symbols: [{ symbol, tickSize: 0.25, description: 'S&P', currency: 'USD', kind: 'Future' }] } }))
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:18765\/live/, socket => { sockets.push(socket) })
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('nt8')
  await expect.poll(() => sockets.length).toBe(1)
  const timeUs = Date.now() * 1000
  const trade = { type: 'trade', seq: 1, timeUs, capturedUs: timeUs, bid: 100, ask: 101,
    price: 101, size: 3, side: 'buy', sideSource: 'quote' }
  const batch = { v: 1, type: 'status', mode: 'synthetic', symbol, streamId: 'one', gap: false,
    subscribed: true, upstream: 'connected', events: [trade] }
  sockets[0].send(JSON.stringify(batch))
  await expect.poll(async () => (await chart()).last?.volume).toBe(3)
  await sockets[0].close()
  await expect.poll(() => sockets.length).toBe(2)
  const resume = new URL(sockets[1].url()).searchParams
  expect(resume.get('streamId')).toBe('one')
  expect(resume.get('after')).toBe('1')
  sockets[1].send(JSON.stringify({ ...batch, events: [trade, { ...trade, seq: 2 }] }))
  await expect.poll(async () => (await chart()).last?.volume).toBe(6)
  sockets[1].send(JSON.stringify({ ...batch, streamId: 'two', gap: true, upstream: 'disconnected', events: [] }))
  await expect(page.getByRole('contentinfo')).toContainText('上游已断开')
  await expect.poll(async () => (await chart()).timestamps).toEqual([])
  sockets[1].send(JSON.stringify({ ...batch, streamId: 'three', gap: true, events: [{ ...trade, seq: 88, size: 7 }] }))
  await expect.poll(async () => (await chart()).last?.volume).toBe(7)
  await expect(page.getByRole('contentinfo')).toContainText('存在缺口')
})
