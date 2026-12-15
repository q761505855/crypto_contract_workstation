import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { installViewportProbe } from './viewport-probe'
import { DEFAULT_TRADE_MARKER_STYLE } from '../src/chart/trade-overlay-preferences'
import { DEFAULT_SYMBOL, SUPPORTED_PERIODS } from '../src/chart/chart-config'
import type { MarketCandle } from '../src/market-data/models'
import { DEFAULT_TRADING_CONFIG, type ReplaySession } from '../src/replay/models'
import { SimulationEngine } from '../src/simulation/simulation-engine'

import { config, connectFixture } from './ctrader-fixture'
import { mockCloudConnection } from './cloud-connection-fixture'
import { DEFAULT_REPLAY_TRADING_DEFAULTS } from '../src/replay/trading-defaults'

const minute = 60_000

test('places a one-click limit order and a two-click fixed-risk limit order that fills after reload', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 50)
  await page.clock.setFixedTime(new Date(start + 10 * minute))
  await connectFixture(page)
  await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect(controls.getByRole('button', { name: '创建回放', exact: true })).toBeEnabled()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const inputTime = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), start)
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(inputTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await controls.getByLabel('步进周期', { exact: true }).selectOption('1m')

  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  const picker = page.getByTestId('limit-order-picker')
  const status = picker.locator('.fixed-risk-order-status')
  const pending = page.getByTestId('pending-limit-order')
  const selectPrice = async (price: number, click = true) => {
    const offset = await page.evaluate(value => {
      const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
      const point = coreChart.convertToPixel([{ value }], { paneId: 'candle_pane' })
      return (Array.isArray(point) ? point[0] : point).y!
    }, price)
    const box = (await picker.boundingBox())!
    const [x, y] = [box.x + box.width / 3, box.y + offset]
    await page.mouse.move(x, y)
    if (click) await page.mouse.click(x, y)
  }
  await order.getByRole('button', { name: '限价单', exact: true }).click()
  await order.getByRole('button', { name: '挂限价多单' }).click()
  await selectPrice(1.10065)
  await expect(status).toContainText('买入限价须低于当前价格')
  await selectPrice(1.10030)
  await expect(picker).toHaveCount(0)
  await page.getByRole('tab', { name: '挂单 (1)' }).click()
  await expect(pending).toContainText('1.1003')
  await pending.getByRole('button', { name: '撤单' }).click()
  await expect(pending).toHaveCount(0)

  await order.getByLabel('最大风险金额').fill('200')
  await order.getByRole('checkbox', { name: '固定止盈', exact: true }).check()
  await order.getByLabel('固定止盈比例').fill('1')
  await order.getByRole('button', { name: '固定风险开仓', exact: true }).click()
  await selectPrice(1.10040)
  await expect(status).toContainText('选择止损位')
  await expect(pending).toHaveCount(0)
  await selectPrice(1.10046)
  await expect(status).toContainText('多单止损须低于入场限价')
  await selectPrice(1.09999, false)
  await expect(status).toContainText('做多 4 手')
  await expect(status).toContainText('止盈 1.10081')
  await selectPrice(1.09999)
  await expect(picker).toHaveCount(0)
  await expect(pending).toContainText('1.10081 / 1.09999')
  await expect(page.getByRole('tab', { name: '持仓 (0)' })).toBeVisible()

  await page.reload()
  await page.getByRole('tab', { name: '挂单 (1)' }).click()
  await expect(pending).toContainText('1.10081 / 1.09999')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect(page.getByRole('tab', { name: '挂单 (0)' })).toBeVisible()
  await page.getByRole('tab', { name: '持仓 (1)' }).click()
  await expect(page.getByTestId('position-long')).toContainText('1.10081 / 1.09999')
  await expect(page.getByTestId('position-long')).toContainText('1.1002')
  await page.getByRole('tab', { name: '成交记录' }).click()
  await expect(page.getByText('限价开仓', { exact: true })).toBeVisible()
})

test('sizes fixed-risk orders from the main chart, moves the stop on adds, and restores protection', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 50)
  await page.clock.setFixedTime(new Date(start + 10 * minute))
  await connectFixture(page)
  await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect(controls.getByRole('button', { name: '创建回放', exact: true })).toBeEnabled()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const inputTime = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), start)
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(inputTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()

  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  const startPicking = order.getByRole('button', { name: '固定风险开仓', exact: true })
  const maxLoss = order.getByLabel('最大风险金额')
  const fixedProfit = order.getByRole('checkbox', { name: '固定止盈', exact: true })
  const picker = page.getByTestId('fixed-risk-order-picker')
  const status = picker.locator('.fixed-risk-order-status')
  const coordinatesAt = async (price: number) => {
    const offset = await page.evaluate(value => {
      const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
      const point = coreChart.convertToPixel([{ value }], { paneId: 'candle_pane' })
      return (Array.isArray(point) ? point[0] : point).y!
    }, price)
    const box = (await picker.boundingBox())!
    return { x: box.x + box.width / 3, y: box.y + offset }
  }
  const selectPrice = async (price: number, click = false) => {
    const { x, y } = await coordinatesAt(price)
    await page.mouse.move(x, y)
    if (click) await page.mouse.click(x, y)
  }
  await expect(startPicking).toBeDisabled()
  await maxLoss.fill('0')
  await expect(startPicking).toBeDisabled()
  await maxLoss.fill('1')
  await startPicking.click()
  await selectPrice(1.10010, true)
  await expect(status).toContainText('最大风险金额不足以开 1 手')
  await expect(page.getByTestId('position-long')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(picker).toHaveCount(0)

  await maxLoss.fill('150')
  await fixedProfit.check()
  await order.getByLabel('固定止盈比例').fill('0')
  await expect(startPicking).toBeDisabled()
  await order.getByLabel('固定止盈比例').fill('0.25')
  await startPicking.click()
  await selectPrice(1.10062)
  await expect(status).toContainText('做空')
  await selectPrice(1.10010)
  await expect(status).toContainText('做多 3 手')
  await expect(status).toContainText('本单预计亏损')
  await expect(status).toContainText('止盈 1.1006')
  await expect(picker.getByRole('button', { name: '取消选点' })).toBeVisible()
  await picker.getByRole('button', { name: '取消选点' }).click()
  await expect(picker).toHaveCount(0)
  await startPicking.click()
  await selectPrice(1.10010, true)
  const position = page.getByTestId('position-long')
  await expect(position).toContainText('1.1006 / 1.1001')
  await expect(picker).toHaveCount(0)

  await fixedProfit.uncheck()
  await startPicking.click()
  await selectPrice(1.10020, true)
  await expect(position).toContainText('1.1006 / 1.1002')
  await position.getByRole('button', { name: '详情', exact: true }).click()
  const details = page.getByRole('dialog', { name: '多仓 · 仓位详情' })
  await expect(details.getByText('手数', { exact: true }).locator('..')).toContainText('7')
  await details.getByRole('button', { name: '完成' }).click()

  await page.reload()
  await expect(position).toContainText('1.1006 / 1.1002')
  await expect(fixedProfit).not.toBeChecked()
  await expect(maxLoss).toHaveValue('')
  await fixedProfit.check()
  await expect(order.getByLabel('固定止盈比例')).toHaveValue('0.25')

  await page.setViewportSize({ width: 430, height: 860 })
  await page.getByRole('button', { name: /^下单/ }).click()
  await maxLoss.fill('100')
  await startPicking.click()
  await expect(order).toBeHidden()
  const touch = await page.context().newCDPSession(page)
  try {
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await coordinatesAt(1.10062)] })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const confirm = picker.getByRole('button', { name: '确认开仓' })
    await expect(confirm).toBeEnabled()
    await expect(status).toContainText('做空')
    await expect(page.getByTestId('position-short')).toHaveCount(0)
    await confirm.click()
    await expect(picker).toHaveCount(0)
    await page.getByRole('button', { name: /持仓 \(2\)/ }).click()
    await expect(page.getByTestId('position-short')).toContainText('1.10047 / 1.10062')
  } finally {
    await touch.detach()
  }
})

test('compares replay sessions with equal capital after restoring legacy records', async ({ page }) => {
  const start = Date.UTC(2026, 10, 19, 14)
  const currentTime = start + 86_400_000
  const makeSession = (id: string, name: string, initialBalance: string): ReplaySession => ({
    id, name, schemaVersion: 2, symbol: DEFAULT_SYMBOL, period: SUPPORTED_PERIODS[0],
    startTime: start, currentTime, endTime: currentTime + minute, currentIndex: 1, candleCount: 2,
    speed: 1, status: 'completed', active: false, hasTrades: true, createdAt: start, updatedAt: currentTime,
    tradingConfig: { ...DEFAULT_TRADING_CONFIG, initialBalance, feeRate: '0', slippageRate: '0' },
  })
  const candle = (openTime: number, price: string): MarketCandle => ({
    symbol: DEFAULT_SYMBOL.ticker, timeframe: '1m', openTime, closeTime: openTime + minute - 1,
    open: price, high: price, low: price, close: price, volume: '1', quoteVolume: price, tradeCount: 1,
    isClosed: true, source: 'binance',
  })
  const first = makeSession('winning', '等资金盈利会话', '1000')
  const second = makeSession('losing', '等资金亏损会话', '4000')
  const empty = { ...makeSession('empty', '等资金空白会话', '1000'), hasTrades: false }
  const winner = SimulationEngine.create(first)
  const loser = SimulationEngine.create(second)
  winner.open('long', { quantity: '5' }, candle(start, '100'))
  winner.closeAll('long', candle(start + minute, '120'))
  loser.open('long', { quantity: '20' }, candle(start, '100'))
  loser.closeAll('long', candle(currentTime, '90'))
  const simulation = winner.snapshot()
  const archive = {
    fileType: 'crypto-contract-workstation-backup', schemaVersion: 1, kind: 'session', exportedAt: currentTime,
    data: {
      sessions: [first, second, empty],
      simulations: [{ ...simulation, schemaVersion: 1, position: null, positions: undefined }, loser.snapshot()],
    },
  }

  await connectFixture(page)
  await page.goto('./')
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  page.once('dialog', prompt => prompt.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'replays.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await expect(page.getByTestId('backup-status')).toContainText('3 个会话，2 个模拟账户')
  await page.reload()
  await page.getByTestId('replay-controls').getByRole('button', { name: '会话管理', exact: true }).click()
  const manager = page.getByRole('dialog', { name: '会话管理' })
  await manager.getByLabel('备注', { exact: true }).fill('分析后继续编辑')
  await manager.getByRole('button', { name: '会话分析', exact: true }).click()
  const analysis = manager.getByRole('region', { name: '会话分析' })
  const analyze = analysis.getByRole('button', { name: '分析所选会话' })
  await expect(analyze).toBeDisabled()
  await manager.getByRole('checkbox', { name: /等资金盈利会话/ }).check()
  await manager.getByRole('searchbox', { name: '搜索会话' }).fill('亏损')
  await manager.getByRole('button', { name: '勾选可见会话', exact: true }).click()
  await analyze.click()
  const metric = (name: string) => analysis.locator('.review-metric').filter({ has: page.getByText(name, { exact: true }) }).locator('dd').first()
  await expect(metric('已入账收益率')).toHaveText('2.50%')
  await expect(metric('盈利因子')).toHaveText('2.00')
  await expect(metric('胜率')).toHaveText('50.00%')
  await expect(metric('盈亏比')).toHaveText('2.00 : 1')
  await expect(metric('年化夏普比率')).toHaveText('4.79')
  await expect(metric('平均开仓敞口')).toHaveText('50.00%')
  await expect(analysis.getByRole('slider', { name: '标准化余额曲线' })).toHaveAttribute('aria-valuetext', /10,250\.00 点/)
  await analysis.getByRole('button', { name: '回撤', exact: true }).click()
  await expect(analysis.getByRole('slider', { name: '回撤曲线' })).toHaveAttribute('aria-valuetext', /-2\.381%/)
  await analysis.getByLabel('查看').selectOption('losing')
  await expect(metric('已入账收益率')).toHaveText('-5.00%')

  await page.setViewportSize({ width: 390, height: 844 })
  await manager.getByRole('searchbox').fill('')
  await manager.getByRole('checkbox', { name: /等资金空白会话/ }).check()
  await analyze.click()
  await expect(analysis.getByRole('status')).toHaveText('已分析 2 / 3 个会话')
  await expect(analysis.getByRole('row', { name: /等资金空白会话/ })).toContainText('无成交')
  await expect(metric('已入账收益率')).toHaveText('2.50%')
  await manager.getByRole('button', { name: '返回会话详情' }).click()
  await expect(manager.getByLabel('备注', { exact: true })).toHaveValue('分析后继续编辑')
})

test('backs up replay trades on exit and catches up after reopening before cross-device recovery', async ({ page, browser }) => {
  test.setTimeout(45_000)
  const now = Date.UTC(2026, 10, 20, 15, 0, 30)
  const start = Date.UTC(2026, 10, 20, 14, 55)
  const root = 'projects/crypto-contract-workstation/experiments/ctrader'
  const blobs = new Map<string, Buffer>()
  const trees = new Map<string, Map<string, Buffer>>([['tree-0', new Map()]])
  const commits = new Map([['head-0', 'tree-0']])
  let head = 'head-0'
  const github = async (target: Page) => {
    await target.clock.install({ time: now })
    await connectFixture(target)
    const headers = { 'access-control-allow-origin': '*' }
    await target.route('**/cloud-connection.json', route => route.fulfill({ headers, json: mockCloudConnection }))
    await target.route('https://api.github.com/**', route => {
      const request = route.request()
      const url = new URL(request.url())
      const path = url.pathname.replace(/^\/repos\/[^/]+\/[^/]+/, '')
      const current = request.method() === 'GET'
      if (current && path.startsWith('/git/ref/heads/')) return route.fulfill({ headers, json: { object: { sha: head } } })
      if (current && path.startsWith('/git/commits/')) return route.fulfill({ headers, json: { tree: { sha: commits.get(path.split('/').at(-1)!) } } })
      if (current && path.startsWith('/contents/')) {
        const file = path.slice('/contents/'.length)
        const data = trees.get(commits.get(url.searchParams.get('ref') ?? head)!)?.get(file)
        return data ? route.fulfill({ headers, json: { type: 'file', path: file, sha: 'mock-file', encoding: 'base64', content: data.toString('base64') } })
          : route.fulfill({ headers, status: 404 })
      }
      if (path === '/git/blobs') {
        const data = Buffer.from(request.postDataJSON().content, 'base64')
        const sha = createHash('sha256').update(data).digest('hex')
        blobs.set(sha, data)
        return route.fulfill({ headers, json: { sha } })
      }
      if (path === '/git/trees') {
        const { base_tree, tree } = request.postDataJSON() as { base_tree: string; tree: { path: string; sha: string | null }[] }
        const next = new Map(trees.get(base_tree))
        for (const item of tree) {
          expect(item.path.startsWith(`${root}/`)).toBe(true)
          if (item.sha === null) next.delete(item.path)
          else next.set(item.path, blobs.get(item.sha)!)
        }
        const sha = `tree-${trees.size}`
        trees.set(sha, next)
        return route.fulfill({ headers, json: { sha } })
      }
      if (path === '/git/commits') {
        const { parents, tree } = request.postDataJSON()
        expect(parents).toEqual([head])
        const sha = `head-${commits.size}`
        commits.set(sha, tree)
        return route.fulfill({ headers, json: { sha } })
      }
      if (path.startsWith('/git/refs/heads/')) {
        expect(request.postDataJSON().force).toBe(false)
        head = request.postDataJSON().sha
        return route.fulfill({ headers, json: { object: { sha: head } } })
      }
      return route.fulfill({ headers, status: 404 })
    })
  }
  const openManager = (target: Page) => target.getByTestId('replay-controls').getByRole('button', { name: '会话管理', exact: true }).click()
  const currentFiles = () => trees.get(commits.get(head)!)!
  const readCloudFile = (folder: 'sessions' | 'trades') => {
    const file = [...currentFiles()].find(([path]) => path.startsWith(`${root}/${folder}/`))?.[1]
    return file && JSON.parse(file.toString())
  }
  await github(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  const time = await page.evaluate(timestamp => {
    const offset = new Date(timestamp).getTimezoneOffset()
    return new Date(timestamp - offset * 60_000).toISOString().slice(0, 16)
  }, start)
  await locate.getByLabel('图表跳转时间').fill(time)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(time.replace('T', ' '))
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  const setup = page.getByRole('dialog', { name: '回放会话设置' })
  await expect(setup.getByLabel('杠杆倍率（×）')).toHaveValue('200')
  await setup.getByLabel('初始资金').fill('25000.50')
  await setup.getByLabel('杠杆倍率（×）').fill('150')
  await setup.getByLabel('额外模拟滑点率').fill('0.001')
  await setup.getByRole('button', { name: '应用设置', exact: true }).click()
  await expect.poll(() => {
    const file = currentFiles().get(`${root}/config/preferences.json`)
    return file && JSON.parse(file.toString()).replayTradingDefaults?.sources.ctrader
  }).toEqual({ initialBalance: '25000.50', slippageRate: '0.001', leverageOverrides: [{ symbol: 'EURUSD', value: 150 }] })
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  const order = page.getByRole('complementary', { name: '模拟下单面板' })
  await order.getByRole('checkbox', { name: '固定止盈', exact: true }).check()
  await order.getByLabel('固定止盈比例').fill('1.5')
  await expect.poll(() => {
    const file = currentFiles().get(`${root}/config/preferences.json`)
    return file && JSON.parse(file.toString()).fixedRiskOrder
  }).toEqual({ takeProfitEnabled: true, takeProfitRatio: '1.5' })
  await openManager(page)
  const manager = page.getByRole('dialog', { name: '会话管理' })
  await manager.getByLabel('会话名称').fill('跨设备模拟记录')
  await manager.getByLabel('备注', { exact: true }).fill('用于核对持仓的回放')
  await manager.getByRole('button', { name: '保存名称和备注' }).click()
  page.once('dialog', dialog => dialog.accept())
  await manager.getByRole('button', { name: '保存到云端' }).click()
  await expect(manager.getByText('回放与模拟交易已保存到云端')).toBeVisible()
  expect([...currentFiles().keys()].some(path => path.startsWith(`${root}/sessions/`))).toBe(true)
  expect(readCloudFile('sessions').tradingConfig).toMatchObject({ initialBalance: '25000.50', slippageRate: '0.001', leverage: 150 })
  await manager.getByRole('button', { name: '关闭会话管理' }).click()

  await page.getByRole('button', { name: '开多', exact: true }).click()
  await expect(page.getByTestId('position-long')).toBeVisible()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    window.dispatchEvent(new Event('online'))
  })
  await page.clock.fastForward(6_000)
  expect(readCloudFile('trades')?.trades ?? []).toHaveLength(0)
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  await page.getByRole('button', { name: '结束会话', exact: true }).click()
  await expect(page.getByTestId('live-workspace')).toBeVisible()
  await expect.poll(() => readCloudFile('trades')?.trades.length).toBe(1)
  expect(readCloudFile('sessions').active).toBe(false)

  await openManager(page)
  await manager.getByLabel('备注', { exact: true }).fill('关页后补传的备注')
  await manager.getByRole('button', { name: '保存名称和备注' }).click()
  await expect(manager.getByLabel('备注', { exact: true })).toBeEnabled()
  await expect(manager.getByRole('button', { name: '保存名称和备注' })).toBeDisabled()
  expect(readCloudFile('sessions').notes).toBe('用于核对持仓的回放')
  await page.reload()
  await expect.poll(() => readCloudFile('sessions').notes).toBe('关页后补传的备注')

  const fresh = await browser.newContext()
  try {
    const other = await fresh.newPage()
    await github(other)
    await other.goto(page.url())
    await other.getByTestId('replay-controls').getByRole('button', { name: '回放设置', exact: true }).click()
    const restoredSetup = other.getByRole('dialog', { name: '回放会话设置' })
    await expect(restoredSetup.getByLabel('初始资金')).toHaveValue('25000.50')
    await expect(restoredSetup.getByLabel('杠杆倍率（×）')).toHaveValue('150')
    await expect(restoredSetup.getByLabel('额外模拟滑点率')).toHaveValue('0.001')
    await restoredSetup.getByRole('button', { name: '关闭回放会话设置' }).click()
    await openManager(other)
    const restored = other.getByRole('dialog', { name: '会话管理' })
    await expect(restored.getByText('暂无回放会话。')).toBeVisible()
    await restored.getByRole('button', { name: '查看云端会话' }).click()
    await expect(restored.getByLabel('云端会话').locator('option')).toContainText('跨设备模拟记录')
    await restored.getByRole('button', { name: '恢复到本机' }).click()
    await expect(restored.getByLabel('备注', { exact: true })).toHaveValue('关页后补传的备注')
    await restored.getByRole('button', { name: '加载会话' }).click()
    await expect(other.getByTestId('position-long')).toBeVisible()
    await expect(other.getByRole('checkbox', { name: '固定止盈', exact: true })).toBeChecked()
    await expect(other.getByLabel('固定止盈比例')).toHaveValue('1.5')
  } finally {
    await fresh.close().catch(() => undefined)
  }
})

test('loads and streams 15s candles and keeps the shortcut after reload', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 45)
  await page.clock.setFixedTime(start + 34_000)
  const { messages, pushSpot } = await connectFixture(page, false, {
    initialQuote: false,
    ticks: [
      { timestamp: start + 1_000, price: 110000 },
      { timestamp: start + 14_999, price: 110070 },
      { timestamp: start + 15_000, price: 110040 },
      { timestamp: start + 31_000, price: 110060 },
    ],
  })
  const chart = await installViewportProbe(page)
  await page.goto('./')
  await expect(page.locator('.candle-summary')).toBeVisible()
  await expect.poll(async () => (await chart()).last?.close).toBe(1.1005)
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '固定周期 15s', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 15s', exact: true }).click()
  await expect.poll(async () => (await chart()).last).toMatchObject({ timestamp: start + 30_000, close: 1.1006, volume: 1 })
  expect((await chart()).previous).toMatchObject({ timestamp: start + 15_000, open: 1.1004, close: 1.1004, volume: 1 })
  await expect(page.getByLabel('最新 K 线')).toContainText(':45:30')
  expect(messages.some(message => message.type === 2145)).toBe(true)

  pushSpot({ timestamp: start + 34_000, bid: 110080 })
  await expect.poll(async () => (await chart()).last?.close).toBe(1.1008)
  await page.clock.setFixedTime(start + 45_000)
  pushSpot({ timestamp: start + 45_000, bid: 110100 })
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(start + 45_000)
  expect((await chart()).previous).toMatchObject({ timestamp: start + 30_000, ctraderClosed: true })

  await page.reload()
  const shortcut = page.getByRole('button', { name: '快捷周期 15s', exact: true })
  await expect(shortcut).toBeVisible()
  await shortcut.click()
  await expect.poll(async () => (await chart()).period).toBe('15s')
})

test('gives main and subpane indicator buttons priority over overlapping drawings', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 14, 45, 30)
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 180 * 15 * minute })
  await page.addInitScript(() => {
    localStorage.setItem('crypto-contract-workstation:ctrader:chart.indicators.v1', JSON.stringify({
      schemaVersion: 1,
      main: [{ name: 'MA', calcParams: [5], visible: true, styles: null }],
      sub: [{ indicators: [{ name: 'MACD', calcParams: [12, 26, 9], visible: true, styles: null }] }],
    }))
    const gears = new Map<string, { x: number; y: number }>()
    Object.assign(window, { indicatorGears: gears })
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...width) {
      const paneId = this.canvas.closest('[data-pane-id]')?.getAttribute('data-pane-id')
      if (paneId && text === '\ue902') {
        const point = new DOMPoint(x, y).matrixTransform(this.getTransform())
        const rect = this.canvas.getBoundingClientRect()
        gears.set(paneId, { x: rect.left + point.x / devicePixelRatio + 3, y: rect.top + point.y / devicePixelRatio + 3 })
      }
      fillText.call(this, text, x, y, ...width)
    }
  })
  await installViewportProbe(page)
  await page.goto('./')
  const gearPaneIds = () => page.evaluate(() =>
    [...(window as unknown as { indicatorGears: Map<string, unknown> }).indicatorGears.keys()])
  const settlePaint = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  await expect.poll(gearPaneIds).toHaveLength(2)
  await page.evaluate(async () => { await document.fonts.ready })
  await settlePaint()
  const settings = page.locator('.klinecharts-pro-indicator-setting-modal-content')
  for (const paneId of await gearPaneIds()) {
    const { outside, id } = await page.evaluate(paneId => {
      const { __viewportTestAdapter: { coreChart }, indicatorGears } = window as unknown as {
        __viewportTestAdapter: { coreChart: import('klinecharts').Chart }
        indicatorGears: Map<string, { x: number; y: number }>
      }
      const gear = indicatorGears.get(paneId)!
      const bounds = coreChart.getDom(paneId, 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect()
      const coordinate = { x: gear.x - bounds.left, y: gear.y - bounds.top }
      const point = coreChart.convertFromPixel(coordinate, { paneId }) as import('klinecharts').Point
      const id = coreChart.createOverlay({ name: 'horizontalStraightLine', groupId: 'indicator-test', points: [point],
        onClick: () => { Object.assign(window, { indicatorTestDrawingClick: paneId }); return false },
        onPressedMoveStart: () => { Object.assign(window, { indicatorTestDrawingPress: paneId }); return false },
      }, paneId) as string
      return { outside: { x: bounds.left + bounds.width * 0.7, y: gear.y }, id }
    }, paneId)
    expect(id).toBeTruthy()
    await settlePaint()
    await page.mouse.click(outside.x, outside.y)
    const drawingEvent = (key: 'indicatorTestDrawingClick' | 'indicatorTestDrawingPress') => page.evaluate(key => Reflect.get(window, key), key)
    await expect.poll(() => drawingEvent('indicatorTestDrawingClick')).toBe(paneId)
    expect(await drawingEvent('indicatorTestDrawingPress')).toBe(paneId)
    await page.evaluate(() => { Reflect.deleteProperty(window, 'indicatorTestDrawingPress') })

    await settlePaint()
    const gear = await page.evaluate(paneId =>
      (window as unknown as { indicatorGears: Map<string, { x: number; y: number }> }).indicatorGears.get(paneId)!, paneId)
    const cursorAt = (point: typeof gear) => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor, point)
    await page.mouse.move(gear.x, gear.y)
    await expect.poll(() => cursorAt(gear), { timeout: 2_000 }).toBe('pointer')
    await page.mouse.move(outside.x, outside.y)
    await expect.poll(() => cursorAt(outside)).toBe('crosshair')
    await page.mouse.move(gear.x, gear.y)
    await page.mouse.click(gear.x, gear.y)
    await expect(settings).toBeVisible({ timeout: 2_000 })
    expect(await drawingEvent('indicatorTestDrawingPress')).toBeUndefined()
    await page.getByText('确定', { exact: true }).click()
    await expect(settings).toBeHidden()
  }
})

test('draws, edits and restores long and short risk/reward measurements', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 14, 45, 30)
  await page.clock.install({ time: now })
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 180 * 15 * minute })
  const probe = await installViewportProbe(page)
  await page.addInitScript(() => {
    const drawText = CanvasRenderingContext2D.prototype.fillText
    const labels = new Set<string>()
    Object.assign(window, { riskRewardLabels: labels })
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...width) {
      if (text.includes('盈亏比')) labels.add(text)
      drawText.call(this, text, x, y, ...width)
    }
  })
  await page.goto('./')
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(async () => (await probe()).timestamps.length).toBeGreaterThan(0)
  const tool = page.locator('.klinecharts-pro-drawing-bar').getByRole('button', { name: '盈亏比', exact: true })
  const choose = async (side: '做多' | '做空') => {
    await tool.click()
    await page.getByRole('button', { name: `${side}盈亏比`, exact: true }).click()
    await expect(page.getByText(`${side} · 在 K 线主图依次点击入场、止损、止盈`)).toBeVisible()
  }
  const drawings = () => page.evaluate(() => {
    const raw = localStorage.getItem('crypto-contract-workstation:ctrader:chart.drawings.v1')
    return raw ? (JSON.parse(raw).local.drawings as import('../src/chart/drawings').ChartDrawing[]) : []
  })
  const bounds = await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect().toJSON()
  })
  const click = (x: number, y: number) => page.mouse.click(bounds.left + bounds.width * x, bounds.top + bounds.height * y)

  await choose('做多')
  await click(0.25, 0.5)
  await page.keyboard.press('Escape')
  await expect(page.getByText(/依次点击入场/)).toHaveCount(0)
  expect(await drawings()).toEqual([])
  await page.clock.fastForward(550)

  await choose('做多')
  await click(0.25, 0.5)
  await click(0.4, 0.38)
  await click(0.42, 0.18)
  await expect(page.getByText('做多需要止损价低于入场价，止盈价高于入场价')).toBeVisible()
  expect(await drawings()).toEqual([])

  await choose('做多')
  await click(0.25, 0.5)
  await click(0.4, 0.68)
  await click(0.42, 0.18)
  await expect.poll(drawings, { timeout: 3000 }).toHaveLength(1)
  const [long] = await drawings()
  expect(long.name).toBe('riskRewardLong')
  expect(long.points[1].value).toBeLessThan(long.points[0].value)
  expect(long.points[2].value).toBeGreaterThan(long.points[0].value)
  const [entryPrice, stopPrice, targetPrice] = long.points.map(point => point.value)
  const ratio = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format((targetPrice - entryPrice) / (entryPrice - stopPrice))
  await expect.poll(() => page.evaluate(() => [...(window as unknown as { riskRewardLabels: Set<string> }).riskRewardLabels]))
    .toEqual(expect.arrayContaining([expect.stringContaining(`盈亏比 ${ratio} : 1`)]))
  await page.clock.fastForward(550)

  await choose('做空')
  await click(0.59, 0.5)
  await click(0.76, 0.36)
  await click(0.78, 0.82)
  await expect.poll(drawings).toHaveLength(2)
  const short = (await drawings()).find(drawing => drawing.name === 'riskRewardShort')!
  expect(short.points[1].value).toBeGreaterThan(short.points[0].value)
  expect(short.points[2].value).toBeLessThan(short.points[0].value)

  const targetPosition = () => page.evaluate(id => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const anchor = coreChart.getOverlayById(id)!.points[2]
    return coreChart.convertToPixel(anchor, { paneId: 'candle_pane' }) as { x: number; y: number }
  }, short.id)
  const target = await targetPosition()
  const x = bounds.left + target.x
  const y = bounds.top + target.y
  await page.mouse.click(x, y)
  await page.clock.fastForward(550)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 25, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await drawings()).find(drawing => drawing.id === short.id)?.points[2].value).toBeGreaterThan(short.points[2].value)
  const adjusted = await targetPosition()
  await page.mouse.move(bounds.left + adjusted.x, bounds.top + adjusted.y)
  await page.mouse.down()
  await page.mouse.move(bounds.left + adjusted.x, bounds.top + bounds.height * 0.25, { steps: 5 })
  await page.mouse.up()
  await expect.poll(targetPosition).toEqual(adjusted)
  await page.reload()
  await expect.poll(() => page.evaluate(id => {
    const adapter = (window as unknown as { __viewportTestAdapter?: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return adapter?.coreChart.getOverlayById(id)?.points.length
  }, short.id)).toBe(3)
})

test('previews fixed losses, shows lots to two decimals and restores its settings', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 14, 45, 30)
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 180 * 15 * minute })
  const probe = await installViewportProbe(page)
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...width) {
      if (text.startsWith('参考下单 ')) Reflect.set(window, 'fixedLossLabel', text)
      fillText.call(this, text, x, y, ...width)
    }
  })
  await page.goto('./')
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(async () => (await probe()).timestamps.length).toBeGreaterThan(0)
  const dialog = page.getByRole('dialog', { name: '盈亏比设置' })
  const openSettings = async () => {
    await page.getByText('指标', { exact: true }).click()
    await page.locator('.klinecharts-pro-indicator-modal-list').getByRole('button', { name: '盈亏比设置' }).click()
    await expect(dialog).toBeVisible()
  }
  const mode = dialog.getByLabel('计算模式')
  const capital = dialog.getByLabel(/账户资金/)
  const percent = dialog.getByLabel(/亏损百分比/)
  const lossAmount = dialog.getByLabel('亏损额', { exact: true })
  const save = dialog.getByRole('button', { name: '保存' })
  await openSettings()
  await expect(mode).toHaveValue('ratio')
  await mode.selectOption('fixed-loss')
  await expect(dialog.getByLabel('账户资金（USD）')).toBeVisible()
  await expect(dialog.getByRole('spinbutton')).toHaveCount(2)
  await expect(dialog.getByRole('combobox')).toHaveCount(1)
  await expect(lossAmount).toHaveText('—')
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('账户资金必须大于 0')
  await capital.fill('2500')
  await percent.fill('101')
  await expect(lossAmount).toHaveText('—')
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('不超过 100%')
  await percent.fill('1.25')
  await expect(lossAmount).toHaveText('31.25 USD')
  await capital.fill('25000')
  await expect(lossAmount).toHaveText('312.5 USD')
  await save.click()
  await expect(dialog).toBeHidden()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })

  const bounds = await page.evaluate(() => {
    const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
    return coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect().toJSON()
  })
  const click = (x: number, y: number) => page.mouse.click(bounds.left + bounds.width * x, bounds.top + bounds.height * y)
  const label = () => page.evaluate(() => Reflect.get(window, 'fixedLossLabel') as string | undefined)
  await page.locator('.klinecharts-pro-drawing-bar').getByRole('button', { name: '盈亏比', exact: true }).click()
  await page.getByRole('button', { name: '做多盈亏比', exact: true }).click()
  await click(0.25, 0.5)
  await click(0.4, 0.68)
  await expect.poll(label).toMatch(/^参考下单 \d+\.\d{2} 手 · 固定亏损 312\.5 USD（1\.25%）$/)
  await click(0.42, 0.18)
  const chartPoints = () => page.evaluate(() => {
    const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
    const { local } = JSON.parse(localStorage.getItem('crypto-contract-workstation:ctrader:chart.drawings.v1') ?? '{}')
    const id = local?.drawings[0]?.id
    const overlay = id && coreChart.getOverlayById(id)
    if (!overlay) return null
    const { x, y } = coreChart.convertToPixel(overlay.points[1], { paneId: 'candle_pane' }) as { x: number; y: number }
    return { x, y, entry: Number(overlay.points[0].value?.toFixed(5)), stop: Number(overlay.points[1].value?.toFixed(5)) }
  })
  const lots = async () => (await label())?.match(/^参考下单 (\S+) 手/)?.[1]
  await expect.poll(chartPoints).not.toBeNull()
  const initial = (await chartPoints())!
  await expect.poll(lots).toBe((312.5 / ((initial.entry - initial.stop) * 100000)).toFixed(2))
  const stopX = bounds.left + initial.x
  const stopY = bounds.top + initial.y
  await page.mouse.click(stopX, stopY)
  await page.mouse.move(stopX, stopY)
  await page.mouse.down()
  await page.mouse.move(stopX, stopY + 19, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await chartPoints())?.stop).toBeLessThan(initial.stop)
  const revised = (await chartPoints())!
  await expect.poll(lots).toBe((312.5 / ((revised.entry - revised.stop) * 100000)).toFixed(2))

  await page.reload()
  await expect.poll(label).toContain('固定亏损 312.5 USD（1.25%）')
  await openSettings()
  await expect(mode).toHaveValue('fixed-loss')
  await expect(capital).toHaveValue('25000')
  await expect(percent).toHaveValue('1.25')
  await expect(lossAmount).toHaveText('312.5 USD')
  await dialog.getByRole('button', { name: '取消' }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出应用配置' }).click(),
  ])
  const archive = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(archive.data.preferences.riskReward).toEqual({
    mode: 'fixed-loss-percent', percentage: { capital: 25000, percent: 1.25 },
  })
  archive.data.preferences.riskReward.percentage = { capital: 1000, percent: 1.45 }
  page.once('dialog', prompt => prompt.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'risk-reward-preferences.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await page.reload()
  await expect.poll(label).toContain('固定亏损 14.5 USD（1.45%）')
  await openSettings()
  await expect(mode).toHaveValue('fixed-loss')
  await expect(capital).toHaveValue('1000')
  await expect(percent).toHaveValue('1.45')
  await expect(lossAmount).toHaveText('14.5 USD')
})

test('edits, locks, unlocks and deletes a selected drawing', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 14, 45, 30)
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 180 * 15 * minute })
  const probe = await installViewportProbe(page)
  await page.goto('./')
  await expect(page.getByTestId('chart-host').locator('canvas').first()).toBeVisible()
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(async () => (await probe()).timestamps.length).toBeGreaterThan(0)

  const id = await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return coreChart.createOverlay({ name: 'horizontalStraightLine' }) as string
  })
  expect(id).toMatch(/^drawing-/)
  const detail = () => page.evaluate(id => {
    const adapter = (window as unknown as { __viewportTestAdapter?: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    if (!adapter) return null
    const { coreChart } = adapter
    const drawing = coreChart.getOverlayById(id)
    const bounds = coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect()
    const point = drawing?.points[0]
    const x = bounds.left + Math.round(bounds.width * 0.67)
    const y = point ? bounds.top + (coreChart.convertToPixel(point, { paneId: 'candle_pane' }) as { y: number }).y
      : bounds.top + Math.round(bounds.height * 0.55)
    return { x, y, exists: !!drawing, value: point?.value, locked: drawing?.lock, style: drawing?.styles?.line }
  }, id)

  const start = (await detail())!
  await page.mouse.click(start.x, start.y)
  const toolbar = page.getByRole('group', { name: '选中绘图控制栏' })
  await expect(toolbar).toBeVisible()
  await toolbar.getByLabel('绘图颜色').fill('#ff5533')
  await toolbar.getByLabel('绘图线宽').selectOption('3')
  await toolbar.getByLabel('绘图线型').selectOption('dashed')
  await toolbar.getByRole('button', { name: '锁定绘图', exact: true }).click()
  await expect.poll(detail).toMatchObject({ locked: true, style: { color: '#ff5533', size: 3, style: 'dashed' } })

  await page.reload()
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(detail).toMatchObject({ locked: true, style: { color: '#ff5533', size: 3, style: 'dashed' } })
  await expect(toolbar).toHaveCount(0)
  const locked = (await detail())!
  const latest = (await probe()).rightmost!
  await page.mouse.move(locked.x, locked.y)
  await page.mouse.down()
  await expect(toolbar).toHaveCount(0)
  await page.mouse.move(locked.x + 180, locked.y, { steps: 6 })
  await page.mouse.up()
  await expect.poll(async () => (await probe()).rightmost ?? latest, { timeout: 3_000 }).toBeLessThan(latest)
  await expect(toolbar).toHaveCount(0)
  expect((await detail())?.value).toBe(locked.value)

  const restored = (await detail())!
  await page.mouse.click(restored.x, restored.y)
  await expect(toolbar.getByRole('button', { name: '解锁绘图', exact: true })).toBeEnabled()
  const drag = async () => {
    await page.mouse.move(restored.x, restored.y)
    await page.mouse.down()
    await page.mouse.move(restored.x, restored.y + 25, { steps: 5 })
    await page.mouse.up()
  }
  await drag()
  expect((await detail())?.value).toBe(restored.value)
  await toolbar.getByRole('button', { name: '解锁绘图', exact: true }).click()
  await expect.poll(detail).toMatchObject({ locked: false })
  await drag()
  await expect.poll(async () => (await detail())?.value).not.toBe(restored.value)
  // Hit testing uses the overlay figures from the most recent canvas paint.
  await page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
  }))
  await page.mouse.click(restored.x, restored.y - 25)
  await expect(toolbar).toHaveCount(0)
  const moved = (await detail())!
  await page.mouse.click(moved.x, moved.y)
  await expect(toolbar).toBeVisible({ timeout: 3_000 })
  await toolbar.getByRole('button', { name: '删除绘图' }).click()
  await expect(toolbar).toHaveCount(0)
  await expect.poll(detail).toMatchObject({ exists: false })
})

test.describe('绘图触屏操作', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('draws a risk/reward measurement after reopening the mobile drawing bar', async ({ page }) => {
    await connectFixture(page)
    const probe = await installViewportProbe(page)
    await page.goto('./')
    await page.waitForFunction(() => '__viewportTestAdapter' in window)
    await expect.poll(async () => (await probe()).timestamps.length).toBeGreaterThan(0)
    const toggle = page.locator('.klinecharts-pro-period-bar .menu-container')
    const tool = page.locator('.klinecharts-pro-drawing-bar').getByRole('button', { name: '盈亏比', exact: true })
    await expect(tool).toHaveCount(0)
    await toggle.tap()
    await tool.tap()
    await expect(page.getByRole('button', { name: '做空盈亏比' })).toBeVisible()
    await toggle.tap()
    await expect(tool).toHaveCount(0)
    await toggle.tap()
    await tool.tap()
    await page.getByRole('button', { name: '做空盈亏比' }).tap()
    const bounds = await page.evaluate(() => {
      const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      return coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect().toJSON()
    })
    for (const [x, y] of [[0.3, 0.46], [0.55, 0.23], [0.55, 0.76]]) {
      await page.touchscreen.tap(bounds.left + bounds.width * x, bounds.top + bounds.height * y)
    }
    await expect.poll(() => page.evaluate(() => {
      const raw = localStorage.getItem('crypto-contract-workstation:ctrader:chart.drawings.v1')
      return raw ? JSON.parse(raw).local.drawings[0]?.name : undefined
    })).toBe('riskRewardShort')
  })

  test('拖过锁定绘图平移图表，轻点才选中', async ({ page }) => {
    const now = Date.UTC(2026, 10, 20, 14, 45, 30)
    const candleStart = now - 30_000
    await page.clock.setFixedTime(now)
    await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 180 * 15 * minute })
    const probe = await installViewportProbe(page)
    await page.addInitScript(timestamp => {
      const saved = { epoch: 'initial', drawings: [{ id: 'drawing-touch-locked',
        scope: 'live:CTRADER:EURUSD', name: 'horizontalStraightLine', locked: true,
        points: [{ timestamp, value: 1.10035 }] }] }
      localStorage.setItem('crypto-contract-workstation:ctrader:chart.drawings.v1', JSON.stringify({
        local: saved, base: saved, cloudBytes: null,
      }))
    }, candleStart)
    await page.goto('./')
    await page.waitForFunction(() => {
      const adapter = (window as unknown as { __viewportTestAdapter?: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      return adapter?.coreChart.getOverlayById('drawing-touch-locked')?.lock === true
    })
    const point = () => page.evaluate(() => {
      const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
      const bounds = coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.getBoundingClientRect()
      const anchor = coreChart.getOverlayById('drawing-touch-locked')!.points[0]
      const pixel = coreChart.convertToPixel(anchor, { paneId: 'candle_pane' }) as { y: number }
      return { x: Math.round(bounds.left + bounds.width * 0.28), y: Math.round(bounds.top + pixel.y), value: anchor.value }
    })
    const start = await point()
    const latest = (await probe()).rightmost!
    const toolbar = page.getByRole('group', { name: '选中绘图控制栏' })
    const client = await page.context().newCDPSession(page)
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: start.x, y: start.y }] })
    for (const dx of [20, 50, 90, 150]) {
      await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + dx, y: start.y }] })
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(async () => (await probe()).rightmost ?? latest, { timeout: 3_000 }).toBeLessThan(latest)
    await expect(toolbar).toHaveCount(0)

    const next = await point()
    expect(next.value).toBe(start.value)
    await page.touchscreen.tap(next.x, next.y)
    await expect(toolbar.getByRole('button', { name: '解锁绘图', exact: true })).toBeEnabled()
  })
})

test('loads cTrader native intervals and keeps cloud sync limited to application archives', async ({ page }) => {
  const { messages, legacyRequests } = await connectFixture(page)
  await page.goto('./')
  await expect(page.getByRole('contentinfo')).toContainText('EURUSD')
  await expect.poll(() => messages.some(message => message.type === 2137)).toBe(true)
  const chart = page.getByTestId('chart-host')
  await expect(chart.locator('canvas').first()).toBeVisible()
  await expect(chart.locator('.klinecharts-pro-watermark svg')).toHaveCount(0)
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await expect(page.getByRole('button', { name: '选择周期 2h', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '选择周期 2m', exact: true }).click()
  await expect.poll(() => messages.some(message => message.type === 2137 && message.period === 2)).toBe(true)
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const drawer = page.getByTestId('data-manager')
  await expect(drawer.getByRole('heading', { name: '交易对与周期' })).toHaveCount(0)
  await expect(drawer.getByRole('heading', { name: '图表绘图存档' })).toBeVisible()
  await expect(drawer.getByRole('button', { name: '下载历史数据' })).toHaveCount(0)
  await expect(page.getByRole('checkbox', { name: '历史行情' })).toHaveCount(0)
  await expect(page.getByTestId('backup-sync-panel')).toContainText('projects/crypto-contract-workstation/experiments/ctrader')
  const catalogRequests = () => messages.filter(message => message.type === 2114).length
  const initialCatalogRequests = catalogRequests()
  const refresh = drawer.getByRole('button', { name: '刷新品种列表', exact: true })
  await refresh.click()
  await expect.poll(catalogRequests).toBe(initialCatalogRequests + 1)
  await expect(refresh).toBeEnabled()
  await drawer.getByTestId('close-data-manager').click()

  const symbolButton = page.locator('.klinecharts-pro-period-bar .symbol')
  const picker = page.getByTestId('symbol-picker')
  await symbolButton.click()
  await picker.getByRole('tab', { name: '全部' }).click()
  await picker.getByRole('textbox', { name: '搜索交易对' }).fill('XAUUSD')
  await picker.getByRole('button', { name: '收藏 XAUUSD', exact: true }).click()
  await picker.getByRole('button', { name: '选择 XAUUSD', exact: true }).click()
  await expect.poll(() => messages.some(message => message.type === 2137 && message.period === 2 && message.symbolId === 11)).toBe(true)
  await expect(page.getByRole('contentinfo')).toContainText('XAUUSD')
  await page.reload()
  await expect(page.getByRole('contentinfo')).toContainText('XAUUSD')
  await symbolButton.click()
  await expect(picker.getByRole('button', { name: '取消收藏 XAUUSD', exact: true })).toBeVisible()
  expect(legacyRequests).toEqual([])
})

test('remembers the account on reload and switches accounts from the tools menu', async ({ page }) => {
  const { messages, disconnect } = await connectFixture(page, true)
  await page.goto('./')
  const picker = page.getByRole('dialog', { name: '选择 cTrader 账户' })
  const tools = page.getByRole('button', { name: '工具', exact: true })
  await expect(picker).toBeVisible()
  const accounts = picker.getByRole('combobox', { name: 'cTrader 账户', exact: true })
  await expect(accounts.getByRole('option', { name: /真实账户.*2019/ })).toHaveCount(1)
  expect(messages.some(message => message.type === 2102 || message.type === 2137)).toBe(false)
  await accounts.press('Escape')
  await expect(picker).toBeHidden()
  await tools.click()
  await page.getByRole('button', { name: '选择 cTrader 账户', exact: true }).click()
  await accounts.selectOption('demo:18')
  await picker.getByRole('button', { name: '连接账户' }).click()
  await expect(picker).toBeHidden()
  await expect.poll(() => messages.find(message => message.type === 2137)?.accountId).toBe(18)

  await expect.poll(() => messages.some(message => message.type === 2135 && message.accountId === 18)).toBe(true)
  disconnect()
  await expect.poll(() => messages.filter(message => message.type === 2102).map(message => message.accountId)).toEqual([18, 18])
  await expect(picker).toBeHidden()

  await page.reload()
  await expect.poll(() => messages.filter(message => message.type === 2102).map(message => message.accountId)).toEqual([18, 18, 18])
  await expect(picker).toBeHidden()
  const switchAccount = page.getByRole('button', { name: '切换账户', exact: true })
  await expect(switchAccount).toBeHidden()
  await tools.click()
  await switchAccount.click()
  const switchDialog = page.getByRole('dialog', { name: '切换 cTrader 账户' })
  const alternatives = switchDialog.getByRole('combobox', { name: 'cTrader 账户', exact: true })
  await expect(alternatives).toHaveValue('demo:18')
  await alternatives.selectOption('live:19')
  await switchDialog.getByRole('button', { name: '连接账户' }).click()
  await expect.poll(() => messages.filter(message => message.type === 2137).at(-1)).toMatchObject({ live: true, accountId: 19 })
  await expect(switchDialog).toBeHidden()
})

test('asks for an account when the remembered preference is no longer authorized', async ({ page }) => {
  const { messages } = await connectFixture(page, true)
  await page.addInitScript(() => localStorage.setItem('crypto-contract-workstation:ctrader:marketData.ctraderAccount.v1', '"live:90"'))
  await page.goto('./')
  await expect(page.getByRole('dialog', { name: '选择 cTrader 账户' })).toBeVisible()
  expect(messages.some(message => message.type === 2102)).toBe(false)
})

test('switches from an unroutable demo account to live from the market status panel', async ({ page }) => {
  const { messages } = await connectFixture(page, true, { rejectedAccount: 18 })
  await page.addInitScript(() => {
    const key = 'crypto-contract-workstation:ctrader:marketData.ctraderAccount.v1'
    if (localStorage.getItem(key) === null) localStorage.setItem(key, '"demo:18"')
  })
  await page.goto('./')
  const liveStatus = page.getByTestId('live-status')
  await expect(liveStatus).toContainText('无法连接所选模拟账户（CANT_ROUTE_REQUEST）')
  expect(messages.filter(message => message.type === 2102).map(message => message.live)).toEqual([false])
  await liveStatus.getByRole('button', { name: '切换 cTrader 账户', exact: true }).click()
  const picker = page.getByRole('dialog', { name: '切换 cTrader 账户' })
  const accounts = picker.getByRole('combobox')
  await expect(accounts).toHaveValue('demo:18')
  await accounts.selectOption('live:19')
  await picker.getByRole('button', { name: '连接账户' }).click()
  await expect.poll(() => messages.find(message => message.type === 2137)).toMatchObject({ live: true, accountId: 19 })
  await expect(liveStatus).toContainText('已连接')
  await expect(liveStatus.getByRole('button', { name: '切换 cTrader 账户', exact: true })).toHaveCount(0)
})

test('authenticates a selected real account through the live endpoint', async ({ page }) => {
  const { messages } = await connectFixture(page, true)
  await page.goto('./')
  const picker = page.getByRole('dialog', { name: '选择 cTrader 账户' })
  await picker.getByRole('combobox', { name: 'cTrader 账户', exact: true }).selectOption('live:19')
  await picker.getByRole('button', { name: '连接账户' }).click()
  await expect.poll(() => messages.find(message => message.type === 2137)).toMatchObject({ live: true, accountId: 19 })
  expect(messages.filter(message => message.type === 2102)).toMatchObject([{ live: true, accountId: 19 }])
})

test('reloads native history after a live connection is restored', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 15, 0, 30)
  await page.clock.setFixedTime(new Date(start))
  const { messages, disconnect } = await connectFixture(page)
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(() => messages.some(message => message.type === 2135 && message.period === 1)).toBe(true)
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(start - 30_000)
  await page.clock.setFixedTime(new Date(start + 4 * minute))
  disconnect()
  await expect.poll(() => messages.filter(message => message.type === 2100).length).toBe(2)
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(start + 4 * minute - 30_000)
})

test('turns the candle hover details off in chart settings and remembers the choice', async ({ page }) => {
  const readChart = await installViewportProbe(page)
  await connectFixture(page)
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  const hoverCandle = async () => {
    const { rightmost } = await readChart()
    expect(rightmost).not.toBeNull()
    const x = await page.evaluate(timestamp => {
      const chart = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter.coreChart
      return (chart.convertToPixel({ timestamp: timestamp! }, { paneId: 'candle_pane' }) as { x: number }).x
    }, rightmost)
    const plot = (await page.getByLabel('最新 K 线').locator('..').boundingBox())!
    await page.mouse.move(plot.x + x, plot.y + plot.height / 2)
  }
  const details = page.getByLabel('选中 K 线')
  await hoverCandle()
  await expect(details).toBeVisible()
  const openSettings = () => page.locator('.klinecharts-pro-period-bar').getByText('设置', { exact: true }).locator('..').click()
  const toggle = page.getByRole('switch', { name: '悬浮 K 线详情' })
  await openSettings()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.locator('.klinecharts-pro-modal .close-icon').click()
  await hoverCandle()
  await expect(details).toBeHidden()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()

  const openDataManager = async () => {
    await page.getByRole('button', { name: '工具', exact: true }).click()
    await page.getByTestId('open-data-manager').click()
  }
  await openDataManager()
  const backupPanel = page.getByTestId('backup-sync-panel')
  const configDownload = page.waitForEvent('download')
  await backupPanel.getByRole('button', { name: '导出应用配置', exact: true }).click()
  const backupPath = await (await configDownload).path()
  expect(backupPath).not.toBeNull()
  await page.getByTestId('close-data-manager').click()

  await page.reload()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await hoverCandle()
  await expect(details).toBeHidden()
  await openSettings()
  await expect(toggle).not.toBeChecked()
  await page.locator('.klinecharts-pro-modal').getByRole('button', { name: '恢复默认', exact: true }).click()
  await hoverCandle()
  await expect(details).toBeVisible()

  await openDataManager()
  page.once('dialog', dialog => dialog.accept())
  await backupPanel.getByTestId('import-backup-file').setInputFiles(backupPath!)
  await expect(backupPanel.getByTestId('backup-status')).toContainText('刷新')
  await page.reload()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await hoverCandle()
  await expect(details).toBeHidden()
})

test('restores chart and replay settings from GitHub on startup and while the workspace is open', async ({ page }) => {
  await connectFixture(page)
  await installViewportProbe(page)
  const root = 'projects/crypto-contract-workstation/experiments/ctrader'
  const cloudFiles = (candleTransparency: number, candleUpColor: string,
    riskReward: import('../src/chart/risk-reward-preferences').RiskRewardPreferences, pinnedPeriods: string[], initialBalance: string,
    tradeMarkerStyle: typeof DEFAULT_TRADE_MARKER_STYLE, vwap: NonNullable<import('../src/chart/order-flow-preferences').OrderFlowPreferences['vwap']>,
    candleProfile: NonNullable<import('../src/chart/order-flow-preferences').OrderFlowPreferences['candleProfile']>,
    candleDownColor?: string) => {
    const defaults = DEFAULT_REPLAY_TRADING_DEFAULTS
    const replayTradingDefaults = { ...defaults, sources: { ...defaults.sources, ctrader: { ...defaults.sources.ctrader, initialBalance } } }
    const files = new Map([
      ['config/preferences.json', Buffer.from(JSON.stringify({
        schemaVersion: 1, binanceRestBaseUrl: 'https://fapi.binance.com', candleTransparency, candleUpColor, candleDownColor,
        riskReward, pinnedPeriods, replayTradingDefaults, tradeMarkerStyle,
        chartIndicators: { schemaVersion: 1, main: [
          { name: 'VWAP', calcParams: [], visible: true, styles: null },
          { name: 'REGRESSION_CHANNEL', calcParams: [6, candleTransparency === 0 ? 0 : 1.5],
            visible: candleTransparency !== 0, styles: { lines: [{ color: candleUpColor }] } },
          { name: 'LINEAR_REGRESSION', calcParams: [6, candleTransparency === 0 ? 'high' : 'close'],
            visible: candleTransparency !== 0, styles: { lines: [{ color: candleUpColor }] } },
        ],
          sub: [{ height: 110, indicators: [{ name: 'VOLUME_DELTA', calcParams: [], visible: true, styles: null }] }],
          orderFlow: { vwap, candleProfile } },
      }))],
      ['config/favorites.json', Buffer.from(JSON.stringify({ schemaVersion: 1, favoriteSymbols: [] }))],
    ])
    const updatedAt = Date.now()
    const entries = [...files].map(([path, bytes]) => ({
      path, size: bytes.length, checksum: createHash('sha256').update(bytes).digest('hex'), category: 'config', updatedAt,
    }))
    files.set('manifest.json', Buffer.from(JSON.stringify({
      fileType: 'crypto-contract-workstation-manifest', schemaVersion: 1, updatedAt, files: entries,
    })))
    return files
  }
  const snapshots = new Map([
    ['config-start', cloudFiles(35, '#288ade80', { mode: 'fixed-loss', lossAmount: 62.5 }, ['15s'], '20000',
      { ...DEFAULT_TRADE_MARKER_STYLE, entryColor: '#8ea1bc', transparency: 75 },
      { bandMode: 'percentage', showBand1: false, bandWidth: 2.5 },
      { showDeltaPercent: false, showDeltaAmount: true, showTotalVolume: false }, '#e3713300')],
    ['config-update', cloudFiles(0, '#431bea', { mode: 'fixed-loss-percent', percentage: { capital: 2500, percent: 3.5 } }, [], '31000',
      { ...DEFAULT_TRADE_MARKER_STYLE, entryColor: '#9f8ccd', transparency: 0, showNumber: false, showAmount: false },
      { bandMode: 'deviation', showBand2: false, bandWidth: 1 }, { showDeltaPercent: true, showDeltaAmount: false })],
  ])
  let head = 'config-start'
  await page.route('https://api.github.com/**', route => {
    const headers = { 'access-control-allow-origin': '*' }
    const url = new URL(route.request().url())
    if (url.pathname.includes('/git/ref/heads/')) return route.fulfill({ headers, json: { object: { sha: head } } })
    if (url.pathname.includes('/git/commits/')) return route.fulfill({ headers, json: { tree: { sha: 'mock-tree' } } })
    const prefix = `/contents/${root}/`
    const path = url.pathname.split(prefix)[1]
    const file = snapshots.get(url.searchParams.get('ref') ?? '')?.get(path)
    return file ? route.fulfill({ headers, json: { type: 'file', path, sha: 'mock-file', encoding: 'base64', content: file.toString('base64') } })
      : route.fulfill({ headers, status: 404 })
  })
  const readCandleStyles = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const { transparency, bar } = coreChart.getStyles().candle
    return { transparency, up: bar.upColor, down: bar.downColor }
  })
  const readRegressionChannel = () => page.evaluate(() => {
    const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
    const channel = coreChart.getIndicatorByPaneId('candle_pane', 'REGRESSION_CHANNEL') as import('klinecharts').Indicator | null
    return channel && { params: channel.calcParams, visible: channel.visible, color: channel.styles?.lines?.[0]?.color }
  })
  const readLinearRegression = () => page.evaluate(() => {
    const adapter = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart } | undefined
    const line = adapter?.coreChart.getIndicatorByPaneId('candle_pane', 'LINEAR_REGRESSION') as import('klinecharts').Indicator | undefined
    return line && { params: line.calcParams, visible: line.visible, color: line.styles?.lines?.[0]?.color }
  })
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  const shortcut = page.getByRole('button', { name: '快捷周期 15s', exact: true })
  await expect(shortcut).toBeVisible()
  await expect.poll(readCandleStyles).toEqual({ transparency: 35, up: '#288ade80', down: '#e3713300' })
  await expect.poll(readRegressionChannel).toEqual({ params: [6, 1.5], visible: true, color: '#288ade80' })
  await expect.poll(readLinearRegression).toEqual({ params: [6, 'close'], visible: true, color: '#288ade80' })
  const markerStyleKey = 'crypto-contract-workstation:ctrader:chart.tradeMarkerStyle.v1'
  const savedMarkerStyle = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), markerStyleKey)
  await expect.poll(savedMarkerStyle).toMatchObject({ entryColor: '#8ea1bc', transparency: 75 })
  const riskRewardDialog = page.getByRole('dialog', { name: '盈亏比设置' })
  const openRiskRewardSettings = async () => {
    await page.getByText('指标', { exact: true }).click()
    await page.getByRole('button', { name: '盈亏比设置', exact: true }).click()
  }
  const verifyIndicators = async (mode: string, width: string, secondBand: RegExp, showPercent: boolean) => {
    await page.getByText('指标', { exact: true }).click()
    await expect(page.getByRole('button', { name: '成交量 Delta', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'VWAP设置', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'VWAP设置' })
    await expect(dialog.getByLabel('轨道计算方式')).toHaveValue(mode)
    await expect(dialog.getByLabel('轨道线宽')).toHaveValue(width)
    await expect(dialog.getByRole('button', { name: /第一组轨道.*已关闭/ })).toBeVisible()
    await expect(dialog.getByRole('button', { name: secondBand })).toBeVisible()
    await dialog.getByRole('button', { name: '取消' }).click()
    await page.getByRole('button', { name: 'K线成交量分布图设置', exact: true }).click()
    const profile = page.getByRole('dialog', { name: 'K线成交量分布图设置' })
    await expect(profile.getByLabel('显示 Delta 百分比')).toBeChecked({ checked: showPercent })
    await expect(profile.getByLabel('显示 Delta 数量')).toBeChecked({ checked: !showPercent })
    await expect(profile.getByLabel('显示总成交量')).not.toBeChecked()
    await profile.getByRole('button', { name: '取消' }).click()
    await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  }
  await verifyIndicators('percentage', '2.5', /第二组轨道.*2%/, false)
  await openRiskRewardSettings()
  await expect(riskRewardDialog.getByLabel('计算模式')).toHaveValue('fixed-loss')
  await expect(riskRewardDialog.getByLabel(/账户资金/)).toHaveValue('')
  await expect(riskRewardDialog.getByLabel(/亏损百分比/)).toHaveValue('')
  await riskRewardDialog.getByLabel(/账户资金/).fill('113')
  await riskRewardDialog.getByLabel(/亏损百分比/).fill('5')
  head = 'config-update'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect.poll(readCandleStyles).toEqual({ transparency: 0, up: '#431bea', down: '#e3713300' })
  await expect.poll(readRegressionChannel).toEqual({ params: [6, 0], visible: false, color: '#431bea' })
  await expect.poll(readLinearRegression).toEqual({ params: [6, 'high'], visible: false, color: '#431bea' })
  await expect(shortcut).toHaveCount(0)
  await expect(riskRewardDialog).toBeHidden()
  await verifyIndicators('deviation', '1', /第二组轨道.*已关闭/, true)
  await openRiskRewardSettings()
  await expect(riskRewardDialog.getByLabel('计算模式')).toHaveValue('fixed-loss')
  await expect(riskRewardDialog.getByLabel(/账户资金/)).toHaveValue('2500')
  await expect(riskRewardDialog.getByLabel(/亏损百分比/)).toHaveValue('3.5')
  await expect(riskRewardDialog.getByLabel('亏损额', { exact: true })).toHaveText('87.5 USD')
  await riskRewardDialog.getByRole('button', { name: '取消' }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await page.getByTestId('chart-host').getByText('设置', { exact: true }).locator('..').click()
  await expect(page.getByRole('slider', { name: 'K 线透明度' })).toHaveValue('0')
  await expect(page.getByLabel('阳线颜色', { exact: true })).toHaveValue('#431bea')
  await expect(page.getByLabel('阴线颜色透明度', { exact: true })).toHaveValue('100')
  await page.getByText('交易标记样式', { exact: true }).click()
  await expect(page.getByRole('slider', { name: '箭头透明度' })).toHaveValue('0')
  await expect(page.getByLabel('成交编号与持平金额颜色', { exact: true })).toHaveValue('#9f8ccd')
  await expect(page.getByRole('switch', { name: '显示成交编号' })).not.toBeChecked()
  await expect(page.getByRole('switch', { name: '显示盈亏金额' })).not.toBeChecked()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await page.getByTestId('replay-controls').getByRole('button', { name: '回放设置', exact: true }).click()
  const setup = page.getByRole('dialog', { name: '回放会话设置' })
  await expect(setup.getByLabel('初始资金')).toHaveValue('31000')
  await setup.getByLabel('初始资金').fill('41500')
  head = 'config-start'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(setup.getByLabel('初始资金')).toHaveValue('20000')
  await setup.getByRole('button', { name: '应用设置', exact: true }).click()
  await page.reload()
  await page.getByTestId('replay-controls').getByRole('button', { name: '回放设置', exact: true }).click()
  await expect(setup.getByLabel('初始资金')).toHaveValue('20000')
})

test('applies candle and trade marker styles and restores them from an application archive', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 14, 45, 30)
  const readChart = await installViewportProbe(page)
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 30 * 15 * minute })
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  const before = await readChart()
  const readType = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return coreChart.getStyles().candle.type
  })
  await page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    // Keep the fixture's flat moving averages and last-price line off the sampled pixels.
    coreChart.removeIndicator('candle_pane')
    coreChart.setStyles({ grid: { show: false }, candle: {
      area: { value: 'open', lineColor: '#af35fe', lineSize: 4, backgroundColor: '#3058ad' },
      bar: { upColor: '#15d4a7' },
      priceMark: { last: { show: false } },
    } })
  })
  const readPlotColors = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const canvas = coreChart.getDom('candle_pane', 'main' as import('klinecharts').DomPosition)!.querySelector('canvas')!
    const context = canvas.getContext('2d')!
    const [first, second] = coreChart.getDataList().slice(-3, -1)
    const pixel = (timestamp: number, value: number) => coreChart.convertToPixel({ timestamp, value }, { paneId: 'candle_pane' }) as { x: number; y: number }
    const firstClose = pixel(first.timestamp, first.close)
    const secondClose = pixel(second.timestamp, second.close)
    const body = pixel(first.timestamp, (first.open + first.close) / 2)
    const midpoint = (firstClose.x + secondClose.x) / 2
    const closeY = (firstClose.y + secondClose.y) / 2
    const plotY = coreChart.getStyles().candle.type === 'area'
      ? (pixel(first.timestamp, first.open).y + pixel(second.timestamp, second.open).y) / 2
      : closeY
    const colorAt = (x: number, y: number) => Array.from(context.getImageData(
      Math.round(x * canvas.width / canvas.clientWidth), Math.round(y * canvas.height / canvas.clientHeight), 1, 1,
    ).data)
    return {
      closeLine: colorAt(midpoint, closeY),
      body: colorAt(body.x, body.y),
      underLine: colorAt(midpoint, (plotY + canvas.clientHeight - 2) / 2),
    }
  })
  await expect.poll(async () => (await readPlotColors()).body).toEqual([21, 212, 167, 255])
  const openSettings = () => page.getByTestId('chart-host').getByText('设置', { exact: true }).locator('..').click()
  const closeSettings = () => page.locator('.klinecharts-pro-modal .close-icon').click()
  const transparency = page.getByRole('slider', { name: 'K 线透明度' })
  const upColor = page.getByLabel('阳线颜色', { exact: true })
  const downColor = page.getByLabel('阴线颜色', { exact: true })
  const upTransparency = page.getByLabel('阳线颜色透明度', { exact: true })
  const downTransparency = page.getByLabel('阴线颜色透明度', { exact: true })
  const openMarkerStyle = () => page.getByText('交易标记样式', { exact: true }).click()
  const arrowTransparency = page.getByRole('slider', { name: '箭头透明度' })
  const profitColor = page.getByLabel('盈利金额颜色', { exact: true })
  const number = page.getByRole('switch', { name: '显示成交编号' })
  const amount = page.getByRole('switch', { name: '显示盈亏金额' })
  const setMarkerStyle = async () => {
    await openMarkerStyle()
    await arrowTransparency.press('Home')
    await profitColor.fill('#1acb84')
    await number.click()
    await amount.click()
  }
  const expectMarkerStyle = async () => {
    await openMarkerStyle()
    await expect(arrowTransparency).toHaveValue('0')
    await expect(profitColor).toHaveValue('#1acb84')
    await expect(number).not.toBeChecked()
    await expect(amount).not.toBeChecked()
  }
  const readBarStyles = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return coreChart.getStyles().candle.bar
  })
  const selectType = async (name: string) => {
    await openSettings()
    const settings = page.locator('.klinecharts-pro-setting-modal-content')
    await settings.locator('.klinecharts-pro-select').first().click()
    await settings.getByText(name, { exact: true }).last().click()
    await closeSettings()
  }
  await openSettings()
  await expect(transparency).toHaveValue('0')
  await expect(upColor).toHaveValue('#2dc08e')
  await expect(downColor).toHaveValue('#f92855')
  await upColor.fill('#315aba')
  await expect.poll(async () => (await readPlotColors()).body).toEqual([49, 90, 186, 255])
  await upTransparency.fill('100')
  await expect.poll(async () => (await readPlotColors()).body[3]).toBe(0)
  await upColor.fill('#15d4a7')
  await upTransparency.fill('0')
  await downColor.fill('#c28937')
  await downTransparency.fill('50')
  await expect.poll(readBarStyles).toMatchObject({ downColor: '#c2893780', downBorderColor: '#c2893780', downWickColor: '#c2893780' })
  await transparency.press('End')
  await expect.poll(async () => (await readPlotColors()).body[3]).toBe(0)
  await transparency.fill('50')
  await expect(transparency).toHaveAttribute('aria-valuetext', '50%')
  await expect.poll(async () => (await readPlotColors()).body[3]).toBe(128)
  await setMarkerStyle()
  await closeSettings()
  await selectType('面积图')
  await expect.poll(readType).toBe('area')
  await expect.poll(async () => (await readPlotColors()).underLine[3]).toBe(128)
  await selectType('收盘价折线')
  await expect.poll(readType).toBe('line')
  await expect.poll(async () => (await readPlotColors()).closeLine[3]).toBe(128)
  const linePlot = await readPlotColors()
  expect(linePlot.body).not.toEqual([21, 212, 167, 255])
  expect(linePlot.underLine[3]).toBe(0)
  expect(await readChart()).toMatchObject({ last: before.last, timestamps: before.timestamps })
  await page.reload()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await expect.poll(readType).toBe('line')
  await page.setViewportSize({ width: 390, height: 844 })
  await openSettings()
  await expect(transparency).toHaveValue('50')
  await expect(upColor).toHaveValue('#15d4a7')
  await expect(downTransparency).toHaveValue('50')
  await expectMarkerStyle()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  await page.locator('.klinecharts-pro-modal').getByText('恢复默认', { exact: true }).click()
  await openSettings()
  await expect(transparency).toHaveValue('0')
  await expect(upColor).toHaveValue('#2dc08e')
  await expect(downColor).toHaveValue('#f92855')
  await expect(downTransparency).toHaveValue('0')
  await openMarkerStyle()
  await expect(arrowTransparency).toHaveValue('35')
  await expect(number).toBeChecked()
  await expect(amount).toBeChecked()
  await openMarkerStyle()
  await transparency.fill('50')
  await upColor.fill('#15d4a7')
  await downColor.fill('#c28937')
  await downTransparency.fill('50')
  await setMarkerStyle()
  await closeSettings()
  await page.setViewportSize({ width: 1280, height: 720 })
  await selectType('收盘价折线')

  const openDataManager = async () => {
    await page.getByRole('button', { name: '工具', exact: true }).click()
    await page.getByTestId('open-data-manager').click()
  }
  await openDataManager()
  const panel = page.getByTestId('backup-sync-panel')
  const download = page.waitForEvent('download')
  await panel.getByRole('button', { name: '导出应用配置', exact: true }).click()
  const archive = await (await download).path()
  expect(JSON.parse(await readFile(archive!, 'utf8')).data.preferences).toMatchObject({
    candleType: 'line', candleTransparency: 50, candleUpColor: '#15d4a7', candleDownColor: '#c2893780',
    tradeMarkerStyle: { ...DEFAULT_TRADE_MARKER_STYLE, profitColor: '#1acb84', transparency: 0, showNumber: false, showAmount: false },
  })
  await page.getByTestId('close-data-manager').click()
  await selectType('全实心')
  await expect.poll(readType).toBe('candle_solid')
  await openSettings()
  await transparency.press('Home')
  await upColor.fill('#123456')
  await downTransparency.fill('0')
  await openMarkerStyle()
  await arrowTransparency.press('End')
  await profitColor.fill('#288ade')
  await number.click()
  await amount.click()
  await closeSettings()
  await openDataManager()
  page.once('dialog', dialog => dialog.accept())
  await panel.getByTestId('import-backup-file').setInputFiles(archive!)
  await expect(panel.getByTestId('backup-status')).toContainText('刷新')
  await page.reload()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await expect.poll(readType).toBe('line')
  await openSettings()
  await expect(transparency).toHaveValue('50')
  await expect(upColor).toHaveValue('#15d4a7')
  await expect(downColor).toHaveValue('#c28937')
  await expect(downTransparency).toHaveValue('50')
  await expectMarkerStyle()
})

test('New York cash candles keep time slots and exclude pre-market volume from the opening hourly bar', async ({ page }) => {
  const boundary = Date.UTC(2026, 10, 20, 14)
  const now = Date.UTC(2026, 10, 20, 22, 8)
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (/^MA(?:\(|$)/.test(text) && this.canvas.closest('[data-pane-id="candle_pane"]')) {
        Object.assign(window, { cashIndicatorLegendDrawn: true })
      }
      Reflect.apply(fillText, this, [text, ...args])
    }
  })
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, {
    historyAvailable: stamp => stamp >= boundary - 2 * 60 * minute,
    historyVolume: (_, minutes) => minutes === 30 ? 11 : 42,
  })
  const probe = await installViewportProbe(page)
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await page.getByTestId('chart-host').locator('.symbol').click()
  const picker = page.getByRole('dialog', { name: '选择交易对' })
  await picker.getByRole('tab', { name: '全部' }).click()
  await picker.getByRole('button', { name: '选择 USDCHF', exact: true }).click()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1h', exact: true }).click()
  await expect.poll(async () => {
    const { period, timestamps } = await probe()
    return period === '1h' && timestamps.includes(now - 68 * minute) && timestamps.every(stamp => stamp % (60 * minute) === 0)
  }).toBe(true)

  const inspect = () => page.evaluate(boundary => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const raw = coreChart.getDataList()
    const display = coreChart.getDisplayDataList()
    const indicators = coreChart.getIndicatorByPaneId() as Map<string, Map<string, import('klinecharts').Indicator>>
    const volume = [...indicators.values()].find(pane => pane.has('VOL'))?.get('VOL')
    const indices = [-1, 0, 1, 7].map(offset => raw.findIndex(row => row.timestamp === boundary + offset * 3_600_000))
    const coordinates = indices.map(dataIndex => (coreChart.convertToPixel({ dataIndex }, { paneId: 'candle_pane' }) as { x: number }).x)
    return {
      type: coreChart.getStyles().candle.type,
      timestamps: raw.map(row => row.timestamp),
      coordinates,
      bars: indices.map(index => display[index]?.volume ?? null),
      volume: indices.map(index => volume?.result[index]?.volume ?? null),
    }
  }, boundary)
  await expect.poll(async () => (await inspect()).volume).toEqual([42, 42, 42, 42])
  const before = await inspect()
  const select = async (name: string) => {
    await page.getByTestId('chart-host').getByText('设置', { exact: true }).locator('..').click()
    const settings = page.locator('.klinecharts-pro-setting-modal-content')
    await settings.locator('.klinecharts-pro-select').first().click()
    await settings.getByText(name, { exact: true }).last().click()
    await page.locator('.klinecharts-pro-modal .close-icon').click()
  }
  await select('纽约现金时段 K 线')
  await expect.poll(inspect).toEqual({
    ...before, type: 'new_york_cash', bars: [null, 11, 42, null], volume: [null, 11, 42, null],
  })
  const plot = (await page.getByLabel('最新 K 线').locator('..').boundingBox())!
  await page.evaluate(() => Object.assign(window, { cashIndicatorLegendDrawn: false }))
  await page.mouse.move(plot.x + before.coordinates[0], plot.y + plot.height / 2)
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'cashIndicatorLegendDrawn'))).toBe(true)
  await expect(page.getByLabel('选中 K 线')).toBeHidden()

  const openDataManager = async () => {
    await page.getByRole('button', { name: '工具', exact: true }).click()
    await page.getByTestId('open-data-manager').click()
  }
  await openDataManager()
  const panel = page.getByTestId('backup-sync-panel')
  const download = page.waitForEvent('download')
  await panel.getByRole('button', { name: '导出应用配置', exact: true }).click()
  const archive = (await (await download).path())!
  expect(JSON.parse(await readFile(archive, 'utf8')).data.preferences.candleType).toBe('new_york_cash')
  await page.reload()
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await expect.poll(async () => (await inspect()).type).toBe('new_york_cash')
  await select('全实心')
  await expect.poll(async () => (await inspect()).type).toBe('candle_solid')
  await openDataManager()
  page.once('dialog', dialog => dialog.accept())
  await panel.getByTestId('import-backup-file').setInputFiles(archive)
  await expect(panel.getByTestId('backup-status')).toContainText('刷新')
  await page.reload()
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(async () => (await inspect()).type).toBe('new_york_cash')
})

test('switching cash periods reveals the previous session when the live viewport is entirely pre-market', async ({ page }) => {
  const previousOpen = Date.UTC(2026, 10, 19, 14, 30)
  const previousClose = Date.UTC(2026, 10, 19, 21)
  await page.clock.setFixedTime(Date.UTC(2026, 10, 20, 10, 8))
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= previousOpen })
  const probe = await installViewportProbe(page)
  await page.addInitScript(() => {
    localStorage.setItem('crypto-contract-workstation:ctrader:chart.candleType.v1', '"new_york_cash"')
  })
  await page.goto('./')
  await page.waitForFunction(() => '__viewportTestAdapter' in window)
  await expect.poll(async () => (await probe()).timestamps.length).toBeGreaterThan(0)
  const cashInView = (duration: number) => page.evaluate(({ previousOpen, previousClose, duration }) => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const { from, to } = coreChart.getVisibleRange()
    const raw = coreChart.getDataList()
    if (!raw.every(row => row.timestamp % duration === 0) ||
      !raw.some((row, index) => index > 0 && row.timestamp - raw[index - 1].timestamp === duration)) return false
    return coreChart.getDisplayDataList().slice(Math.max(0, from), to)
      .some(row => row && row.timestamp >= previousOpen && row.timestamp < previousClose)
  }, { previousOpen, previousClose, duration })
  const selectPeriod = async (period: string) => {
    await page.getByRole('button', { name: '图表周期', exact: true }).click()
    await page.getByRole('button', { name: `选择周期 ${period}`, exact: true }).click()
    await expect.poll(async () => (await probe()).period).toBe(period)
    await expect.poll(() => cashInView(period === '1m' ? minute : 60 * minute)).toBe(true)
  }
  await selectPeriod('1m')
  await selectPeriod('1h')
})

test('updates the open 15m candle on quotes and replaces it with a late official close', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14)
  await page.clock.setFixedTime(new Date(start + 5 * minute))
  const { messages, pushSpot } = await connectFixture(page, false, { initialQuote: false })
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  await expect(page.locator('.candle-summary')).toBeVisible()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(start)
  await expect.poll(() => messages.some(message => message.type === 2135 && message.period === 7)).toBe(true)

  pushSpot({ timestamp: start + 5 * minute, bid: 110120, trendbar: [
    { utcTimestampInMinutes: start / minute, period: 7, low: 110000, deltaOpen: 20, deltaHigh: 70, deltaClose: 50, volume: 42 },
  ] })
  await expect.poll(async () => (await readChart()).last).toMatchObject({
    timestamp: start, open: 1.1002, low: 1.1, high: 1.1012, close: 1.1012,
  })
  await expect(page.getByTestId('live-status')).toContainText('进行中')
  await expect(page.locator('.candle-summary')).toContainText('1.10120')

  await page.clock.setFixedTime(new Date(start + 15 * minute + 1000))
  pushSpot({ timestamp: start + 15 * minute, bid: 110110 })
  await expect.poll(async () => (await readChart()).last).toMatchObject({ timestamp: start + 15 * minute, close: 1.1011 })
  pushSpot({ timestamp: start + 15 * minute + 1000, trendbar: [
    { utcTimestampInMinutes: start / minute, period: 7, low: 110000, deltaOpen: 20, deltaHigh: 150, deltaClose: 130, volume: 51 },
  ] })
  await expect.poll(async () => (await readChart()).previous).toMatchObject({ timestamp: start, close: 1.1013, volume: 51 })
  expect((await readChart()).last?.close).toBe(1.1011)
})

test('zooms out to show about two days of one-minute candles and loads the older pages', async ({ page }) => {
  const latest = Date.UTC(2026, 10, 20, 15)
  await page.clock.setFixedTime(latest + 30_000)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= latest - 3 * 24 * 60 * minute })
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(latest)
  await expect.poll(async () => (await readChart()).previous?.timestamp).toBe(latest - minute)
  expect((await readChart()).timestamps.length).toBeLessThan(1_000)

  const chart = page.locator('[data-pane-id="candle_pane"]').first()
  const zoom = async (delta: number, steps: number) => {
    const box = (await chart.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let step = 0; step < steps; step++) await page.mouse.wheel(0, delta)
  }
  const visible = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    const { realFrom, to } = coreChart.getVisibleRange()
    const rows = coreChart.getDataList().slice(Math.max(0, realFrom), to)
    return {
      spanHours: (rows.at(-1)!.timestamp - rows[0].timestamp) / 3_600_000,
      rightmost: rows.at(-1)!.timestamp,
      barSpace: coreChart.getBarSpace(),
    }
  })

  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 720 })
    await zoom(100, 45)
    await expect.poll(async () => (await visible()).spanHours).toBeGreaterThan(47)
    const state = await visible()
    expect(state.spanHours).toBeLessThan(49)
    expect(state.rightmost).toBe(latest)
    expect(state.barSpace).toBeLessThan(1)
  }

  await zoom(-100, 8)
  await expect.poll(async () => (await visible()).spanHours).toBeLessThan(30)
})

test('pans to older live candles after an empty history page and keeps streaming', async ({ page }) => {
  const latest = Date.UTC(2026, 10, 20, 15)
  const recentStart = latest - 159 * minute
  const earlier = recentStart - 30 * 24 * 60 * minute
  await page.clock.setFixedTime(new Date(latest + 30_000))
  const { messages, pushSpot } = await connectFixture(page, false, {
    historyAvailable: stamp => stamp >= recentStart || stamp >= earlier - 20 * minute && stamp <= earlier,
  })
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(() => messages.some(message => message.type === 2135 && message.period === 1)).toBe(true)
  await expect.poll(async () => (await readChart()).timestamps[0]).toBe(recentStart)

  const box = (await page.locator('.candle-summary').boundingBox())!
  const panEarlier = async () => {
    await page.mouse.move(box.x + 100, box.y + 85)
    await page.mouse.down()
    await page.mouse.move(box.x + 700, box.y + 85, { steps: 6 })
    await page.mouse.up()
  }
  await panEarlier()
  const footer = page.getByRole('contentinfo')
  await expect(footer).toContainText('此区间无报价，继续向左查看')

  await panEarlier()
  await expect.poll(async () => (await readChart()).timestamps[0]).toBe(earlier - 20 * minute)
  const { timestamps, last } = await readChart()
  expect(timestamps[timestamps.indexOf(earlier) + 1]).toBe(recentStart)
  expect(new Set(timestamps).size).toBe(timestamps.length)
  expect(last?.timestamp).toBe(latest)
  expect((await readChart()).rightmost).toBeLessThan(latest)

  pushSpot({ timestamp: latest + 30_000, bid: 110120 })
  await expect.poll(async () => (await readChart()).last?.close).toBe(1.1012)
})

test('steps the live chart and resumes streaming after manually ending an exhausted replay', async ({ page }) => {
  const latest = Date.UTC(2026, 10, 20, 15, 4)
  await page.clock.setFixedTime(new Date(latest + 30_000))
  const { messages, pushSpot } = await connectFixture(page)
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  const footer = page.getByRole('contentinfo')
  const dock = page.getByRole('region', { name: '持仓与复盘面板' })
  const previous = controls.getByRole('button', { name: '上一根', exact: true })
  const next = controls.getByRole('button', { name: '下一根', exact: true })

  await expect(footer).toContainText('实时行情')
  await expect(dock).toBeHidden()
  await expect(controls.getByLabel('步进周期')).toHaveCount(0)
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(() => messages.some(message => message.type === 2135 && message.period === 1)).toBe(true)
  const rightmost = () => readChart().then(chart => chart.rightmost)
  await expect.poll(rightmost).toBe(latest)
  await previous.click()
  await expect.poll(rightmost).toBe(latest - minute)
  await next.click()
  await expect.poll(rightmost).toBe(latest)
  await previous.click()
  await previous.click()
  await expect.poll(rightmost).toBe(latest - 2 * minute)
  pushSpot({ timestamp: latest + 31_000, bid: 110180 })
  await expect.poll(async () => (await readChart()).last?.close).toBe(1.1018)
  expect(await rightmost()).toBe(latest - 2 * minute)

  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await expect(footer).toContainText('历史回放')
  await expect(dock).toBeVisible()
  await expect.poll(() => messages.some(message => message.type === 2136 && message.period === 1)).toBe(true)
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(latest - 2 * minute)
  pushSpot({ timestamp: latest + 32_000, bid: 110190 })
  await next.click()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(latest - minute)

  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 2m', exact: true }).click()
  await expect(footer).toContainText('EURUSD · 2m')
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  const endNotice = page.getByRole('dialog', { name: '回放数据提示' })
  await expect(endNotice).toContainText('当前回放数据末尾')
  await endNotice.getByRole('button', { name: '确定' }).click()
  await expect(footer).toContainText('历史回放')
  await expect(footer).toContainText('EURUSD · 2m')
  await expect(dock).toBeVisible()
  await expect(controls.getByRole('button', { name: '暂停', exact: true })).toBeVisible()

  await page.reload()
  await expect(footer).toContainText('历史回放')
  await expect(footer).toContainText('EURUSD · 1m')
  await expect(dock).toBeVisible()
  await expect(controls.getByRole('button', { name: '播放', exact: true })).toBeEnabled()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBe(latest - minute)
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  await page.getByRole('button', { name: '结束会话', exact: true }).click()
  await expect(footer).toContainText('实时行情')
  await expect(footer).toContainText('EURUSD · 15m')
  await expect(dock).toBeHidden()
  await expect(controls.getByRole('button', { name: '创建回放', exact: true })).toBeVisible()
  await expect.poll(rightmost).toBe(Date.UTC(2026, 10, 20, 15))
  pushSpot({ timestamp: latest + 33_000, bid: 110200 })
  await expect.poll(async () => (await readChart()).last?.close).toBe(1.102)
})

test('plays and pauses the live chart with the button or a hold on the next candle', async ({ page }) => {
  const latest = Date.UTC(2026, 10, 20, 15, 4)
  await page.clock.install({ time: new Date(latest + 15_000) })
  const { pushSpot } = await connectFixture(page)
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  const previous = controls.getByRole('button', { name: '上一根', exact: true })
  const next = controls.getByRole('button', { name: '下一根', exact: true })
  const play = controls.getByRole('button', { name: '播放', exact: true })
  const pause = controls.getByRole('button', { name: '暂停', exact: true })
  const rightmost = () => readChart().then(chart => chart.rightmost)
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect.poll(rightmost).toBe(latest)
  await expect(next).toBeEnabled()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 200)
  for (let i = 0; i < 6; i++) await previous.click()
  await expect.poll(rightmost).toBe(latest - 6 * minute)

  await next.hover()
  await page.mouse.down()
  await page.clock.runFor(450)
  await expect(pause).toBeVisible()
  await page.clock.runFor(1_000)
  await expect.poll(rightmost).toBe(latest - 5 * minute)
  await page.mouse.move(10, 10)
  await page.mouse.up()
  await expect(play).toBeVisible()
  await page.clock.runFor(1_500)
  expect(await rightmost()).toBe(latest - 5 * minute)
  await next.press('Enter')
  await expect.poll(rightmost).toBe(latest - 4 * minute)

  await controls.getByLabel('播放速度', { exact: true }).selectOption('10')
  await play.click()
  await expect(pause).toBeVisible()
  await page.clock.runFor(200)
  await expect.poll(rightmost).toBe(latest - 2 * minute)
  await pause.click()
  await page.clock.runFor(500)
  expect(await rightmost()).toBe(latest - 2 * minute)

  await next.click()
  await expect.poll(rightmost).toBe(latest - minute)
  await play.click()
  await expect(pause).toBeVisible()
  await page.clock.runFor(100)
  await expect.poll(rightmost).toBe(latest)
  await expect(pause).toBeVisible({ timeout: 1500 })
  await page.clock.fastForward(latest + minute - await page.evaluate(() => Date.now()))
  pushSpot({ timestamp: latest + minute, bid: 110090 })
  await expect.poll(rightmost).toBe(latest + minute)
  await expect(pause).toBeVisible()
  await pause.click()
  await expect(play).toBeVisible()
  await expect(page.getByRole('contentinfo')).toContainText('实时行情')
  await expect(controls.getByLabel('步进周期')).toHaveCount(0)
})

test('draws the upcoming New York open on the 15s chart', async ({ page }) => {
  const open = Date.UTC(2026, 10, 20, 14, 30)
  await page.clock.setFixedTime(open - 10_000)
  await connectFixture(page, false, {
    initialQuote: false,
    ticks: [
      { timestamp: open - 29_000, price: 110000 },
      { timestamp: open - 14_000, price: 110050 },
    ],
  })
  const chart = await installViewportProbe(page)
  await page.addInitScript(() => {
    const { fillText } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args: [number, number, number?]) {
      if (text === '纽约开盘') Object.assign(window, { drewNewYorkOpen: true })
      return Reflect.apply(fillText, this, [text, ...args])
    }
  })

  await page.goto('./')
  await expect(page.locator('.candle-summary')).toBeVisible()
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 15s', exact: true }).click()
  await expect.poll(async () => (await chart()).last?.timestamp).toBe(open - 15_000)
  await page.getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByText('市场开收盘', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => 'drewNewYorkOpen' in window), { timeout: 5000 }).toBe(true)
})

test('adds the rolling linear regression, edits its chart settings and restores them from JSON', async ({ page }) => {
  await connectFixture(page)
  await installViewportProbe(page)
  await page.addInitScript(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, main: [], sub: [] }))
    const { fillText } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...width) {
      if (text === '\ue902' && this.canvas.closest('[data-pane-id="candle_pane"]')) {
        const point = new DOMPoint(x, y).matrixTransform(this.getTransform())
        const bounds = this.canvas.getBoundingClientRect()
        Reflect.set(window, 'linearRegressionGear', { x: bounds.left + point.x / devicePixelRatio + 3, y: bounds.top + point.y / devicePixelRatio + 3 })
      }
      fillText.call(this, text, x, y, ...width)
    }
  })
  const readLine = () => page.evaluate(() => {
    const adapter = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart } | undefined
    const line = adapter?.coreChart.getIndicatorByPaneId('candle_pane', 'LINEAR_REGRESSION') as import('klinecharts').Indicator | undefined
    return line && { params: line.calcParams, color: line.styles?.lines?.[1]?.color, last: line.result.at(-1)?.value }
  })
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await page.getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByText('线性回归 (Linear Regression)', { exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(readLine).toMatchObject({ params: [21, 'close'] })
  const showInfo = page.getByRole('button', { name: '显示主图指标信息', exact: true })
  if (await showInfo.isVisible()) await showInfo.click()
  const settings = page.locator('.klinecharts-pro-indicator-setting-modal-content')
  await expect(async () => {
    const gear = await page.evaluate(() => Reflect.get(window, 'linearRegressionGear') as { x: number; y: number } | undefined)
    expect(gear).toBeDefined()
    await page.mouse.click(gear!.x, gear!.y)
    await expect(settings).toBeVisible({ timeout: 400 })
  }).toPass({ timeout: 5000 })
  await settings.getByRole('spinbutton', { name: '回归周期' }).fill('6')
  await settings.getByRole('combobox', { name: '价格来源' }).selectOption('low')
  await settings.getByLabel('下行颜色', { exact: true }).fill('#4755b8')
  await settings.getByLabel('下行颜色透明度', { exact: true }).fill('50')
  await page.getByText('确定', { exact: true }).click()
  await expect.poll(readLine).toEqual({ params: [6, 'low'], color: '#4755b880', last: expect.any(Number) })
  await expect.poll(() => page.evaluate(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    return JSON.parse(localStorage.getItem(key) ?? 'null')?.main.find((indicator: { name: string }) =>
      indicator.name === 'LINEAR_REGRESSION')?.calcParams
  })).toEqual([6, 'low'])
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出应用配置' }).click(),
  ])
  const archive = JSON.parse(await readFile((await download.path())!, 'utf8'))
  const line = archive.data.preferences.chartIndicators.main.find((indicator: { name: string }) => indicator.name === 'LINEAR_REGRESSION')
  expect(line).toMatchObject({ calcParams: [6, 'low'], styles: { lines: [{}, { color: '#4755b880' }] } })
  line.calcParams = [7, 'high']
  page.once('dialog', dialog => dialog.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'linear-regression.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await page.reload()
  await expect.poll(readLine).toEqual({ params: [7, 'high'], color: '#4755b880', last: expect.any(Number) })
})

test('plots the regression channel and restores its settings from an application archive', async ({ page }) => {
  await connectFixture(page)
  await installViewportProbe(page)
  await page.addInitScript(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, main: [], sub: [] }))
    }
    const { fillText, stroke } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...width) {
      if (text === '\ue902' && this.canvas.closest('[data-pane-id="candle_pane"]')) {
        const point = new DOMPoint(x, y).matrixTransform(this.getTransform())
        const bounds = this.canvas.getBoundingClientRect()
        Reflect.set(window, 'regressionGear', { x: bounds.left + point.x / devicePixelRatio + 3, y: bounds.top + point.y / devicePixelRatio + 3 })
      }
      fillText.call(this, text, x, y, ...width)
    }
    CanvasRenderingContext2D.prototype.stroke = function (...args: unknown[]) {
      if (this.strokeStyle === '#e6a83b' && this.canvas.closest('[data-pane-id="candle_pane"]')) {
        Reflect.set(window, 'drewRegressionCenter', true)
      }
      return Reflect.apply(stroke, this, args)
    }
  })
  const channel = () => page.evaluate(() => {
    const adapter = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart } | undefined
    const indicator = adapter?.coreChart.getIndicatorByPaneId('candle_pane', 'REGRESSION_CHANNEL') as import('klinecharts').Indicator | undefined
    return indicator && { params: indicator.calcParams, color: indicator.styles?.lines?.[0]?.color,
      plottedBars: indicator.result.filter(point => point?.middle !== undefined).length }
  })
  await page.goto('./')
  await expect(page.getByLabel('最新 K 线')).toBeVisible()
  await page.getByText('指标', { exact: true }).click()
  await page.locator('.klinecharts-pro-indicator-modal-list').getByText('回归通道', { exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await expect.poll(channel).toMatchObject({ params: [100, 1] })
  const showInfo = page.getByRole('button', { name: '显示主图指标信息', exact: true })
  if (await showInfo.isVisible()) await showInfo.click()
  const settings = page.locator('.klinecharts-pro-indicator-setting-modal-content')
  await expect(async () => {
    const gear = await page.evaluate(() => Reflect.get(window, 'regressionGear') as { x: number; y: number } | undefined)
    expect(gear).toBeDefined()
    await page.mouse.click(gear!.x, gear!.y)
    await expect(settings).toBeVisible({ timeout: 400 })
  }).toPass({ timeout: 5000 })
  await settings.getByRole('spinbutton', { name: '回归根数' }).fill('6')
  await settings.getByRole('spinbutton', { name: '标准差倍数' }).fill('1.25')
  await settings.getByLabel('上轨颜色', { exact: true }).fill('#4755b8')
  await settings.getByLabel('上轨颜色透明度', { exact: true }).fill('50')
  await page.getByText('确定', { exact: true }).click()
  await expect.poll(channel).toEqual({ params: [6, 1.25], plottedBars: 6, color: '#4755b880' })
  await expect.poll(() => page.evaluate(() => Reflect.get(window, 'drewRegressionCenter'))).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    return JSON.parse(localStorage.getItem(key) ?? 'null')?.main.find((indicator: { name: string }) =>
      indicator.name === 'REGRESSION_CHANNEL')
  })).toMatchObject({ calcParams: [6, 1.25], styles: { lines: [{ color: '#4755b880' }, {}, {}] } })

  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出应用配置' }).click(),
  ])
  const archive = JSON.parse(await readFile((await download.path())!, 'utf8'))
  const exported = archive.data.preferences.chartIndicators.main.find((indicator: { name: string }) => indicator.name === 'REGRESSION_CHANNEL')
  expect(exported).toMatchObject({ calcParams: [6, 1.25], visible: true, styles: { lines: [{ color: '#4755b880' }, {}, {}] } })
  exported.calcParams = [7, 0]
  exported.styles.lines[0].color = '#267abc80'
  page.once('dialog', dialog => dialog.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'regression-channel.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await page.reload()
  await expect.poll(channel).toEqual({ params: [7, 0], plottedBars: 7, color: '#267abc80' })
})

test('draws midday lines and restores market session toggles from an application archive', async ({ page }) => {
  const now = Date.UTC(2026, 10, 20, 19, 15)
  await page.clock.setFixedTime(now)
  await connectFixture(page, false, { historyAvailable: stamp => stamp >= now - 8 * 60 * minute })
  await page.addInitScript(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, main: [], sub: [] }))
    }
    const { fillText, stroke } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.stroke = function (...args: unknown[]) {
      if (this.globalAlpha === 0.65 && this.strokeStyle === '#ce83ef' && this.getLineDash().join(',') === '5,4') {
        Object.assign(window, { drewNewYorkMidday: true })
      }
      return Reflect.apply(stroke, this, args)
    }
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (text === '\ue902' && this.canvas.closest('[data-pane-id="candle_pane"]')) {
        const point = new DOMPoint(x, y).matrixTransform(this.getTransform())
        const rect = this.canvas.getBoundingClientRect()
        Object.assign(window, { marketSessionGear: { x: rect.left + point.x / devicePixelRatio, y: rect.top + point.y / devicePixelRatio } })
      }
      if (maxWidth === undefined) fillText.call(this, text, x, y)
      else fillText.call(this, text, x, y, maxWidth)
    }
  })
  const settings = page.locator('.klinecharts-pro-indicator-setting-modal-content')
  const openSettings = async () => {
    const showInfo = page.getByRole('button', { name: '显示主图指标信息', exact: true })
    if (await showInfo.isVisible()) await showInfo.click()
    await expect(async () => {
      const gear = await page.evaluate(() => (window as unknown as { marketSessionGear?: { x: number; y: number } }).marketSessionGear)
      expect(gear).toBeDefined()
      await page.mouse.click(gear!.x + 3, gear!.y + 3)
      await expect(settings).toBeVisible({ timeout: 400 })
    }).toPass({ timeout: 5000 })
  }
  const tokyo = settings.getByRole('checkbox', { name: '显示东京' })
  const london = settings.getByRole('checkbox', { name: '显示伦敦' })
  const newYork = settings.getByRole('checkbox', { name: '显示纽约' })
  const midday = settings.getByRole('checkbox', { name: '显示午间时间' })
  const confirm = page.getByText('确定', { exact: true })
  const readStyles = () => page.evaluate(() => {
    const key = 'crypto-contract-workstation:ctrader:chart.indicators.v1'
    return JSON.parse(localStorage.getItem(key) ?? 'null')?.main.find((indicator: { name: string }) =>
      indicator.name === 'MARKET_SESSIONS')?.styles
  })
  const drewMidday = () => page.evaluate(() => 'drewNewYorkMidday' in window)

  await page.goto('./')
  await expect(page.getByRole('contentinfo')).toContainText('EURUSD')
  await page.getByText('指标', { exact: true }).click()
  const indicatorList = page.locator('.klinecharts-pro-indicator-modal-list')
  await indicatorList.getByText('市场开收盘', { exact: true }).click()
  await page.locator('.klinecharts-pro-modal .close-icon').click({ position: { x: 1, y: 1 } })
  await openSettings()
  for (const checkbox of [tokyo, london, newYork]) await expect(checkbox).toBeChecked()
  await expect(midday).not.toBeChecked()
  expect(await drewMidday()).toBe(false)
  await london.uncheck()
  await midday.check()
  await confirm.click()
  await expect.poll(readStyles).toMatchObject({ sessionVisibility: [true, false, true], showMidday: true })
  await expect.poll(drewMidday).toBe(true)

  await page.reload()
  await openSettings()
  await expect(tokyo).toBeChecked()
  await expect(london).not.toBeChecked()
  await expect(newYork).toBeChecked()
  await expect(midday).toBeChecked()
  await confirm.click()
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出应用配置' }).click(),
  ])
  const archive = JSON.parse(await readFile((await download.path())!, 'utf8'))
  const indicator = archive.data.preferences.chartIndicators.main.find((setting: { name: string }) => setting.name === 'MARKET_SESSIONS')
  expect(indicator.styles).toMatchObject({ sessionVisibility: [true, false, true], showMidday: true })
  indicator.styles.sessionVisibility = [false, false, false]
  indicator.styles.showMidday = false
  page.once('dialog', dialog => dialog.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'market-session-preferences.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archive)),
  })
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await page.reload()
  await openSettings()
  for (const checkbox of [tokyo, london, newYork]) await expect(checkbox).not.toBeChecked()
  await expect(midday).not.toBeChecked()
  expect(await readStyles()).toMatchObject({ sessionVisibility: [false, false, false], showMidday: false })
})

test('restores explicit empty and legacy settings in the experiment without overwriting production preferences', async ({ page }) => {
  await connectFixture(page)
  await page.addInitScript(() => localStorage.setItem('marketData.favoriteSymbols', '["ETHUSDT"]'))
  await page.goto('./')
  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const preferences = {
    binanceRestBaseUrl: 'https://fapi.binance.com', favoriteSymbols: [], pinnedPeriods: ['15s', '2m', '6h'],
    replayStepPeriod: '2h', showTradeOverlays: false, selectedSymbol: { ticker: '币安人生USDT' },
  }
  page.once('dialog', dialog => dialog.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'legacy-preferences.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ fileType: 'crypto-contract-workstation-backup', schemaVersion: 1,
      kind: 'preferences', exportedAt: Date.now(), data: { preferences } })),
  })
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await page.reload()
  await expect(page.getByRole('contentinfo')).toContainText('EURUSD')
  await expect(page.getByRole('button', { name: '快捷周期 15s' })).toBeVisible()
  await expect(page.getByRole('button', { name: '快捷周期 2m' })).toBeVisible()
  await expect(page.getByRole('button', { name: '快捷周期 6h' })).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('marketData.favoriteSymbols'))).toBe('["ETHUSDT"]')

  await page.getByRole('button', { name: '工具', exact: true }).click()
  await page.getByTestId('open-data-manager').click()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出应用配置' }).click(),
  ])
  const exported = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(exported.data.preferences).toMatchObject(preferences)
  expect(exported.data).not.toHaveProperty('tradeCandles')
  expect(JSON.stringify(exported)).not.toContain(config.accessToken)
})

test('shows when an imported account preference needs a refresh and uses it after reload', async ({ page }) => {
  const { messages } = await connectFixture(page, true)
  const authAccounts = () => messages.filter(message => message.type === 2102).map(message => message.accountId)
  const tools = page.getByRole('button', { name: '工具', exact: true })
  await page.addInitScript(() => {
    const key = 'crypto-contract-workstation:ctrader:marketData.ctraderAccount.v1'
    if (localStorage.getItem(key) === null) localStorage.setItem(key, '"demo:18"')
  })
  await page.goto('./')
  await expect.poll(authAccounts).toEqual([18])
  await tools.click()
  await page.getByTestId('open-data-manager').click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByTestId('import-backup-file').setInputFiles({
    name: 'account-preferences.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ fileType: 'crypto-contract-workstation-backup', schemaVersion: 1,
      kind: 'preferences', exportedAt: Date.now(), data: {
        preferences: { binanceRestBaseUrl: 'https://fapi.binance.com', favoriteSymbols: [], ctraderAccount: 'live:19' },
      } })),
  })
  const manager = page.getByTestId('data-manager')
  await expect(page.getByTestId('backup-status')).toContainText('刷新页面')
  await manager.getByTestId('close-data-manager').click()
  await tools.click()
  await expect(page.getByRole('navigation', { name: '工作站工具' }).getByRole('status')).toContainText('刷新页面后生效')
  expect(authAccounts()).toEqual([18])
  await page.reload()
  await expect.poll(authAccounts).toEqual([18, 19])
  await expect(page.getByRole('dialog', { name: '选择 cTrader 账户' })).toBeHidden()
})

test('loads later candles across a weekend when panning before replay starts', async ({ page }) => {
  const jumpAt = Date.UTC(2026, 10, 20, 21)
  const lastBeforeClose = jumpAt + 10 * minute
  const reopen = Date.UTC(2026, 10, 22, 22)
  await page.clock.setFixedTime(new Date(reopen + 12 * 60 * minute))
  await connectFixture(page, false, { historyAvailable: timestamp => timestamp <= lastBeforeClose || timestamp >= reopen })
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await page.getByRole('button', { name: '时间定位', exact: true }).click()
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  const inputTime = await page.evaluate(timestamp => {
    const offset = new Date(timestamp).getTimezoneOffset()
    return new Date(timestamp - offset * 60_000).toISOString().slice(0, 16)
  }, jumpAt)
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await readChart()).events).toContainEqual(expect.objectContaining({ type: 'scroll', time: jumpAt }))
  await expect.poll(async () => (await readChart()).rightmost).toBe(jumpAt)
  expect((await readChart()).last?.timestamp).toBe(lastBeforeClose)

  const box = (await page.locator('.candle-summary').boundingBox())!
  const panLater = async () => {
    await page.mouse.move(box.x + 540, box.y + 85)
    await page.mouse.down()
    await page.mouse.move(box.x + 110, box.y + 85, { steps: 12 })
    await page.mouse.up()
  }
  await panLater()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBeGreaterThanOrEqual(reopen)
  await expect.poll(async () => (await readChart()).rightmost).toBeGreaterThanOrEqual(reopen)
  const firstPageEnd = (await readChart()).last!.timestamp
  await panLater()
  await expect.poll(async () => (await readChart()).last?.timestamp).toBeGreaterThan(firstPageEnd)
  const timestamps = (await readChart()).timestamps
  expect(timestamps[timestamps.indexOf(lastBeforeClose) + 1]).toBe(reopen)
  expect(new Set(timestamps).size).toBe(timestamps.length)
})

test('marks a profitable micro scalp on the closing fill and chart and restores its profit share', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 20)
  const at = start + minute
  await page.clock.setFixedTime(new Date(start + 10 * minute))
  await connectFixture(page, false, { ticks: [
    { timestamp: at + 100, price: 110010 }, { timestamp: at + 1100, price: 110100 },
  ] })
  await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 1m', exact: true }).click()
  await expect(controls.getByRole('button', { name: '创建回放', exact: true })).toBeEnabled()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const inputTime = await page.evaluate(time => new Date(time - new Date(time).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), start)
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(inputTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  await controls.getByLabel('步进周期').selectOption('1s')
  const next = controls.getByRole('button', { name: '下一根', exact: true })
  await next.click()
  await expect(controls).toContainText('第 2 步')
  await page.getByRole('button', { name: '开多', exact: true }).click()
  const position = page.getByTestId('position-long')
  await expect(position).toBeVisible()
  await next.click()
  await expect(controls).toContainText('第 3 步')
  await position.getByRole('button', { name: '减仓 / 平仓' }).click()
  await page.getByRole('button', { name: '全部平仓', exact: true }).click()
  await page.getByRole('tab', { name: '成交记录' }).click()
  const rows = page.getByRole('tabpanel', { name: '成交记录' }).getByRole('listitem')
  await expect(rows.first()).toContainText('微型 scalp · 1 秒')
  await expect(rows.last()).not.toContainText('微型 scalp')
  await expect.poll(() => page.evaluate(() => {
    const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
    const overlay = coreChart.getOverlayById('simulation-trade-markers')
    return overlay?.extendData.trades.map((trade: { microScalp: boolean }) => trade.microScalp)
  })).toEqual([false, true])
  await page.reload()
  await page.getByRole('tab', { name: '复盘统计' }).click()
  await expect(page.getByText('微型 scalp 盈利占比').locator('..')).toContainText('100.00%')
})

test('replays ticks and seconds on a native 5m chart and restores a same-time quote cursor', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 20)
  const at = start + 5 * minute
  await page.clock.setFixedTime(new Date(at + 15 * minute))
  const { messages } = await connectFixture(page, false, { ticks: [
    { timestamp: at + 456, price: 110050 }, { timestamp: at + 456, price: 110060 },
    { timestamp: at + 5100, price: 110080 }, { timestamp: at + 5400, price: 110070 },
    { timestamp: at + 10200, price: 110090 }, { timestamp: at + 10900, price: 110040 },
    { timestamp: at + 15100, price: 110100 }, { timestamp: at + 29800, price: 110030 },
  ] })
  const readChart = await installViewportProbe(page)
  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  await page.getByRole('button', { name: '图表周期', exact: true }).click()
  await page.getByRole('button', { name: '选择周期 5m', exact: true }).click()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const inputTime = await page.evaluate(timestamp => {
    const offset = new Date(timestamp).getTimezoneOffset()
    return new Date(timestamp - offset * 60_000).toISOString().slice(0, 16)
  }, start)
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(controls.locator('.replay-start-time')).toContainText(inputTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  const mode = controls.getByLabel('回放模式')
  const step = controls.getByLabel('步进周期')
  const last = () => readChart().then(chart => chart.last)
  await mode.selectOption('tick')
  await page.getByRole('button', { name: '开多', exact: true }).click()
  const position = page.getByTestId('position-long')
  await position.getByRole('button', { name: '止盈止损', exact: true }).click()
  const risk = page.getByRole('dialog', { name: '多仓 · 止盈止损' })
  await risk.getByLabel('止损价格').fill('1.10015')
  await risk.getByRole('button', { name: '设置止损', exact: true }).click()
  await risk.getByRole('button', { name: '完成', exact: true }).click()

  const entry = page.getByRole('button', { name: '多仓', exact: true })
  const entryPnl = entry.locator('.simulation-label-pnl')
  const originalEntryPnl = await entryPnl.innerText()
  const stop = page.getByRole('button', { name: '多仓止损', exact: true })
  const stopPnl = stop.locator('.simulation-label-pnl')
  const originalStopPnl = await stopPnl.innerText()
  await stop.evaluate(node => Reflect.set(window, 'replayDragControl', node))
  const speed = controls.getByRole('spinbutton', { name: '逐笔回放速度' })
  await speed.fill('0.1')
  await speed.press('Enter')
  await controls.getByRole('button', { name: '播放', exact: true }).click()
  await stop.click()
  const { x, y, width, height } = (await stop.boundingBox())!
  const dragX = x + width / 2, dragY = y + height / 2
  await page.mouse.move(dragX, dragY)
  await page.mouse.down()
  await page.mouse.move(dragX, dragY + 8)
  await expect(stopPnl).not.toHaveText(originalStopPnl)
  const preview = await stopPnl.innerText()

  await expect(controls).toContainText('第 3 步')
  await expect(entryPnl).not.toHaveText(originalEntryPnl)
  expect(await stop.evaluate(node => node === Reflect.get(window, 'replayDragControl'))).toBe(true)
  await expect(stop).toHaveAttribute('aria-pressed', 'true')
  await expect(stopPnl).toHaveText(preview)
  await page.mouse.move(dragX, dragY + 14)
  await expect(stopPnl).not.toHaveText(preview)
  const newStop = await page.evaluate(() => {
    const { coreChart } = Reflect.get(window, '__viewportTestAdapter') as { coreChart: import('klinecharts').Chart }
    return Number(coreChart.getOverlayById('simulation-long-stop-loss')!.points[0].value!.toFixed(5))
  })
  await page.mouse.up()
  await expect(position.getByText(`— / ${newStop}`, { exact: true })).toBeVisible()
  await controls.getByRole('button', { name: '暂停', exact: true }).click()
  await expect(controls).toContainText(':00.456')
  await expect.poll(last).toMatchObject({ timestamp: at, high: 1.1006, close: 1.1006, volume: 2, ctraderClosed: false })
  const tickRequests = () => messages.filter(message => message.type === 2145).length
  expect(tickRequests()).toBe(1)

  await page.reload()
  await expect(mode).toHaveValue('tick')
  await expect(controls).toContainText('第 3 步')
  await expect.poll(last).toMatchObject({ timestamp: at, close: 1.1006, volume: 2 })
  await mode.selectOption('kline')
  await step.selectOption('5s')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect(controls).toContainText(':10 ')
  await expect(controls).toContainText('第 4 步')
  await expect.poll(last).toMatchObject({ timestamp: at, high: 1.1008, close: 1.1007, volume: 4 })
  await step.selectOption('1s')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect.poll(last).toMatchObject({ timestamp: at, high: 1.1009, close: 1.1004, volume: 6 })
  await step.selectOption('15s')
  await controls.getByRole('button', { name: '下一根', exact: true }).click()
  await expect.poll(last).toMatchObject({ timestamp: at, high: 1.101, low: 1.1003, close: 1.1003, volume: 8 })
  expect(tickRequests()).toBe(2)
})

test('updates a 15m chart at 1m steps and reveals every 1m bar at a 15m step', async ({ page }) => {
  const start = Date.UTC(2026, 10, 20, 14, 30)
  const forming = start + 15 * minute
  await page.clock.setFixedTime(new Date(start + 60 * minute))
  await connectFixture(page, false, { historyAvailable: time => time >= start - 15 * minute })
  const readChart = await installViewportProbe(page)
  await page.goto('./')

  const controls = page.getByTestId('replay-controls')
  const selectPeriod = async (timeframe: string) => {
    await page.getByRole('button', { name: '图表周期', exact: true }).click()
    await page.getByRole('button', { name: `选择周期 ${timeframe}`, exact: true }).click()
  }
  await selectPeriod('15m')
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const inputTime = await page.evaluate(timestamp =>
    new Date(timestamp - new Date(timestamp).getTimezoneOffset() * 60_000).toISOString().slice(0, 16), start)
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(inputTime)
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await readChart()).rightmost).toBe(start)
  await expect(controls.locator('.replay-start-time')).toContainText(inputTime.replace('T', ' '))
  await controls.getByRole('button', { name: '创建回放', exact: true }).click()
  const last = () => readChart().then(chart => chart.last)
  const next = controls.getByRole('button', { name: '下一根', exact: true })
  await expect.poll(last).toMatchObject({ timestamp: start, volume: 42, ctraderClosed: true })
  await next.click()
  await expect.poll(last).toMatchObject({ timestamp: forming, volume: 42, ctraderClosed: false })
  await next.click()
  await expect.poll(last).toMatchObject({ timestamp: forming, volume: 84, ctraderClosed: false })

  await selectPeriod('1m')
  await expect.poll(last).toMatchObject({ timestamp: forming + minute, ctraderClosed: true })
  await controls.getByLabel('步进周期').selectOption('15m')
  await next.click()
  const revealed = Array.from({ length: 29 }, (_, index) => forming + (1 + index) * minute)
  await expect.poll(async () => (await readChart()).timestamps.slice(-revealed.length)).toEqual(revealed)
  await expect.poll(last).toMatchObject({ timestamp: revealed.at(-1), ctraderClosed: true })
})

test('replays native minute steps, reveals completed chart bars, and restores a simulated trade', async ({ page }) => {
  const jumpAt = Date.UTC(2026, 10, 20, 14, 50)
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 10, 20, 15, 0, 45)))
  await page.addInitScript(() => localStorage.setItem('crypto-contract-workstation:ctrader:replay.stepPeriod.v1', '"2h"'))
  const { messages } = await connectFixture(page)
  const readChart = await installViewportProbe(page)
  const localInput = (timestamp: number) => page.evaluate(value => {
    const offset = new Date(value).getTimezoneOffset()
    return new Date(value - offset * 60_000).toISOString().slice(0, 16)
  }, timestamp)

  await page.goto('./')
  const controls = page.getByTestId('replay-controls')
  const period = page.getByRole('button', { name: '图表周期', exact: true })
  await period.click()
  await page.getByRole('button', { name: '选择周期 2m', exact: true }).click()
  await expect(controls.getByRole('button', { name: '创建回放', exact: true })).toBeEnabled()
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  const locate = page.getByRole('dialog', { name: '图表时间定位' })
  await locate.getByLabel('图表跳转时间').fill(await localInput(jumpAt))
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect.poll(async () => (await readChart()).events).toContainEqual(expect.objectContaining({ type: 'scroll', time: jumpAt }))
  await expect.poll(async () => (await readChart()).rightmost).toBe(jumpAt)
  await expect(controls.locator('.replay-start-time')).toContainText((await localInput(jumpAt)).replace('T', ' '))
  await controls.getByRole('button', { name: '回放设置', exact: true }).click()
  const setup = page.getByRole('dialog', { name: '回放会话设置' })
  await setup.getByText('IC Markets 交易规格', { exact: true }).click()
  await expect(setup.getByText('30 USD / 百万美元成交额', { exact: true })).toBeVisible()
  await expect(setup.getByText('200×（按名义金额分档）', { exact: true })).toBeVisible()
  await expect(setup.getByLabel('手续费率', { exact: true })).toHaveCount(0)
  const multiplier = setup.getByRole('spinbutton', { name: '杠杆倍率（×）' })
  const slippage = setup.getByRole('spinbutton', { name: '额外模拟滑点率' })
  const replayEnd = setup.getByLabel('回放结束时间')
  await expect(multiplier).toHaveValue('200')
  await multiplier.fill('150')
  await expect(replayEnd).toHaveCount(0)
  await setup.getByRole('button', { name: '开始历史回放', exact: true }).click()

  const next = controls.getByRole('button', { name: '下一根', exact: true })
  const lastCandle = () => readChart().then(chart => chart.last?.timestamp)
  await expect(controls).toContainText('第 1 步')
  await expect.poll(lastCandle).toBe(jumpAt)
  const replayPriceMarks = () => page.evaluate(() => {
    const { coreChart } = (window as unknown as { __viewportTestAdapter: { coreChart: import('klinecharts').Chart } }).__viewportTestAdapter
    return {
      hasTimeLine: coreChart.getOverlayById('simulation-replay-time') != null,
      price: coreChart.getStyles().candle.priceMark.last,
    }
  })
  const expectedPriceMarks = { hasTimeLine: false, price: { line: { show: true, style: 'dashed' }, text: { show: true } } }
  expect(await replayPriceMarks()).toMatchObject(expectedPriceMarks)
  await controls.getByRole('button', { name: '时间定位', exact: true }).click()
  await locate.getByLabel('图表跳转时间').fill(await localInput(jumpAt + 8 * minute))
  await locate.getByRole('button', { name: '跳转', exact: true }).click()
  await expect(page.getByRole('contentinfo')).toContainText('图表已跳转到')
  expect(await lastCandle()).toBe(jumpAt)
  await expect(controls.getByLabel('步进周期')).toHaveValue('1m')
  await next.click()
  await expect(controls).toContainText('第 2 步')
  await expect.poll(() => messages.some(message => message.type === 2137 && message.period === 1)).toBe(true)
  await expect.poll(async () => (await readChart()).last).toMatchObject({ timestamp: jumpAt + 2 * minute, ctraderClosed: false })
  expect(await replayPriceMarks()).toMatchObject(expectedPriceMarks)

  const trade = page.getByRole('complementary', { name: '模拟下单面板' })
  await expect(trade.getByRole('spinbutton', { name: '手数', exact: true })).toHaveValue('0.01')
  const settingsButton = controls.getByRole('button', { name: '回放设置', exact: true })
  const applyOrderSettings = setup.getByRole('button', { name: '应用交易参数' })
  const walletBalance = setup.getByRole('spinbutton', { name: '钱包余额' })
  const setBalance = setup.getByRole('button', { name: '设置余额' })
  const done = setup.getByRole('button', { name: '完成', exact: true })
  await settingsButton.click()
  await expect(setup.getByText('10000 USD', { exact: true })).toBeVisible()
  await expect(multiplier).toHaveValue('150')
  await expect(replayEnd).toHaveCount(0)
  await expect(setup.getByLabel('回放速度')).toHaveCount(0)
  await expect(setup.getByLabel('步进周期')).toHaveCount(0)
  await expect(setup.getByLabel('显示主图交易标记')).toHaveCount(0)
  await multiplier.fill('201')
  await expect(applyOrderSettings).toBeDisabled()
  await multiplier.fill('100')
  await slippage.fill('1')
  await expect(applyOrderSettings).toBeDisabled()
  await slippage.fill('0.001')
  await applyOrderSettings.click()
  await expect(applyOrderSettings).toBeDisabled()
  await done.click()
  await expect(trade.getByText('模拟杠杆 · 100×')).toBeVisible()
  await trade.getByRole('button', { name: '计算预估', exact: true }).click()
  await expect(trade.getByText('1.1016', { exact: true })).toBeVisible()
  await expect(trade.getByText('11.016', { exact: true })).toBeVisible()
  await expect(trade.getByText('0.033048', { exact: true })).toBeVisible()
  await trade.getByRole('button', { name: '开多', exact: true }).click()
  const position = page.getByTestId('position-long')
  await expect(position).toBeVisible()
  await settingsButton.click()
  await expect(walletBalance).toHaveValue('9999.966952')
  await walletBalance.fill('-1')
  await expect(setBalance).toBeDisabled()
  await walletBalance.fill('12500')
  await setBalance.click()
  await expect(setBalance).toBeDisabled()
  await done.click()
  await expect(position).toBeVisible()
  expect(messages.filter(message => message.type === 2121)).toHaveLength(1)
  expect(messages.filter(message => message.type === 2177)).toHaveLength(1)
  await next.click()
  await expect(controls).toContainText('第 3 步')
  await expect.poll(lastCandle).toBe(jumpAt + 2 * minute)

  await page.reload()
  await expect(controls).toContainText('第 3 步')
  await expect(position).toBeVisible()
  await settingsButton.click()
  await expect(multiplier).toHaveValue('100')
  await expect(slippage).toHaveValue('0.001')
  await expect(walletBalance).toHaveValue('12500')
  await setup.getByRole('button', { name: '使用默认杠杆' }).click()
  await expect(multiplier).toHaveValue('200')
  await applyOrderSettings.click()
  await expect(applyOrderSettings).toBeDisabled()
  await done.click()
  await expect(trade.getByText('模拟杠杆 · 200×')).toBeVisible()
  await expect.poll(lastCandle).toBe(jumpAt + 2 * minute)

  async function verifyTradingRecords() {
    await page.getByRole('tab', { name: '成交记录', exact: true }).click()
    const trades = page.getByRole('tabpanel', { name: '成交记录' })
    const fill = trades.getByRole('listitem')
    await expect(fill).toContainText('多仓')
    await expect(fill).toContainText('0.01 手')
    await expect(fill).toContainText('佣金')
    await expect(fill).toBeInViewport({ ratio: 1 })
    expect(await trades.evaluate(panel => panel.scrollWidth)).toBeLessThanOrEqual(await trades.evaluate(panel => panel.clientWidth))

    await page.getByRole('tab', { name: '账户流水', exact: true }).click()
    const ledger = page.getByRole('tabpanel', { name: '账户流水' })
    const entries = ledger.getByRole('listitem')
    await expect(entries.first()).toContainText('余额调整')
    await expect(entries.first()).toContainText('+2,500.0330 USD')
    await expect(entries.nth(1)).toContainText('交易佣金')
    await expect(entries.nth(1)).toContainText('-0.0330 USD')
    await expect(entries.nth(2)).toContainText('初始资金')
    await expect(ledger.getByText('变动后余额').first()).toBeInViewport()
    expect(await ledger.evaluate(panel => panel.scrollWidth)).toBeLessThanOrEqual(await ledger.evaluate(panel => panel.clientWidth))
  }

  await verifyTradingRecords()
  const reviewTab = page.getByRole('tab', { name: '复盘统计', exact: true })
  await reviewTab.click()
  const review = page.getByRole('tabpanel', { name: '复盘统计' })
  const balance = review.getByRole('slider', { name: '钱包余额曲线' })
  await expect(balance).toBeInViewport({ ratio: 1 })
  await expect(balance).toHaveAttribute('aria-valuenow', '2')
  await expect(balance).toHaveAttribute('aria-valuetext', /USD/)
  await balance.press('Home')
  await expect(balance).toHaveAttribute('aria-valuenow', '0')
  await review.getByRole('button', { name: '回撤', exact: true }).click()
  await expect(review.getByRole('slider', { name: '回撤曲线' })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('navigation', { name: '工作台快捷操作' }).getByRole('button', { name: /持仓/ }).click()
  await reviewTab.click()
  await expect(balance).toBeVisible()
  await review.getByRole('button', { name: '回撤', exact: true }).press('Tab')
  await expect(balance).toBeFocused()
  await review.getByRole('region', { name: '交易表现' }).scrollIntoViewIfNeeded()
  await expect(review.getByText('强平次数')).toBeInViewport()
  expect(await review.evaluate(panel => panel.scrollWidth)).toBeLessThanOrEqual(await review.evaluate(panel => panel.clientWidth))
  await verifyTradingRecords()
})
