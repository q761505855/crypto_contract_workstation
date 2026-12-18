export const NQ_TICK_SIZE = 0.25

export function isNqEffortSymbol(symbol: string): boolean {
  return /^M?NQ(?:\.FUT|[FGHJKMNQUVXZ]\d{1,4}| \d{2}-\d{2})?$/i.test(symbol)
}

interface EffortSide { volume: number; poc: number }

export interface CandleEffort {
  buy: EffortSide
  sell: EffortSide
  highDelta: number
  lowDelta: number
  highBuyPoc: number
  lowSellPoc: number
  /** Sorted triples of price tick, cumulative total volume, and cumulative signed Delta. */
  priceTotals?: Float64Array<ArrayBuffer>
}

const packedStride = 4
const totalsStride = 3

export function effortBandTotals(rows: Float64Array, lowTick: number, highTick: number): { volume: number; delta: number } {
  function before(tick: number) {
    let low = 0
    let high = rows.length / totalsStride
    while (low < high) {
      const middle = (low + high) >>> 1
      if (rows[middle * totalsStride] < tick) low = middle + 1
      else high = middle
    }
    return (low - 1) * totalsStride
  }
  const from = before(lowTick)
  const to = before(highTick + 1)
  return { volume: (rows[to + 1] ?? 0) - (rows[from + 1] ?? 0), delta: (rows[to + 2] ?? 0) - (rows[from + 2] ?? 0) }
}

export class EffortLevels {
  private readonly levels = new Map<number, { buy: number; sell: number; volume: number }>()

  add(price: number, size: number, side?: 'buy' | 'sell'): void {
    this.addLevel(Math.round(price / NQ_TICK_SIZE), side === 'buy' ? size : 0, side === 'sell' ? size : 0, size)
  }

  private addLevel(tick: number, buy: number, sell: number, volume: number): void {
    const level = this.levels.get(tick)
    if (level) {
      level.buy += buy
      level.sell += sell
      level.volume += volume
    } else {
      this.levels.set(tick, { buy, sell, volume })
    }
  }

  pack(): Float64Array<ArrayBuffer> {
    const rows = new Float64Array(this.levels.size * packedStride)
    let index = 0
    for (const [tick, { buy, sell, volume }] of this.levels) {
      rows[index++] = tick
      rows[index++] = buy
      rows[index++] = sell
      rows[index++] = volume
    }
    return rows
  }

  merge(rows: Float64Array): void {
    for (let index = 0; index < rows.length; index += packedStride) {
      this.addLevel(rows[index], rows[index + 1], rows[index + 2], rows[index + 3])
    }
  }

  summarize(low: number, high: number): CandleEffort {
    const lowTick = Math.round(low / NQ_TICK_SIZE)
    const highTick = Math.round(high / NQ_TICK_SIZE)
    const buy = { volume: 0, poc: lowTick, peak: 0 }
    const sell = { volume: 0, poc: highTick, peak: 0 }
    let highDelta = 0
    let lowDelta = 0
    let highBuyPoc = highTick
    let lowSellPoc = lowTick
    const edge = Math.floor((highTick - lowTick) / 4)
    const priceTotals = new Float64Array(this.levels.size * totalsStride)
    let volume = 0
    let net = 0
    let index = 0
    for (const tick of [...this.levels.keys()].sort((a, b) => a - b)) {
      const level = this.levels.get(tick)!
      volume += level.volume
      net += level.buy - level.sell
      priceTotals[index++] = tick
      priceTotals[index++] = volume
      priceTotals[index++] = net
      if (!(level.buy || level.sell)) continue
      buy.volume += level.buy
      sell.volume += level.sell
      if (level.buy > buy.peak || (level.buy === buy.peak && tick > buy.poc)) {
        buy.peak = level.buy
        buy.poc = tick
      }
      if (level.sell > sell.peak || (level.sell === sell.peak && tick < sell.poc)) {
        sell.peak = level.sell
        sell.poc = tick
      }
      const delta = level.buy - level.sell
      if (tick >= highTick - edge) {
        highDelta += delta
        const peak = this.levels.get(highBuyPoc)?.buy ?? 0
        if (level.buy > peak || (level.buy === peak && tick > highBuyPoc)) highBuyPoc = tick
      }
      if (tick <= lowTick + edge) {
        lowDelta += delta
        const peak = this.levels.get(lowSellPoc)?.sell ?? 0
        if (level.sell > peak || (level.sell === peak && tick < lowSellPoc)) lowSellPoc = tick
      }
    }
    return { buy: { volume: buy.volume, poc: buy.poc * NQ_TICK_SIZE },
      sell: { volume: sell.volume, poc: sell.poc * NQ_TICK_SIZE },
      highDelta, lowDelta, highBuyPoc: highBuyPoc * NQ_TICK_SIZE, lowSellPoc: lowSellPoc * NQ_TICK_SIZE, priceTotals }
  }
}
