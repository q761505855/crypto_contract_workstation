import { describe, expect, it, vi } from 'vitest'
import { DatabentoFiles, type DatabentoArchive } from './files'
import { DatabentoMarket } from './market'
import { tradeDbn } from './dbn-test-fixture'
import { toChartCandle } from '../chart-candle'
import { WORKSTATION_TIMEFRAMES } from '../intervals'

function archiveMarket(symbol: string, orders: Record<string, Parameters<typeof tradeDbn>[0]>) {
  const files = new DatabentoFiles()
  const archives: DatabentoArchive[] = Object.entries(orders).map(([date, rows]) => ({
    symbol, day: date, start: Date.parse(date), filename: `${date}.dbn`,
    handle: { getFile: async () => ({ arrayBuffer: async () => tradeDbn(rows, {
      from: Number(date.replaceAll('-', '')), to: 20261201,
    }).buffer } as File) } as FileSystemFileHandle,
  }))
  vi.spyOn(files, 'list').mockResolvedValue(new Map([[symbol, archives]]))
  const market = new DatabentoMarket(files)
  market.setActiveDays(symbol, Object.keys(orders))
  return market
}

describe('Databento Range history', () => {
  it('joins UTC files within one session and only reveals the selected trades in replay', async () => {
    const symbol = 'NQZ6'
    const day = '2026-11-24'
    const midnight = Date.parse(day)
    const orders: Record<string, Parameters<typeof tradeDbn>[0]> = {
      '2026-11-23': [[symbol, midnight - 1_000, 26000, 2, 'N']],
      [day]: [[symbol, midnight, 26010, 3, 'B'], [symbol, midnight, 26010.25, 5, 'A'],
        [symbol, midnight, 26035, 7, 'B'], [symbol, midnight + 500, 26038, 11, 'B']],
    }
    const market = archiveMarket(symbol, orders)
    const query = { from: midnight - 1_000, until: midnight + 1_000 }
    const read = (tickIndex: number) => market.loadRangeCandles(symbol, '40r', {
      ...query, cursor: { until: midnight + 1, tickIndex },
    })

    const beforeBreak = (await read(0)).candles
    expect(beforeBreak).toHaveLength(1)
    expect(beforeBreak[0]).toMatchObject({ open: '26000', high: '26010', close: '26010', volume: '5', isClosed: false })
    expect(beforeBreak[0].effort).toBeUndefined()
    const afterBreak = (await read(1)).candles
    expect(afterBreak.map(bar => [bar.close, bar.volume, bar.isClosed])).toEqual([
      ['26010', '5', true], ['26010.25', '5', false],
    ])
    expect(afterBreak[0].effort).toEqual({ buy: { volume: 3, poc: 26010 }, sell: { volume: 0, poc: 26010 },
      highDelta: 3, lowDelta: 0, highBuyPoc: 26010, lowSellPoc: 26000,
      priceTotals: new Float64Array([104000, 2, 0, 104040, 5, 3]) })
    expect(afterBreak[1].effort).toBeUndefined()
    const afterGap = (await read(2)).candles
    expect(afterGap.map(bar => [bar.open, bar.close, bar.volume])).toEqual([
      ['26000', '26010', '5'], ['26010.25', '26010.25', '5'], ['26035', '26035', '7'],
    ])
    expect(afterGap[2].openTime).toBeGreaterThan(afterGap[1].openTime)
    expect(Math.floor(afterGap[2].openTime)).toBe(midnight)

    const latest = await market.loadRangeCandles(symbol, '40r', { ...query, limit: 1 })
    expect(latest.hasMore).toBe(true)
    expect(latest.candles[0]).toMatchObject({ open: '26035', close: '26038', volume: '18' })
    const older = await market.loadRangeCandles(symbol, '40r', { ...query, until: latest.candles[0].openTime })
    expect(older.candles).toHaveLength(2)
    const larger = await market.loadRangeCandles(symbol, '80r', query)
    expect(larger.candles.map(bar => [bar.open, bar.close, bar.volume])).toEqual([
      ['26000', '26010.25', '10'], ['26035', '26038', '18'],
    ])
    expect(larger.candles[0].effort).toMatchObject({ buy: { volume: 3, poc: 26010 }, sell: { volume: 5, poc: 26010.25 } })
    expect(larger.candles[1].effort).toBeUndefined()
  })

  it('calculates NQ effort in every timed period and merges price levels before scoring higher bars', async () => {
    const symbol = 'NQZ6'
    const day = 86_400_000
    const month = Date.UTC(2026, 10, 1)
    const end = Date.UTC(2026, 11, 1)
    const orders: Record<string, Parameters<typeof tradeDbn>[0]> = {}
    for (let timestamp = month; timestamp < end; timestamp += day) {
      const weekday = new Date(timestamp).getUTCDay()
      if (weekday === 0 || weekday === 6) continue
      const date = new Date(timestamp).toISOString().slice(0, 10)
      const cash = timestamp + 15 * 3_600_000
      orders[date] = [
        [symbol, cash - 3_600_000, 99, 17, 'A'],
        [symbol, cash, 100, 9, 'B'],
        [symbol, cash + 1000, 100.25, 5, 'B'],
        [symbol, cash + 16_000, 100.25, 5, 'B'],
        [symbol, cash + 17_000, 100.5, 8, 'B'],
        [symbol, cash + 18_000, 101, 2, 'N'],
      ]
    }
    const market = archiveMarket(symbol, orders)
    for (const period of WORKSTATION_TIMEFRAMES) {
      const candles = await market.loadCandles('trade', symbol, period, month - 6 * day, end - 1)
      const first = candles.find(bar => bar.effort && bar.cashPrices)
      expect(toChartCandle(first!).effortTimeframe).toBe(period)
      expect(first?.effort?.buy.poc).toBe(period === '15s' ? 100 : 100.25)
    }
    const [monthly] = await market.loadRecentCandles(symbol, '1M', end - 1, {})
    expect(monthly).toMatchObject({ isClosed: true, effort: { buy: { poc: 100.25 }, sell: { poc: 99 } },
      cashPrices: { open: 100, high: 101, low: 100, close: 101 } })
    market.setActiveDays(symbol, [Object.keys(orders).at(-1)!])
    const [incomplete] = await market.loadRecentCandles(symbol, '1M', end - 1, {})
    expect(incomplete).toMatchObject({ isClosed: false })
    expect(toChartCandle(incomplete).candleEffort).toBeUndefined()
  })
})
