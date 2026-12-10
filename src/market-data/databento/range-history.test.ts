import { describe, expect, it, vi } from 'vitest'
import { DatabentoFiles, type DatabentoArchive } from './files'
import { DatabentoMarket } from './market'
import { tradeDbn } from './dbn-test-fixture'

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
    const files = new DatabentoFiles()
    const archives: DatabentoArchive[] = Object.entries(orders).map(([date, rows]) => ({
      symbol, day: date, start: Date.parse(date), filename: `${date}.dbn`,
      handle: { getFile: async () => ({ arrayBuffer: async () => tradeDbn(rows).buffer } as File) } as FileSystemFileHandle,
    }))
    vi.spyOn(files, 'list').mockResolvedValue(new Map([[symbol, archives]]))
    const market = new DatabentoMarket(files)
    market.setActiveDays(symbol, Object.keys(orders))
    const query = { from: midnight - 1_000, until: midnight + 1_000 }
    const read = (tickIndex: number) => market.loadRangeCandles(symbol, '40r', {
      ...query, cursor: { until: midnight + 1, tickIndex },
    })

    const beforeBreak = (await read(0)).candles
    expect(beforeBreak).toHaveLength(1)
    expect(beforeBreak[0]).toMatchObject({ open: '26000', high: '26010', close: '26010', volume: '5', isClosed: false })
    const afterBreak = (await read(1)).candles
    expect(afterBreak.map(bar => [bar.close, bar.volume, bar.isClosed])).toEqual([
      ['26010', '5', true], ['26010.25', '5', false],
    ])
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
  })
})
