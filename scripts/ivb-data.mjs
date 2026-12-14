import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { createServer } from 'vite'
import { readDatabentoTrades } from '../src/market-data/databento/dbn.ts'

const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
export const load = path => server.ssrLoadModule(path)
export const close = () => server.close()
const { cmeTradingBounds, nearestContract, previousCmeTradingDay } = await load('/src/market-data/databento/trading-day.ts')
const { newYorkCashWindows } = await load('/src/chart/market-session-times.ts')
const DAY = 86_400_000

export function* sessions(folder) {
  const files = new Map()
  for (const file of readdirSync(folder).sort()) {
    const match = /^glbx-mdp3-(\d{4})(\d{2})(\d{2})\.trades\.dbn(\.zst)?$/.exec(file)
    if (!match) continue
    const day = match.slice(1, 4).join('-')
    if (files.has(day)) throw Error('重复日档 ' + day)
    files.set(day, file)
  }
  if (!files.size) throw Error('未找到 NQ.FUT 日档')
  // Detect missing cash dates inside the supplied span instead of treating them as no-signal days.
  const days = [...files.keys()]
  for (const { open } of newYorkCashWindows(Date.parse(days[0]), Date.parse(days.at(-1)) + DAY)) {
    const key = new Date(open).toISOString().slice(0, 10)
    if (!files.has(key)) console.warn('缺少现金时段日档，未计入样本', key)
  }
  const summary = new Map()
  function leader(day, contracts) {
    let prior = day
    for (let i = 0; i < 5; i++) {
      prior = previousCmeTradingDay(prior)
      const evening = summary.get(Date.parse(prior) - DAY)
      const daytime = summary.get(Date.parse(prior))
      if (!evening || !daytime) continue
      const size = symbol => (evening.pm.get(symbol) ?? 0) + (daytime.am.get(symbol) ?? 0)
      const max = Math.max(...contracts.map(size))
      if (max > 0) {
        const leaders = contracts.filter(c => size(c) === max)
        return nearestContract(leaders, day) ?? leaders.sort()[0]
      }
    }
    return nearestContract(contracts, day)
  }
  for (const [day, file] of files) {
    const start = Date.parse(day)
    const boundary = cmeTradingBounds(day).to
    const [cash] = newYorkCashWindows(start, start + DAY)
    const data = readFileSync(join(folder, file))
    const bytes = file.endsWith('.zst') ? zstdDecompressSync(data) : data
    const am = new Map(), pm = new Map()
    const byContract = new Map()
    let last = start
    const contracts = readDatabentoTrades(bytes, 'NQ.FUT', day, (symbol, { time, price, size }) => {
      if (time < last || time >= start + DAY) throw Error('跨日或乱序记录 ' + day)
      last = time
      const volumes = time < boundary ? am : pm
      volumes.set(symbol, (volumes.get(symbol) ?? 0) + size)
      if (!cash || time < cash.open || time >= cash.close) return
      let bars = byContract.get(symbol)
      if (!bars) byContract.set(symbol, bars = [])
      const timestamp = Math.floor(time / 60000) * 60000
      let bar = bars.at(-1)
      if (!bar || bar.timestamp !== timestamp) {
        bar = { timestamp, open: price, high: price, low: price, close: price }
        bars.push(bar)
      }
      bar.high = Math.max(bar.high, price)
      bar.low = Math.min(bar.low, price)
      bar.close = price
    })
    const contract = leader(day, summary.get(start - DAY)?.contracts ?? contracts)
    summary.set(start, { am, pm, contracts })
    if (!cash) continue
    const bars = byContract.get(contract) ?? []
    if (bars.length !== (cash.close - cash.open) / 60000 || bars.some((bar, i) => bar.timestamp !== cash.open + i * 60000)) {
      throw Error(day + ' ' + contract + ' 现金时段分钟线缺失')
    }
    yield { day, contract, bars, cash, step: 60_000 }
  }
}
