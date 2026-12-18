import { describe, expect, it, vi } from 'vitest'
import { PINNED_PERIODS_KEY } from '../chart/period-preferences'
import { CHART_INDICATORS_PREFERENCE, type JsonValue } from '../chart/indicator-preferences'
import { orderFlowSettings } from '../chart/order-flow-preferences'
import { PIVOTS_DEFAULT_PARAMS } from '../chart/pivots'
import { DEFAULT_SYMBOL, SUPPORTED_PERIODS } from '../chart/chart-config'
import { TRADE_MARKER_STYLE_KEY, saveTradeMarkerStyle } from '../chart/trade-overlay-preferences'
import { ReplayEngine } from '../replay/replay-engine'
import { ReplayCloudStorage } from './replay-cloud-storage'
import type { ReplaySession } from '../replay/models'
import { DEFAULT_REPLAY_TRADING_DEFAULTS, REPLAY_TRADING_DEFAULTS_KEY, saveReplayTradingDefaults } from '../replay/trading-defaults'
import { SimulationEngine } from '../simulation/simulation-engine'
import { IndexedDbReplaySessionStore } from '../storage/replay-session-store'
import { IndexedDbSimulationStateStore } from '../storage/simulation-state-store'
import type { MarketCandle, MarketSymbol } from '../market-data/models'
import { PRICE_SOURCE_KEY } from '../market-data/price-source-preferences'
import { OKX_SYMBOL_STORAGE_KEY } from '../market-data/symbol-preferences'
import {
  BACKUP_FILE_TYPE,
  BACKUP_SCHEMA_VERSION,
  type BackupEnvelope,
  type BackupPreferences,
  WorkstationBackupService,
} from '../storage/backup-service'
import {
  GitHubConflictError,
  type GitHubFile,
  type GitHubSnapshot,
  GitHubContentsClient,
} from './github-client'
import {
  ALL_SYNC_SELECTION,
  GitHubSyncService,
  gunzip,
  gzip,
  sha256,
} from './sync-service'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function symbol(): MarketSymbol {
  return {
    symbol: 'BTCUSDT',
    baseAsset: 'BTC',
    quoteAsset: 'USDT',
    contractType: 'PERPETUAL',
    status: 'TRADING',
    onboardDate: 0,
    pricePrecision: 2,
    quantityPrecision: 3,
  }
}

function candle(openTime: number, close = '100'): MarketCandle {
  return {
    symbol: 'BTCUSDT',
    timeframe: '1m',
    openTime,
    closeTime: openTime + 59_999,
    open: '100',
    high: '110',
    low: '90',
    close,
    volume: '1',
    quoteVolume: '100',
    tradeCount: 1,
    isClosed: true,
    source: 'binance',
  }
}

function backup(): BackupEnvelope {
  // Required ensures newly introduced configuration fields need archive coverage.
  const preferences: Required<BackupPreferences> = {
    candleType: 'new_york_cash',
    candleUpColor: '#19aaff80',
    candleDownColor: '#ffad3500',
    candleTransparency: 37,
    riskReward: { mode: 'fixed-loss-percent', lossAmount: 125.75, percentage: { capital: 10000.5, percent: 1.25 } },
    showCandleHoverDetails: false,
    binanceRestBaseUrl: 'https://fapi.binance.com',
    favoriteSymbols: ['BTCUSDT'],
    ctraderAccount: 'live:19',
    priceSource: 'okx-local',
    okxSelectedSymbol: { ticker: 'ETH-USDT-SWAP', exchange: 'OKX', priceCurrency: 'USDT', type: 'PERPETUAL', pricePrecision: 2, volumePrecision: 3 },
    databentoSelectedSymbol: 'NQ.FUT',
    nt8SelectedSymbol: 'NQ 03-27',
    pinnedPeriods: ['15s', '1m', '1d', '40r', '80r'],
    replayStepPeriod: '1M',
    replayTradingDefaults: {
      sources: { ...DEFAULT_REPLAY_TRADING_DEFAULTS.sources,
        ctrader: { initialBalance: '25000.50', slippageRate: '0.001', leverageOverrides: [{ symbol: 'EURUSD', value: 175 }] },
        'databento-cme': { initialBalance: '80000', slippageRate: '0', leverageOverrides: [{ symbol: 'CB.FUT', value: 8 }] } },
      cmeFeeOverrides: [{ symbol: 'CB.FUT', value: '0' }],
    },
    showTradeOverlays: false,
    fixedRiskOrder: { takeProfitEnabled: false, takeProfitRatio: '1.75' },
    tradeMarkerStyle: {
      entryColor: '#96a2bf', profitColor: '#61d18080', lossColor: '#e6737d',
      transparency: 0, showNumber: false, showAmount: false,
    },
    chartWindowSize: { width: 870, height: 540 },
    workspace: {
      schemaVersion: 1,
      panels: { account: false, order: true, dock: false, replay: false, status: false },
      chartHeight: 820, mobileChartHeight: null, dockHeight: 260,
    },
    selectedSymbol: { ticker: 'ETHUSDT', pricePrecision: 2, volumePrecision: 3 },
    chartIndicators: {
      schemaVersion: 1,
      orderFlow: {
        footprint: { type: 'bidAsk', plotType: 'delta', layout: 'histogram', showText: false, minNotional: 0, columnWidth: 128 },
        bubbles: { marker: 'diamond', hollow: true, minRadius: 0, maxRadius: 60, maxNotional: 0, thresholdUnit: 'contracts',
          minQuantity: 0, maxQuantity: 2.5, minContracts: 10, maxContracts: 0, minLots: 0.01, maxLots: 0.5,
          sizeByVolume: false, opacityByVolume: true, fixedRadius: 11, maxBubbles: 320 },
        profile: { type: 'bidAsk', rows: 26, valueArea: 82, showPoc: false, pocColor: '#ffcc7000', showDelta: false },
        candleProfile: { type: 'volumeDelta', showDelta: false, rows: 18, columnWidth: 140, width: 85,
          showDeltaPercent: true, showDeltaAmount: false, showTotalVolume: false,
          showValues: true, showPoc: true, showValueArea: true, showLabels: false, valueArea: 76,
          volumeColor: '#12345600', valueAreaColor: '#abcded80', bidColor: '#ed1234', askColor: '#12ed34', pocColor: '#ffee88', levelColor: '#cabbde' },
        visibleProfile: { placement: 'left', offset: 0, width: 30, rows: 56, type: 'volumeDelta', showHeaders: false, showDelta: false,
          showPoc: false, showValueArea: true, valueArea: 83, showLabels: false, pocColor: '#ffe192', levelColor: '#aabbcc00',
          volumeColor: '#12345600', valueAreaColor: '#13568080', positiveColor: '#23456780', negativeColor: '#345678' },
        cvd: { reset: 'continuous', showZero: false, plot: 'candlestick' },
        vwap: { bandMode: 'percentage', lineColor: '#abecd880', lineWidth: 2, bandWidth: 0.5, bandStyle: 'dotted',
          showBand1: false, band1Distance: 0.75, band1UpColor: '#12345600', band1DownColor: '#546789',
          showBand2: true, band2Distance: 2.5, band2UpColor: '#71dfce', band2DownColor: '#6da7bc',
          showBand3: true, band3Distance: 4, band3UpColor: '#b49bf2', band3DownColor: '#8ca9ef' },
        ivb: { rule: 'long1R', minutes: '60', showLevels: false, showZone: false },
        effort: { mode: 'pressure', percentile: 94, bounds: 'poc', extendBars: 0 },
      },
      main: [
        { name: 'MA', calcParams: [7, 25, 99], visible: true, styles: null },
        { name: 'FOOTPRINT', calcParams: [], visible: false, styles: null },
        { name: 'VWAP', calcParams: [], visible: true, styles: null },
        { name: 'VISIBLE_VOLUME_PROFILE', calcParams: [], visible: false, styles: null },
        { name: 'CANDLE_VOLUME_PROFILE', calcParams: [], visible: false, styles: null },
        { name: 'IVB', calcParams: [], visible: false, styles: null },
        { name: 'RANGE_EFFORT', calcParams: [], visible: false, styles: null },
        { name: 'BIG_TRADES', calcParams: [0], visible: false, styles: {
          bubbleMode: 'aggregate',
          bubbleColors: [{ color: '#12345600' }, { color: '#23456780' }, { color: '#345678' }, { color: '#456789' }],
        } },
        { name: 'KC', calcParams: [14, 2.5, 10], visible: false, styles: { lines: [{ color: '#12345600', size: 0 }] } },
        { name: 'REGRESSION_CHANNEL', calcParams: [80, 0], visible: false, styles: { lines: [{ color: '#12345600', size: 0 }] } },
        { name: 'LINEAR_REGRESSION', calcParams: [14, 'high'], visible: false, styles: { lines: [{ color: '#52b79f00', size: 0 }, { color: '#7896c480' }] } },
        { name: 'PIVOTS', calcParams: [...PIVOTS_DEFAULT_PARAMS.slice(0, 30), '#112233', '#aa1111', '#11aa11', true, '#445566', '#aa7777', '#77aa77'], visible: false, styles: null },
        { name: 'MARKET_SESSIONS', calcParams: [], visible: false, styles: {
          sessionVisibility: [true, false, true],
          showMidday: true,
          sessionFills: [{ color: '#12345600' }, { color: '#57b5fc38' }, { color: '#ce83ef80' }],
          sessionLines: [{ style: 'solid', size: 0 }],
        } },
      ],
      sub: [{ height: 210, indicators: [
        { name: 'TTM_SQUEEZE', calcParams: [14, 2.5, 1.25], visible: true, styles: { bars: [{ noChangeColor: '#abcdef', borderSize: 0 }] } },
      ] },
      { height: 180, indicators: [{ name: 'TTM_WAVE_A', calcParams: [5, 21, 34], visible: false, styles: { bars: [{ noChangeColor: '#123456', positiveColor: '#12ab34', negativeColor: '#ed1234', borderSize: 0 }, { positiveColor: '#34ab56', negativeColor: '#ed5678' }] } }] },
      { height: 190, indicators: [{ name: 'TTM_WAVE_B', calcParams: [5, 55, 89], visible: true, styles: null }] },
      { height: 200, indicators: [{ name: 'TTM_WAVE_C', calcParams: [5, 144, 233], visible: true, styles: null }] },
      { height: 145, indicators: [{ name: 'VOLUME_DELTA', calcParams: [], visible: false, styles: null }] },
      { height: 140, indicators: [{ name: 'CVD', calcParams: [], visible: true, styles: null }] },
      { height: 190, indicators: [{ name: 'RSI', calcParams: [6, 12, 24], visible: false, styles: { rsiLevels: { oversold: 0, overbought: 100 }, rsiLines: [{ color: '#26a69a00', size: 0 }, { color: '#76808f80' }, { color: '#ef5350' }] } }] }],
    },
  }
  return {
    fileType: BACKUP_FILE_TYPE,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    kind: 'all',
    exportedAt: 1,
    data: {
      preferences,
      symbols: [symbol()],
      tradeCandles: [
        candle(Date.UTC(2024, 0, 1)),
        candle(Date.UTC(2024, 0, 1, 0, 1), '101'),
      ],
      markCandles: [candle(Date.UTC(2024, 0, 1), '99')],
      sessions: [],
      simulations: [],
    },
  }
}

class MemoryBackupService {
  readonly imports: BackupEnvelope[] = []

  constructor(private readonly value = backup()) {}

  async exportAll(): Promise<BackupEnvelope> {
    return structuredClone(this.value)
  }

  async import(value: unknown): Promise<Record<string, unknown>> {
    this.imports.push(structuredClone(value) as BackupEnvelope)
    return {}
  }
}

interface StoredFile {
  sha: string
  bytes: Uint8Array
}

class MemoryGitHubClient {
  readonly files = new Map<string, StoredFile>()
  readonly putOrder: string[] = []
  conflictOnceFor: string | null = null
  failAtomicPhase: 'blob' | 'ref' | null = null
  raceOnce: (() => Promise<void>) | null = null
  readonly atomicBatches: string[][] = []
  private head = 0
  private readonly snapshots = new Map<string, Map<string, StoredFile>>()
  private sequence = 0

  constructor(private readonly root?: string) {}

  getTarget() {
    return { owner: 'owner', repository: 'repo', branch: 'main', root: this.root }
  }

  canWrite() { return true }

  async getSnapshot(): Promise<GitHubSnapshot> {
    const commitSha = `commit-${this.head}`
    this.snapshots.set(commitSha, structuredClone(this.files))
    return { commitSha, treeSha: `tree-${this.head}` }
  }

  async getFile(path: string, options: { ref?: string } = {}): Promise<GitHubFile | null> {
    const file = (options.ref ? this.snapshots.get(options.ref)! : this.files).get(path)
    return file === undefined
      ? null
      : { path, sha: file.sha, bytes: new Uint8Array(file.bytes) }
  }

  async commitFiles(files: readonly { path: string; bytes: Uint8Array | null }[], _message: string, snapshot: GitHubSnapshot): Promise<void> {
    this.atomicBatches.push(files.map(file => file.path))
    if (this.failAtomicPhase === 'blob') throw new Error('Injected blob upload failure')
    if (this.conflictOnceFor) {
      const path = this.conflictOnceFor
      this.conflictOnceFor = null
      this.files.set(path, { sha: `raced-${++this.sequence}`, bytes: encoder.encode('remote-race') })
      this.head++
      throw new GitHubConflictError(path)
    }
    if (this.raceOnce) {
      const race = this.raceOnce
      this.raceOnce = null
      await race()
      this.head++
    }
    if (this.failAtomicPhase === 'ref' || snapshot.commitSha !== `commit-${this.head}`) throw new GitHubConflictError('manifest.json')
    for (const file of files) {
      this.putOrder.push(file.path)
      if (file.bytes === null) this.files.delete(file.path)
      else this.files.set(file.path, { sha: `sha-${++this.sequence}`, bytes: new Uint8Array(file.bytes) })
    }
    this.head++
  }

  async putFile(
    path: string,
    bytes: Uint8Array,
    _message: string,
    expectedSha?: string,
  ): Promise<string> {
    this.putOrder.push(path)
    const current = this.files.get(path)
    if (this.conflictOnceFor === path) {
      this.conflictOnceFor = null
      this.files.set(path, {
        sha: `raced-${++this.sequence}`,
        bytes: encoder.encode('remote-race'),
      })
      throw new GitHubConflictError(path)
    }
    if (
      (current !== undefined && expectedSha !== current.sha) ||
      (current === undefined && expectedSha !== undefined)
    ) {
      throw new GitHubConflictError(path)
    }
    const sha = `sha-${++this.sequence}`
    this.files.set(path, { sha, bytes: new Uint8Array(bytes) })
    return sha
  }
}

function service(
  backups: MemoryBackupService,
  now: () => number = () => 1_700_000_000_000,
): GitHubSyncService {
  return new GitHubSyncService(
    backups as unknown as WorkstationBackupService,
    now,
  )
}

function client(value: MemoryGitHubClient): GitHubContentsClient {
  return value as unknown as GitHubContentsClient
}

async function seedLegacyMonth(remote: MemoryGitHubClient): Promise<void> {
  await service(new MemoryBackupService()).upload(client(remote), 'stop')
  const path = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
  const oldPath = path.replace('data/market-history', 'market-data')
  const chunk = JSON.parse(decoder.decode(await gunzip(remote.files.get(path)!.bytes)))
  chunk.markCandles = backup().data.markCandles
  const bytes = await gzip(encoder.encode(JSON.stringify(chunk)))
  remote.files.delete(path)
  remote.files.set(oldPath, { sha: 'legacy-chunk', bytes })
  const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
  const entry = value.files.find((item: { path: string }) => item.path === path)
  entry.path = oldPath
  entry.size = bytes.length
  entry.checksum = await sha256(bytes)
  remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
}

describe('GitHubSyncService', () => {
  it('backs up and restores one replay with trades, keeps other data, and detects cross-device edits', async () => {
    const root = 'projects/crypto-contract-workstation/experiments/ctrader'
    const remote = new MemoryGitHubClient(root)
    const fromDevice = () => {
      const database = crypto.randomUUID()
      const values = new Map<string, string>()
      const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
      const backups = new WorkstationBackupService(database, storage, Date.now, undefined, { includeMarketHistory: false })
      const sync = new GitHubSyncService(backups, Date.now, { scope: 'ctrader' })
      return { backups, sync, storage, cloud: new ReplayCloudStorage(backups, sync, client(remote), storage),
        replays: new IndexedDbReplaySessionStore(database), simulations: new IndexedDbSimulationStateStore(database) }
    }
    const first = fromDevice()
    const second = fromDevice()
    const row = candle(Date.UTC(2024, 0, 1))
    const replay = { ...ReplayEngine.create({ symbol: DEFAULT_SYMBOL, period: SUPPORTED_PERIODS[0],
      startTime: row.openTime, endTime: row.openTime + 60_000 }, [row], { buffered: true }).snapshot(),
    name: '复盘记录', active: false, hasTrades: true }
    const extra = { ...replay, id: crypto.randomUUID(), hasTrades: false }
    await first.replays.put(replay)
    await first.replays.put(extra)
    const simulation = SimulationEngine.create(replay)
    simulation.open('long', { quantity: '1' }, row)
    await first.simulations.save(simulation.snapshot())
    await first.sync.upload(client(remote), 'stop', { config: true, sessions: false, marketData: false })
    const prefs = remote.files.get('config/preferences.json')

    await first.cloud.save(replay.id)
    expect(remote.atomicBatches.at(-1)).toEqual([`sessions/${replay.id}.json`, `trades/${replay.id}.json`, 'manifest.json'])
    expect(remote.files.get('config/preferences.json')).toEqual(prefs)
    const [cloudSession] = await second.cloud.list()
    expect(cloudSession.session.name).toBe(replay.name)
    await second.replays.put(extra)
    await second.cloud.restore(cloudSession, () => true)
    expect(await second.simulations.load(replay.id)).toEqual(await first.simulations.load(replay.id))
    expect((await second.replays.list()).map(session => session.id).sort()).toEqual([replay.id, extra.id].sort())
    expect(second.cloud.hasBackup(replay.id)).toBe(true)

    await first.replays.updateDetails(replay.id, { name: replay.name, notes: '第一台设备' })
    const restarted = new ReplayCloudStorage(first.backups, first.sync, client(remote), first.storage)
    try {
      restarted.start()
      await vi.waitFor(() => expect(restarted.getStatus().get(replay.id)?.phase).toBe('synced'), { timeout: 3_000 })
    } finally { restarted.stop() }
    await second.replays.updateDetails(replay.id, { name: replay.name, notes: '第二台设备' })
    await second.cloud.save(replay.id)
    expect(second.cloud.getStatus().get(replay.id)?.conflictVersion).toBeDefined()
    expect((await second.replays.get(replay.id))?.notes).toBe('第二台设备')
    expect((await first.cloud.list())[0].session.notes).toBe('第一台设备')
    await expect(second.cloud.restore(cloudSession, () => true)).rejects.toThrow('云端会话已变化')

    const [latest] = await second.cloud.list()
    const trade = remote.files.get(`trades/${replay.id}.json`)!
    const originalBytes = trade.bytes
    trade.bytes = encoder.encode('bad file')
    await expect(second.cloud.restore(latest, () => true)).rejects.toThrow('校验失败')
    expect((await second.replays.get(replay.id))?.notes).toBe('第二台设备')
    trade.bytes = originalBytes
    await expect(second.cloud.restore(latest, () => false)).rejects.toThrow('退出当前回放')
    await second.cloud.restore(latest, () => true)
    expect((await second.replays.get(replay.id))?.notes).toBe('第一台设备')
    await second.replays.delete(replay.id)
    expect((await second.cloud.list()).map(item => item.session.id)).toEqual([replay.id])

    // A session-only legacy archive still restores, including explicit empty simulation data.
    await first.sync.upload(client(remote), 'stop', { config: false, sessions: true, marketData: false })
    const legacy = (await second.cloud.list()).find(item => item.session.id === extra.id)!
    const staleState = SimulationEngine.create(extra)
    staleState.open('long', { quantity: '1' }, row)
    await second.simulations.save(staleState.snapshot())
    await second.cloud.restore(legacy, () => true)
    expect(await second.simulations.load(extra.id)).toBeUndefined()
  })

  it('confines the cTrader config, session and trade round trip to the experiment without accessing market history', async () => {
    const remote = new MemoryGitHubClient('projects/crypto-contract-workstation/experiments/ctrader')
    await seedLegacyMonth(remote)
    const legacyPath = 'market-data/BTCUSDT/1m/2024/01.json.gz'
    const original = remote.files.get(legacyPath)
    const value = backup()
    const prefs = { ...value.data.preferences!, favoriteSymbols: ['EURUSD'], pinnedPeriods: ['2m', '6h'],
      replayStepPeriod: 'tick', selectedSymbol: { ticker: 'EURUSD', exchange: 'CTRADER', pricePrecision: 5 } } as const
    value.data.preferences = { ...prefs, favoriteSymbols: [...prefs.favoriteSymbols], pinnedPeriods: [...prefs.pinnedPeriods] }
    const nativeSession = { ...ReplayEngine.create({
      symbol: { ticker: 'EURUSD', exchange: 'CTRADER' },
      period: { multiplier: 1, timespan: 'minute', text: '1m' }, startTime: 0, endTime: 59_999,
    }, [{ ...candle(0), symbol: 'EURUSD' }]).snapshot(),
    endTime: 120_000, marketSource: 'ctrader', cursorTimeframe: 'tick', cursorTickIndex: 0,
    currentTime: 60_123, visibleUntil: 60_124, candleCount: 2, currentIndex: 1, status: 'paused', hasTrades: true,
    tradingConfig: {
      initialBalance: '10000', leverage: 100, feeRate: '0', slippageRate: '0', maintenanceMarginRate: '0', liquidationFeeRate: '0',
      ctrader: {
        accountCurrency: 'USD', quoteCurrency: 'USD', quoteToUsd: '1', usdToAccount: '1',
        lotSize: '100000', minQuantity: '1000', quantityStep: '1000', maxQuantity: '10000000',
        accountLeverage: 100, leverageTiers: [] as { upToUsd: string; leverage: number }[], marginMode: 'max',
        stopOutRate: '0.5', stopOutMode: 'smart', stopOutOrder: 'margin', canShort: true, tradingMode: 0,
        pnlConversionFeeRate: '0', commission: { type: 1, rate: '30', minimumUsd: '0', minimumQuote: '0' },
        swap: { type: 'pips', long: '-0.79', short: '0.12', pipPosition: 4, periodHours: 24,
          utcMinute: 1320, tripleDay: 3, skipPeriods: 0, weekends: false, moneyDigits: 2 },
      },
    } } as const
    value.data.sessions = [nativeSession]
    const engine = SimulationEngine.create(nativeSession)
    engine.open('long', { lots: '0.01' }, { ...candle(0), symbol: 'EURUSD', close: '1.10', source: 'ctrader' })
    engine.setOrderSettings({ leverage: 25, slippageRate: '0.001' })
    engine.setWalletBalance('0', nativeSession.currentTime)
    value.data.simulations = [engine.snapshot()]
    const backups = new MemoryBackupService(value)
    const sync = new GitHubSyncService(backups as unknown as WorkstationBackupService, Date.now, { scope: 'ctrader' })
    const wrongTarget = new MemoryGitHubClient('projects/crypto-contract-workstation')
    await expect(sync.upload(client(wrongTarget), 'stop')).rejects.toThrow('命名空间')
    expect(wrongTarget.putOrder).toEqual([])
    const before = remote.atomicBatches.length
    await expect(sync.upload(client(remote), 'stop', { marketData: true, config: false, sessions: false })).resolves.toMatchObject({ files: 0 })
    expect(remote.atomicBatches).toHaveLength(before)
    const getFile = vi.spyOn(remote, 'getFile')
    await sync.upload(client(remote), 'stop')
    expect((await sync.readConfig(client(remote))).preferences).toEqual(value.data.preferences)
    await sync.pull(client(remote))
    expect(getFile.mock.calls.some(([path]) => path.startsWith('market-data/') || path.startsWith('data/market-history/'))).toBe(false)
    expect(remote.files.get(legacyPath)).toEqual(original)
    expect(backups.imports[0].data).toMatchObject({
      preferences: value.data.preferences, sessions: [nativeSession],
      tradeCandles: [], symbols: [], simulations: value.data.simulations,
    })

    const targetStorage = new Map<string, string>()
    const target = new WorkstationBackupService(`ctrader-cloud-target-${crypto.randomUUID()}`, {
      getItem: key => targetStorage.get(key) ?? null,
      setItem: (key, value) => { targetStorage.set(key, value) },
    }, Date.now, undefined, { includeMarketHistory: false })
    const restore = new GitHubSyncService(target, Date.now, { scope: 'ctrader' })
    await restore.pull(client(remote))
    const beforeInvalidPull = (await target.exportAll()).data
    expect(beforeInvalidPull.preferences).toEqual(value.data.preferences)
    expect(beforeInvalidPull.sessions).toEqual([nativeSession])
    expect(beforeInvalidPull.simulations).toEqual(value.data.simulations)
    const sessionArchive = await target.exportSession(nativeSession.id)
    expect(sessionArchive.data).toEqual({ sessions: [nativeSession], simulations: value.data.simulations })
    expect(sessionArchive.data.simulations![0].config).toMatchObject({ leverage: 25, slippageRate: '0.001' })
    expect(sessionArchive.data.simulations![0].account.walletBalance).toBe('0')
    expect(sessionArchive.data.simulations![0].ledger.at(-1)).toMatchObject({
      type: 'balance_adjustment', balanceAfter: '0', tradeId: null,
    })
    const localStorage = new Map<string, string>()
    const local = new WorkstationBackupService(`ctrader-json-target-${crypto.randomUUID()}`, {
      getItem: key => localStorage.get(key) ?? null,
      setItem: (key, content) => { localStorage.set(key, content) },
    })
    await local.import(JSON.parse(JSON.stringify(sessionArchive)))
    await local.import(JSON.parse(JSON.stringify(await target.exportAll())))
    expect((await local.exportSession(nativeSession.id)).data).toEqual(sessionArchive.data)
    for (const config of [
      ...[undefined, null, 0, 2.5, 101].map(leverage => ({ leverage })),
      ...[undefined, null, '', '-0.1', '1'].map(slippageRate => ({ slippageRate })),
    ]) {
      const invalidArchive = structuredClone(sessionArchive)
      Object.assign(invalidArchive.data.simulations![0].config, config)
      await expect(local.import(invalidArchive)).rejects.toThrow(/leverage|杠杆|slippageRate|滑点率/)
      expect((await local.exportSession(nativeSession.id)).data).toEqual(sessionArchive.data)
    }
    for (const adjustment of [
      { amount: undefined }, { amount: null }, { amount: '0' }, { balanceAfter: '-1' }, { tradeId: 'trade-1' },
    ]) {
      const invalidArchive = structuredClone(sessionArchive)
      Object.assign(invalidArchive.data.simulations![0].ledger.at(-1)!, adjustment)
      await expect(local.import(invalidArchive)).rejects.toThrow(/ledger/)
      expect((await local.exportSession(nativeSession.id)).data).toEqual(sessionArchive.data)
    }
    const path = `sessions/${nativeSession.id}.json`
    const invalid = encoder.encode(JSON.stringify({ ...nativeSession, visibleUntil: nativeSession.visibleUntil - 1 }))
    remote.files.get(path)!.bytes = invalid
    const manifestFile = remote.files.get('manifest.json')!
    const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
    const entry = manifest.files.find((item: { path: string }) => item.path === path)
    entry.checksum = await sha256(invalid)
    entry.size = invalid.length
    manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    await expect(restore.pull(client(remote))).rejects.toThrow('visibleUntil')
    expect((await target.exportAll()).data).toEqual(beforeInvalidPull)
  })

  it('reads validated configuration from a fixed snapshot without importing business data', async () => {
    const remote = new MemoryGitHubClient()
    const backups = new MemoryBackupService()
    const sync = service(backups)
    await sync.upload(client(remote), 'stop')
    const value = await sync.readConfig(client(remote))
    expect(value.preferences).toEqual(backup().data.preferences)
    expect(backups.imports).toHaveLength(0)
    const before = structuredClone(remote.files)
    const prefs = { ...value.preferences!, favoriteSymbols: [], pinnedPeriods: [] }
    await sync.writeConfig(client(remote), prefs, value)
    expect((await sync.readConfig(client(remote))).preferences).toEqual(prefs)
    for (const [path, file] of before) if (!path.startsWith('config/') && path !== 'manifest.json') {
      expect(remote.files.get(path)?.sha).toBe(file.sha)
      expect([...remote.files.get(path)!.bytes]).toEqual([...file.bytes])
    }
  })
  it('round-trips the complete configuration through real storage and retains workspace false, null and legacy absence', async () => {
    const storage = () => {
      const values = new Map<string, string>()
      return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
    }
    const sourceStorage = storage()
    const targetStorage = storage()
    const sourceBackups = new WorkstationBackupService(`workspace-cloud-source-${crypto.randomUUID()}`, sourceStorage)
    const targetBackups = new WorkstationBackupService(`workspace-cloud-target-${crypto.randomUUID()}`, targetStorage)
    const complete: BackupPreferences = { ...backup().data.preferences!, priceSource: 'databento-cme' }
    const configArchive: BackupEnvelope = { ...backup(), kind: 'preferences', data: { preferences: complete } }
    await sourceBackups.import(configArchive)
    expect((await sourceBackups.exportPreferences()).data.preferences).toEqual(complete)
    const source = new GitHubSyncService(sourceBackups)
    const target = new GitHubSyncService(targetBackups)
    const remote = new MemoryGitHubClient()
    const selection = { config: true, sessions: false, marketData: false }
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    const restoredConfig = (await targetBackups.exportPreferences()).data.preferences
    expect(restoredConfig).toEqual(complete)
    for (const group of ['profile', 'candleProfile', 'visibleProfile'] as const) {
      expect(orderFlowSettings(group, restoredConfig?.chartIndicators?.orderFlow).valueArea).toBe(82)
    }
    expect(JSON.parse(targetStorage.getItem('workspace.layout.v1')!)).toEqual(complete.workspace)

    sourceStorage.setItem('marketData.nt8SelectedSymbol.v1', '"ES 03-27"')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    sourceStorage.setItem('marketData.priceSource.v1', '"nt8"')
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, priceSource: 'nt8', nt8SelectedSymbol: 'ES 03-27' })
    sourceStorage.setItem('marketData.nt8SelectedSymbol.v1', JSON.stringify(complete.nt8SelectedSymbol))
    sourceStorage.setItem('marketData.priceSource.v1', JSON.stringify(complete.priceSource))
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))

    const tradeMarkerStyle = { ...complete.tradeMarkerStyle!, transparency: 100, showAmount: true }
    saveTradeMarkerStyle(tradeMarkerStyle, sourceStorage)
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.writeConfig(client(remote), { ...complete, tradeMarkerStyle }, await source.readConfig(client(remote)))
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, tradeMarkerStyle })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, tradeMarkerStyle })
    saveTradeMarkerStyle(complete.tradeMarkerStyle!, sourceStorage)
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))

    const legacyProfile = structuredClone(complete.chartIndicators!)
    Object.assign(legacyProfile.orderFlow!.profile!, { rowSizePercent: 25 })
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(legacyProfile))
    expect((await sourceBackups.exportPreferences()).data.preferences).toEqual(complete)
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 0 })
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(complete.chartIndicators))

    const chartWindowSize = { width: 930, height: 570 }
    sourceStorage.setItem('chart.windowSize.v1', JSON.stringify(chartWindowSize))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, chartWindowSize })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, chartWindowSize })
    sourceStorage.setItem('chart.windowSize.v1', JSON.stringify(complete.chartWindowSize))

    sourceStorage.setItem('marketData.ctraderAccount.v1', '"demo:17"')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    const remoteAccount = await source.readConfig(client(remote))
    expect(remoteAccount.preferences?.ctraderAccount).toBe('live:19')
    await source.writeConfig(client(remote), { ...complete, ctraderAccount: 'demo:17' }, remoteAccount)
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, ctraderAccount: 'demo:17' })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, ctraderAccount: 'demo:17' })
    sourceStorage.setItem('marketData.ctraderAccount.v1', JSON.stringify(complete.ctraderAccount))

    sourceStorage.setItem('chart.showTradeOverlays.v1', 'true')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(targetStorage.getItem('chart.showTradeOverlays.v1')).toBe('true')
    sourceStorage.setItem('chart.showTradeOverlays.v1', 'false')

    sourceStorage.setItem('chart.showCandleHoverDetails.v1', 'true')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, showCandleHoverDetails: true })
    sourceStorage.setItem('chart.showCandleHoverDetails.v1', 'false')

    for (const replayStepPeriod of ['1m', '1s', '5s', '15s', 'tick'] as const) {
      sourceStorage.setItem('replay.stepPeriod.v1', JSON.stringify(replayStepPeriod))
      await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
      await source.writeConfig(client(remote), { ...complete, replayStepPeriod }, await source.readConfig(client(remote)))
      expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, replayStepPeriod })
      await target.pull(client(remote))
      expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, replayStepPeriod })
    }
    sourceStorage.setItem('replay.stepPeriod.v1', '"1M"')
    await source.writeConfig(client(remote), complete, await source.readConfig(client(remote)))

    const clearedTradingDefaults = saveReplayTradingDefaults('databento-cme', 'CB.FUT', { leverage: null, cmeFee: null }, sourceStorage)
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.writeConfig(client(remote), { ...complete, replayTradingDefaults: clearedTradingDefaults }, await source.readConfig(client(remote)))
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, replayTradingDefaults: clearedTradingDefaults })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, replayTradingDefaults: clearedTradingDefaults })
    expect(clearedTradingDefaults.cmeFeeOverrides).toEqual([])
    expect(clearedTradingDefaults.sources['databento-cme'].leverageOverrides).toEqual([])
    sourceStorage.setItem(REPLAY_TRADING_DEFAULTS_KEY, JSON.stringify(complete.replayTradingDefaults))

    sourceStorage.setItem('chart.candleType.v1', '"candle_solid"')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(targetStorage.getItem('chart.candleType.v1')).toBe('"candle_solid"')
    sourceStorage.setItem('chart.candleTransparency.v1', '0')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, candleTransparency: 0, candleType: 'candle_solid' })
    await target.pull(client(remote))
    expect(targetStorage.getItem('chart.candleTransparency.v1')).toBe('0')
    sourceStorage.setItem('chart.candleType.v1', JSON.stringify(complete.candleType))
    sourceStorage.setItem('chart.candleTransparency.v1', JSON.stringify(complete.candleTransparency))

    sourceStorage.setItem('chart.candleUpColor.v1', '"#aabbcc"')
    await source.upload(client(remote), 'stop', selection)
    expect((await target.readConfig(client(remote))).preferences).toEqual({ ...complete, candleUpColor: '#aabbcc' })
    sourceStorage.setItem('chart.candleUpColor.v1', JSON.stringify(complete.candleUpColor))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual(complete)

    const changed = {
      schemaVersion: 1,
      panels: { account: false, order: false, dock: false, replay: false, status: false },
      chartHeight: null, mobileChartHeight: 1600, dockHeight: 160,
    }
    sourceStorage.setItem('workspace.layout.v1', JSON.stringify(changed))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual({ ...complete, workspace: changed })

    const rewrite = async (value: unknown) => {
      const file = remote.files.get('config/preferences.json')!
      file.bytes = encoder.encode(JSON.stringify(value))
      const manifestFile = remote.files.get('manifest.json')!
      const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
      const entry = manifest.files.find((item: { path: string }) => item.path === 'config/preferences.json')
      entry.size = file.bytes.byteLength
      entry.checksum = await sha256(file.bytes)
      manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    }
    const legacy = JSON.parse(decoder.decode(remote.files.get('config/preferences.json')!.bytes))
    delete legacy.workspace
    delete legacy.candleType
    delete legacy.candleUpColor
    delete legacy.candleDownColor
    delete legacy.candleTransparency
    delete legacy.showCandleHoverDetails
    delete legacy.replayStepPeriod
    delete legacy.replayTradingDefaults
    delete legacy.fixedRiskOrder
    delete legacy.showTradeOverlays
    delete legacy.tradeMarkerStyle
    delete legacy.riskReward
    delete legacy.chartWindowSize
    delete legacy.ctraderAccount
    delete legacy.nt8SelectedSymbol
    delete legacy.databentoSelectedSymbol
    await rewrite(legacy)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem('workspace.layout.v1')!)).toEqual(changed)
    expect(targetStorage.getItem('chart.candleType.v1')).toBe(JSON.stringify(complete.candleType))
    expect(targetStorage.getItem('chart.candleTransparency.v1')).toBe(JSON.stringify(complete.candleTransparency))
    expect((await targetBackups.exportPreferences()).data.preferences).toMatchObject({
      candleUpColor: complete.candleUpColor, candleDownColor: complete.candleDownColor,
    })
    expect(targetStorage.getItem('chart.showCandleHoverDetails.v1')).toBe('false')
    expect(targetStorage.getItem('replay.stepPeriod.v1')).toBe('"1M"')
    expect((await targetBackups.exportPreferences()).data.preferences?.replayTradingDefaults).toEqual(complete.replayTradingDefaults)
    expect((await targetBackups.exportPreferences()).data.preferences?.fixedRiskOrder).toEqual(complete.fixedRiskOrder)
    expect(targetStorage.getItem('chart.showTradeOverlays.v1')).toBe('false')
    expect(targetStorage.getItem(TRADE_MARKER_STYLE_KEY)).toBe(JSON.stringify(complete.tradeMarkerStyle))
    expect((await targetBackups.exportPreferences()).data.preferences?.riskReward).toEqual(complete.riskReward)
    expect(targetStorage.getItem('chart.windowSize.v1')).toBe(JSON.stringify(complete.chartWindowSize))
    expect(targetStorage.getItem('marketData.nt8SelectedSymbol.v1')).toBe('"NQ 03-27"')
    expect(targetStorage.getItem('marketData.databentoSelectedSymbol.v1')).toBe('"NQ.FUT"')
    expect(targetStorage.getItem('marketData.ctraderAccount.v1')).toBe('"live:19"')

    const before = (await targetBackups.exportAll()).data
    for (const fixedRiskOrder of [null, '', {}, { ...complete.fixedRiskOrder, takeProfitRatio: '0' },
      { ...complete.fixedRiskOrder, takeProfitEnabled: 'false' }]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', fixedRiskOrder })
      await expect(target.readConfig(client(remote))).rejects.toThrow('fixedRiskOrder')
      await expect(target.pull(client(remote))).rejects.toThrow('fixedRiskOrder')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const tradeMarkerStyle of [null, [], {}, { ...complete.tradeMarkerStyle, lossColor: '' },
      { ...complete.tradeMarkerStyle, transparency: -1 }, { ...complete.tradeMarkerStyle, showAmount: 'false' }]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', tradeMarkerStyle })
      await expect(target.readConfig(client(remote))).rejects.toThrow(/tradeMarkerStyle/)
      await expect(target.pull(client(remote))).rejects.toThrow(/tradeMarkerStyle/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const replayTradingDefaults of [null, [], {}, { ...complete.replayTradingDefaults, cmeFeeOverrides: [{ symbol: 'CB.FUT', value: -1 }] }]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', replayTradingDefaults })
      await expect(target.readConfig(client(remote))).rejects.toThrow('replayTradingDefaults')
      await expect(target.pull(client(remote))).rejects.toThrow('replayTradingDefaults')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const riskReward of [null, '', [], {}, { mode: 'other' }, { mode: 'fixed-loss' },
      { mode: 'fixed-loss-percent' }, { mode: 'fixed-loss', lossAmount: 10, percentage: null },
      ...[{}, { capital: 1000 }, { capital: 1000, percent: 0 }, { capital: 1000, percent: 100.01 },
        { capital: '1000', percent: 2.5 }].map(percentage => ({ mode: 'fixed-loss-percent', percentage })),
      ...[null, '', 0, -1, '100'].map(lossAmount => ({ mode: 'fixed-loss', lossAmount }))]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', riskReward })
      await expect(target.readConfig(client(remote))).rejects.toThrow('riskReward')
      await expect(target.pull(client(remote))).rejects.toThrow('riskReward')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const field of ['candleUpColor', 'candleDownColor']) {
      for (const color of [null, '', 0, '#abcz', 'rgba(0,0,0,2)']) {
        await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', [field]: color })
        await expect(target.readConfig(client(remote))).rejects.toThrow(field)
        await expect(target.pull(client(remote))).rejects.toThrow(field)
        expect((await targetBackups.exportAll()).data).toEqual(before)
      }
    }
    for (const candleTransparency of [null, '', false, '50', -1, 101, 50.5, {}, []]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', candleTransparency })
      await expect(target.readConfig(client(remote))).rejects.toThrow(/candleTransparency/)
      await expect(target.pull(client(remote))).rejects.toThrow(/candleTransparency/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const showCandleHoverDetails of [null, '', 0, 'false', [], {}]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', showCandleHoverDetails })
      await expect(target.readConfig(client(remote))).rejects.toThrow('showCandleHoverDetails')
      await expect(target.pull(client(remote))).rejects.toThrow('showCandleHoverDetails')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const nt8SelectedSymbol of [null, '', '../NQ', false, 0, []]) {
      await rewrite({ ...legacy, priceSource: 'nt8', nt8SelectedSymbol })
      await expect(target.readConfig(client(remote))).rejects.toThrow('NT8')
      await expect(target.pull(client(remote))).rejects.toThrow('NT8')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const databentoSelectedSymbol of [null, '', '../NQ.FUT', 0, []]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', databentoSelectedSymbol })
      await expect(target.readConfig(client(remote))).rejects.toThrow('Databento')
      await expect(target.pull(client(remote))).rejects.toThrow('Databento')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const replayStepPeriod of [null, '', 0, false, '10s']) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', replayStepPeriod })
      await expect(target.readConfig(client(remote))).rejects.toThrow('replayStepPeriod')
      await expect(target.pull(client(remote))).rejects.toThrow('replayStepPeriod')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const ctraderAccount of [null, '', false, 0, {}, 'live:0', 'demo:9007199254740992']) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', ctraderAccount })
      await expect(target.readConfig(client(remote))).rejects.toThrow('ctraderAccount')
      await expect(target.pull(client(remote))).rejects.toThrow('ctraderAccount')
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const chartWindowSize of [null, '', [], {}, { width: 0, height: 600 }, { width: 800, height: '600' }]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', chartWindowSize })
      await expect(target.readConfig(client(remote))).rejects.toThrow(/chartWindowSize/)
      await expect(target.pull(client(remote))).rejects.toThrow(/chartWindowSize/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const showTradeOverlays of [null, '', 0, 'false', [], {}]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', showTradeOverlays })
      await expect(target.pull(client(remote))).rejects.toThrow(/showTradeOverlays/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const replayStepPeriod of [null, '', 0, false, [], {}, '1H']) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', replayStepPeriod })
      await expect(target.pull(client(remote))).rejects.toThrow(/replayStepPeriod/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const candleType of [null, '', false, 0, [], {}, 'unknown']) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', candleType })
      await expect(target.pull(client(remote))).rejects.toThrow(/candleType/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const workspace of [null, {}, { ...changed, chartHeight: 0 }, { ...changed, panels: { ...changed.panels, status: 'false' } }]) {
      await rewrite({ ...legacy, binanceRestBaseUrl: 'https://changed.test', workspace })
      await expect(target.pull(client(remote))).rejects.toThrow(/workspace/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
  })

  it.each(['databento-cme', 'nt8'] as const)('preserves %s details, archive dates, fees and contract multipliers in GitHub session sync', async marketSource => {
    const sourceDb = `cme-cloud-${crypto.randomUUID()}`
    const storage = { getItem: () => null, setItem: () => undefined }
    const source = new GitHubSyncService(new WorkstationBackupService(sourceDb, storage))
    const targetBackups = new WorkstationBackupService(`${sourceDb}-restored`, storage)
    const target = new GitHubSyncService(targetBackups)
    const nt8 = marketSource === 'nt8'
    const row = { ...candle(0), source: marketSource, symbol: nt8 ? 'NQ 03-27' : 'NQ.FUT' }
    const symbol = { ticker: row.symbol, ...(nt8 ? { exchange: 'NT8', market: 'NT8-CME' } : { exchange: 'CME' }), type: 'FUTURES', pricePrecision: 9, volumePrecision: 0 }
    const original = ReplayEngine.create({ symbol, period: SUPPORTED_PERIODS[0], startTime: 0, endTime: 60_000 }, [row], { buffered: true }).snapshot()
    const replay: ReplaySession = { ...original, marketSource, cursorTimeframe: '1m', visibleUntil: 60_000, hasTrades: true,
      name: 'NQ 逐笔复盘', notes: '', archiveDays: ['1970-01-01'],
      tradingConfig: { ...original.tradingConfig, feeRate: '0', liquidationFeeRate: '0', cmeFeePerContractSide: '2.87', cmeContractMultiplier: 20 } }
    await new IndexedDbReplaySessionStore(sourceDb).put(replay)
    const engine = SimulationEngine.create(replay)
    engine.open('long', { quantity: '1' }, row)
    expect(engine.closeAll('long', row).fee).toBe('2.87')
    engine.placeFixedRiskLimitOrder(engine.limitEntry(98, row.close), { maxLoss: '100', takeProfitRatio: '2' }, 95, row)
    await new IndexedDbSimulationStateStore(sourceDb).save(engine.snapshot())
    const remote = new MemoryGitHubClient()
    await source.upload(client(remote), 'stop', { config: false, sessions: true, marketData: false })
    await target.pull(client(remote))
    expect((await targetBackups.exportSession(replay.id)).data).toEqual({ sessions: [replay], simulations: [engine.snapshot()] })
    const path = `sessions/${replay.id}.json`
    const manifestFile = remote.files.get('manifest.json')!
    const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
    const entry = manifest.files.find((item: { path: string }) => item.path === path)
    const file = remote.files.get(path)!
    file.bytes = encoder.encode(JSON.stringify({ ...replay, archiveDays: ['1970-02-30'], notes: '不可恢复的远端记录' }))
    entry.checksum = await sha256(file.bytes)
    entry.size = file.bytes.byteLength
    manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    await expect(target.pull(client(remote))).rejects.toThrow('archiveDays')
    expect((await targetBackups.exportSession(replay.id)).data).toMatchObject({ sessions: [replay], simulations: [engine.snapshot()] })
  })

  it('restores both risk-bound positions through real storage and rejects corrupt cloud positions atomically', async () => {
    const sourceName = `hedge-cloud-source-${crypto.randomUUID()}`
    const targetName = `hedge-cloud-target-${crypto.randomUUID()}`
    const storage = { getItem: () => null, setItem: () => undefined }
    const sourceBackups = new WorkstationBackupService(sourceName, storage)
    const targetBackups = new WorkstationBackupService(targetName, storage)
    const source = new GitHubSyncService(sourceBackups)
    const target = new GitHubSyncService(targetBackups)
    const row = candle(Date.UTC(2024, 0, 1))
    const period = SUPPORTED_PERIODS[2]
    const engineSession = ReplayEngine.create({ symbol: DEFAULT_SYMBOL, period, startTime: row.openTime, endTime: row.openTime + 300_000 }, [{ ...row, timeframe: period.text, closeTime: row.openTime + 299_999 }], { buffered: true }).snapshot()
    const session = { ...engineSession, visibleUntil: row.openTime + 360_000 }
    await new IndexedDbReplaySessionStore(sourceName).put(session)
    const states = new IndexedDbSimulationStateStore(sourceName)
    const engine = SimulationEngine.create(session)
    engine.open('long', { quantity: '1' }, row)
    engine.open('short', { quantity: '2' }, row)
    engine.setLeverage(20)
    engine.setTakeProfit('long', '120', row.openTime)
    engine.setStopLoss('long', '95', row.openTime)
    engine.setTakeProfit('short', '80', row.openTime)
    engine.setStopLoss('short', '105', row.openTime)
    await states.save(engine.snapshot())
    const remote = new MemoryGitHubClient()
    const selection = { config: false, sessions: true, marketData: false }
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportAll()).data.simulations).toEqual([engine.snapshot()])
    expect((await targetBackups.exportAll()).data.sessions).toEqual([session])
    const path = `trades/${session.id}.json`
    const rewrite = async (value: unknown) => {
      const file = remote.files.get(path)!
      file.bytes = encoder.encode(JSON.stringify(value))
      const manifestFile = remote.files.get('manifest.json')!
      const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
      const entry = manifest.files.find((entry: { path: string }) => entry.path === path)
      entry.checksum = await sha256(file.bytes)
      entry.size = file.bytes.byteLength
      manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    }
    const corrupt = engine.snapshot()
    corrupt.positions[1].stopLossPrice = 'invalid'
    await rewrite(corrupt)
    const before = (await targetBackups.exportAll()).data
    await expect(target.pull(client(remote))).rejects.toThrow(/positions/)
    expect((await targetBackups.exportAll()).data).toEqual(before)
    const invalidLeverage = engine.snapshot()
    invalidLeverage.positions[0].leverage = 0
    await rewrite(invalidLeverage)
    await expect(target.pull(client(remote))).rejects.toThrow(/positions.*leverage/)
    expect((await targetBackups.exportAll()).data).toEqual(before)

    // Old cloud snapshots still restore their single position with its risk orders.
    const { positions, ...fields } = engine.snapshot()
    await rewrite({ ...fields, schemaVersion: 1, position: positions[0] })
    await target.pull(client(remote))
    expect((await targetBackups.exportAll()).data.simulations![0].positions).toEqual([positions[0]])

    engine.closeAll('long', row)
    engine.closeAll('short', row)
    await states.save(engine.snapshot())
    await source.upload(client(remote), 'keep-local', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportAll()).data.simulations![0].positions).toEqual([])
  })

  it.each(['blob', 'ref'] as const)('leaves legacy migration and manifest readable after an atomic %s failure', async (phase) => {
    const remote = new MemoryGitHubClient()
    await seedLegacyMonth(remote)
    const before = new Map([...remote.files].map(([path, file]) => [path, { sha: file.sha, bytes: new Uint8Array(file.bytes) }]))
    remote.failAtomicPhase = phase
    await expect(service(new MemoryBackupService()).upload(client(remote), 'stop')).rejects.toThrow()
    expect([...remote.files.keys()]).toEqual([...before.keys()])
    for (const [path, file] of before) {
      expect(remote.files.get(path)?.sha).toBe(file.sha)
      expect(Array.from(remote.files.get(path)!.bytes)).toEqual(Array.from(file.bytes))
    }
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles).toEqual(backup().data.tradeCandles)
    remote.failAtomicPhase = null
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    await service(target).pull(client(remote))
    expect(target.imports[1].data.tradeCandles).toEqual(backup().data.tradeCandles)
  })

  it.each(['keep-local', 'keep-remote', 'save-copy'] as const)('atomically resolves a race with %s while retaining newly added remote months', async (resolution) => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    remote.files.set('storage.json', { sha: 'registry', bytes: encoder.encode('other-project-registry') })
    remote.files.set('projects/other/data.json', { sha: 'other', bytes: encoder.encode('other-project-data') })
    const local = backup()
    local.data.preferences!.favoriteSymbols = ['ETHUSDT']
    const remoteBackup = backup()
    remoteBackup.data.tradeCandles = [candle(Date.UTC(2024, 1, 1))]
    const [extraMonth] = await service(new MemoryBackupService(remoteBackup)).prepare({ config: false, sessions: false, marketData: true })
    remote.raceOnce = async () => {
      const bytes = encoder.encode(JSON.stringify({ schemaVersion: 1, favoriteSymbols: ['SOLUSDT'] }))
      remote.files.set('config/favorites.json', { sha: 'concurrent-favorites', bytes })
      remote.files.set(extraMonth.path, { sha: 'concurrent-month', bytes: extraMonth.bytes })
      const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
      const entry = value.files.find((item: { path: string }) => item.path === 'config/favorites.json')
      entry.size = bytes.length
      entry.checksum = await sha256(bytes)
      value.files.push({ ...extraMonth, bytes: undefined, updatedAt: 2 })
      remote.files.set('manifest.json', { sha: 'concurrent-manifest', bytes: encoder.encode(JSON.stringify(value)) })
    }
    const result = await service(new MemoryBackupService(local)).upload(client(remote), resolution)
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.preferences?.favoriteSymbols).toEqual(resolution === 'keep-local' ? ['ETHUSDT'] : ['SOLUSDT'])
    expect(target.imports[0].data.tradeCandles).toHaveLength(3)
    expect(result.skippedConflicts).toBe(resolution === 'keep-remote' ? 1 : 0)
    expect(result.copiedConflicts).toBe(resolution === 'save-copy' ? 1 : 0)
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    if (resolution === 'save-copy') {
      const copy = [...remote.files.keys()].find(path => path.startsWith('config/favorites.local-'))!
      expect(JSON.parse(decoder.decode(remote.files.get(copy)!.bytes)).favoriteSymbols).toEqual(['ETHUSDT'])
      expect(value.files.some((entry: { path: string }) => entry.path === copy)).toBe(false)
    }
    expect(decoder.decode(remote.files.get('storage.json')!.bytes)).toBe('other-project-registry')
    expect(decoder.decode(remote.files.get('projects/other/data.json')!.bytes)).toBe('other-project-data')
  })

  it('stops after a second ref conflict without partially migrating legacy files', async () => {
    const remote = new MemoryGitHubClient()
    await seedLegacyMonth(remote)
    const before = [...remote.files].map(([path, file]) => ({ path, sha: file.sha, bytes: Array.from(file.bytes) }))
    remote.failAtomicPhase = 'ref'
    const batches = remote.atomicBatches.length
    await expect(service(new MemoryBackupService()).upload(client(remote), 'keep-local')).rejects.toBeInstanceOf(GitHubConflictError)
    expect(remote.atomicBatches.length - batches).toBe(2)
    expect([...remote.files].map(([path, file]) => ({ path, sha: file.sha, bytes: Array.from(file.bytes) }))).toEqual(before)
    await service(new MemoryBackupService()).pull(client(remote))
  })

  it('does not overwrite an existing timestamped conflict copy', async () => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const path = 'config/favorites.local-123.json'
    remote.files.set(path, { sha: 'existing-copy', bytes: encoder.encode('keep-this-copy') })
    remote.conflictOnceFor = 'config/favorites.json'
    await expect(service(new MemoryBackupService(), () => 123).upload(client(remote), 'save-copy')).rejects.toBeInstanceOf(GitHubConflictError)
    expect(decoder.decode(remote.files.get(path)!.bytes)).toBe('keep-this-copy')
  })

  it('keeps fresh remote-only candle corrections while overlaying only actual local rows on retry', async () => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const path = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
    const local = backup()
    local.data.tradeCandles = [candle(Date.UTC(2024, 0, 1), '105')]
    remote.raceOnce = async () => {
      const chunk = JSON.parse(decoder.decode(await gunzip(remote.files.get(path)!.bytes)))
      chunk.tradeCandles = [candle(Date.UTC(2024, 0, 1), '103'), candle(Date.UTC(2024, 0, 1, 0, 1), '102'), candle(Date.UTC(2024, 0, 1, 0, 2), '104')]
      const bytes = await gzip(encoder.encode(JSON.stringify(chunk)))
      remote.files.set(path, { sha: 'corrected-remote-month', bytes })
      const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
      const entry = value.files.find((entry: { path: string }) => entry.path === path)
      entry.size = bytes.length
      entry.checksum = await sha256(bytes)
      remote.files.set('manifest.json', { sha: 'corrected-remote-manifest', bytes: encoder.encode(JSON.stringify(value)) })
    }
    await service(new MemoryBackupService(local)).upload(client(remote), 'keep-local')
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles?.map(candle => candle.close)).toEqual(['105', '102', '104'])
  })

  it.each([false, true])('keeps canonical values ahead of legacy values while overlaying local rows (retry=%s)', async (retry) => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const path = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
    const oldPath = path.replace('data/market-history', 'market-data')
    const previous = remote.files.get(path)!
    remote.files.set(oldPath, previous)
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    const entry = value.files.find((entry: { path: string }) => entry.path === path)
    value.files.push({ ...entry, path: oldPath })
    const chunk = JSON.parse(decoder.decode(await gunzip(previous.bytes)))
    chunk.tradeCandles[1].close = '102'
    const bytes = await gzip(encoder.encode(JSON.stringify(chunk)))
    remote.files.set(path, { sha: 'canonical-correction', bytes })
    entry.size = bytes.length
    entry.checksum = await sha256(bytes)
    remote.files.set('manifest.json', { sha: 'coexisting-manifest', bytes: encoder.encode(JSON.stringify(value)) })
    if (retry) remote.raceOnce = async () => {
      value.updatedAt++
      remote.files.set('manifest.json', { sha: 'raced-manifest', bytes: encoder.encode(JSON.stringify(value)) })
    }
    const local = backup()
    local.data.tradeCandles = [candle(Date.UTC(2024, 0, 1), '105')]
    await service(new MemoryBackupService(local)).upload(client(remote), retry ? 'keep-local' : 'stop')
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles?.map(candle => candle.close)).toEqual(['105', '102'])
  })
  it('compares and restores configuration without exporting or rewriting cached market history', async () => {
    const source = new MemoryBackupService()
    const target = new MemoryBackupService()
    const minimal = async (): Promise<BackupEnvelope> => ({...backup(),kind:'preferences',data:{preferences:backup().data.preferences}})
    Object.assign(source,{exportPreferences:vi.fn(minimal)})
    Object.assign(target,{exportPreferences:vi.fn(minimal)})
    const sourceAll = vi.spyOn(source,'exportAll')
    const targetAll = vi.spyOn(target,'exportAll')
    const remote = new MemoryGitHubClient()
    await service(source).upload(client(remote),'stop',{config:true,sessions:false,marketData:false})
    await service(target).pull(client(remote))
    expect(sourceAll).not.toHaveBeenCalled()
    expect(targetAll).not.toHaveBeenCalled()
    expect(target.imports[0].kind).toBe('preferences')
    expect(target.imports[0].data.tradeCandles ?? []).toHaveLength(0)
  })
  it('restores pinned periods through real backup storage and detects config-only changes', async () => {
    const storage = () => {
      const values = new Map<string, string>()
      return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
    }
    const sourceStorage = storage()
    const targetStorage = storage()
    sourceStorage.setItem(PINNED_PERIODS_KEY, '["1m","1d"]')
    targetStorage.setItem(PINNED_PERIODS_KEY, '["4h"]')
    const sourceBackups = new WorkstationBackupService(`cloud-source-${crypto.randomUUID()}`, sourceStorage)
    const source = new GitHubSyncService(sourceBackups)
    const targetBackups = new WorkstationBackupService(`cloud-target-${crypto.randomUUID()}`, targetStorage)
    const target = new GitHubSyncService(targetBackups)
    const remote = new MemoryGitHubClient()
    const selection = { config: true, sessions: false, marketData: false }
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(targetStorage.getItem(PINNED_PERIODS_KEY)).toBe('["1m","1d"]')
    sourceStorage.setItem(PINNED_PERIODS_KEY, '[]')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(targetStorage.getItem(PINNED_PERIODS_KEY)).toBe('[]')

    const okxSymbol = backup().data.preferences!.okxSelectedSymbol!
    sourceStorage.setItem(OKX_SYMBOL_STORAGE_KEY, JSON.stringify(okxSymbol))
    sourceStorage.setItem(PRICE_SOURCE_KEY, '"okx-local"')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual((await sourceBackups.exportPreferences()).data.preferences)
    expect(targetStorage.getItem(PRICE_SOURCE_KEY)).toBe('"okx-local"')
    expect(JSON.parse(targetStorage.getItem(OKX_SYMBOL_STORAGE_KEY)!)).toEqual(okxSymbol)
    sourceStorage.setItem(PRICE_SOURCE_KEY, '"ctrader"')
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })

    // Old cloud configurations omit the new field and must retain this browser's value.
    const rewriteRemotePreferences = async (value: Record<string, unknown>) => {
      const file = remote.files.get('config/preferences.json')!
      file.bytes = encoder.encode(JSON.stringify(value))
      const manifestFile = remote.files.get('manifest.json')!
      const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
      const entry = manifest.files.find((item: { path: string }) => item.path === 'config/preferences.json')
      entry.checksum = await sha256(file.bytes)
      entry.size = file.bytes.byteLength
      manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    }
    const preferences = JSON.parse(decoder.decode(remote.files.get('config/preferences.json')!.bytes))
    delete preferences.pinnedPeriods
    delete preferences.priceSource
    delete preferences.okxSelectedSymbol
    await rewriteRemotePreferences(preferences)
    targetStorage.setItem(PINNED_PERIODS_KEY, '["15s","1h"]')
    await target.pull(client(remote))
    expect(targetStorage.getItem(PINNED_PERIODS_KEY)).toBe('["15s","1h"]')
    expect(targetStorage.getItem(PRICE_SOURCE_KEY)).toBe('"okx-local"')
    expect(JSON.parse(targetStorage.getItem(OKX_SYMBOL_STORAGE_KEY)!)).toEqual(okxSymbol)

    // A correct checksum is insufficient: validate configuration before applying any of it.
    const before = await targetBackups.exportAll()
    await rewriteRemotePreferences({ ...preferences, binanceRestBaseUrl: 'https://changed.test', pinnedPeriods: ['40r', '60r'] })
    await expect(target.pull(client(remote))).rejects.toThrow(/pinnedPeriods/)
    expect((await targetBackups.exportAll()).data).toEqual(before.data)
    for (const patch of [{ priceSource: '' }, { priceSource: null }, { priceSource: 'binance' },
      { okxSelectedSymbol: null }, { okxSelectedSymbol: {} }, { okxSelectedSymbol: { ...okxSymbol, ticker: 'ETHUSD' } }]) {
      await rewriteRemotePreferences({ ...preferences, ...patch, binanceRestBaseUrl: 'https://changed.test' })
      await expect(target.pull(client(remote))).rejects.toThrow(/priceSource|OKX|交易品种|交易对/)
      expect((await targetBackups.exportAll()).data).toEqual(before.data)
    }
  })

  it('round-trips indicator preferences through config-only cloud sync, including empty, missing and invalid settings', async () => {
    const storage = () => {
      const values = new Map<string, string>()
      return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) } }
    }
    const sourceStorage = storage()
    const targetStorage = storage()
    const indicators = backup().data.preferences!.chartIndicators!
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(indicators))
    const sourceBackups = new WorkstationBackupService(`kc-cloud-source-${crypto.randomUUID()}`, sourceStorage)
    const targetBackups = new WorkstationBackupService(`kc-cloud-target-${crypto.randomUUID()}`, targetStorage)
    const source = new GitHubSyncService(sourceBackups)
    const target = new GitHubSyncService(targetBackups)
    const remote = new MemoryGitHubClient()
    const selection = { config: true, sessions: false, marketData: false }
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual((await sourceBackups.exportPreferences()).data.preferences)

    const ivbChanged = structuredClone(indicators)
    ivbChanged.orderFlow!.ivb!.minutes = '30'
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(ivbChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(ivbChanged)
    ivbChanged.orderFlow!.ivb!.rule = 'confirmed'
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(ivbChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(ivbChanged)
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(indicators))
    await source.upload(client(remote), 'stop', selection)

    const middayDisabled = structuredClone(indicators)
    const session = middayDisabled.main.find(i => i.name === 'MARKET_SESSIONS')!
    session.styles = { ...(session.styles as Record<string, JsonValue>), showMidday: false }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(middayDisabled))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual((await sourceBackups.exportPreferences()).data.preferences)
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(middayDisabled)

    const appearanceChanged = structuredClone(indicators)
    Object.assign(appearanceChanged.orderFlow!.bubbles!, { sizeByVolume: true, opacityByVolume: false, fixedRadius: 24 })
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(appearanceChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(appearanceChanged)

    const largerRadius = structuredClone(appearanceChanged)
    largerRadius.orderFlow!.bubbles!.maxRadius = 80
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(largerRadius))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(largerRadius)

    const thresholdChanged = structuredClone(indicators)
    Object.assign(thresholdChanged.orderFlow!.bubbles!, { thresholdUnit: 'lots', minLots: 0, maxLots: 0 })
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(thresholdChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(thresholdChanged)

    const changedVisibility = structuredClone(indicators)
    changedVisibility.main.find(i => i.name === 'VISIBLE_VOLUME_PROFILE')!.visible = true
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(changedVisibility))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(changedVisibility)

    const deltaVisible = structuredClone(changedVisibility)
    deltaVisible.sub.find(pane => pane.indicators[0].name === 'VOLUME_DELTA')!.indicators[0].visible = true
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(deltaVisible))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(deltaVisible)

    const profileChanged = structuredClone(deltaVisible)
    Object.assign(profileChanged.orderFlow!.visibleProfile!, { width: 19, type: 'delta', showHeaders: true })
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(profileChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(profileChanged)

    const deltaChanged = structuredClone(profileChanged)
    deltaChanged.orderFlow!.candleProfile!.showDelta = true
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(deltaChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual((await sourceBackups.exportPreferences()).data.preferences)

    const inheritedPalette = structuredClone(deltaChanged)
    inheritedPalette.orderFlow!.profile!.pocColor = '#be8b3c'
    delete inheritedPalette.orderFlow!.candleProfile!.pocColor
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(inheritedPalette))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    const freshBackups = new WorkstationBackupService(`candle-palette-cloud-${crypto.randomUUID()}`, storage())
    await new GitHubSyncService(freshBackups).pull(client(remote))
    const restored = (await freshBackups.exportPreferences()).data.preferences!.chartIndicators!.orderFlow!
    expect(restored.candleProfile).not.toHaveProperty('pocColor')
    expect(orderFlowSettings('candleProfile', restored)).toMatchObject({ pocColor: '#be8b3c', volumeColor: '#12345600' })
    await target.pull(client(remote))
    const existing = (await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.orderFlow!
    expect(existing.candleProfile!.pocColor).toBe(deltaChanged.orderFlow!.candleProfile!.pocColor)

    const footprintChanged = structuredClone(indicators)
    footprintChanged.orderFlow!.footprint!.plotType = 'matchText'
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(footprintChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(footprintChanged)

    const modeChanged = structuredClone(indicators)
    const bubbles = modeChanged.main.find(i => i.name === 'BIG_TRADES')!
    bubbles.styles = { ...(bubbles.styles as Record<string, JsonValue>), bubbleMode: 'volume' }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(modeChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences).toEqual((await sourceBackups.exportPreferences()).data.preferences)
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(modeChanged)

    const bubbleChanged = structuredClone(indicators)
    bubbleChanged.main.find(i => i.name === 'BIG_TRADES')!.styles = {
      bubbleMode: 'aggregate',
      bubbleColors: [{ color: '#ab451200' }, { color: '#23456780' }, { color: '#345678' }, { color: '#456789' }],
    }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(bubbleChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(bubbleChanged)

    const marketsHidden = structuredClone(indicators)
    const marketSessions = marketsHidden.main.find(i => i.name === 'MARKET_SESSIONS')!
    marketSessions.styles = { ...(marketSessions.styles as Record<string, JsonValue>), sessionVisibility: [false, false, false] }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(marketsHidden))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(marketsHidden)

    const pivotChanged = structuredClone(indicators)
    const pivotParams = pivotChanged.main.find(i => i.name === 'PIVOTS')!.calcParams
    pivotParams[33] = false
    pivotParams[35] = '#aabbcc'
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(pivotChanged))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(pivotChanged)

    const changed = structuredClone(indicators)
    changed.orderFlow!.profile!.rows = 60
    Object.assign(changed.main.find(i => i.name === 'REGRESSION_CHANNEL')!, { calcParams: [60, 1.5], visible: true })
    Object.assign(changed.main.find(i => i.name === 'LINEAR_REGRESSION')!, { calcParams: [21, 'low'], visible: true })
    changed.main.find(i => i.name === 'MARKET_SESSIONS')!.styles = {
      sessionVisibility: [true, false, true],
      showMidday: true,
      sessionFills: [{ color: '#12345600' }, { color: '#57b5fc38' }, { color: '#ce83ef80' }],
      sessionLines: [{ style: 'dotted', size: 2 }],
    }
    changed.sub[1].indicators[0].calcParams = [3, 5, 8]
    changed.sub[1].indicators[0].styles = { bars: [{ positiveColor: '#123456', negativeColor: '#654321' }] }
    const retired = { name: 'MARKET_REGIME', calcParams: [], visible: true, styles: null }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify({ ...changed, main: [...changed.main, retired] }))
    await expect(source.compare(client(remote), selection)).resolves.toMatchObject({ changedFiles: 1 })
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(changed)
    expect(JSON.parse(decoder.decode(remote.files.get('config/preferences.json')!.bytes)).chartIndicators).toEqual(changed)

    const empty = { schemaVersion: 1, main: [], sub: [] }
    sourceStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(empty))
    await source.upload(client(remote), 'stop', selection)
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual({ ...empty, orderFlow: changed.orderFlow })

    const remotePreferences = JSON.parse(decoder.decode(remote.files.get('config/preferences.json')!.bytes))
    const rewrite = async (value: unknown) => {
      const file = remote.files.get('config/preferences.json')!
      file.bytes = encoder.encode(JSON.stringify(value))
      const manifestFile = remote.files.get('manifest.json')!
      const manifest = JSON.parse(decoder.decode(manifestFile.bytes))
      const entry = manifest.files.find((entry: { path: string }) => entry.path === 'config/preferences.json')
      entry.size = file.bytes.length
      entry.checksum = await sha256(file.bytes)
      manifestFile.bytes = encoder.encode(JSON.stringify(manifest))
    }
    await rewrite({ ...remotePreferences, chartIndicators: { ...changed, main: [...changed.main, retired] } })
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(changed)
    delete remotePreferences.chartIndicators
    await rewrite(remotePreferences)
    targetStorage.setItem(CHART_INDICATORS_PREFERENCE, JSON.stringify(indicators))
    await target.pull(client(remote))
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(indicators)
    const invalidDelta = structuredClone(indicators)
    invalidDelta.sub.find(pane => pane.indicators[0].name === 'VOLUME_DELTA')!.indicators[0].calcParams = [1]
    await rewrite({ ...remotePreferences, chartIndicators: invalidDelta })
    await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!)).toEqual(indicators)
    const legacyIvb = structuredClone(indicators)
    delete legacyIvb.orderFlow!.ivb!.rule
    Object.assign(legacyIvb.orderFlow!.ivb!, { model: 'edge', minutes: '15' })
    await rewrite({ ...remotePreferences, chartIndicators: legacyIvb })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.orderFlow!.ivb)
      .toEqual({ rule: 'long1R', minutes: '15', showZone: false, showLevels: false })
    await rewrite({ ...remotePreferences, chartIndicators: indicators })
    await target.pull(client(remote))
    const legacyDefaults = structuredClone(indicators)
    legacyDefaults.main = legacyDefaults.main.filter(({ name }) => !['VWAP', 'VISIBLE_VOLUME_PROFILE', 'CANDLE_VOLUME_PROFILE', 'IVB', 'RANGE_EFFORT', 'REGRESSION_CHANNEL', 'LINEAR_REGRESSION'].includes(name))
    delete legacyDefaults.orderFlow!.candleProfile
    delete legacyDefaults.orderFlow!.ivb
    delete legacyDefaults.orderFlow!.effort
    delete legacyDefaults.orderFlow!.vwap
    delete legacyDefaults.orderFlow!.bubbles!.maxRadius
    Object.assign(legacyDefaults.orderFlow!.profile!, { rowSizePercent: 0.025 })
    delete legacyDefaults.orderFlow!.profile!.showDelta
    delete legacyDefaults.orderFlow!.visibleProfile!.showDelta
    delete legacyDefaults.orderFlow!.cvd!.plot
    legacyDefaults.main.find(i => i.name === 'BIG_TRADES')!.styles = null
    legacyDefaults.main.find(i => i.name === 'PIVOTS')!.calcParams = PIVOTS_DEFAULT_PARAMS.slice(0, 30)
    const legacySessions = legacyDefaults.main.find(i => i.name === 'MARKET_SESSIONS')!
    legacySessions.calcParams = [45, 0]
    legacySessions.styles = { sessionLines: [{ style: 'dotted', size: 2 }, { style: 'solid', size: 0 }] }
    legacyDefaults.sub[1].indicators[0].styles = { bars: [{ positiveColor: '#26a69a', negativeColor: '#ef5350', borderSize: 0 }] }
    await rewrite({ ...remotePreferences, chartIndicators: legacyDefaults })
    await target.pull(client(remote))
    expect((await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.orderFlow).toEqual(indicators.orderFlow)
    expect((await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.main.map(i => i.name)).toEqual(legacyDefaults.main.map(i => i.name))
    const beforeInvalidChannel = (await targetBackups.exportAll()).data
    const invalidChannel = structuredClone(indicators)
    invalidChannel.main.find(i => i.name === 'REGRESSION_CHANNEL')!.calcParams = [100, null]
    await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidChannel })
    await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
    expect((await targetBackups.exportAll()).data).toEqual(beforeInvalidChannel)
    const invalidLinear = structuredClone(indicators)
    invalidLinear.main.find(i => i.name === 'LINEAR_REGRESSION')!.calcParams = [21, '']
    await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidLinear })
    await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
    expect((await targetBackups.exportAll()).data).toEqual(beforeInvalidChannel)
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!).sub[1].indicators[0].styles)
      .toEqual({ bars: [{ positiveColor: '#168c72', negativeColor: '#d93654', borderSize: 0 }] })
    expect(JSON.parse(targetStorage.getItem(CHART_INDICATORS_PREFERENCE)!).main.find((i: { name: string }) => i.name === 'PIVOTS').calcParams.slice(30))
      .toEqual(['#fb8c00', '#ef5350', '#26a69a', true, '#445566', '#aa7777', '#77aa77'])
    expect((await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.main.find(i => i.name === 'MARKET_SESSIONS'))
      .toEqual(indicators.main.find(i => i.name === 'MARKET_SESSIONS'))
    expect((await targetBackups.exportPreferences()).data.preferences!.chartIndicators!.main.find(i => i.name === 'BIG_TRADES'))
      .toEqual(indicators.main.find(i => i.name === 'BIG_TRADES'))
    const before = (await targetBackups.exportAll()).data
    for (const rowSizePercent of [null, '', '0.01', 0, -0.01, 101]) {
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: { ...indicators, orderFlow: { profile: { rowSizePercent } } } })
      await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.profile.rowSizePercent/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const visibleProfile of [null, { rows: 201 }, { offset: null }, { type: 'unknown' }, { showHeaders: 0 },
      { showPoc: null }, { showValueArea: 0 }, { valueArea: 101 }, { valueAreaColor: '' }]) {
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: { ...indicators, orderFlow: { visibleProfile } } })
      await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.visibleProfile/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const bubbles of [{ thresholdUnit: '' }, { minContracts: null }, { minLots: 4, maxLots: 2 },
      { sizeByVolume: null }, { opacityByVolume: 0 }, { fixedRadius: 41 },
      { maxRadius: null }, { maxRadius: 0 }, { maxRadius: 79.5 }, { maxRadius: 81 }]) {
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: { ...indicators, orderFlow: { bubbles } } })
      await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.bubbles/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const vwap of [null, [], { showBand3: null }, { bandMode: 'unknown' }, { band2Distance: 0 }, { band1DownColor: '' }]) {
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: { ...indicators, orderFlow: { vwap } } })
      await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.vwap/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const [group, value] of [['profile', { showDelta: 0 }], ['visibleProfile', { showDelta: null }], ['candleProfile', { width: 101 }],
      ['candleProfile', { showDeltaPercent: 0 }], ['candleProfile', { showDeltaAmount: null }], ['candleProfile', { showTotalVolume: 'false' }],
      ['ivb', { rule: '' }], ['ivb', { rule: null }], ['ivb', { rule: 'invalid' }],
      ['ivb', null], ['ivb', { model: 'bad' }], ['ivb', { model: false }], ['ivb', { minutes: 30 }], ['ivb', { minutes: '1' }], ['ivb', { showZone: 0 }], ['ivb', { showLevels: null }],
      ['effort', null], ['effort', { mode: '' }], ['effort', { percentile: 100 }], ['effort', { bounds: null }], ['effort', { extendBars: -1 }]] as const) {
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: { ...indicators, orderFlow: { [group]: value } } })
      await expect(target.pull(client(remote))).rejects.toThrow(`orderFlow.${group}`)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const name of ['VWAP', 'VISIBLE_VOLUME_PROFILE', 'CANDLE_VOLUME_PROFILE', 'IVB', 'RANGE_EFFORT', retired.name]) {
      const invalidTradeIndicator = structuredClone(indicators)
      if (name === retired.name) invalidTradeIndicator.main.push({ ...retired })
      invalidTradeIndicator.main.find(i => i.name === name)!.calcParams = [null]
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidTradeIndicator })
      await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    const invalidBubbles = structuredClone(indicators)
    await rewrite({ ...remotePreferences, chartIndicators: { ...indicators, orderFlow: { footprint: { plotType: '' } } } })
    await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.footprint.plotType/)
    expect((await targetBackups.exportAll()).data).toEqual(before)
    await rewrite({ ...remotePreferences, chartIndicators: { ...indicators, orderFlow: { cvd: { lineWidth: 0 } } } })
    await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.cvd.lineWidth/)
    expect((await targetBackups.exportAll()).data).toEqual(before)
    for (const plot of [null, '', false, 'ohlc']) {
      await rewrite({ ...remotePreferences, chartIndicators: { ...indicators, orderFlow: { cvd: { plot } } } })
      await expect(target.pull(client(remote))).rejects.toThrow(/orderFlow.cvd.plot/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    invalidBubbles.main.find(i => i.name === 'BIG_TRADES')!.styles = { bubbleColors: [] }
    await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidBubbles })
    await expect(target.pull(client(remote))).rejects.toThrow(/BIG_TRADES.*bubbleColors/)
    expect((await targetBackups.exportAll()).data).toEqual(before)
    for (const bubbleMode of [null, '', 'unknown']) {
      invalidBubbles.main.find(i => i.name === 'BIG_TRADES')!.styles = { bubbleMode }
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidBubbles })
      await expect(target.pull(client(remote))).rejects.toThrow(/BIG_TRADES.*bubbleMode/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const params of [[60], [null, 60], [1441, 60]]) {
      const invalidSessions = structuredClone(indicators)
      invalidSessions.main.find(i => i.name === 'MARKET_SESSIONS')!.calcParams = params
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidSessions })
      await expect(target.pull(client(remote))).rejects.toThrow(/MARKET_SESSIONS/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    const invalidSessionStyles: JsonValue[] = [
      { sessionFills: [] }, { sessionFills: null },
      { sessionVisibility: [] }, { sessionVisibility: null }, { sessionVisibility: [true, false, 0] },
      { showMidday: null }, { showMidday: '' }, { showMidday: 0 }, { showMidday: 'false' },
      { sessionLines: [{ style: 'solid', size: -1 }, { style: 'dashed', size: 1 }] },
    ]
    for (const styles of invalidSessionStyles) {
      const invalidSessions = structuredClone(indicators)
      invalidSessions.main.find(i => i.name === 'MARKET_SESSIONS')!.styles = styles
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidSessions })
      await expect(target.pull(client(remote))).rejects.toThrow(/MARKET_SESSIONS/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    for (const [index, value] of [[33, 'true'], [35, null]] as const) {
      const invalidPivot = structuredClone(indicators)
      invalidPivot.main.find(i => i.name === 'PIVOTS')!.calcParams[index] = value
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidPivot })
      await expect(target.pull(client(remote))).rejects.toThrow(/PIVOTS/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
    const invalid = structuredClone(indicators)
    invalid.sub[0].indicators[0].calcParams = [20, 0, 1.5]
    await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalid })
    await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
    expect((await targetBackups.exportAll()).data).toEqual(before)
    for (const name of ['TTM_WAVE_A', 'TTM_WAVE_B', 'TTM_WAVE_C']) {
      const invalidWave = structuredClone(indicators)
      invalidWave.sub.find(pane => pane.indicators[0].name === name)!.indicators[0].calcParams = [8, 55, 34]
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidWave })
      await expect(target.pull(client(remote))).rejects.toThrow(/calcParams/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
      invalidWave.sub.find(pane => pane.indicators[0].name === name)!.indicators[0] = {
        name, calcParams: [8, 34, 55], visible: true, styles: { bars: [{ negativeColor: false }] },
      }
      await rewrite({ ...remotePreferences, binanceRestBaseUrl: 'https://changed.test', chartIndicators: invalidWave })
      await expect(target.pull(client(remote))).rejects.toThrow(/negativeColor/)
      expect((await targetBackups.exportAll()).data).toEqual(before)
    }
  })

  it.each(['okx', 'okx-local'] as const)('round-trips a %s session with its contract specification and funding ledger in session-only sync', async marketSource => {
    const envelope = backup()
    const symbol = envelope.data.preferences!.okxSelectedSymbol!
    const first = { ...candle(60_000), source: 'okx' as const, symbol: symbol.ticker }
    const session = {
      schemaVersion: 2, id: `${marketSource}-cloud-session`, symbol, period: SUPPORTED_PERIODS[0],
      marketSource, cursorTimeframe: 'tick', cursorTickIndex: 1, startTime: 60_000, currentTime: 120_000,
      playbackMode: 'tick', tickSpeed: 1000,
      endTime: 300_000, visibleUntil: 120_001, currentIndex: 1, candleCount: 2,
      speed: 1, status: 'paused', hasTrades: true, active: true, createdAt: 1, updatedAt: 2,
      tradingConfig: { initialBalance: '1000', leverage: 10, feeRate: '0.0005', slippageRate: '0',
        maintenanceMarginRate: '0.004', liquidationFeeRate: '0.0005', okx: {
          accountCurrency: 'USDT', contractValue: '0.1', minContracts: '0.1', contractStep: '0.1',
          maxOrderContracts: '100', tickSize: '0.01', maxLeverage: 50,
          tiers: [{ maxContracts: '500', maxLeverage: 50, maintenanceMarginRate: '0.004' }],
        },
      },
    } satisfies NonNullable<BackupEnvelope['data']['sessions']>[number]
    const engine = SimulationEngine.create(session)
    engine.open('long', { lots: '1' }, first)
    engine.processCandle({ ...first, openTime: 120_000, closeTime: 179_999 }, false,
      { funding: [{ timestamp: 120_000, price: '100', rate: '0.0001' }] })
    envelope.data.sessions = [session]
    envelope.data.simulations = [engine.snapshot()]
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService(envelope)).upload(client(remote), 'stop', { config: false, sessions: true, marketData: false })
    const target = new WorkstationBackupService(`okx-cloud-${crypto.randomUUID()}`)
    await new GitHubSyncService(target).pull(client(remote))
    const restored = await target.exportSession(session.id)
    expect(restored.data.sessions).toEqual(envelope.data.sessions)
    expect(restored.data.simulations).toEqual(envelope.data.simulations)
  })

  it('prepares config files and gzip-compressed monthly market chunks', async () => {
    const files = await service(new MemoryBackupService()).prepare()

    expect(files.map((file) => file.path)).toEqual([
      'config/favorites.json',
      'config/preferences.json',
      'data/market-history/BTCUSDT/1m/2024/01.json.gz',
    ])
    const market = files.find((file) => file.category === 'market-data')!
    expect(market.size).toBe(market.bytes.byteLength)
    await expect(sha256(market.bytes)).resolves.toBe(market.checksum)
    const chunk = JSON.parse(decoder.decode(await gunzip(market.bytes)))
    expect(chunk).toMatchObject({
      symbol: 'BTCUSDT',
      timeframe: '1m',
      year: 2024,
      month: 1,
      symbolInfo: { pricePrecision: 2, quantityPrecision: 3 },
    })
    expect(chunk.tradeCandles).toHaveLength(2)
    expect(chunk).not.toHaveProperty('markCandles')
    const preferences = files.find(
      (file) => file.path === 'config/preferences.json',
    )!
    expect(JSON.parse(decoder.decode(preferences.bytes))).toMatchObject({
      chartIndicators: backup().data.preferences?.chartIndicators,
      selectedSymbol: backup().data.preferences?.selectedSymbol,
      pinnedPeriods: backup().data.preferences?.pinnedPeriods,
    })
  })

  it('uploads business files with the manifest in one atomic commit and compares selections', async () => {
    const remote = new MemoryGitHubClient()
    const sync = service(new MemoryBackupService())

    await expect(
      sync.upload(client(remote), 'stop', ALL_SYNC_SELECTION),
    ).resolves.toMatchObject({ files: 3, copiedConflicts: 0 })
    expect(remote.putOrder.at(-1)).toBe('manifest.json')
    expect(remote.atomicBatches).toHaveLength(1)
    expect(remote.atomicBatches[0]).toEqual(expect.arrayContaining(['config/preferences.json', 'manifest.json', 'data/market-history/BTCUSDT/1m/2024/01.json.gz']))
    const manifest = JSON.parse(
      decoder.decode(remote.files.get('manifest.json')!.bytes),
    )
    expect(manifest.files).toHaveLength(3)
    await expect(sync.compare(client(remote))).resolves.toMatchObject({
      localFiles: 3,
      remoteFiles: 3,
      changedFiles: 0,
      remoteExists: true,
    })
    await expect(
      sync.compare(client(remote), {
        config: true,
        sessions: false,
        marketData: false,
      }),
    ).resolves.toMatchObject({
      localFiles: 2,
      remoteFiles: 2,
      changedFiles: 0,
    })
  })

  it('preserves remote months and unrelated entries when uploading a local subset', async () => {
    const remote = new MemoryGitHubClient()
    const first = backup()
    first.data.tradeCandles!.push(candle(Date.UTC(2024, 1, 1)))
    await service(new MemoryBackupService(first)).upload(client(remote), 'stop')
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    expect(value.files.map((entry: { path: string }) => entry.path)).toContain('data/market-history/BTCUSDT/1m/2024/02.json.gz')
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles).toHaveLength(3)
  })

  it('keeps more complete remote dates and omits mark prices during manual partial uploads', async () => {
    const remote = new MemoryGitHubClient()
    const full = backup()
    full.data.tradeCandles!.push(candle(Date.UTC(2024, 0, 1, 0, 2)))
    full.data.markCandles!.push(candle(Date.UTC(2024, 0, 1, 0, 1), '99'))
    await service(new MemoryBackupService(full)).upload(client(remote), 'stop')
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles).toEqual(full.data.tradeCandles)
    expect(target.imports[0].data).not.toHaveProperty('markCandles')
    const stored = JSON.parse(decoder.decode(await gunzip(remote.files.get('data/market-history/BTCUSDT/1m/2024/01.json.gz')!.bytes)))
    expect(stored).not.toHaveProperty('markCandles')
  })

  it('can restore legacy unscoped market paths alongside the new path format', async () => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const name = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
    const old = name.replace('data/market-history', 'market-data')
    remote.files.set(old, remote.files.get(name)!); remote.files.delete(name)
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    value.files.find((entry: { path: string }) => entry.path === name).path = old
    remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.preferences).toEqual(backup().data.preferences)
    expect(target.imports[0].data.tradeCandles).toEqual(backup().data.tradeCandles)
  })

  it('validates old mark data on pull but rewrites touched legacy cloud files without it on upload', async () => {
    const remote = new MemoryGitHubClient()
    const sync = service(new MemoryBackupService())
    await sync.upload(client(remote), 'stop')
    const name = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
    const old = name.replace('data/market-history', 'market-data')
    const chunk = JSON.parse(decoder.decode(await gunzip(remote.files.get(name)!.bytes)))
    chunk.markCandles = backup().data.markCandles
    const bytes = await gzip(encoder.encode(JSON.stringify(chunk)))
    remote.files.delete(name)
    remote.files.set(old, { sha: 'legacy-chunk', bytes })
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    const entry = value.files.find((item: { path: string }) => item.path === name)
    entry.path = old; entry.size = bytes.length; entry.checksum = await sha256(bytes)
    remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data).not.toHaveProperty('markCandles')
    chunk.markCandles[0].high = '1'
    const invalid = await gzip(encoder.encode(JSON.stringify(chunk)))
    remote.files.set(old, { sha: 'bad-legacy-chunk', bytes: invalid })
    entry.size = invalid.length; entry.checksum = await sha256(invalid)
    remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
    const rejected = new MemoryBackupService()
    await expect(service(rejected).pull(client(remote))).rejects.toThrow()
    expect(rejected.imports).toHaveLength(0)
    remote.files.set(old, { sha: 'legacy-chunk', bytes })
    entry.size = bytes.length; entry.checksum = await sha256(bytes)
    remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
    await sync.upload(client(remote), 'stop')
    expect(JSON.parse(decoder.decode(await gunzip(remote.files.get(old)!.bytes)))).not.toHaveProperty('markCandles')
    expect(JSON.parse(decoder.decode(await gunzip(remote.files.get(name)!.bytes)))).not.toHaveProperty('markCandles')
  })

  it('stops rather than silently replacing a concurrently changed manifest', async () => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    remote.raceOnce = async () => {
      const file = remote.files.get('manifest.json')!
      const value = JSON.parse(decoder.decode(file.bytes))
      value.updatedAt++
      remote.files.set('manifest.json', { bytes: encoder.encode(JSON.stringify(value)), sha: 'concurrent-manifest' })
    }
    await expect(service(new MemoryBackupService()).upload(client(remote), 'stop')).rejects.toBeInstanceOf(GitHubConflictError)
    expect(remote.files.get('manifest.json')!.sha).toBe('concurrent-manifest')
  })

  it('restores history chunks without symbol metadata and deduplicates migrated legacy minutes', async () => {
    const remote = new MemoryGitHubClient()
    await service(new MemoryBackupService()).upload(client(remote), 'stop')
    const name = 'data/market-history/BTCUSDT/1m/2024/01.json.gz'
    const old = name.replace('data/market-history', 'market-data')
    remote.files.set(old, remote.files.get(name)!)
    const chunk = JSON.parse(decoder.decode(await gunzip(remote.files.get(name)!.bytes)))
    delete chunk.symbolInfo
    const bytes = await gzip(encoder.encode(JSON.stringify(chunk)))
    remote.files.set(name, { sha: 'new-chunk', bytes })
    const value = JSON.parse(decoder.decode(remote.files.get('manifest.json')!.bytes))
    const entry = value.files.find((item: { path: string }) => item.path === name)
    value.files.push({ ...entry, path: old })
    entry.size = bytes.length; entry.checksum = await sha256(bytes)
    remote.files.get('manifest.json')!.bytes = encoder.encode(JSON.stringify(value))
    const target = new MemoryBackupService()
    await service(target).pull(client(remote))
    expect(target.imports[0].data.tradeCandles).toEqual(backup().data.tradeCandles)
    expect(target.imports[0].data).not.toHaveProperty('markCandles')
    expect(target.imports[0].data.symbols?.[0].symbol).toBe('BTCUSDT')
  })

  it('preserves the remote winner and saves a timestamped local copy on conflict', async () => {
    const remote = new MemoryGitHubClient()
    const timestamps = [1_700_000_000_000, 1_700_000_000_001]
    const sync = service(
      new MemoryBackupService(),
      () => timestamps.shift() ?? 1_700_000_000_002,
    )
    remote.files.set('config/preferences.json', {
      sha: 'initial',
      bytes: encoder.encode('remote-before-race'),
    })
    remote.conflictOnceFor = 'config/preferences.json'

    await expect(
      sync.upload(
        client(remote),
        'save-copy',
        { config: true, sessions: false, marketData: false },
      ),
    ).resolves.toMatchObject({ copiedConflicts: 1 })
    expect(
      [...remote.files.keys()].some((path) =>
        path.startsWith('config/preferences.local-'),
      ),
    ).toBe(true)
    expect(decoder.decode(remote.files.get('config/preferences.json')!.bytes))
      .toBe('remote-race')
  })

  it('validates every remote checksum before importing any data', async () => {
    const sourceBackups = new MemoryBackupService()
    const targetBackups = new MemoryBackupService()
    const remote = new MemoryGitHubClient()
    await service(sourceBackups).upload(
      client(remote),
      'stop',
      ALL_SYNC_SELECTION,
    )
    const target = service(targetBackups)

    await expect(target.pull(client(remote))).resolves.toMatchObject({
      files: 3,
    })
    expect(targetBackups.imports).toHaveLength(1)
    expect(targetBackups.imports[0].data).toMatchObject({
      preferences: backup().data.preferences,
      symbols: [symbol()],
    })

    targetBackups.imports.length = 0
    remote.files.set('config/preferences.json', {
      sha: 'corrupt',
      bytes: encoder.encode('{}'),
    })
    await expect(target.pull(client(remote))).rejects.toThrow()
    expect(targetBackups.imports).toHaveLength(0)
  })
})
