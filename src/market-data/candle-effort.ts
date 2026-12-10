export const NQ_TICK_SIZE = 0.25

export function isNqEffortSymbol(symbol: string): boolean {
  return /^NQ(?:\.FUT|[FGHJKMNQUVXZ]\d{1,4})?$/i.test(symbol)
}

interface EffortSide { volume: number; poc: number }

export interface CandleEffort {
  buy: EffortSide
  sell: EffortSide
  highDelta: number
  lowDelta: number
  highBuyPoc: number
  lowSellPoc: number
}

export class EffortLevels {
  private readonly levels = new Map<number, { buy: number; sell: number }>()

  add(price: number, size: number, side: 'buy' | 'sell'): void {
    this.addLevel(Math.round(price / NQ_TICK_SIZE), side === 'buy' ? size : 0, side === 'sell' ? size : 0)
  }

  private addLevel(tick: number, buy: number, sell: number): void {
    const level = this.levels.get(tick)
    if (level) {
      level.buy += buy
      level.sell += sell
    } else {
      this.levels.set(tick, { buy, sell })
    }
  }

  pack(): Float64Array<ArrayBuffer> {
    const rows = new Float64Array(this.levels.size * 3)
    let index = 0
    for (const [tick, { buy, sell }] of this.levels) {
      rows[index++] = tick
      rows[index++] = buy
      rows[index++] = sell
    }
    return rows
  }

  merge(rows: Float64Array): void {
    for (let index = 0; index < rows.length; index += 3) this.addLevel(rows[index], rows[index + 1], rows[index + 2])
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
    for (const [tick, level] of this.levels) {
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
      highDelta, lowDelta, highBuyPoc: highBuyPoc * NQ_TICK_SIZE, lowSellPoc: lowSellPoc * NQ_TICK_SIZE }
  }
}
