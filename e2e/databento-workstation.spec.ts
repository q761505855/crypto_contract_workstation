import { expect, test, type Locator, type Page } from '@playwright/test'
import { zstdCompressSync } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connectFixture } from './ctrader-fixture'
import { installViewportProbe } from './viewport-probe'
import { tradeDbn } from '../src/market-data/databento/dbn-test-fixture'

const filename = (day: string) => `glbx-mdp3-${day.replaceAll('-', '')}.trades.dbn.zst`

async function connectDirectory(page: Page, files: Record<string, Buffer>) {
  await connectFixture(page)
  const chart = await installViewportProbe(page)
  await page.clock.setFixedTime(new Date('2026-11-25T16:00:00Z'))
  await page.route('**/fixture/archives/*', route => route.fulfill({
    contentType: 'application/octet-stream',
    body: files[new URL(route.request().url()).pathname.split('/').at(-1)!],
  }))
  await page.addInitScript(names => {
    Object.defineProperty(window, 'showDirectoryPicker', { configurable: true, value: async (options: { mode: string }) => {
      if (options.mode !== 'read') throw new Error('Expected read-only access')
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('databento', { create: true })
      const product = await root.getDirectoryHandle('NQ.FUT', { create: true })
      await root.getDirectoryHandle('ES.FUT', { create: true })
      for (const name of names) {
        const handle = await product.getFileHandle(name, { create: true })
        const file = await handle.getFile()
        if (file.size) continue
        const writer = await handle.createWritable()
        await (await fetch(`/fixture/archives/${name}`)).body!.pipeTo(writer)
      }
      return root
    } })
  }, Object.keys(files))
  await page.goto('/')
  await page.getByLabel('行情来源').selectOption('databento-cme')
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Databento-CME 本地数据' })
  await dialog.getByRole('button', { name: '选择文件夹' }).click()
  return { chart, dialog }
}

async function selectCandleType(page: Page, host: Locator, label: string) {
  await host.getByText('设置', { exact: true }).locator('..').click()
  const settings = page.locator('.klinecharts-pro-setting-modal-content')
  await settings.locator('.klinecharts-pro-select').first().click()
  await settings.getByText(label, { exact: true }).last().click()
  await page.locator('.klinecharts-pro-modal .close-icon').click()
}

test('Databento builds and pins 40 and 80 Range from individual trades', async ({ page }) => {
  const day = '2026-11-24'
  const open = Date.parse(`${day}T15:00:00Z`)
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', open, 26000, 2, 'B'],
      ['NQZ6', open + 1_000, 26010, 3, 'A'],
      ['NQZ6', open + 16_000, 26010.25, 5, 'B'],
      ['NQZ6', open + 16_000, 26020.25, 7, 'A'],
      ['NQZ6', open + 16_000, 26020.5, 11, 'B'],
      ['NQZ6', open + 61_000, 26030.5, 13, 'A'],
      ['NQZ6', open + 121_000, 26030.75, 17, 'B'],
    ])),
  })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect.poll(async () => (await chart()).last?.close).toBe(26030.75)

  const period = page.getByRole('button', { name: '图表周期', exact: true })
  await period.click()
  await page.getByRole('button', { name: '固定周期 40 Range', exact: true }).click()
  await page.getByRole('button', { name: '固定周期 80 Range', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 40 Range', exact: true }).click()
  await expect.poll(async () => (await chart()).timestamps.length).toBe(4)
  const forty = await chart()
  expect(forty.first).toMatchObject({ open: 26000, high: 26010, low: 26000, close: 26010, volume: 5 })
  expect(forty.previous).toMatchObject({ open: 26020.5, close: 26030.5, volume: 24 })
  expect(forty.timestamps[2]).toBeGreaterThan(forty.timestamps[1])
  expect(Math.floor(forty.timestamps[2])).toBe(Math.floor(forty.timestamps[1]))

  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '定位最新', exact: true }).click()
  await expect.poll(async () => (await chart()).rightmost).toBe(open + 121_000)
  await host.getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: 'K线成交量分布图', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(() => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'CANDLE_VOLUME_PROFILE') as import('klinecharts').Indicator | null
    const profiles = (indicator?.extendData as import('../src/chart/order-flow-indicators').CandleProfileDisplay | undefined)?.profiles
    return coreChart.getDataList().map(row => profiles?.get(row.timestamp)?.rows.reduce((sum, level) => sum + level.buy + level.sell, 0) ?? null)
  })).toEqual([5, 12, 24, 17])
  const spaceAboveHigh = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return (coreChart.convertToPixel({ value: 26030.75 }, { paneId: 'candle_pane' }) as { y: number }).y
  })
  await expect.poll(spaceAboveHigh).toBeGreaterThanOrEqual(57)
  await host.getByText('指标', { exact: true }).click()
  await page.getByRole('button', { name: 'K线成交量分布图设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'K线成交量分布图设置' })
  for (const label of ['显示 Delta 百分比', '显示 Delta 数量', '显示总成交量']) {
    await settings.getByLabel(label, { exact: true }).uncheck()
  }
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(spaceAboveHigh).toBeLessThan(30)

  const eighty = page.getByRole('button', { name: '快捷周期 80 Range', exact: true })
  await eighty.click()
  await expect.poll(async () => (await chart()).last?.volume).toBe(48)
  expect((await chart()).timestamps).toHaveLength(2)

  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const displayTime = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), open)
  await jump.getByLabel('图表跳转时间').fill(displayTime)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await chart()).rightmost).toBe(open)
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await expect(controls).toContainText('第 1 步')
  await expect.poll(async () => (await chart()).last).toMatchObject({ close: 26010, volume: 5 })
  await expect(period).toContainText('80 Range')
  await controls.getByLabel('步进周期').selectOption('15s')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect.poll(async () => (await chart()).last).toMatchObject({ close: 26020.5, volume: 18 })
  await page.reload()
  await expect(page.getByRole('button', { name: '快捷周期 40 Range', exact: true })).toBeVisible()
  await expect(eighty).toBeVisible()
})

test('NQ 40 Range shows isolated single-price fills as dots at the traded price', async ({ page }) => {
  await page.addInitScript(() => {
    const points: number[][] = []
    Object.assign(window, { rangeTestPoints: points })
    const arc = CanvasRenderingContext2D.prototype.arc
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      points.push(args.slice(0, 3))
      arc.apply(this, args)
    }
  })
  const day = '2026-11-24'
  const open = Date.parse(`${day}T15:48:35Z`)
  const { dialog } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', open, 25700.25, 1, 'A'],
      ['NQZ6', open + 1, 25690.25, 1, 'A'],
      ['NQZ6', open + 1, 25690, 2, 'A'],
      ['NQZ6', open + 3, 25703, 1, 'B'],
      ['NQZ6', open + 26, 25690, 4, 'A'],
      ['NQZ6', open + 27, 25689.75, 2, 'A'],
    ])),
  })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 40 Range', exact: true }).click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()

  await expect.poll(() => page.evaluate(() => {
    const { __viewportTestAdapter, rangeTestPoints } = window as unknown as {
      __viewportTestAdapter: { coreChart: import('klinecharts').Chart }
      rangeTestPoints: number[][]
    }
    const { coreChart } = __viewportTestAdapter
    return coreChart.getDataList().map((bar, dataIndex) => {
      const { x, y } = coreChart.convertToPixel({ dataIndex, value: bar.close }, { paneId: 'candle_pane' }) as { x: number; y: number }
      return [bar.high - bar.low, bar.close, bar.volume,
        rangeTestPoints.some(([cx, cy, radius]) => cx === x && cy === y && radius >= 1.5)]
    })
  })).toEqual([[10, 25690.25, 2, false], [0, 25690, 2, true], [0, 25703, 1, true], [0.25, 25689.75, 6, false]])
})

test('NQ Range effort draws premarket green and red zones even with cash candles and restores its settings', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const fill = CanvasRenderingContext2D.prototype.fillRect
    const strokeText = CanvasRenderingContext2D.prototype.strokeText
    CanvasRenderingContext2D.prototype.strokeText = function (value, x, y, maxWidth) {
      if (/^\d{1,3}$/.test(value)) document.documentElement.dataset.nqStrength = value
      if (maxWidth === undefined) strokeText.call(this, value, x, y)
      else strokeText.call(this, value, x, y, maxWidth)
    }
    CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
      const color = String(this.fillStyle)
      const marker = color.startsWith('rgba(227, 74, 92,') ? 'nqRedZone' : color.startsWith('rgba(33, 175, 119,') ? 'nqGreenZone' : undefined
      if (marker && y >= 0 && y + height <= this.canvas.height) {
        const adapter = (window as unknown as { __viewportTestAdapter?: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
        document.documentElement.dataset[marker] = adapter?.coreChart.getStyles().candle.type
      }
      fill.call(this, x, y, width, height)
    }
  })
  const day = '2026-11-24'
  const start = Date.parse(`${day}T14:20:00Z`)
  const orders: Parameters<typeof tradeDbn>[0] = []
  const baselineBars = 58
  for (let index = 0; index < baselineBars; index++) {
    const price = 26000 + index * 10.25
    const time = start + index * 3_000
    orders.push(['NQZ6', time, price, 5, 'B'], ['NQZ6', time + 1_000, price + 10, 5, 'A'])
  }
  const price = 26000 + baselineBars * 10.25
  const time = start + baselineBars * 3_000
  orders.push(
    ['NQZ6', time, price, 200, 'B'], ['NQZ6', time + 1_000, price + 10, 5, 'B'],
    ['NQZ6', time + 3_000, price + 10.25, 5, 'B'], ['NQZ6', time + 4_000, price + 20.25, 5, 'A'],
    ['NQZ6', time + 6_000, price + 20.5, 220, 'B'], ['NQZ6', time + 7_000, price + 10.5, 10, 'A'],
    ['NQZ6', time + 9_000, price + 10.25, 5, 'B'], ['NQZ6', time + 10_000, price + 0.25, 5, 'A'],
    ['NQZ6', time + 12_000, price, 300, 'A'], ['NQZ6', time + 13_000, price - 10, 30, 'A'],
  )
  const { dialog, chart } = await connectDirectory(page, { [filename(day)]: zstdCompressSync(tradeDbn(orders)) })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  const period = page.getByRole('button', { name: '图表周期', exact: true })
  await period.click()
  await page.getByRole('button', { name: '选择周期 40 Range', exact: true }).click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect.poll(async () => (await chart()).timestamps.length).toBe(baselineBars + 5)

  const menu = page.locator('.klinecharts-pro-indicator-modal-list')
  const toggle = menu.getByRole('button', { name: 'NQ / MNQ 成交力度区', exact: true })
  const gear = menu.getByRole('button', { name: 'NQ / MNQ 成交力度区设置', exact: true })
  const settings = page.getByRole('dialog', { name: 'NQ / MNQ 成交力度区设置' })
  await host.getByText('指标', { exact: true }).click()
  await expect(menu.getByText('多级别行情背景', { exact: true })).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  const zones = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'RANGE_EFFORT') as import('klinecharts').Indicator
    return indicator?.result.slice(-5).map(row => row?.zone ? [row.zone.direction, row.zone.kind] : null)
  })
  // The last open Range candle trades below the green zone. The zone stays until a later bar closes through it.
  await expect.poll(zones).toEqual([['up', 'continuation'], null, ['down', 'absorption'], null, null])
  await expect.poll(() => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const effort = coreChart.getIndicatorByPaneId('candle_pane', 'RANGE_EFFORT') as import('klinecharts').Indicator | undefined
    const strength = effort?.result.at(-3)?.zone?.strength
    return { effortKeys: Object.keys(effort?.result.at(-3) ?? {}), effortForeground: !!effort?.drawForeground,
      hasStrength: strength?.score === strength?.formation + strength?.historical && strength?.score > 0 }
  })).toEqual({ effortKeys: ['zone'], effortForeground: true, hasStrength: true })
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToRealTime()
  })
  await expect(page.locator('html')).toHaveAttribute('data-nq-green-zone', 'candle_solid')
  await expect(page.locator('html')).toHaveAttribute('data-nq-red-zone', 'candle_solid')
  await expect(page.locator('html')).toHaveAttribute('data-nq-strength', /^\d{1,3}$/)
  await selectCandleType(page, host, '纽约现金时段 K 线')
  await expect.poll(() => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return coreChart.getDisplayDataList().filter(Boolean).length
  })).toBe(0)
  await expect.poll(zones).toEqual([['up', 'continuation'], null, ['down', 'absorption'], null, null])
  await expect(page.locator('html')).toHaveAttribute('data-nq-green-zone', 'new_york_cash')
  await expect(page.locator('html')).toHaveAttribute('data-nq-red-zone', 'new_york_cash')
  await testInfo.attach('NQ 成交力度色块', { body: await host.screenshot(), contentType: 'image/png' })
  await host.getByText('指标', { exact: true }).click()
  await gear.click()
  await settings.getByLabel('定色方式').selectOption('pressure')
  await settings.getByLabel('向右延伸（根）').fill('0')
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(zones).toEqual([['up', 'pressure'], null, ['up', 'pressure'], null, null])

  await page.reload()
  await host.getByText('指标', { exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await gear.click()
  await expect(settings.getByLabel('定色方式')).toHaveValue('pressure')
  await expect(settings.getByLabel('向右延伸（根）')).toHaveValue('0')
})

test('NQ IVB activates only the first breakout, updates the range and restores settings', async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text.startsWith('收盘未达（失败） · ')) document.documentElement.dataset.ivbExpired = text
      if (text.startsWith('到时退出 · ')) document.documentElement.dataset.ivbExit = text
      if (maxWidth === undefined) fillText.call(this, text, x, y)
      else fillText.call(this, text, x, y, maxWidth)
    }
  })
  const day = '2026-11-24'
  const open = Date.parse(day + 'T14:30Z')
  const orders: Parameters<typeof tradeDbn>[0] = []
  for (let i = 0; i < 390; i++) {
    const price = 26000 + (i < 15 ? i % 11 : i < 20 ? 12 : 16 + Math.round(5 * Math.sin(i / 11)))
    orders.push(['NQZ6', open + i * 60000, price, 12, 'B'], ['NQZ6', open + i * 60000 + 5000, price + 1, 4, 'A'])
  }
  const { dialog, chart } = await connectDirectory(page, { [filename(day)]: zstdCompressSync(tradeDbn(orders)) })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(async () => (await chart()).period).toBe('1m')
  // A page of minutes may start after the open. Load the first page, then return to the close.
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToDataIndex(0, 0)
  })
  await expect.poll(async () => (await chart()).timestamps.length).toBe(390)
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToRealTime(0)
  })
  const menu = page.locator('.klinecharts-pro-indicator-modal-list')
  const toggle = menu.getByRole('button', { name: 'NQ / MNQ 开盘突破（IVB）', exact: true })
  const gear = menu.getByRole('button', { name: 'NQ / MNQ 开盘突破（IVB）设置', exact: true })
  const settings = page.getByRole('dialog', { name: 'NQ / MNQ 开盘突破（IVB）设置' })
  await host.getByText('指标', { exact: true }).click()
  await toggle.click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const signalAt = (index: number) => page.evaluate(i => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'IVB') as import('klinecharts').Indicator
    return indicator?.result[i]?.breakout ?? null
  }, index)
  const signal = () => signalAt(19)
  await expect.poll(() => signalAt(18)).toBeNull()
  await expect.poll(signal).toMatchObject({ direction: 1, price: 26013, targets: [26015.25, 26022.25, 26032.75] })
  await expect(page.locator('html')).toHaveAttribute('data-ivb-expired', '收盘未达（失败） · T2 / T3')
  await testInfo.attach('IVB 开盘区间与目标', { body: await host.screenshot(), contentType: 'image/png' })
  await host.getByText('指标', { exact: true }).click()
  await gear.click()
  await expect(settings.getByLabel('预测模型')).toHaveCount(0)
  await expect(settings.getByLabel('突破规则')).toHaveValue('confirmed')
  await settings.getByLabel('开盘区间').selectOption('30')
  await settings.getByLabel('显示目标附近区域', { exact: false }).uncheck()
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(signal).toBeNull()
  await gear.click()
  await settings.getByLabel('突破规则').selectOption('long1R')
  await expect(settings.getByText(/报告使用 30 分钟区间/)).toBeVisible()
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(() => signalAt(81)).toBeNull()
  await expect.poll(() => signalAt(82)).toMatchObject({ direction: 1, price: 26022, targets: [26044] })
  await expect(page.locator('html')).toHaveAttribute('data-ivb-exit', '到时退出 · 26012')
  for (const period of ['40 Range', '80 Range', '1d', '1w', '1M']) {
    await page.getByRole('button', { name: '图表周期', exact: true }).click()
    await page.getByRole('button', { name: '选择周期 ' + period, exact: true }).click()
    await expect.poll(async () => (await chart()).period).toBe(period.replace(' Range', 'r'))
    await expect.poll(async () => signalAt((await chart()).timestamps.length - 1)).toMatchObject({
      direction: 1, price: 26022, targets: [26044], time: open + 83 * 60000,
    })
  }
  await page.reload()
  await host.getByText('指标', { exact: true }).click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await gear.click()
  await expect(settings.getByLabel('显示目标附近区域', { exact: false })).not.toBeChecked()
  await expect(settings.getByLabel('开盘区间')).toHaveValue('30')
  await expect(settings.getByLabel('突破规则')).toHaveValue('long1R')
})

test('NQ time candles show effort zones and both Range periods show elapsed market sessions', async ({ page }) => {
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      const marker = text === '纽约开盘' ? 'nyOpen' : text === '纽约收盘' ? 'nyClose' : undefined
      if (marker) {
        const adapter = (window as unknown as { __viewportTestAdapter?: { getPeriod(): { text: string } } }).__viewportTestAdapter
        document.documentElement.dataset[marker] = adapter?.getPeriod().text ?? ''
      }
      if (maxWidth === undefined) fillText.call(this, text, x, y)
      else fillText.call(this, text, x, y, maxWidth)
    }
  })
  const day = '2026-11-24'
  const start = Date.parse(`${day}T13:45:00Z`)
  const surge = 41 * 4
  const cashSurge = 47 * 4
  const minutes = 52
  const orders: Parameters<typeof tradeDbn>[0] = []
  for (let index = 0; index < minutes * 4; index++) {
    const time = start + index * 15_000
    const price = 26_000 + index * 0.5
    const buy = index === surge || index === cashSurge ? 200 : 5
    orders.push(['NQZ6', time, price, buy, 'B'], ['NQZ6', time + 1000, price + 1, 5, 'A'])
  }
  const { dialog, chart } = await connectDirectory(page, { [filename(day)]: zstdCompressSync(tradeDbn(orders)) })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  const period = page.getByRole('button', { name: '图表周期', exact: true })
  const selectPeriod = async (name: string) => {
    await period.click()
    await page.getByRole('button', { name: `选择周期 ${name}`, exact: true }).click()
  }
  await selectPeriod('15s')
  await expect.poll(async () => (await chart()).timestamps.length).toBe(minutes * 4)
  const menu = page.locator('.klinecharts-pro-indicator-modal-list')
  await host.getByText('指标', { exact: true }).click()
  await menu.getByRole('button', { name: 'NQ / MNQ 成交力度区', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const effortZone = (index: number) => page.evaluate(time => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const at = coreChart.getDataList().findIndex(candle => candle.timestamp === time)
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'RANGE_EFFORT') as import('klinecharts').Indicator | null
    return { direction: indicator?.result[at]?.zone?.direction, candleVisible: !!coreChart.getDisplayDataList()[at] }
  }, start + index * 15_000)
  await expect.poll(() => effortZone(surge)).toEqual({ direction: 'up', candleVisible: true })
  await selectCandleType(page, host, '纽约现金时段 K 线')
  await expect.poll(() => effortZone(surge)).toEqual({ direction: 'up', candleVisible: false })
  await expect.poll(() => effortZone(cashSurge)).toEqual({ direction: 'up', candleVisible: true })
  await selectPeriod('1m')
  await expect.poll(async () => (await chart()).timestamps.length).toBe(minutes)
  await expect.poll(() => effortZone(surge)).toEqual({ direction: 'up', candleVisible: false })
  await expect.poll(() => effortZone(cashSurge)).toEqual({ direction: 'up', candleVisible: true })
  await selectCandleType(page, host, '全实心')

  for (const [label, value] of [['40 Range', '40r'], ['80 Range', '80r']]) {
    await selectPeriod(label)
    await expect.poll(async () => (await chart()).period).toBe(value)
    await expect.poll(async () => Number((await chart()).last?.rangeLastTime)).toBeGreaterThan(Date.parse(`${day}T14:30:00Z`))
    await page.evaluate(() => {
      const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      coreChart.scrollToRealTime()
    })
    if (value === '40r') {
      await host.getByText('指标', { exact: true }).click()
      await menu.getByText('市场开收盘', { exact: true }).click()
      await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
    }
    await expect(page.locator('html')).toHaveAttribute('data-ny-open', value)
    await expect(page.locator('html')).not.toHaveAttribute('data-ny-close', value)
  }
})

test('New York cash mode filters per-candle and visible volume profiles at the exact open', async ({ page }) => {
  const day = '2026-11-24'
  const open = Date.parse(`${day}T14:30:00Z`)
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', open - 35 * 60_000, 25900, 80, 'B'],
      ['NQZ6', open - 1, 25950, 90, 'B'],
      ['NQZ6', open, 26000, 7, 'B'],
      ['NQZ6', open + 10 * 60_000, 26002, 3, 'A'],
      ['NQZ6', open + 40 * 60_000, 26004, 5, 'B'],
    ])),
  })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await host.getByRole('button', { name: '按锚点加载', exact: true }).click()
  const anchor = page.getByRole('dialog', { name: '按锚点加载本地成交' })
  await anchor.getByLabel('锚点日期').fill(day)
  await expect(anchor.getByRole('status')).toContainText('已有 1 个日档')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor).toBeHidden()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 15s', exact: true }).click()
  await expect.poll(async () => (await chart()).last).toMatchObject({
    timestamp: open + 40 * 60_000, close: 26004, volume: 5,
  })
  expect((await chart()).timestamps).toEqual([open - 35 * 60_000, open - 15_000, open, open + 10 * 60_000, open + 40 * 60_000])
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1h', exact: true }).click()
  await expect.poll(async () => (await chart()).last?.close).toBe(26004)
  await host.getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  await indicators.getByRole('button', { name: 'K线成交量分布图', exact: true }).click()
  await indicators.getByRole('button', { name: '可见范围成交分布（Volume Profile）', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })

  const totals = () => page.evaluate(open => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = (name: string) => (coreChart.getIndicatorByPaneId('candle_pane', name) as import('klinecharts').Indicator | null)?.extendData
    const profiles = indicator('CANDLE_VOLUME_PROFILE')?.profiles as import('../src/chart/order-flow-indicators').CandleProfileDisplay['profiles']
    const visible = indicator('VISIBLE_VOLUME_PROFILE') as import('../src/chart/order-flow-indicators').VisibleProfileDisplay | undefined
    const total = (rows?: readonly { buy: number; sell: number }[]) => rows?.reduce((sum, row) => sum + row.buy + row.sell, 0) ?? null
    const hour = open - 30 * 60_000
    const rows = coreChart.getDisplayDataList()
    return {
      bars: [hour - 3_600_000, hour, hour + 3_600_000].map(timestamp => rows.find(row => row?.timestamp === timestamp)?.volume ?? null),
      profiles: [hour - 3_600_000, hour, hour + 3_600_000].map(timestamp => total(profiles?.get(timestamp)?.rows)),
      visible: total(visible?.rows),
    }
  }, open)
  await expect.poll(totals).toEqual({ bars: [80, 100, 5], profiles: [80, 100, 5], visible: 185 })
  await selectCandleType(page, host, '纽约现金时段 K 线')
  await expect.poll(totals).toEqual({ bars: [null, 10, 5], profiles: [null, 10, 5], visible: 15 })
})

test('Databento uses the preceding Chicago session, only loads selected dates, and replays without downloads', async ({ page }) => {
  const day = '2026-11-23'
  const time = Date.parse(`${day}T15:00:00Z`)
  const startAfterEvening = Date.parse('2026-11-19T23:01:00Z')
  const friday = Date.parse('2026-11-20T15:00:00Z')
  const files = {
    [filename('2026-11-17')]: Buffer.from('invalid archive'),
    [filename('2026-11-19')]: zstdCompressSync(tradeDbn([['NQH7', startAfterEvening, 26300, 2_000, 'B']])),
    [filename('2026-11-20')]: zstdCompressSync(tradeDbn([['NQZ6', friday, 26000, 1_000, 'B'], ['NQH7', friday, 26300, 10, 'B']])),
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', time, 26000, 10_000, 'B'],
      ['NQZ6-NQH7', time, 300, 100_000, 'A'],
      ...Array.from({ length: 45 }, (_, index): [string, number, number, number, string] =>
        ['NQH7', time + index * 60_000, 26300 + index, 1, 'A']),
    ])),
  }
  const { dialog, chart } = await connectDirectory(page, files)
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const chartHost = page.getByTestId('chart-host')
  await chartHost.getByText('ES.FUT', { exact: true }).first().click()
  const picker = page.getByRole('dialog', { name: '选择交易对' })
  await expect(picker.getByText('NQ.FUT', { exact: true }).first()).toBeVisible()
  await picker.getByText('NQ.FUT', { exact: true }).first().click()
  const anchorButton = chartHost.getByRole('button', { name: '按锚点加载', exact: true })
  await anchorButton.click()
  const anchor = page.getByRole('dialog', { name: '按锚点加载本地成交' })
  await expect(page.getByLabel('行情来源')).toHaveCSS('color-scheme', 'dark')
  for (const field of ['锚点日期', '往前天数', '往后天数']) {
    await expect(anchor.getByLabel(field)).toHaveCSS('color-scheme', 'dark')
  }
  await expect(anchor.getByLabel('锚点日期')).toHaveValue(day)
  await anchor.getByLabel('往前天数').fill('1')
  await expect(anchor.getByRole('status')).toContainText('已有 1 个日档')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor).toBeHidden()
  await expect.poll(async () => (await chart()).last?.close).toBe(26344)
  await expect(page.locator('.candle-summary strong')).toHaveText('26,344.00')
  const candleDisplay = await page.evaluate(() => {
    const adapter = (window as unknown as { __viewportTestAdapter: {
      coreChart: import('klinecharts').Chart
      getSymbol(): import('@klinecharts/pro').SymbolInfo
    } }).__viewportTestAdapter
    const chart = adapter.coreChart
    const latest = chart.getDataList().at(-1)!
    const { x } = chart.convertToPixel({ timestamp: latest.timestamp }, { paneId: 'candle_pane' }) as { x: number }
    return { display: chart.getPriceVolumePrecision().price, data: adapter.getSymbol().pricePrecision, x }
  })
  expect(candleDisplay).toMatchObject({ display: 2, data: 9 })
  const plot = (await page.getByLabel('最新 K 线').locator('..').boundingBox())!
  await page.mouse.move(plot.x + candleDisplay.x, plot.y + plot.height / 2)
  const details = page.getByLabel('选中 K 线')
  await expect(details).toBeVisible()
  await expect(details.locator('dd').nth(3)).toHaveText('26,344.00')
  const rightmost = (await chart()).rightmost
  expect(rightmost).not.toBeNull()
  await anchorButton.click()
  await expect(anchor.getByLabel('锚点日期')).toHaveValue(day)
  await expect(anchor.getByRole('status')).toContainText('已全部加载')
  await expect(anchor.getByRole('button', { name: '加载本地日档', exact: true })).toBeDisabled()
  await anchor.getByLabel('锚点日期').fill('2026-11-20')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor).toBeHidden()
  await expect.poll(async () => (await chart()).rightmost).toBe(rightmost)
  await anchorButton.click()
  await anchor.getByLabel('锚点日期').fill('2026-11-17')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor.getByRole('alert')).toContainText(filename('2026-11-17'))
  await anchor.getByRole('button', { name: '关闭按锚点加载本地成交' }).click()
  await expect.poll(async () => (await chart()).rightmost).toBe(rightmost)
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await expect(dialog.getByRole('list', { name: '本地 DBN 文件' })).toContainText(filename(day))
  await expect(page.getByRole('button', { name: '下载成交数据' })).toHaveCount(0)
  await expect(dialog.getByRole('checkbox', { name: day })).toBeChecked()
  await expect(dialog.getByRole('checkbox', { name: '2026-11-17' })).not.toBeChecked()
  await dialog.getByRole('checkbox', { name: '2026-11-20' }).uncheck()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await chart()).last).toMatchObject({ open: 26330, close: 26344, low: 26330, volume: 15 })
  expect((await chart()).timestamps).toEqual([time, time + 15 * 60_000, time + 30 * 60_000])
  await expect(page.locator('#workspace-status-content')).toContainText('实际合约 NQH7')

  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const displayTime = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), time)
  await jump.getByLabel('图表跳转时间').fill(displayTime)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(displayTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await expect(controls).toContainText('第 1 步')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect(controls).toContainText('第 2 步')
  await expect.poll(async () => (await chart()).last?.close).toBe(26315)
  await expect(page.locator('.candle-summary strong')).toHaveText('26,315.00')
  const orderFlow = await page.evaluate(async time => {
    const { source } = (window as unknown as { __viewportTestAdapter: {
      source: import('../src/market-data/bybit/combined-source').CombinedBybitSource
    } }).__viewportTestAdapter
    const trades: { venue?: string; price: number }[] = []
    const complete = await source.visitTrades({ fromUs: time * 1000, untilUs: (time + 45 * 60_000) * 1000 },
      trade => trades.push({ venue: trade.venue, price: trade.price }), new AbortController().signal)
    return { complete, count: trades.length, first: trades[0], last: trades.at(-1) }
  }, time)
  expect(orderFlow).toEqual({ complete: true, count: 16, first: { venue: 'CME', price: 26300 }, last: { venue: 'CME', price: 26315 } })
  await anchorButton.click()
  await anchor.getByLabel('锚点日期').fill('2026-11-20')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor).toBeHidden()
  await expect(page.locator('#workspace-status-content')).toContainText('已追加 1 个日档（UTC 2026-11-20）')
  await expect(controls).toContainText('第 2 步')
  await expect.poll(async () => (await chart()).last?.close).toBe(26315)
  await page.reload()
  await expect(page.getByLabel('行情来源')).toHaveValue('databento-cme')
  await expect(page.locator('#workspace-status-content')).toContainText('NQ.FUT')
  await expect.poll(async () => (await chart()).timestamps).toEqual([])
  await page.setViewportSize({ width: 320, height: 740 })
  const source = await page.getByLabel('行情来源').boundingBox()
  const tools = await page.getByRole('button', { name: '工具', exact: true }).boundingBox()
  expect(Math.abs((source!.y + source!.height / 2) - (tools!.y + tools!.height / 2))).toBeLessThan(3)
})

test('Databento keeps the simulation open at the end and replays future dates added through either dialog', async ({ page }) => {
  const days = ['2026-11-23', '2026-11-24', '2026-11-25']
  const times = days.map(day => Date.parse(`${day}T15:00:00Z`))
  const { dialog, chart } = await connectDirectory(page, Object.fromEntries(days.map((day, index) =>
    [filename(day), zstdCompressSync(tradeDbn([['NQZ6', times[index], 26000 + index, 1, 'B']],
      { from: 20261123, to: 20261126 }))],
  )))
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const chartHost = page.getByTestId('chart-host')
  await chartHost.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  const localData = page.getByRole('button', { name: '本地数据管理', exact: true })
  await localData.click()
  await dialog.getByRole('checkbox', { name: days[0] }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(times[0])

  const controls = page.getByTestId('replay-controls')
  const play = controls.getByRole('button', { name: '播放', exact: true })
  const pause = controls.getByRole('button', { name: '暂停', exact: true })
  const endNotice = page.getByRole('dialog', { name: '回放数据提示' })
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '回放会话设置' })
  await settings.getByLabel('初始资金').fill('100000')
  await settings.getByRole('button', { name: '开始历史回放', exact: true }).click()
  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  await order.getByRole('spinbutton', { name: '合约张数' }).fill('1')
  await order.getByRole('button', { name: '开多', exact: true }).click()
  const position = page.getByTestId('position-long')
  await expect(position).toBeVisible()
  await controls.getByLabel('回放速度').selectOption('10')
  await play.click()
  await expect(endNotice).toContainText('当前回放数据末尾')
  await expect(controls).toContainText('第 1 步')
  await expect(pause).toBeVisible()
  await endNotice.getByRole('button', { name: '确定' }).click()
  await pause.click()

  await localData.click()
  await expect(dialog.getByRole('checkbox', { name: days[0] })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: days[1] }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('#workspace-status-content')).toContainText(`已追加 1 个日档（UTC ${days[1]}） · 随回放进度显示`)
  await expect(controls).toContainText('第 1 步')
  await expect.poll(async () => (await chart()).timestamps).toEqual([times[0]])
  await play.click()
  await expect(controls).toContainText('第 2 步')
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(times[1])
  await expect(endNotice).toBeVisible()
  await endNotice.getByRole('button', { name: '确定' }).click()

  await chartHost.getByRole('button', { name: '按锚点加载', exact: true }).click()
  const anchor = page.getByRole('dialog', { name: '按锚点加载本地成交' })
  await anchor.getByLabel('锚点日期').fill(days[2])
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect(anchor).toBeHidden()
  await expect(controls).toContainText('第 3 步')
  await expect.poll(async () => (await chart()).timestamps).toEqual(times)
  await expect(endNotice).toBeVisible()
  await expect(pause).toBeVisible()
  await expect(position).toBeVisible()
  await endNotice.getByRole('button', { name: '确定' }).click()
  await controls.getByRole('button', { name: '会话管理', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '会话管理' })
  await manager.getByText('已记录 3 个本地日档', { exact: true }).click()
  await expect(manager.getByText(days.join('、'), { exact: true })).toBeVisible()
})

test('Databento filters archive results and selects all only in the current result', async ({ page }) => {
  const days = [
    ...Array.from({ length: 29 }, (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`),
    '2026-11-02', '2026-11-03', '2026-11-04',
  ]
  const tradeTime = (day: string) => Date.parse(`${day}T15:00:00Z`)
  const mapping = { from: 20261001, to: 20261105 }
  const { dialog, chart } = await connectDirectory(page, Object.fromEntries(days.map(day => [
    filename(day), zstdCompressSync(tradeDbn([['NQH7', tradeTime(day), 26000, 1, 'B']], mapping)),
  ])))
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  await page.getByTestId('chart-host').getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()

  const month = dialog.getByLabel('浏览月份')
  const selectAll = dialog.getByRole('checkbox', { name: '全选当前列表' })
  const result = dialog.getByRole('list', { name: '本地 DBN 文件' })
  const date = (day: string) => dialog.getByRole('checkbox', { name: day, exact: true })
  await expect(dialog.getByLabel('定位日期', { exact: true })).toHaveCount(0)
  await expect(month).toHaveValue('2026-11')
  await expect(date('2026-10-29')).toHaveCount(0)
  await selectAll.check()
  await expect(result.getByRole('checkbox', { checked: true })).toHaveCount(3)
  await month.selectOption('2026-10')
  await expect(result.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await expect(dialog.getByRole('status')).toContainText('另有 3 个已选日档在列表外')
  await dialog.getByRole('button', { name: '清空选择' }).click()
  await month.selectOption('2026-11')
  await date('2026-11-03').check()
  await expect(selectAll).toHaveJSProperty('indeterminate', true)

  const start = dialog.getByLabel('开始日期', { exact: true })
  const end = dialog.getByLabel('结束日期', { exact: true })
  const clearRange = dialog.getByRole('button', { name: '清除日期区间' })
  await start.fill('2026-11-02')
  await end.fill('2026-10-29')
  await expect(selectAll).toBeDisabled()
  await expect(result.getByRole('checkbox')).toHaveCount(0)
  await expect(dialog.getByRole('status').filter({ hasText: '开始日期' })).toContainText('不能晚于结束日期')
  await start.fill('2026-10-30')
  await end.fill('2026-10-31')
  await expect(selectAll).toBeDisabled()
  await expect(dialog.getByRole('status').filter({ hasText: '区间内没有' })).toBeVisible()
  await start.fill('2026-10-29')
  await end.fill('2026-11-02')
  await expect(month).toBeDisabled()
  await expect(result.getByRole('checkbox')).toHaveCount(2)
  await expect(date('2026-11-03')).toHaveCount(0)
  await expect(date('2026-10-29')).not.toBeChecked()
  await selectAll.check()
  await expect(date('2026-10-29')).toBeChecked()
  await expect(date('2026-11-02')).toBeChecked()
  await expect(dialog.getByRole('status')).toContainText('当前列表已选 2 / 2 个日档，另有 1 个已选日档在列表外')
  await selectAll.uncheck()
  await expect(result.getByRole('checkbox', { checked: true })).toHaveCount(0)
  await clearRange.click()
  await expect(month).toBeEnabled()
  await expect(month).toHaveValue('2026-11')
  await expect(date('2026-11-03')).toBeChecked()
  await date('2026-11-03').uncheck()
  await start.fill('2026-10-29')
  await end.fill('2026-11-02')
  await selectAll.check()

  await page.setViewportSize({ width: 320, height: 740 })
  for (const region of [dialog.locator('.workspace-dialog-body'), dialog.getByRole('list', { name: '本地 DBN 文件' })]) {
    expect(await region.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  }
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await chart()).timestamps).toEqual([tradeTime('2026-10-29'), tradeTime('2026-11-02')])
})

test('filters CME bubbles by contract counts and joins cross-batch trades and continuing sweeps', async ({ page }) => {
  const day = '2026-11-23'
  const time = Date.parse(`${day}T15:00:00Z`)
  const eventTimeNs = BigInt(time + 50) * 1_000_000n + 513n
  const firstSweep = eventTimeNs + 50_000_000n
  const continuingSweep = firstSweep + 460_892n
  const filler = 32_767
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ...Array.from({ length: filler }, (): [string, number, number, number, string] => ['NQZ6', time, 26_000.5, 1, 'A']),
      ['NQZ6', time + 20, 26_000, 2, 'B'],
      ['NQZ6', time + 28, 26_000, 3, 'B'],
      ['NQZ6', time + 50, 26_002, 30, 'A', eventTimeNs],
      ['NQZ6', time + 51, 26_001, 38, 'A', eventTimeNs],
      ['NQZ6', time + 52, 25_999.75, 1, 'A', eventTimeNs],
      ['NQZ6', time + 100, 26_006, 8, 'A', firstSweep],
      ['NQZ6', time + 100, 26_005, 16, 'A', firstSweep],
      ['NQZ6', time + 102, 26_005, 18, 'A', continuingSweep],
      ['NQZ6', time + 102, 26_003.25, 20, 'A', continuingSweep],
      ['NQZ6', time + 1_000, 26_001, 7, 'A'],
    ])),
  })
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect.poll(async () => (await chart()).last?.volume).toBe(filler + 143)

  await page.evaluate(() => {
    const canvasArcs = new Set<string>()
    Object.assign(window, { canvasArcs })
    const arc = CanvasRenderingContext2D.prototype.arc
    CanvasRenderingContext2D.prototype.arc = function (x, y, radius, start, end, counterclockwise) {
      canvasArcs.add(`${radius.toFixed(1)}/${this.globalAlpha.toFixed(2)}`)
      arc.call(this, x, y, radius, start, end, counterclockwise)
    }
  })
  await host.getByText('指标', { exact: true }).click()
  const list = page.locator('.klinecharts-pro-indicator-modal-list')
  const indicatorName = '大单气泡（Big Trades）'
  await list.getByRole('button', { name: indicatorName, exact: true }).click()
  const settingsButton = list.getByRole('button', { name: `${indicatorName}设置`, exact: true })
  const settings = page.getByRole('dialog', { name: `${indicatorName}设置`, exact: true })
  await settingsButton.click()
  const unit = settings.getByLabel('阈值单位')
  await expect(unit.getByRole('option', { name: 'CME 期货张数（张）', exact: true })).toBeEnabled()
  await unit.selectOption({ label: 'CME 期货张数（张）' })
  await settings.getByLabel('最低成交张数', { exact: true }).fill('5')
  await settings.getByLabel('最小半径', { exact: true }).fill('10')
  await settings.getByLabel('最大半径', { exact: true }).fill('80')
  await settings.getByLabel('按成交量调整透明度', { exact: true }).check()
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })

  const bubbles = () => page.evaluate(stamp => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'BIG_TRADES') as import('klinecharts').Indicator
    const display = indicator?.extendData as import('../src/chart/order-flow-renderers').BubbleDisplay | undefined
    return display?.points?.get(stamp)?.map(({ trade, amount, count }) => ({ venue: trade.venue, price: trade.price, amount, count }))
  }, time)
  await expect.poll(bubbles).toEqual([
    { venue: 'CME', price: 26_002, amount: 30 },
    { venue: 'CME', price: 26_001, amount: 38 },
    { venue: 'CME', price: 26_006, amount: 8 },
    { venue: 'CME', price: 26_005, amount: 16 },
    { venue: 'CME', price: 26_005, amount: 18 },
    { venue: 'CME', price: 26_003.25, amount: 20 },
    { venue: 'CME', price: 26_001, amount: 7 },
  ])
  const drawnBubbles = () => page.evaluate(() => [...(window as unknown as { canvasArcs: Set<string> }).canvasArcs])
  // 7 and 38 contracts use radius and opacity derived from the 5-contract threshold.
  await expect.poll(drawnBubbles).toEqual(expect.arrayContaining(['11.8/0.71', '27.6/0.92']))
  await host.getByText('指标', { exact: true }).click()
  await settingsButton.click()
  await expect(unit).toHaveValue('contracts')
  await expect(settings.getByLabel('最低成交张数', { exact: true })).toHaveValue('5')
  await settings.getByLabel('大单模式').selectOption('aggregate')
  await settings.getByLabel('最高成交张数（0 为不限）').fill('5')
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(bubbles).toEqual([{ venue: 'CME', price: 26_000, amount: 5, count: 2 }])
  const pointAtPrice = (price: number) => page.evaluate(({ stamp, price }) => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const pane = coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect()
    const index = coreChart.getDataList().findIndex(candle => candle.timestamp === stamp)
    const { x, y } = coreChart.convertToPixel({ dataIndex: index - 0.5, value: price }, { paneId: 'candle_pane' }) as { x: number; y: number }
    return { x: pane.left + x, y: pane.top + y }
  }, { stamp: time, price })
  const point = await pointAtPrice(26_000)
  await page.mouse.move(point.x, point.y)
  await expect(host.locator('.bybit-trade-tooltip')).toHaveText('CME 主动买入 · 2 笔 · 5 张 @ 26000.00')

  await host.getByText('指标', { exact: true }).click()
  await settingsButton.click()
  await settings.getByLabel('最低成交张数', { exact: true }).fill('60')
  await settings.getByLabel('最高成交张数（0 为不限）').fill('80')
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(bubbles).toEqual([
    { venue: 'CME', price: 25_999.75, amount: 69, count: 3 },
    { venue: 'CME', price: 26_003.25, amount: 62, count: 4 },
  ])
  const sweep = await pointAtPrice(26_003.25)
  await page.mouse.move(sweep.x, sweep.y)
  await expect(host.locator('.bybit-trade-tooltip')).toHaveText('CME 主动卖出 · 4 笔 · 62 张 · 扫至 26003.25')
})

test('keeps large-trade bubbles on a busy candle during continuous tick replay', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeWorker = window.Worker
    window.Worker = class extends NativeWorker {
      override postMessage(message: { kind?: string }, options?: Transferable[] | StructuredSerializeOptions): void {
        const send = () => super.postMessage(message, options as Transferable[] ?? [])
        // A bubble request must survive several chart refreshes before the worker receives it.
        if (message.kind === 'bubbles') setTimeout(send, 650)
        else send()
      }
    }
  })
  const day = '2026-11-23'
  const firstCandle = Date.parse(`${day}T15:00:00Z`)
  const start = firstCandle + 15 * 60_000
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', firstCandle, 25_999.75, 1, 'B'],
      ['NQZ6', start, 26_000, 50, 'B'],
      ...Array.from({ length: 2_200 }, (): [string, number, number, number, string] => ['NQZ6', start + 10, 26_000, 1, 'A']),
      ...Array.from({ length: 180 }, (_, index): [string, number, number, number, string] => [
        'NQZ6', start + 100 + index * 65, 26_000.25 + index % 2 * 0.25, index === 8 ? 75 : 1, 'B',
      ]),
      ['NQZ6', start + 14_000, 26_001, 100, 'B'],
    ])),
  })
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect.poll(async () => (await chart()).last?.close).toBe(26_001)

  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const time = await page.evaluate(value => new Date(value - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), firstCandle)
  await jump.getByLabel('图表跳转时间').fill(time)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(time.replace('T', ' '))
  await controls.getByLabel('回放模式').selectOption('tick')
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await host.getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  const name = '大单气泡（Big Trades）'
  await indicators.getByRole('button', { name, exact: true }).click()
  await indicators.getByRole('button', { name: `${name}设置`, exact: true }).click()
  const settings = page.getByRole('dialog', { name: `${name}设置` })
  await settings.getByLabel('阈值单位').selectOption('contracts')
  await settings.getByLabel('最低成交张数', { exact: true }).fill('5')
  await settings.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })

  const bubbles = () => page.evaluate(timestamp => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'BIG_TRADES') as import('klinecharts').Indicator
    const display = indicator?.extendData as import('../src/chart/order-flow-renderers').BubbleDisplay | undefined
    return display?.points?.get(timestamp)?.map(point => point.amount) ?? []
  }, start)
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(firstCandle)
  expect(await bubbles()).toEqual([])
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await expect.poll(async () => (await chart()).last?.volume ?? 0).toBeGreaterThan(2_260)
  await expect.poll(bubbles, { timeout: 5_000 }).toEqual([50, 75])
  const volume = (await chart()).last!.volume!
  await expect.poll(async () => (await chart()).last?.volume ?? 0).toBeGreaterThan(volume + 3)
  expect(await bubbles()).toEqual([50, 75])
  await expect(controls.getByRole('button', { name: '暂停', exact: true })).toBeVisible()
})

test('bins each Databento profile for its selected price range and only widens the visible range after appending data', async ({ page }) => {
  const day = '2026-11-23'
  const nextDay = '2026-11-24'
  const from = Date.parse(`${day}T15:00:00Z`)
  const next = from + 15 * 60_000
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQH7', from, 49_998.25, 6, 'B'],
      ['NQH7', from + 1000, 49_998.5, 4, 'A'],
      ['NQH7', from + 2000, 49_998.75, 3, 'B'],
      ['NQH7', from + 3000, 49_999.75, 2, 'B'],
      ['NQH7', next, 50_000, 100, 'B'],
      ['NQH7', next + 1000, 50_002.25, 1, 'N'],
    ])),
    [filename(nextDay)]: zstdCompressSync(tradeDbn([['NQH7', Date.parse(`${nextDay}T15:00:00Z`), 100_000, 2, 'A']])),
  })
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  const host = page.getByTestId('chart-host')
  await host.getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  const openAnchor = host.getByRole('button', { name: '按锚点加载', exact: true })
  await openAnchor.click()
  const anchor = page.getByRole('dialog', { name: '按锚点加载本地成交' })
  await anchor.getByLabel('锚点日期').fill(day)
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect.poll(async () => (await chart()).timestamps).toEqual([from, next])
  await host.getByText('指标', { exact: true }).click()
  const list = page.locator('.klinecharts-pro-indicator-modal-list')
  await list.getByRole('button', { name: 'K线成交量分布图', exact: true }).click()
  await list.getByRole('button', { name: '可见范围成交分布（Volume Profile）', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })

  const ids = await page.evaluate(({ from, next }) => {
    const { coreChart, orderFlow } = (window as unknown as { __viewportTestAdapter: {
      coreChart: import('klinecharts').Chart; orderFlow: import('../src/chart/order-flow-chart').OrderFlowChart
    } }).__viewportTestAdapter
    return [[from, next], [from, next + (next - from)], [from + 1000, from + 3000]].map(range => {
      const points = range.map(timestamp => ({ timestamp, value: 49_998.5 }))
      const id = coreChart.createOverlay({ name: 'tradeVolumeProfile', groupId: 'profile-verification', points }, 'candle_pane') as string
      orderFlow.setProfile(id, points)
      return id
    })
  }, { from, next })
  const candle = { poc: 49_998.25, val: 49_998.25, vah: 49_998.75, rows: [
    { low: 49_998.25, high: 49_998.250015, buy: 6, sell: 0 },
    { low: 49_998.49999, high: 49_998.500005, buy: 0, sell: 4 },
    { low: 49_998.749995, high: 49_998.75001, buy: 3, sell: 0 },
    { low: 49_999.749985, high: 49_999.75, buy: 2, sell: 0 },
  ] }
  const drawnBoth = { poc: 50_000, val: 50_000, vah: 50_000, rows: [
    { low: 49_998.25, high: 49_998.2500175, buy: 6, sell: 0 },
    { low: 49_998.4999875, high: 49_998.500005, buy: 0, sell: 4 },
    { low: 49_998.7499925, high: 49_998.75001, buy: 3, sell: 0 },
    { low: 49_999.749995, high: 49_999.7500125, buy: 2, sell: 0 },
    { low: 49_999.9999825, high: 50_000, buy: 100, sell: 0 },
  ] }
  const clipped = { poc: 49_998.5, val: 49_998.5, vah: 49_998.75, rows: [
    { low: 49_998.5, high: 49_998.5000025, buy: 0, sell: 4 },
    { low: 49_998.7499975, high: 49_998.75, buy: 3, sell: 0 },
  ] }
  const visibleBoth = { poc: 50_000, val: 50_000, vah: 50_000, rows: [
    { low: 49_998.25, high: 49_998.25004, buy: 6, sell: 0 },
    { low: 49_998.5, high: 49_998.50004, buy: 0, sell: 4 },
    { low: 49_998.75, high: 49_998.75004, buy: 3, sell: 0 },
    { low: 49_999.75, high: 49_999.75004, buy: 2, sell: 0 },
    { low: 50_000, high: 50_000, buy: 100, sell: 0 },
  ] }
  const readProfiles = () => page.evaluate(({ ids, from }) => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const indicator = (name: string) => (coreChart.getIndicatorByPaneId('candle_pane', name) as import('klinecharts').Indicator)?.extendData
    const visible = indicator('VISIBLE_VOLUME_PROFILE')
    return {
      perCandle: indicator('CANDLE_VOLUME_PROFILE')?.profiles?.get(from),
      visible: { ...visible?.prices, rows: visible?.rows },
      drawn: ids.map(id => coreChart.getOverlayById(id)?.extendData?.profile),
    }
  }, { ids, from })
  await host.getByText('指标', { exact: true }).click()
  await list.getByRole('button', { name: '可见范围成交分布（Volume Profile）设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '可见范围成交分布（Volume Profile）设置' })
  await expect(settings.getByText(/档宽固定为.*0\.001%/)).toBeVisible()
  await expect(settings.getByLabel('档宽比例（%）')).toHaveCount(0)
  await settings.getByRole('button', { name: '取消', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const drawn = [candle, drawnBoth, clipped]
  await expect.poll(readProfiles).toEqual({ perCandle: candle, visible: visibleBoth, drawn })

  await openAnchor.click()
  await anchor.getByLabel('锚点日期').fill(nextDay)
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  await expect.poll(async () => (await chart()).last?.close).toBe(100_000)
  await expect.poll(readProfiles).toEqual({ perCandle: candle, visible: visibleBoth, drawn })
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    coreChart.scrollToRealTime(0)
  })
  const visibleWithNewDay = { poc: 50_000, val: 50_000, vah: 50_000, rows: [
    { low: 49_998.25, high: 49_998.7500175, buy: 9, sell: 4 },
    { low: 49_999.250035, high: 49_999.7500525, buy: 2, sell: 0 },
    { low: 49_999.7500525, high: 50_000.25007, buy: 100, sell: 0 },
    { low: 99_999.4999825, high: 100_000, buy: 0, sell: 2 },
  ] }
  await expect.poll(readProfiles).toEqual({ perCandle: candle, visible: visibleWithNewDay, drawn })
})

test('loads the supplied CME sample in Chromium', async ({ page }) => {
  const supplied = process.env.DATABENTO_E2E_DIRECTORY
  test.skip(!supplied, 'Set DATABENTO_E2E_DIRECTORY to an NQ.FUT folder to verify the real archive')
  test.setTimeout(90_000)
  const day = '2026-11-23'
  const files = Object.fromEntries(await Promise.all(['2026-11-19', '2026-11-20', '2026-11-22', day].map(async date => {
    const name = filename(date)
    return [name, await readFile(join(supplied!, name))]
  })))
  const { dialog, chart } = await connectDirectory(page, files)
  await expect(dialog.getByRole('heading', { name: 'ES.FUT 日档' })).toBeVisible()
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  await page.getByTestId('chart-host').getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await page.getByRole('button', { name: '本地数据管理', exact: true }).click()
  await dialog.getByRole('checkbox', { name: day }).check()
  await dialog.getByRole('button', { name: '加载所选日期' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await chart()).timestamps.length).toBeGreaterThan(60)
  await expect.poll(async () => (await chart()).last?.close).toBeGreaterThan(25_000)
  await expect(page.locator('#workspace-status-content')).toContainText('实际合约 NQZ6')

  const before = await chart()
  expect(before.period).toBe('15m')
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: 'NQ / MNQ 成交力度区', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(() => page.evaluate(async time => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const bars = coreChart.getDataList()
    const index = bars.findIndex(candle => candle.timestamp === time)
    const indicator = coreChart.getIndicatorByPaneId('candle_pane', 'RANGE_EFFORT') as import('klinecharts').Indicator | null
    if (!indicator?.result.length || index < 0 || !bars[index + 2]) return null
    const confirmed = bars.slice(0, index + 2)
    const crossing = bars[index + 2]
    const before = await indicator.calc(confirmed, indicator)
    const during = await indicator.calc([...confirmed, { ...crossing, databentoClosed: false, candleEffort: undefined } as typeof crossing], indicator)
    const after = await indicator.calc([...confirmed, crossing], indicator)
    return { before: before[index]?.zone?.direction, during: during[index]?.zone?.direction,
      after: after[index]?.zone?.direction ?? null, displayed: indicator.result[index]?.zone?.direction ?? null }
  }, Date.parse(`${day}T13:15:00Z`))).toEqual({ before: 'down', during: 'down', after: null, displayed: null })

  const sunday = Date.parse('2026-11-22T00:00:00Z')
  expect(before.timestamps[0]).toBeGreaterThan(sunday)
  await page.getByRole('button', { name: '按锚点加载', exact: true }).click()
  const anchor = page.getByRole('dialog', { name: '按锚点加载本地成交' })
  await expect(anchor.getByLabel('锚点日期')).toHaveValue(day)
  await anchor.getByLabel('往前天数').fill('2')
  await expect(anchor.getByRole('status')).toContainText('已有 2 个日档')
  await expect(anchor.getByRole('status')).toContainText('1 个待加载')
  await anchor.getByRole('button', { name: '加载本地日档', exact: true }).click()
  const firstAppendedBar = Date.parse('2026-11-22T23:00:00Z')
  await expect.poll(async () => (await chart()).first).toMatchObject({ timestamp: firstAppendedBar, low: 25_426.75 })
  expect((await chart()).timestamps.filter(timestamp => timestamp < before.timestamps[0])).toHaveLength(4)
  await expect.poll(async () => (await chart()).rightmost).toBe(before.rightmost)
  await expect(anchor).toBeHidden({ timeout: 4000 })
  await expect(page.locator('#workspace-status-content')).toContainText('已追加 1 个日档')
  await expect(page.locator('#workspace-status-content')).toContainText('北京时间 2026-11-23 07:00 至 07:45')
  await expect(page.getByRole('button', { name: '定位新增', exact: true })).toHaveCount(0)

  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const start = await page.evaluate(() => {
    const time = new Date('2026-11-23T15:00:00Z')
    return new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  })
  await jump.getByLabel('图表跳转时间').fill(start)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(start.replace('T', ' '))
  await controls.getByLabel('回放模式').selectOption('tick')
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await expect(controls).toContainText('第 1 步')
  await controls.getByLabel('逐笔速度滑块').press('End')
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await expect.poll(async () => Number((await controls.locator('.replay-position > span').textContent())?.match(/\d+/)?.[0]))
    .toBeGreaterThan(500)
  await controls.getByRole('button', { name: '暂停', exact: true }).click()
  await expect.poll(async () => (await chart()).last!.timestamp).toBeGreaterThan(Date.parse('2026-11-23T15:00:00Z'))

  const periodButton = page.getByRole('button', { name: '图表周期', exact: true })
  for (const ticks of [40, 80]) {
    await periodButton.click()
    await page.getByRole('button', { name: `选择周期 ${ticks} Range`, exact: true }).click()
    await expect.poll(async () => (await chart()).last).toHaveProperty('range')
    await expect.poll(() => page.evaluate(() => {
      const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      const rows = coreChart.getDataList()
      return rows.length > 1 ? Math.max(...rows.map(({ high, low }) => high - low)) : 0
    })).toBe(ticks * 0.25)
  }
})

test('Databento plays each trade with snapped and typed speeds and restores the paused session', async ({ page }) => {
  const day = '2026-11-23'
  const start = Date.parse(`${day}T15:00:00Z`)
  const at = start + 15 * 60_000
  const { dialog, chart } = await connectDirectory(page, {
    [filename(day)]: zstdCompressSync(tradeDbn([
      ['NQZ6', start, 25980, 1, 'B'],
      ['NQZ6', at + 200, 26020, 2, 'A'],
      ['NQZ6', at + 200, 26002, 3, 'N'],
      ['NQZ6', at + 90_000, 26003, 4, 'B'],
    ])),
  })
  const localData = page.getByRole('button', { name: '本地数据管理', exact: true })
  async function loadDay() {
    await localData.click()
    await dialog.getByRole('checkbox', { name: day }).check()
    await dialog.getByRole('button', { name: '加载所选日期' }).click()
    await expect(dialog).toBeHidden()
  }
  await dialog.getByRole('button', { name: '关闭Databento-CME 本地数据' }).click()
  await page.getByTestId('chart-host').getByText('ES.FUT', { exact: true }).first().click()
  await page.getByRole('dialog', { name: '选择交易对' }).getByText('NQ.FUT', { exact: true }).first().click()
  await loadDay()
  await expect.poll(async () => (await chart()).last?.close).toBe(26003)

  const controls = page.getByTestId('replay-controls')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const jump = page.getByRole('dialog', { name: '图表时间定位' })
  const time = await page.evaluate(value => new Date(value - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), start)
  await jump.getByLabel('图表跳转时间').fill(time)
  await jump.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(time.replace('T', ' '))
  const mode = controls.getByLabel('回放模式')
  await mode.selectOption('tick')
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '回放会话设置' })
  await settings.getByLabel('初始资金').fill('150000')
  await settings.getByRole('button', { name: '开始历史回放', exact: true }).click()
  const heightControl = page.getByRole('separator', { name: '图表高度', exact: true })
  await expect(heightControl).toBeEnabled()
  await heightControl.press('Shift+ArrowDown')
  await heightControl.press('Shift+ArrowDown')
  await page.getByTestId('chart-host').getByText('指标', { exact: true }).click()
  const indicators = page.locator('.klinecharts-pro-indicator-modal-list')
  await indicators.getByRole('button', { name: '成交量 Delta', exact: true }).click()
  const deltaBars = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const panes = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
    const paneId = [...panes.keys()].find(id => panes.get(id)?.has('VOLUME_DELTA'))
    if (!paneId) return
    const pane = coreChart.getDom(paneId, 'main' as import('klinecharts').DomPosition)!
    const pixel = (dataIndex: number, value: number) => coreChart.convertToPixel({ dataIndex, value }, { paneId }) as { x: number; y: number }
    const zero = pixel(0, 0).y
    const result = panes.get(paneId)!.get('VOLUME_DELTA')!.result as { delta?: number }[]
    const canvases = [...pane.querySelectorAll('canvas')]
    return {
      centered: Math.abs(zero - pane.clientHeight / 2) <= 1,
      highlighted: result.flatMap(({ delta }, index) => {
        if (!delta) return []
        const { x, y } = pixel(index, delta)
        const tip = y - Math.sign(delta) * 2
        const gold = canvases.some(canvas => {
          const [r, g, b] = canvas.getContext('2d')!.getImageData(x * devicePixelRatio, tip * devicePixelRatio, 1, 1).data
          return r > 240 && g > 190 && b < 100
        })
        return gold ? [index] : []
      }),
      bars: result.map(({ delta }, index) => {
        if (!delta) return delta
        const { x, y } = pixel(index, delta / 2)
        const painted = canvases.some(canvas => {
          const [r, g, b] = canvas.getContext('2d')!.getImageData(x * devicePixelRatio, y * devicePixelRatio, 1, 1).data
          return delta > 0 ? y < zero && g > r && g > b : y > zero && r > g && r > b
        })
        return painted ? delta : null
      }),
    }
  })
  await expect.poll(deltaBars).toEqual({ centered: true, bars: [1], highlighted: [] })
  await indicators.getByRole('button', { name: '累计成交量差（CVD）', exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  const cvdCandles = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const panes = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
    return [...panes.values()].find(pane => pane.has('CVD'))?.get('CVD')?.result
  })
  const initialCvd = { open: 0, high: 1, low: 0, close: 1, zero: 0 }
  await expect.poll(cvdCandles).toEqual([initialCvd])
  const speed = controls.getByRole('spinbutton', { name: '逐笔回放速度' })
  const slider = controls.getByRole('slider', { name: '逐笔速度滑块' })
  await expect(speed).toHaveValue('1')
  await expect(controls.getByRole('button', { name: '下一根', exact: true })).toHaveCount(0)
  await expect(controls.getByRole('button', { name: '上一根', exact: true })).toHaveCount(0)
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await expect(controls).toContainText('第 3 步')
  await controls.getByRole('button', { name: '暂停', exact: true }).click()
  await expect.poll(async () => (await chart()).last).toMatchObject({ timestamp: at, high: 26020, close: 26002, volume: 5 })
  await expect.poll(cvdCandles).toEqual([initialCvd, { open: 1, high: 1, low: -1, close: -1, zero: 0 }])
  await expect.poll(deltaBars).toEqual({ centered: true, bars: [1, -2], highlighted: [] })
  await expect.poll(() => page.evaluate(() => {
    const { source } = (window as unknown as { __viewportTestAdapter: {
      source: import('../src/market-data/bybit/combined-source').CombinedBybitSource
    } }).__viewportTestAdapter
    return source.tradeCursorUs
  })).toBe((at + 200) * 1000 + 1)
  await slider.press('Home')
  await expect(speed).toHaveValue('0.1')
  await speed.fill('0.05')
  await expect(speed).toHaveAttribute('aria-invalid', 'true')
  await speed.press('Enter')
  await expect(speed).toHaveValue('0.1')
  await slider.press('End')
  await expect(speed).toHaveValue('1000')
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await expect(controls).toContainText('第 4 步')
  const endNotice = page.getByRole('dialog', { name: '回放数据提示' })
  await expect(endNotice).toBeVisible()
  await endNotice.getByRole('button', { name: '确定' }).click()
  await controls.getByRole('button', { name: '暂停', exact: true }).click()
  await expect.poll(async () => (await chart()).last).toMatchObject({ timestamp: at, high: 26020, close: 26003, volume: 9 })
  await expect.poll(cvdCandles).toEqual([initialCvd, { open: 1, high: 3, low: -1, close: 3, zero: 0 }])
  await expect.poll(deltaBars).toEqual({ centered: true, bars: [1, 2], highlighted: [1] })
  await speed.fill('1.25')
  await speed.press('Enter')
  await expect(slider).toHaveAttribute('aria-valuetext', '1.25×')
  await mode.selectOption('kline')
  const steps = controls.getByLabel('步进周期')
  await expect(steps.getByRole('option', { name: '1s', exact: true })).toHaveCount(1)
  await expect(steps.getByRole('option', { name: '1d', exact: true })).toHaveCount(1)
  await expect(controls.getByLabel('回放速度')).toHaveValue('1')
  await mode.selectOption('tick')
  await expect(speed).toHaveValue('1.25')

  const openSessions = controls.getByRole('button', { name: '会话管理', exact: true })
  const manager = page.getByRole('dialog', { name: '会话管理' })
  await openSessions.click()
  await expect(manager.getByText('已记录 1 个本地日档', { exact: true })).toBeVisible()
  await manager.getByLabel('会话名称').fill('NQ 逐笔复盘')
  await manager.getByLabel('备注').fill('检查同毫秒的成交顺序\n保留原始游标')
  await manager.getByRole('button', { name: '保存名称和备注' }).click()
  await expect(manager.getByRole('heading', { name: 'NQ 逐笔复盘' })).toBeVisible()
  await manager.getByRole('button', { name: '关闭会话管理' }).click()

  await page.reload()
  await expect.poll(() => page.evaluate(() => '__viewportTestAdapter' in window)).toBe(true)
  await expect.poll(async () => (await chart()).timestamps).toEqual([])
  await openSessions.click()
  await manager.getByLabel('搜索会话').fill('保留原始游标')
  await expect(manager.getByLabel('备注')).toHaveValue('检查同毫秒的成交顺序\n保留原始游标')
  await manager.getByRole('button', { name: '加载会话', exact: true }).click()
  await expect(manager).toBeHidden()
  await expect(mode).toHaveValue('tick')
  await expect(speed).toHaveValue('1.25')
  await expect(controls).toContainText('第 4 步')
  await expect(controls.getByRole('button', { name: '播放', exact: true })).toBeVisible()
  await expect.poll(async () => (await chart()).last?.close).toBe(26003)

  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  await expect(order.getByText('每张每点 20 USD', { exact: true })).toBeVisible()
  await order.getByRole('spinbutton', { name: '合约张数' }).fill('2')
  await order.getByRole('button', { name: '计算预估', exact: true }).click()
  await expect(order.getByText('1040120 USD', { exact: true })).toBeVisible()
  await expect(order.getByText('5.74 USD', { exact: true })).toBeVisible()
  await order.getByRole('button', { name: '开多', exact: true }).click()
  const position = page.getByTestId('position-long')
  await expect(position).toBeVisible()
  await position.getByRole('button', { name: '止盈止损', exact: true }).click()
  const risk = page.getByRole('dialog', { name: '多仓 · 止盈止损' })
  await risk.getByLabel('止盈价格').fill('26013')
  await risk.getByRole('button', { name: '设置止盈', exact: true }).click()
  await risk.getByLabel('止损价格').fill('25993')
  await risk.getByRole('button', { name: '设置止损', exact: true }).click()
  await risk.getByRole('button', { name: '完成', exact: true }).click()
  const takeProfit = page.getByRole('button', { name: '多仓止盈', exact: true })
  const stopLoss = page.getByRole('button', { name: '多仓止损', exact: true })
  const stopLossPnl = stopLoss.locator('.simulation-label-pnl')
  await expect(takeProfit.locator('.simulation-label-pnl')).toHaveText('+394.26 (+0.38%)')
  await expect(stopLossPnl).toHaveText('-405.74 (-0.39%)')
  await stopLoss.click()
  const box = (await stopLoss.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 18, { steps: 4 })
  await expect(stopLossPnl).toHaveText(/^-[\d.]+ \(-[\d.]+%\)$/)
  await expect(stopLossPnl).not.toContainText('-0.39%')
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(stopLossPnl).toHaveText('-405.74 (-0.39%)')
  const cancelTakeProfit = page.getByRole('button', { name: '撤销多仓止盈', exact: true })
  const cancelStopLoss = page.getByRole('button', { name: '撤销多仓止损', exact: true })
  await expect(cancelTakeProfit).toBeHidden()
  await takeProfit.click()
  await expect(cancelStopLoss).toBeHidden()
  await cancelTakeProfit.click()
  await expect(takeProfit).toBeHidden()
  await expect(stopLoss).toBeVisible()
  await stopLoss.click()
  await cancelStopLoss.click()
  await expect(stopLoss).toBeHidden()
  await expect(position).toBeVisible()
  const close = page.getByRole('button', { name: '平多仓', exact: true })
  await expect(close).toBeHidden()
  await page.getByRole('button', { name: '多仓', exact: true }).click()
  await close.click()
  await expect(position).toBeHidden()
  const readMarkers = () => page.evaluate(stamp => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const marker = coreChart.getOverlayById('simulation-trade-markers')
    if (!marker?.createPointFigures) return null
    const paneId = 'candle_pane'
    const convert = (point: { dataIndex?: number; value?: number }) => coreChart.convertToPixel(point, { paneId }) as { x: number; y: number }
    const candles = coreChart.getDataList()
    const candleIndex = candles.findIndex(candle => candle.timestamp === stamp)
    if (candleIndex === -1) return null
    const drawn = marker.createPointFigures({
      overlay: marker,
      bounding: coreChart.getSize(paneId, 'main' as import('klinecharts').DomPosition),
      defaultStyles: coreChart.getStyles().overlay,
      xAxis: { convertToPixel: (dataIndex: number) => convert({ dataIndex }).x },
      yAxis: { convertToPixel: (value: number) => convert({ value }).y },
    } as import('klinecharts').OverlayCreateFiguresCallbackParams)
    const figures = Array.isArray(drawn) ? drawn : [drawn]
    const arrows = figures.filter(figure => figure.type === 'polygon')
    const labels = figures.filter(figure => figure.type === 'text').map(figure => figure.attrs.text)
    const fill = convert({ dataIndex: candleIndex, value: 26003 })
    const wick = convert({ dataIndex: candleIndex, value: candles[candleIndex].high })
    return {
      trades: (marker.extendData.trades as { number: number; price: number }[]).map(({ number, price }) => ({ number, price })),
      labels,
      count: arrows.length,
      directions: arrows.map(({ attrs: { coordinates: [tip, shoulder] } }) => tip.y < shoulder.y ? 'up' : 'down'),
      colors: arrows.map(arrow => arrow.styles?.color),
      atFill: arrows.some(({ attrs: { coordinates: [tip] } }) => tip.x === fill.x && tip.y === fill.y),
      belowWick: fill.y > wick.y,
    }
  }, at)
  await expect.poll(readMarkers).toEqual({
    trades: [{ number: 1, price: 26003 }, { number: 2, price: 26003 }],
    labels: ['0.00', '#2', '#1'],
    count: 2, directions: ['down', 'up'], colors: ['#ff7f79a6', '#4fd49fa6'], atFill: true, belowWick: true,
  })
  await page.getByTestId('chart-host').getByText('设置', { exact: true }).locator('..').click()
  await page.getByText('交易标记样式', { exact: true }).click()
  await page.getByRole('switch', { name: '显示成交编号' }).click()
  await page.getByRole('slider', { name: '箭头透明度' }).press('End')
  await expect.poll(readMarkers).toMatchObject({ count: 0, labels: ['0.00'] })
  await page.locator('.klinecharts-pro-modal .close-icon').click()
  await page.getByRole('tab', { name: '账户流水', exact: true }).click()
  await expect(page.getByRole('tabpanel', { name: '账户流水' }).getByText('-5.7400 USD', { exact: true })).toHaveCount(2)
})
