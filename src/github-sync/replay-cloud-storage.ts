import type { ReplaySession } from '../replay/models'
import type { WorkstationBackupService } from '../storage/backup-service'
import { browserStorageKey } from '../storage/ctrader-storage'
import { GitHubConflictError, type GitHubContentsClient } from './github-client'
import { prepareReplayArchive, type GitHubSyncService } from './sync-service'

interface ReplayBaseline { local: string; remote: string }
interface ReplayCloudStatus {
  phase: 'pending' | 'syncing' | 'synced' | 'error' | 'conflict'
  message: string
  conflictVersion?: string
}
export interface CloudReplaySession { session: ReplaySession; version: string }

export class ReplayCloudStorage {
  private readonly key: string
  private readonly listeners = new Set<() => void>()
  private readonly pending = new Set<string>()
  private status = new Map<string, ReplayCloudStatus>()
  private timer?: ReturnType<typeof setTimeout>
  private retryDelay = 5_000
  private operations = Promise.resolve<unknown>(undefined)
  private running = false

  constructor(
    private readonly backups: WorkstationBackupService,
    private readonly sync: GitHubSyncService,
    private readonly client: GitHubContentsClient,
    private readonly storage: Pick<Storage, 'getItem' | 'setItem'>,
  ) {
    const { owner, repository, branch, root } = client.getTarget()
    this.key = `github.replayBackups.v1:${JSON.stringify([owner.toLowerCase(), repository.toLowerCase(), branch, root])}`
  }

  canWrite = (): boolean => this.client.canWrite()
  hasBackup(id: string): boolean { return this.baselines().has(id) }
  getStatus = () => this.status
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  start(): void {
    if (this.running || !this.canWrite()) return
    this.running = true
    window.addEventListener('online', this.retryPending)
    // A previous page may have closed before it could finish uploading.
    for (const id of this.baselines().keys()) this.pending.add(id)
    this.retryPending()
  }

  stop(): void {
    this.running = false
    window.removeEventListener('online', this.retryPending)
    clearTimeout(this.timer)
    this.timer = undefined
  }

  backupOnExit = (id: string): void => {
    if (!this.running || !this.baselines().has(id)) return
    if (this.status.get(id)?.phase === 'conflict') return
    this.pending.add(id)
    this.setStatus(id, { phase: 'pending', message: '已在本机保存，等待云端备份…' })
    this.retryPending()
  }

  async list(): Promise<CloudReplaySession[]> {
    const signal = AbortSignal.timeout(15_000)
    const index = await this.sync.readReplayIndex(this.client, signal)
    const entries = [...index.sessions.values()]
    const sessions: CloudReplaySession[] = []
    // Bound parallel downloads when the cloud already contains many sessions.
    for (let offset = 0; offset < entries.length; offset += 8) {
      sessions.push(...await Promise.all(entries.slice(offset, offset + 8).map(async entry => ({
        session: (await this.sync.readReplayArchive(this.client, index, entry, signal, true)).session,
        version: entry.version,
      }))))
    }
    return sessions.sort((left, right) => right.session.updatedAt - left.session.updatedAt)
  }

  save(id: string, overwriteVersion?: string): Promise<void> {
    return this.exclusive(async () => {
      try { await this.upload(id, false, overwriteVersion) }
      catch (error) {
        if (!(error instanceof GitHubConflictError)) throw error
        await this.upload(id, false, overwriteVersion)
      }
    })
  }

  restore(cloud: CloudReplaySession, canRestore: () => boolean): Promise<void> {
    return this.exclusive(async () => {
      if (!canRestore()) throw new Error('请先退出当前回放会话，再从云端恢复')
      const { id } = cloud.session
      const expected = await this.backups.readReplayArchive(id)
      const signal = AbortSignal.timeout(15_000)
      const index = await this.sync.readReplayIndex(this.client, signal)
      const entry = index.sessions.get(id)
      if (!entry || entry.version !== cloud.version) throw new Error('云端会话已变化，请刷新云端列表后重试')
      const archive = await this.sync.readReplayArchive(this.client, index, entry, signal)
      const { version } = await prepareReplayArchive(archive)
      await this.backups.restoreReplayArchive(archive, expected, canRestore)
      this.remember(id, { local: version, remote: entry.version })
      this.setStatus(id, { phase: 'synced', message: '已从云端恢复到本机' })
    })
  }

  private async upload(id: string, automatic: boolean, overwriteVersion?: string): Promise<void> {
    const baseline = this.baselines().get(id)
    if (automatic && (!baseline || this.status.get(id)?.phase === 'conflict')) return
    if (!this.canWrite()) throw new Error('云端连接只读，无法保存回放会话')
    const local = await this.backups.readReplayArchive(id)
    if (!local) {
      if (!automatic) throw new Error('找不到本机回放会话')
      return
    }
    const prepared = await prepareReplayArchive(local)
    if (automatic && prepared.version === baseline?.local) {
      if (this.status.get(id)?.phase === 'pending') this.setStatus(id, { phase: 'synced', message: '回放与模拟交易已保存到云端' })
      return
    }
    this.setStatus(id, { phase: 'syncing', message: '正在保存到云端…' })
    try {
      const signal = AbortSignal.timeout(15_000)
      const index = await this.sync.readReplayIndex(this.client, signal)
      const entry = index.sessions.get(id)
      let remoteVersion = ''
      let equal = false
      if (entry) {
        const archive = await this.sync.readReplayArchive(this.client, index, entry, signal)
        remoteVersion = entry.version
        equal = (await prepareReplayArchive(archive)).version === prepared.version
      }
      if (!equal && (entry || baseline) && remoteVersion !== baseline?.remote && remoteVersion !== overwriteVersion) {
        this.setStatus(id, { phase: 'conflict', message: '本机与云端会话版本有冲突。可恢复云端版本，或确认后以本机版本覆盖云端。', conflictVersion: remoteVersion })
        return
      }
      if (!equal) await this.sync.writeReplayArchive(this.client, index, prepared)
      this.remember(id, { local: prepared.version, remote: equal ? remoteVersion : prepared.version })
      this.setStatus(id, { phase: 'synced', message: '回放与模拟交易已保存到云端' })
    } catch (error) {
      this.setStatus(id, { phase: 'error', message: `回放云端保存失败：${error instanceof Error ? error.message : String(error)}` })
      throw error
    }
  }

  private retryPending = (): void => {
    if (!this.pending.size) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.schedule(0)
  }

  private schedule(delay: number): void {
    if (!this.running || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, delay)
  }

  private async flush(): Promise<void> {
    const ids = [...this.pending]
    this.pending.clear()
    for (const id of ids) {
      if (!this.running) return
      try {
        await this.exclusive(async () => { if (this.running) await this.upload(id, true) })
        this.retryDelay = 5_000
      } catch (error) {
        this.pending.add(id)
        this.schedule(error instanceof GitHubConflictError ? 1_000 : this.retryDelay)
        this.retryDelay = Math.min(this.retryDelay * 2, 60_000)
      }
    }
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.operations.then(() => navigator.locks?.request
      ? navigator.locks.request(browserStorageKey(this.storage, this.key), operation)
      : operation())
    this.operations = run.catch(() => undefined)
    return run
  }

  private baselines(): Map<string, ReplayBaseline> {
    try {
      const value = JSON.parse(this.storage.getItem(this.key) ?? '[]') as [string, ReplayBaseline][]
      const version = /^[a-f0-9]{64}:(?:[a-f0-9]{64})?$/
      return new Map(value.filter(row => Array.isArray(row) && typeof row[0] === 'string' &&
        version.test(row[1]?.local) && version.test(row[1]?.remote)))
    } catch {
      return new Map()
    }
  }

  private remember(id: string, baseline: ReplayBaseline): void {
    const stored = this.baselines()
    stored.set(id, baseline)
    this.storage.setItem(this.key, JSON.stringify([...stored]))
  }

  private setStatus(id: string, status: ReplayCloudStatus): void {
    this.status = new Map(this.status).set(id, status)
    this.listeners.forEach(listener => listener())
  }
}
