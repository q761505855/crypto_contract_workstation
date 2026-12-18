import type { MarketCandle, MarketSymbol } from '../market-data/models'
import type { ReplaySession } from '../replay/models'
import type { SimulationState } from '../simulation/models'
import {
  BACKUP_FILE_TYPE,
  BACKUP_SCHEMA_VERSION,
  type BackupEnvelope,
  type BackupPreferences,
  type ReplayArchive,
  WorkstationBackupService,
  replayArchiveEnvelope,
  validateBackupEnvelope,
} from '../storage/backup-service'
import {
  GitHubConflictError,
  GitHubContentsClient,
  type GitHubFile,
  type GitHubSnapshot,
} from './github-client'
import { CTRADER_STORAGE_ROOT } from './default-storage'

const MANIFEST_TYPE = 'crypto-contract-workstation-manifest'
const MANIFEST_VERSION = 1
const encoder = new TextEncoder()
const decoder = new TextDecoder()

export type ConflictResolution =
  | 'stop'
  | 'keep-local'
  | 'keep-remote'
  | 'save-copy'

export interface SyncSelection {
  config: boolean
  sessions: boolean
  marketData: boolean
}

export const ALL_SYNC_SELECTION: SyncSelection = {
  config: true,
  sessions: true,
  marketData: true,
}

export interface SyncFile {
  path: string
  bytes: Uint8Array
  checksum: string
  size: number
  category: 'config' | 'session' | 'trade' | 'market-data'
}

export interface SyncManifestEntry {
  path: string
  checksum: string
  size: number
  category: SyncFile['category']
  updatedAt: number
}

export interface SyncManifest {
  fileType: typeof MANIFEST_TYPE
  schemaVersion: typeof MANIFEST_VERSION
  updatedAt: number
  files: SyncManifestEntry[]
}

export interface SyncComparison {
  localFiles: number
  localBytes: number
  remoteFiles: number
  remoteBytes: number
  changedFiles: number
  remoteExists: boolean
}

export interface SyncResult {
  files: number
  bytes: number
  copiedConflicts: number
  skippedConflicts: number
}

export type SyncProgress = (message: string) => void

export interface RemoteConfig {
  snapshot: GitHubSnapshot
  manifest: SyncManifest | null
  preferences: BackupPreferences | null
}

export interface RemoteReplayEntry {
  id: string
  session: SyncManifestEntry
  simulation?: SyncManifestEntry
  version: string
}

interface RemoteReplayIndex {
  snapshot: GitHubSnapshot
  manifest: SyncManifest | null
  sessions: Map<string, RemoteReplayEntry>
}

export interface PreparedReplayArchive {
  id: string
  files: SyncFile[]
  version: string
}

function replayVersion(session: { checksum: string }, simulation?: { checksum: string }): string {
  return `${session.checksum}:${simulation?.checksum ?? ''}`
}

function replayDocuments(archive: ReplayArchive): [Omit<SyncFile, 'checksum' | 'size'>, Omit<SyncFile, 'checksum' | 'size'>?] {
  const { sessions, simulations } = validateBackupEnvelope(replayArchiveEnvelope(archive)).data
  const [session] = sessions!
  const [simulation] = simulations!
  if (/[/\\%\x00-\x1f]/.test(session.id)) throw new Error('回放会话 ID 无法用于云端文件路径')
  const sessionFile = { path: `sessions/${session.id}.json`, bytes: jsonBytes(session), category: 'session' } as const
  return simulation ? [sessionFile, { path: `trades/${session.id}.json`, bytes: jsonBytes(simulation), category: 'trade' }] : [sessionFile]
}

async function checksumFile(file: Omit<SyncFile, 'checksum' | 'size'>): Promise<SyncFile> {
  return { ...file, size: file.bytes.length, checksum: await sha256(file.bytes) }
}

export async function prepareReplayArchive(archive: ReplayArchive): Promise<PreparedReplayArchive> {
  const [session, trade] = replayDocuments(archive)
  const [sessionFile, tradeFile] = await Promise.all([checksumFile(session), trade && checksumFile(trade)])
  return { id: archive.session.id, files: tradeFile ? [sessionFile, tradeFile] : [sessionFile], version: replayVersion(sessionFile, tradeFile) }
}

function configDocuments(preferences: BackupPreferences): { path: string; bytes: Uint8Array; category: 'config' }[] {
  const { favoriteSymbols, ...settings } = preferences
  return [
    { path: 'config/preferences.json', bytes: jsonBytes({ schemaVersion: 1, ...settings }), category: 'config' },
    { path: 'config/favorites.json', bytes: jsonBytes({ schemaVersion: 1, favoriteSymbols }), category: 'config' },
  ]
}

export function configurationEnvelope(preferences: BackupPreferences): BackupEnvelope {
  return { fileType: BACKUP_FILE_TYPE, schemaVersion: BACKUP_SCHEMA_VERSION, kind: 'preferences', exportedAt: Date.now(), data: { preferences } }
}

interface MarketChunk {
  fileType: 'crypto-contract-workstation-market-chunk'
  schemaVersion: 1
  symbol: string
  timeframe: string
  year: number
  month: number
  symbolInfo: MarketSymbol
  tradeCandles: MarketCandle[]
  /** Legacy input only, omitted from new chunks. */
  markCandles?: MarketCandle[]
}

function jsonBytes(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value, null, 2))
}

function parseJson(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(decoder.decode(bytes))
  } catch {
    throw new Error(`远端文件 ${path} 不是有效 JSON`)
  }
}

async function transformStream(
  bytes: Uint8Array,
  format: 'gzip' | 'gunzip',
): Promise<Uint8Array> {
  const stream =
    format === 'gzip'
      ? new CompressionStream('gzip')
      : new DecompressionStream('gzip')
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes))
      controller.close()
    },
  })
  const transformed = source.pipeThrough(stream)
  return new Uint8Array(await new Response(transformed).arrayBuffer())
}

export async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
  return transformStream(bytes, 'gzip')
}

export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  return transformStream(bytes, 'gunzip')
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const source = new Uint8Array(bytes)
  const digest = await crypto.subtle.digest('SHA-256', source)
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
}

export function manifest(value: unknown): SyncManifest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('远端 manifest.json 格式无效')
  }
  const item = value as Partial<SyncManifest>
  if (
    item.fileType !== MANIFEST_TYPE ||
    item.schemaVersion !== MANIFEST_VERSION ||
    typeof item.updatedAt !== 'number' ||
    !Number.isFinite(item.updatedAt) ||
    !Array.isArray(item.files)
  ) {
    throw new Error('远端 manifest.json 类型或版本无效')
  }
  const seen = new Set<string>()
  const files = item.files.map((entry, index) => {
    if (
      entry === null ||
      typeof entry !== 'object' ||
      typeof entry.path !== 'string' ||
      typeof entry.checksum !== 'string' ||
      !/^[a-f0-9]{64}$/.test(entry.checksum) ||
      typeof entry.size !== 'number' ||
      !Number.isInteger(entry.size) ||
      entry.size < 0 ||
      !['config', 'session', 'trade', 'market-data'].includes(
        String(entry.category),
      ) ||
      typeof entry.updatedAt !== 'number'
      || !Number.isFinite(entry.updatedAt)
      || entry.path.split('/').some(segment => !segment || segment === '.' || segment === '..' || /[\\%\x00-\x1f]/.test(segment))
    ) {
      throw new Error(`远端 manifest.json 的 files[${index}] 无效`)
    }
    if (seen.has(entry.path)) {
      throw new Error(`远端 manifest.json 包含重复路径 ${entry.path}`)
    }
    seen.add(entry.path)
    return entry as SyncManifestEntry
  })
  return { ...item, files } as SyncManifest
}

function monthKey(candle: MarketCandle): string {
  const date = new Date(candle.openTime)
  return [
    candle.symbol,
    candle.timeframe,
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
  ].join('/')
}

function chunkPath(chunk: MarketChunk): string {
  return `data/market-history/${chunk.symbol}/${chunk.timeframe}/${chunk.year}/${String(
    chunk.month,
  ).padStart(2, '0')}.json.gz`
}

function copyPath(path: string, timestamp: number): string {
  const suffix = `.local-${timestamp}`
  const extensionIndex = path.indexOf('.json')
  return extensionIndex === -1
    ? `${path}${suffix}`
    : `${path.slice(0, extensionIndex)}${suffix}${path.slice(extensionIndex)}`
}

function categorySelected(
  category: SyncFile['category'],
  selection: SyncSelection,
): boolean {
  if (category === 'config') return selection.config
  if (category === 'session' || category === 'trade') {
    return selection.sessions
  }
  return selection.marketData
}

function parseMarketChunkPath(path: string): {
  symbol: string
  timeframe: string
  year: number
  month: number
} | null {
  const match =
    /^(?:market-data|data\/market-history)\/([^/]+)\/([^/]+)\/(\d{4})\/(\d{2})\.json\.gz$/.exec(
      path,
    )
  if (match === null) return null
  return {
    symbol: match[1],
    timeframe: match[2],
    year: Number(match[3]),
    month: Number(match[4]),
  }
}

async function readMarketChunk(bytes: Uint8Array, path: string): Promise<{ chunk: MarketChunk; hadMarkCandles: boolean }> {
  const parts = parseMarketChunkPath(path)
  const chunk = parseJson(await gunzip(bytes), path) as Partial<MarketChunk>
  if (!parts || chunk.fileType !== 'crypto-contract-workstation-market-chunk' || chunk.schemaVersion !== 1 || chunk.symbol !== parts.symbol || chunk.timeframe !== parts.timeframe || chunk.year !== parts.year || chunk.month !== parts.month || parts.month < 1 || parts.month > 12 || !Array.isArray(chunk.tradeCandles) || (chunk.symbolInfo !== undefined && chunk.symbolInfo.symbol !== parts.symbol)) throw new Error(`${path} 行情分片格式无效`)
  const data = validateBackupEnvelope({ fileType: BACKUP_FILE_TYPE, schemaVersion: BACKUP_SCHEMA_VERSION, kind: 'market-data', exportedAt: 0, data: { symbols: chunk.symbolInfo ? [chunk.symbolInfo] : [], tradeCandles: chunk.tradeCandles, markCandles: chunk.markCandles } }).data
  if ([...data.tradeCandles!, ...(chunk.markCandles ?? [])].some(candle => {
    const date = new Date(candle.openTime)
    return candle.symbol !== parts.symbol || candle.timeframe !== parts.timeframe || date.getUTCFullYear() !== parts.year || date.getUTCMonth() + 1 !== parts.month
  })) throw new Error(`${path} 行情分片格式无效`)
  const result = { ...chunk, tradeCandles: data.tradeCandles } as MarketChunk
  delete result.markCandles
  return { chunk: result, hadMarkCandles: Object.hasOwn(chunk, 'markCandles') }
}

function mergeChunkCandles(remote: MarketCandle[], local: MarketCandle[]): MarketCandle[] {
  return [...new Map([...remote, ...local].map(candle => [candle.openTime, candle])).values()].sort((a, b) => a.openTime - b.openTime)
}

function mergeMarketChunks(remote: MarketChunk | null, local: MarketChunk): MarketChunk {
  return { ...local, tradeCandles: mergeChunkCandles(remote?.tradeCandles ?? [], local.tradeCandles) }
}

export class GitHubSyncService {
  constructor(
    private readonly backups: WorkstationBackupService,
    private readonly now: () => number = Date.now,
    private readonly options: { scope?: 'ctrader' } = {},
  ) {}

  private get experiment(): boolean {
    return this.options.scope === 'ctrader'
  }

  private validateTarget(client: GitHubContentsClient): void {
    if (this.experiment && client.getTarget().root !== CTRADER_STORAGE_ROOT) {
      throw new Error('cTrader 云端同步目标必须使用实验命名空间')
    }
  }

  private archiveEntries(entries: SyncManifestEntry[]): SyncManifestEntry[] {
    if (!this.experiment) return entries
    return entries.filter(entry => {
      if (entry.category === 'market-data') return false
      if (entry.category === 'config' && ['config/preferences.json', 'config/favorites.json'].includes(entry.path)) return true
      if (entry.category === 'session' && /^sessions\/[^/]+\.json$/.test(entry.path)) return true
      if (entry.category === 'trade' && /^trades\/[^/]+\.json$/.test(entry.path)) return true
      throw new Error(`远端清单包含不支持的路径：${entry.path}`)
    })
  }

  /** Read only config files, at one immutable Git snapshot, and validate before applying anything. */
  async readConfig(client: GitHubContentsClient, signal?: AbortSignal): Promise<RemoteConfig> {
    this.validateTarget(client)
    const snapshot = await client.getSnapshot({ signal })
    const options = { ref: snapshot.commitSha, signal }
    const manifestFile = await client.getFile('manifest.json', options)
    const remote = manifestFile ? manifest(parseJson(manifestFile.bytes, 'manifest.json')) : null
    const entries = remote?.files.filter(entry => entry.category === 'config') ?? []
    if (!entries.length) return { snapshot, manifest: remote, preferences: null }
    const preferences: Record<string, unknown> = {}
    for (const entry of entries) {
      if (entry.path !== 'config/preferences.json' && entry.path !== 'config/favorites.json') throw new Error(`远端配置路径不受支持：${entry.path}`)
      const file = await client.getFile(entry.path, options)
      if (!file || file.bytes.length !== entry.size || await sha256(file.bytes) !== entry.checksum) throw new Error(`远端文件校验失败：${entry.path}`)
      const value = parseJson(file.bytes, entry.path) as Record<string, unknown> | null
      if (!value || typeof value !== 'object' || Array.isArray(value) || value.schemaVersion !== 1) throw new Error(`${entry.path} 格式无效`)
      if (entry.path === 'config/favorites.json') preferences.favoriteSymbols = value.favoriteSymbols
      else for (const key of ['binanceRestBaseUrl', 'chartIndicators', 'riskReward', 'selectedSymbol', 'okxSelectedSymbol', 'databentoSelectedSymbol', 'nt8SelectedSymbol', 'ctraderAccount', 'priceSource', 'pinnedPeriods', 'workspace', 'candleType', 'candleUpColor', 'candleDownColor', 'candleTransparency', 'showCandleHoverDetails', 'replayStepPeriod', 'replayTradingDefaults', 'fixedRiskOrder', 'showTradeOverlays', 'tradeMarkerStyle', 'chartWindowSize']) {
        if (value[key] !== undefined) preferences[key] = value[key]
      }
    }
    const validated = validateBackupEnvelope(configurationEnvelope(preferences as unknown as BackupPreferences)).data.preferences!
    return { snapshot, manifest: remote, preferences: validated }
  }

  /** Commit an immutable merged configuration and its manifest without touching other categories. */
  async writeConfig(client: GitHubContentsClient, preferences: BackupPreferences, remote: RemoteConfig): Promise<void> {
    this.validateTarget(client)
    const validated = validateBackupEnvelope(configurationEnvelope(preferences)).data.preferences!
    const entries = new Map((remote.manifest?.files ?? []).map(entry => [entry.path, entry]))
    const pending: { path: string; bytes: Uint8Array }[] = []
    for (const file of configDocuments(validated)) {
      const checksum = await sha256(file.bytes)
      if (entries.get(file.path)?.checksum === checksum) continue
      entries.set(file.path, { path: file.path, checksum, size: file.bytes.length, category: 'config', updatedAt: this.now() })
      pending.push(file)
    }
    if (!pending.length) return
    const next: SyncManifest = { fileType: MANIFEST_TYPE, schemaVersion: 1, updatedAt: this.now(), files: [...entries.values()].sort((a, b) => a.path.localeCompare(b.path)) }
    await client.commitFiles([...pending, { path: 'manifest.json', bytes: jsonBytes(next) }], '自动同步工作站应用配置', remote.snapshot)
  }

  async readReplayIndex(client: GitHubContentsClient, signal?: AbortSignal): Promise<RemoteReplayIndex> {
    this.validateTarget(client)
    const snapshot = await client.getSnapshot({ signal })
    const file = await client.getFile('manifest.json', { ref: snapshot.commitSha, signal })
    const remote = file ? manifest(parseJson(file.bytes, 'manifest.json')) : null
    const sessions = new Map<string, RemoteReplayEntry>()
    const simulations = new Map<string, SyncManifestEntry>()
    for (const entry of remote?.files ?? []) {
      if (entry.category !== 'session' && entry.category !== 'trade') continue
      const path = /^(sessions|trades)\/([^/]+)\.json$/.exec(entry.path)
      if (!path || path[1] !== (entry.category === 'session' ? 'sessions' : 'trades')) throw new Error(`远端会话路径无效：${entry.path}`)
      if (entry.category === 'trade') simulations.set(path[2], entry)
      else sessions.set(path[2], { id: path[2], session: entry, version: replayVersion(entry) })
    }
    for (const [id, simulation] of simulations) {
      const entry = sessions.get(id)
      if (!entry) throw new Error(`远端模拟交易缺少对应会话：${simulation.path}`)
      entry.simulation = simulation
      entry.version = replayVersion(entry.session, simulation)
    }
    return { snapshot, manifest: remote, sessions }
  }

  async readReplayArchive(client: GitHubContentsClient, index: RemoteReplayIndex, entry: RemoteReplayEntry, signal: AbortSignal, sessionOnly = false): Promise<ReplayArchive> {
    const read = async (file: SyncManifestEntry) => {
      const remote = await client.getFile(file.path, { ref: index.snapshot.commitSha, signal })
      if (!remote || remote.bytes.length !== file.size || await sha256(remote.bytes) !== file.checksum) throw new Error(`远端文件校验失败：${file.path}`)
      return parseJson(remote.bytes, file.path)
    }
    const [session, simulation] = await Promise.all([
      read(entry.session), !sessionOnly && entry.simulation ? read(entry.simulation) : undefined,
    ])
    const envelope = validateBackupEnvelope({
      fileType: BACKUP_FILE_TYPE, schemaVersion: BACKUP_SCHEMA_VERSION, kind: 'session', exportedAt: entry.session.updatedAt,
      data: { sessions: [session], simulations: entry.simulation && !sessionOnly ? [simulation] : [] },
    })
    const validated = envelope.data.sessions![0]
    if (validated.id !== entry.id) throw new Error(`远端文件与会话 ID 不一致：${entry.session.path}`)
    return { session: validated, simulation: envelope.data.simulations?.[0] }
  }

  async writeReplayArchive(client: GitHubContentsClient, index: RemoteReplayIndex, archive: PreparedReplayArchive): Promise<void> {
    this.validateTarget(client)
    const previous = index.sessions.get(archive.id)
    const entries = new Map((index.manifest?.files ?? []).map(entry => [entry.path, entry]))
    const changes: { path: string; bytes: Uint8Array | null }[] = []
    if (previous?.simulation && archive.files.length === 1) {
      entries.delete(previous.simulation.path)
      changes.push({ path: previous.simulation.path, bytes: null })
    }
    for (const file of archive.files) {
      const current = entries.get(file.path)
      if (current && current.category !== file.category) throw new Error(`云端清单中的会话路径已被占用：${file.path}`)
      if (current?.checksum === file.checksum && current.size === file.size) continue
      entries.set(file.path, this.entry(file))
      changes.push(file)
    }
    if (!changes.length) return
    const next: SyncManifest = { fileType: MANIFEST_TYPE, schemaVersion: MANIFEST_VERSION, updatedAt: this.now(), files: [...entries.values()].sort((left, right) => left.path.localeCompare(right.path)) }
    await client.commitFiles([...changes, { path: 'manifest.json', bytes: jsonBytes(next) }], '同步工作站回放会话与模拟交易', index.snapshot)
  }

  async prepare(
    selection: SyncSelection = ALL_SYNC_SELECTION,
  ): Promise<SyncFile[]> {
    const marketSelected = selection.marketData && !this.experiment
    const backup = selection.config && !selection.sessions && !marketSelected &&
      typeof this.backups.exportPreferences === 'function'
      ? await this.backups.exportPreferences()
      : await this.backups.exportAll()
    const data = backup.data
    const files: Array<{
      path: string
      bytes: Uint8Array
      category: SyncFile['category']
    }> = []
    const preferences = data.preferences!
    if (selection.config) {
      files.push(...configDocuments(preferences))
    }
    if (selection.sessions) {
      const simulations = new Map(data.simulations?.map(simulation => [simulation.sessionId, simulation]))
      for (const session of data.sessions ?? []) {
        const [sessionFile, tradeFile] = replayDocuments({ session, simulation: simulations.get(session.id) })
        files.push(sessionFile)
        if (tradeFile) files.push(tradeFile)
      }
    }
    const chunks = new Map<string, MarketChunk>()
    const symbols = new Map(
      (data.symbols ?? []).map((symbol) => [symbol.symbol, symbol]),
    )
    const append = (candle: MarketCandle) => {
      const key = monthKey(candle)
      let chunk = chunks.get(key)
      if (chunk === undefined) {
        const date = new Date(candle.openTime)
        chunk = {
          fileType: 'crypto-contract-workstation-market-chunk',
          schemaVersion: 1,
          symbol: candle.symbol,
          timeframe: candle.timeframe,
          year: date.getUTCFullYear(),
          month: date.getUTCMonth() + 1,
          symbolInfo:
            symbols.get(candle.symbol) ??
            {
              symbol: candle.symbol,
              baseAsset: candle.symbol.replace(/USDT$/, ''),
              quoteAsset: 'USDT',
              contractType: 'PERPETUAL',
              status: 'TRADING',
              onboardDate: 0,
              pricePrecision: 8,
              quantityPrecision: 8,
            },
          tradeCandles: [],
        }
        chunks.set(key, chunk)
      }
      chunk.tradeCandles.push(candle)
    }
    if (marketSelected) {
      data.tradeCandles?.forEach(append)
      for (const chunk of [...chunks.values()].sort((left, right) =>
        chunkPath(left).localeCompare(chunkPath(right)),
      )) {
        files.push({
          path: chunkPath(chunk),
          bytes: await gzip(jsonBytes(chunk)),
          category: 'market-data',
        })
      }
    }
    return Promise.all(
      files
        .sort((left, right) => left.path.localeCompare(right.path))
        .map(checksumFile),
    )
  }

  async compare(
    client: GitHubContentsClient,
    selection: SyncSelection = ALL_SYNC_SELECTION,
  ): Promise<SyncComparison> {
    this.validateTarget(client)
    const local = await this.prepare(selection)
    const remoteFile = await client.getFile('manifest.json')
    if (remoteFile === null) {
      return {
        localFiles: local.length,
        localBytes: local.reduce((sum, file) => sum + file.size, 0),
        remoteFiles: 0,
        remoteBytes: 0,
        changedFiles: local.length,
        remoteExists: false,
      }
    }
    const remote = manifest(parseJson(remoteFile.bytes, 'manifest.json'))
    const selectedRemoteFiles = this.archiveEntries(remote.files).filter((file) =>
      categorySelected(file.category, selection),
    )
    const remoteChecksums = new Map(
      selectedRemoteFiles.map((file) => [file.path, file.checksum]),
    )
    const localPaths = new Set(local.map((file) => file.path))
    const changedLocal = local.filter(
      (file) => remoteChecksums.get(file.path) !== file.checksum,
    ).length
    const remoteOnly = selectedRemoteFiles.filter(
      (file) => !localPaths.has(file.path),
    ).length
    return {
      localFiles: local.length,
      localBytes: local.reduce((sum, file) => sum + file.size, 0),
      remoteFiles: selectedRemoteFiles.length,
      remoteBytes: selectedRemoteFiles.reduce(
        (sum, file) => sum + file.size,
        0,
      ),
      changedFiles: changedLocal + remoteOnly,
      remoteExists: true,
    }
  }

  async upload(
    client: GitHubContentsClient,
    resolution: ConflictResolution,
    selection: SyncSelection = ALL_SYNC_SELECTION,
    onProgress?: SyncProgress,
  ): Promise<SyncResult> {
    this.validateTarget(client)
    const localFiles = await this.prepare(selection)
    if (this.experiment && localFiles.length === 0) return { files: 0, bytes: 0, copiedConflicts: 0, skippedConflicts: 0 }
    const baseline = new Map<string, string | null>()
    const desired = new Map<string, SyncFile>()
    const makeFile = async (path: string, bytes: Uint8Array, category: SyncFile['category']): Promise<SyncFile> => ({
      path, bytes, category, size: bytes.length, checksum: await sha256(bytes),
    })
    // A selected conflict policy permits one rebuild against a fresh head.
    // The second ref race stops; neither attempt ever forces a branch update.
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await client.getSnapshot()
      const cache = new Map<string, GitHubFile | null>()
      const read = async (path: string): Promise<GitHubFile | null> => {
        if (!cache.has(path)) {
          const value = await client.getFile(path, { ref: snapshot.commitSha })
          cache.set(path, value)
          if (attempt === 0) baseline.set(path, value?.sha ?? null)
        }
        return cache.get(path)!
      }
      const changed = (path: string, file: GitHubFile | null) => attempt > 0 && (baseline.get(path) ?? null) !== (file?.sha ?? null)
      const manifestFile = await read('manifest.json')
      const remote = manifestFile ? manifest(parseJson(manifestFile.bytes, 'manifest.json')) : null
      const entries = new Map((remote?.files ?? []).map(entry => [entry.path, entry]))
      const pending = new Map<string, SyncFile>()
      let copiedConflicts = 0
      let skippedConflicts = 0
      let byteCount = 0
      const stage = (file: SyncFile) => {
        pending.set(file.path, file)
        entries.set(file.path, this.entry(file))
      }
      for (const [index, prepared] of localFiles.entries()) {
        // Rebuild from actual local rows on every attempt. A previous merged
        // candidate includes remote-only rows that a newer head may correct.
        let file = prepared
        onProgress?.(`准备上传 ${index + 1}/${localFiles.length}：${file.path}`)
        const current = await read(file.path)
        let conflicted = changed(file.path, current)
        let remoteMonth: MarketChunk | null = null
        if (file.category === 'market-data') {
          let localChunk = (await readMarketChunk(file.bytes, file.path)).chunk
          const oldPath = file.path.replace('data/market-history/', 'market-data/')
          for (const remotePath of [oldPath, file.path]) {
            const entry = entries.get(remotePath)
            if (!entry) continue
            const remoteFile = await read(remotePath)
            if (!remoteFile || remoteFile.bytes.length !== entry.size || await sha256(remoteFile.bytes) !== entry.checksum) throw new Error(`远端文件校验失败：${remotePath}`)
            conflicted ||= changed(remotePath, remoteFile)
            const value = await readMarketChunk(remoteFile.bytes, remotePath)
            remoteMonth = mergeMarketChunks(remoteMonth, value.chunk)
            if (remotePath !== file.path && value.hadMarkCandles) {
              stage(await makeFile(remotePath, await gzip(jsonBytes(value.chunk)), 'market-data'))
            }
          }
          // Resolve cloud aliases first (canonical wins), then overlay only
          // actual local candles once. Legacy-only rows must not masquerade as
          // local rows and override their canonical replacement.
          localChunk = mergeMarketChunks(remoteMonth, localChunk)
          file = await makeFile(file.path, await gzip(jsonBytes(localChunk)), file.category)
        }
        if (attempt === 0) desired.set(file.path, file)
        if (conflicted && resolution !== 'keep-local' && resolution !== 'stop') {
          if (current === null && remoteMonth === null && resolution === 'keep-remote') throw new GitHubConflictError(file.path)
          if (current !== null || remoteMonth !== null) {
            const winner = remoteMonth
              ? await makeFile(file.path, await gzip(jsonBytes(remoteMonth)), file.category)
              : await makeFile(file.path, current!.bytes, file.category)
            if (remoteMonth) stage(winner)
            else entries.set(winner.path, this.entry(winner))
            if (resolution === 'keep-remote') skippedConflicts++
            else {
              // Copies deliberately retain the established .local-* naming and
              // remain outside the active business manifest.
              const original = desired.get(file.path) ?? file
              const path = copyPath(file.path, this.now())
              if (await read(path) !== null) throw new GitHubConflictError(path, '同名冲突副本已存在，已停止覆盖')
              pending.set(path, { ...original, path })
              copiedConflicts++
            }
            byteCount += winner.size
            continue
          }
        }
        stage(file)
        byteCount += file.size
      }
      const nextManifest: SyncManifest = {
        fileType: MANIFEST_TYPE,
        schemaVersion: MANIFEST_VERSION,
        updatedAt: this.now(),
        files: [...entries.values()].sort((left, right) => left.path.localeCompare(right.path)),
      }
      try {
        onProgress?.('正在原子提交业务文件与清单…')
        await client.commitFiles([
          ...pending.values(),
          { path: 'manifest.json', bytes: jsonBytes(nextManifest) },
        ], 'Sync workstation data and manifest', snapshot)
        return { files: localFiles.length, bytes: byteCount, copiedConflicts, skippedConflicts }
      } catch (error) {
        if (!(error instanceof GitHubConflictError) || resolution === 'stop' || attempt > 0) throw error
      }
    }
    throw new GitHubConflictError('manifest.json')
  }

  async pull(
    client: GitHubContentsClient,
    onProgress?: SyncProgress,
  ): Promise<SyncResult> {
    this.validateTarget(client)
    const options = this.experiment ? { ref: (await client.getSnapshot()).commitSha } : undefined
    const manifestFile = await client.getFile('manifest.json', options)
    if (manifestFile === null) {
      throw new Error('远端仓库中没有 manifest.json')
    }
    const remote = manifest(parseJson(manifestFile.bytes, 'manifest.json'))
    const files = this.archiveEntries(remote.files)
    if (files.length === 0) return {files:0,bytes:0,copiedConflicts:0,skippedConflicts:0}
    const hasConfig = files.some((entry) => entry.category === 'config')
    const hasSessions = files.some(
      (entry) => entry.category === 'session' || entry.category === 'trade',
    )
    const hasMarketData = files.some(
      (entry) => entry.category === 'market-data',
    )
    const configOnly = hasConfig && !hasSessions && !hasMarketData
    const current = configOnly && typeof this.backups.exportPreferences === 'function'
      ? await this.backups.exportPreferences()
      : await this.backups.exportAll()
    const preferences: Partial<BackupPreferences> = hasConfig
      ? {}
      : { ...current.data.preferences! }
    const sessions: ReplaySession[] = hasSessions
      ? []
      : [...(current.data.sessions ?? [])]
    const simulations: SimulationState[] = hasSessions
      ? []
      : [...(current.data.simulations ?? [])]
    const tradeCandles: MarketCandle[] = hasMarketData || this.experiment
      ? []
      : [...(current.data.tradeCandles ?? [])]
    const symbols = new Map<string, MarketSymbol>(
      hasMarketData || this.experiment
        ? []
        : (current.data.symbols ?? []).map((symbol) => [
            symbol.symbol,
            symbol,
          ]),
    )
    let bytes = 0
    // Migrated minute chunks may coexist with legacy files. Read legacy first
    // so the project data path wins for overlapping candle identities.
    const orderedFiles = [...files].sort((left, right) => Number(right.path.startsWith('market-data/')) - Number(left.path.startsWith('market-data/')))
    for (const [index, entry] of orderedFiles.entries()) {
      onProgress?.(`拉取 ${index + 1}/${files.length}：${entry.path}`)
      const file = await client.getFile(entry.path, options)
      if (file === null) {
        throw new Error(`远端清单中的文件不存在：${entry.path}`)
      }
      bytes += file.bytes.byteLength
      if (
        file.bytes.byteLength !== entry.size ||
        (await sha256(file.bytes)) !== entry.checksum
      ) {
        throw new Error(`远端文件校验失败：${entry.path}`)
      }
      if (entry.path === 'config/preferences.json') {
        const value = parseJson(file.bytes, entry.path) as {
          schemaVersion?: unknown
          binanceRestBaseUrl?: unknown
          chartIndicators?: unknown
          riskReward?: unknown
          selectedSymbol?: unknown
          okxSelectedSymbol?: unknown
          databentoSelectedSymbol?: unknown
          nt8SelectedSymbol?: unknown
          ctraderAccount?: unknown
          priceSource?: unknown
          pinnedPeriods?: unknown
          workspace?: unknown
          candleType?: unknown
          candleUpColor?: unknown
          candleDownColor?: unknown
          candleTransparency?: unknown
          showCandleHoverDetails?: unknown
          replayStepPeriod?: unknown
          replayTradingDefaults?: unknown
          fixedRiskOrder?: unknown
          showTradeOverlays?: unknown
          tradeMarkerStyle?: unknown
          chartWindowSize?: unknown
        }
        if (
          value.schemaVersion !== 1 ||
          typeof value.binanceRestBaseUrl !== 'string'
        ) {
          throw new Error(`${entry.path} 格式无效`)
        }
        preferences.binanceRestBaseUrl = value.binanceRestBaseUrl
        if (value.candleType !== undefined) {
          preferences.candleType = value.candleType as BackupPreferences['candleType']
        }
        if (value.candleUpColor !== undefined) {
          preferences.candleUpColor = value.candleUpColor as BackupPreferences['candleUpColor']
        }
        if (value.candleDownColor !== undefined) {
          preferences.candleDownColor = value.candleDownColor as BackupPreferences['candleDownColor']
        }
        if (value.candleTransparency !== undefined) {
          preferences.candleTransparency = value.candleTransparency as BackupPreferences['candleTransparency']
        }
        if (value.showCandleHoverDetails !== undefined) {
          preferences.showCandleHoverDetails = value.showCandleHoverDetails as BackupPreferences['showCandleHoverDetails']
        }
        if (value.replayStepPeriod !== undefined) {
          preferences.replayStepPeriod = value.replayStepPeriod as BackupPreferences['replayStepPeriod']
        }
        if (value.replayTradingDefaults !== undefined) {
          preferences.replayTradingDefaults = value.replayTradingDefaults as BackupPreferences['replayTradingDefaults']
        }
        if (value.fixedRiskOrder !== undefined) {
          preferences.fixedRiskOrder = value.fixedRiskOrder as BackupPreferences['fixedRiskOrder']
        }
        if (value.showTradeOverlays !== undefined) {
          preferences.showTradeOverlays = value.showTradeOverlays as BackupPreferences['showTradeOverlays']
        }
        if (value.tradeMarkerStyle !== undefined) {
          preferences.tradeMarkerStyle = value.tradeMarkerStyle as BackupPreferences['tradeMarkerStyle']
        }
        if (value.chartWindowSize !== undefined) {
          preferences.chartWindowSize = value.chartWindowSize as BackupPreferences['chartWindowSize']
        }
        if (value.workspace !== undefined) {
          preferences.workspace = value.workspace as BackupPreferences['workspace']
        }
        if (value.pinnedPeriods !== undefined) {
          preferences.pinnedPeriods = value.pinnedPeriods as BackupPreferences['pinnedPeriods']
        }
        if (value.selectedSymbol !== undefined) {
          preferences.selectedSymbol = value.selectedSymbol as BackupPreferences['selectedSymbol']
        }
        if (value.ctraderAccount !== undefined) {
          preferences.ctraderAccount = value.ctraderAccount as BackupPreferences['ctraderAccount']
        }
        if (value.priceSource !== undefined) {
          preferences.priceSource = value.priceSource as BackupPreferences['priceSource']
        }
        if (value.okxSelectedSymbol !== undefined) {
          preferences.okxSelectedSymbol = value.okxSelectedSymbol as BackupPreferences['okxSelectedSymbol']
        }
        if (value.nt8SelectedSymbol !== undefined) {
          preferences.nt8SelectedSymbol = value.nt8SelectedSymbol as BackupPreferences['nt8SelectedSymbol']
        }
        if (value.databentoSelectedSymbol !== undefined) {
          preferences.databentoSelectedSymbol = value.databentoSelectedSymbol as BackupPreferences['databentoSelectedSymbol']
        }
        if (value.chartIndicators !== undefined) {
          preferences.chartIndicators =
            value.chartIndicators as BackupPreferences['chartIndicators']
        }
        if (value.riskReward !== undefined) {
          preferences.riskReward = value.riskReward as BackupPreferences['riskReward']
        }
      } else if (entry.path === 'config/favorites.json') {
        const value = parseJson(file.bytes, entry.path) as {
          schemaVersion?: unknown
          favoriteSymbols?: unknown
        }
        if (
          value.schemaVersion !== 1 ||
          !Array.isArray(value.favoriteSymbols)
        ) {
          throw new Error(`${entry.path} 格式无效`)
        }
        preferences.favoriteSymbols = value.favoriteSymbols as string[]
      } else if (/^sessions\/[^/]+\.json$/.test(entry.path)) {
        sessions.push(parseJson(file.bytes, entry.path) as ReplaySession)
      } else if (/^trades\/[^/]+\.json$/.test(entry.path)) {
        simulations.push(
          parseJson(file.bytes, entry.path) as SimulationState,
        )
      } else if (parseMarketChunkPath(entry.path) !== null) {
        const { chunk } = await readMarketChunk(file.bytes, entry.path)
        tradeCandles.push(...chunk.tradeCandles)
        if (chunk.symbolInfo !== undefined) symbols.set(chunk.symbolInfo.symbol, chunk.symbolInfo)
      } else {
        throw new Error(`远端清单包含不支持的路径：${entry.path}`)
      }
    }
    onProgress?.('正在合并已校验的云端数据…')
    const uniqueCandles = (candles: MarketCandle[]) => [...new Map(candles.map(candle => [`${candle.symbol}:${candle.timeframe}:${candle.openTime}`, candle])).values()].sort(this.candleOrder)
    const backup: BackupEnvelope = {
      fileType: BACKUP_FILE_TYPE,
      schemaVersion: BACKUP_SCHEMA_VERSION,
      kind: configOnly ? 'preferences' : 'all',
      exportedAt: remote.updatedAt,
      data: {
        preferences: preferences as BackupPreferences,
        symbols: [],
        tradeCandles: uniqueCandles(tradeCandles),
        sessions,
        simulations,
      },
    }
    const symbolMap = new Map<string, ReplaySession['symbol']>()
    if (!this.experiment) {
      for (const session of sessions) {
        if (session.marketSource === undefined || session.marketSource === 'binance') {
          symbolMap.set(session.symbol.ticker, session.symbol)
        }
      }
    }
    for (const candle of tradeCandles) {
      if (!symbolMap.has(candle.symbol)) {
        symbolMap.set(candle.symbol, {
          ticker: candle.symbol,
          exchange: 'BINANCE',
          market: 'USDT-M PERPETUAL',
          name: candle.symbol,
          shortName: candle.symbol,
          priceCurrency: 'USDT',
          type: 'PERPETUAL',
          pricePrecision: 8,
          volumePrecision: 8,
        })
      }
    }
    backup.data.symbols = [
      ...symbols.values(),
      ...[...symbolMap.values()]
        .filter((symbol) => !symbols.has(symbol.ticker))
        .map((symbol) => ({
          symbol: symbol.ticker,
          baseAsset: symbol.ticker.replace(/USDT$/, ''),
          quoteAsset: 'USDT' as const,
          contractType: 'PERPETUAL' as const,
          status: 'TRADING' as const,
          onboardDate: 0,
          pricePrecision: symbol.pricePrecision ?? 8,
          quantityPrecision: symbol.volumePrecision ?? 8,
        })),
    ]
    await this.backups.import(validateBackupEnvelope(backup, current.data.preferences?.chartIndicators), onProgress)
    return {
      files: files.length,
      bytes,
      copiedConflicts: 0,
      skippedConflicts: 0,
    }
  }

  private entry(file: SyncFile): SyncManifestEntry {
    return {
      path: file.path,
      checksum: file.checksum,
      size: file.size,
      category: file.category,
      updatedAt: this.now(),
    }
  }

  private candleOrder(left: MarketCandle, right: MarketCandle): number {
    return (
      left.symbol.localeCompare(right.symbol) ||
      left.timeframe.localeCompare(right.timeframe) ||
      left.openTime - right.openTime
    )
  }
}
