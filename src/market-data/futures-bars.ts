import { aggregateLocalBars, type LocalBar } from './local-bars'
import { BYBIT_DAY_MS as DAY } from './bybit/trades'
import { alignOpenTime } from './intervals'
import { EffortLevels } from './candle-effort'
import { newYorkCashWindows } from '../chart/market-session-times'

export type ArchiveBarPeriod = '15s' | '1m' | '1h' | '1d'
export interface BarResult {
  kind: 'bars'
  bars: Record<ArchiveBarPeriod, LocalBar[]>
  effort?: { levels: Map<number, Float64Array<ArrayBuffer>>; cashBars: LocalBar[] }
}

type TradeBar = LocalBar & { first: number; last: number }
type FuturesPrint = { time: number; size: number; price: number; side?: 'Buy' | 'Sell' }

function addEffort(levels: Map<number, EffortLevels>, open: number, price: number, size: number, side?: 'buy' | 'sell') {
  let group = levels.get(open)
  if (!group) levels.set(open, group = new EffortLevels())
  group.add(price, size, side)
}

function packEffort(levels: Map<number, EffortLevels>): Map<number, Float64Array<ArrayBuffer>> {
  return new Map([...levels].map(([open, group]) => [open, group.pack()]))
}

export async function aggregateFuturesDay(start: number, effortPeriod: ArchiveBarPeriod | undefined,
  scan: (accept: (trade: FuturesPrint) => void) => void | Promise<void>): Promise<BarResult> {
  const bars = new Map<number, TradeBar>()
  const cash = effortPeriod ? [...newYorkCashWindows(start, start + DAY)][0] : undefined
  const effortLevels = new Map<number, EffortLevels>()
  await scan(trade => {
    const openTime = alignOpenTime(trade.time, '15s', 'floor')
    const { price, size, time, side } = trade
    if (effortPeriod) {
      const effortOpen = alignOpenTime(time, effortPeriod, 'floor')
      const direction = side === 'Buy' ? 'buy' : side === 'Sell' ? 'sell' : undefined
      addEffort(effortLevels, effortOpen, price, size, direction)
    }
    const bar = bars.get(openTime)
    if (!bar) {
      bars.set(openTime, { openTime, open: price, high: price, low: price, close: price,
        tradeCount: 1, volume: size, quoteVolume: price * size, first: time, last: time })
      return
    }
    if (time < bar.first) { bar.first = time; bar.open = price }
    if (time >= bar.last) { bar.last = time; bar.close = price }
    bar.high = Math.max(bar.high, price)
    bar.low = Math.min(bar.low, price)
    bar.volume += size
    bar.quoteVolume += price * size
    bar.tradeCount++
  })
  const secondBars = [...bars.values()].sort((a, b) => a.openTime - b.openTime).map(({ first: _first, last: _last, ...bar }) => bar)
  const minuteBars = aggregateLocalBars(secondBars, '1m')
  const hours = aggregateLocalBars(minuteBars, '1h')
  return { kind: 'bars', bars: { '15s': secondBars, '1m': minuteBars, '1h': hours, '1d': aggregateLocalBars(hours, '1d') },
    ...(effortPeriod && { effort: {
      levels: packEffort(effortLevels),
      cashBars: cash ? aggregateLocalBars(secondBars.filter(bar => bar.openTime >= cash.open && bar.openTime < cash.close), effortPeriod) : [],
    } }),
  }
}
