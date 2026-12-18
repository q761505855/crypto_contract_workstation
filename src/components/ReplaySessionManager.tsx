import { useRef, useState, useSyncExternalStore } from 'react'
import { formatDisplayTime } from '../format-display-time'
import type { CloudReplaySession, ReplayCloudStorage } from '../github-sync/replay-cloud-storage'
import { isLocalPriceSource, isPriceSource, priceSourceLabel, type PriceSource } from '../market-data/price-source-preferences'
import { REPLAY_NAME_LIMIT, REPLAY_NOTES_LIMIT, sessionPlaybackMode, type ReplaySession } from '../replay/models'
import type { useCTraderReplayController } from '../replay/useCTraderReplayController'
import type { SimulationState } from '../simulation/models'
import type { SimulationStateStore } from '../storage/simulation-state-store'
import { ReplaySessionAnalysis } from './ReplaySessionAnalysis'
import { WorkspaceDialog } from './WorkspaceDialog'
import './replay-session-manager.css'

type SessionActions = Pick<ReturnType<typeof useCTraderReplayController>, 'session' | 'sessions' | 'busy' | 'error' |
  'preparationStatus' | 'loadSession' | 'deleteSession' | 'editSessionDetails' | 'clearError' | 'refreshSessions'>

function sourceName(session: ReplaySession): string {
  return isPriceSource(session.marketSource) ? priceSourceLabel(session.marketSource) : '币安旧存档'
}

function titleOf(session: ReplaySession): string {
  return session.name?.trim() || `${session.symbol.ticker} · ${session.period.text} · ${formatDisplayTime(session.startTime)}`
}

function SessionDetails({ session, replay, source, cloudBusy, onLoaded, onOpenLocalData }: {
  session: ReplaySession
  replay: SessionActions
  source: PriceSource
  cloudBusy: boolean
  onLoaded(): void
  onOpenLocalData?: () => void
}) {
  const [name, setName] = useState(session.name ?? '')
  const [notes, setNotes] = useState(session.notes ?? '')
  const current = replay.session?.id === session.id
  const canLoad = session.marketSource === source
  const dirty = name !== (session.name ?? '') || notes !== (session.notes ?? '')
  const busy = replay.busy || cloudBusy
  const time = (value: number) => formatDisplayTime(value, undefined, 'second')
  return <section className="replay-session-detail" aria-label="会话详情">
    <h3>{titleOf(session)}</h3>
    <dl className="detail-list">
      <div><dt>行情来源</dt><dd>{sourceName(session)}</dd></div>
      <div><dt>品种和周期</dt><dd>{session.symbol.ticker} · {session.period.text}</dd></div>
      <div><dt>回放模式</dt><dd>{sessionPlaybackMode(session) === 'tick' ? '逐笔' : 'K 线'}</dd></div>
      <div><dt>状态</dt><dd>{current ? '当前会话' : session.status === 'completed' ? '已完成' : '已保存'}{session.hasTrades && ' · 有成交'}</dd></div>
      <div><dt>起点</dt><dd>{time(session.startTime)}</dd></div>
      <div><dt>当前进度</dt><dd>{time(session.currentTime)} · 第 {session.currentIndex + 1} 步</dd></div>
      <div><dt>最后更新</dt><dd>{time(session.updatedAt)}</dd></div>
    </dl>
    {(isLocalPriceSource(session.marketSource) || session.marketSource === 'nt8') && (session.archiveDays?.length
      ? <details className="replay-session-archives">
        <summary>已记录 {session.archiveDays.length} 个{session.marketSource === 'nt8' ? ' NT8 交易日' : '本地日档'}</summary>
        <p>{session.archiveDays.join('、')}</p>
      </details>
      : <p className="muted-text">加载时按保存的回放区间查找本地日档。</p>)}
    <form className="replay-session-form" onSubmit={event => {
      event.preventDefault()
      const trimmedName = name.trim()
      setName(trimmedName)
      if (!busy && dirty) void replay.editSessionDetails(session.id, { name: trimmedName, notes })
    }}>
      <label>会话名称<input value={name} maxLength={REPLAY_NAME_LIMIT} disabled={busy}
        onChange={event => setName(event.target.value)} /></label>
      <label>备注<textarea aria-label="备注" rows={4} value={notes} maxLength={REPLAY_NOTES_LIMIT} disabled={busy}
        onChange={event => setNotes(event.target.value)} /></label>
      <div className="button-row"><button type="submit" disabled={!dirty || busy}>保存名称和备注</button></div>
    </form>
    <div className="button-row replay-session-actions">
      <button type="button" className="dialog-done" disabled={busy || !canLoad || dirty}
        onClick={() => void replay.loadSession(session.id, onLoaded)}>加载会话</button>
      {canLoad && onOpenLocalData && <button type="button" disabled={busy || dirty} onClick={onOpenLocalData}>本地数据管理</button>}
      <button type="button" className="danger-button" disabled={busy || current} onClick={() => {
        if (window.confirm(`删除会话「${titleOf(session)}」及其模拟持仓、成交和流水？`)) void replay.deleteSession(session.id)
      }}>删除会话</button>
    </div>
    {!canLoad && <p className="muted-text">{isPriceSource(session.marketSource) ? `切换到 ${sourceName(session)} 后可以加载该会话。` : '此存档可在数据管理中导出。'}</p>}
  </section>
}

function ReplayCloudControls({ cloud, selected, replay, busy, run, onRestored }: {
  cloud: ReplayCloudStorage
  selected?: ReplaySession
  replay: SessionActions
  busy: boolean
  run(work: () => Promise<void>): void
  onRestored(id: string): void
}) {
  const statuses = useSyncExternalStore(cloud.subscribe, cloud.getStatus)
  const [sessions, setSessions] = useState<CloudReplaySession[]>()
  const [cloudId, setCloudId] = useState('')
  const activeId = useRef(replay.session?.id)
  activeId.current = replay.session?.id
  const status = selected && statuses.get(selected.id)
  const available = sessions?.find(item => item.session.id === cloudId) ?? sessions?.[0]
  const refresh = async () => setSessions(await cloud.list())
  const save = (session: ReplaySession, overwriteVersion?: string) => {
    if (overwriteVersion !== undefined) {
      if (!window.confirm('用本机进度和模拟交易覆盖这条云端会话？')) return
    } else if (!cloud.hasBackup(session.id) && !window.confirm('将此会话的名称、备注、进度、持仓、成交和资金流水保存到公开的 GitHub 云端仓库？之后结束回放时会自动备份。')) return
    run(async () => {
      await cloud.save(session.id, overwriteVersion)
      if (sessions !== undefined) await refresh()
    })
  }
  return <section aria-label="回放云端存储" className="replay-cloud-storage">
    <h3>云端存储</h3>
    <div className="button-row">
      {selected && <button type="button" disabled={busy || !cloud.canWrite()} onClick={() => save(selected)}>保存到云端</button>}
      {selected && status?.conflictVersion !== undefined && <button type="button" disabled={busy || !cloud.canWrite()}
        onClick={() => save(selected, status.conflictVersion)}>覆盖云端版本</button>}
      <button type="button" disabled={busy} onClick={() => run(refresh)}>{sessions === undefined ? '查看云端会话' : '刷新云端会话'}</button>
    </div>
    {selected && <p className="muted-text" role="status">{status?.message ?? (cloud.hasBackup(selected.id)
      ? cloud.canWrite() ? '已关联云端备份，结束回放时自动上传。' : '已关联云端备份，当前连接只读。'
      : cloud.canWrite() ? '首次保存到公开仓库后，结束回放时自动上传。' : '当前云端连接只读，可以恢复已有备份。')}</p>}
    {sessions?.length === 0 && <p className="muted-text">暂无云端会话。</p>}
    {available && <>
      <label>云端会话<select disabled={busy} value={available.session.id} onChange={event => setCloudId(event.target.value)}>
        {sessions?.map(({ session }) => <option key={session.id} value={session.id}>
          {titleOf(session)} · {sourceName(session)} · {formatDisplayTime(session.updatedAt, undefined, 'second')}
        </option>)}
      </select></label>
      <button type="button" disabled={busy || activeId.current === available.session.id} onClick={() => {
        const id = available.session.id
        if (replay.sessions.some(item => item.id === id) && !window.confirm('用云端备份覆盖同一会话的本机进度、备注、持仓、成交和资金流水？')) return
        run(async () => {
          await cloud.restore(available, () => activeId.current !== id)
          await replay.refreshSessions()
          onRestored(id)
        })
      }}>恢复到本机</button>
      {activeId.current === available.session.id && <p className="muted-text">退出当前回放后可以恢复此会话。</p>}
    </>}
  </section>
}

export function ReplaySessionManager({ replay, source, cloud, simulationStore, activeSimulation, simulationBusy, onClose, onLoaded, onOpenLocalData }: {
  replay: SessionActions
  source: PriceSource
  cloud?: ReplayCloudStorage
  simulationStore: Pick<SimulationStateStore, 'load'>
  activeSimulation: SimulationState | null
  simulationBusy: boolean
  onClose(): void
  onLoaded(): void
  onOpenLocalData?: () => void
}) {
  const [selectedId, setSelectedId] = useState(replay.session?.id)
  const [query, setQuery] = useState('')
  const [cloudBusy, setCloudBusy] = useState(false)
  const [cloudError, setCloudError] = useState('')
  const [cloudNotice, setCloudNotice] = useState('')
  const [analysisOpen, setAnalysisOpen] = useState(false)
  const [analysisBusy, setAnalysisBusy] = useState(false)
  const [analysisQuery, setAnalysisQuery] = useState('')
  const [analysisIds, setAnalysisIds] = useState(new Set<string>())
  const busy = replay.busy || cloudBusy || analysisBusy
  const matchingSessions = (search: string) => {
    const term = search.trim().toLocaleLowerCase()
    return replay.sessions.filter(session => [titleOf(session), session.symbol.ticker, sourceName(session), session.notes]
      .some(value => value?.toLocaleLowerCase().includes(term)))
  }
  const detailSessions = matchingSessions(query)
  const sessions = analysisOpen ? matchingSessions(analysisQuery) : detailSessions
  const selected = detailSessions.find(session => session.id === selectedId) ?? detailSessions[0]
  const visibleQuery = analysisOpen ? analysisQuery : query
  const analysisSessions = replay.sessions.filter(session => analysisIds.has(session.id))
  const allVisibleSelected = sessions.length > 0 && sessions.every(session => analysisIds.has(session.id))
  const toggleSessions = (ids: readonly string[], checked: boolean) => setAnalysisIds(previous => {
    const next = new Set(previous)
    for (const id of ids) {
      if (checked) next.add(id)
      else next.delete(id)
    }
    return next
  })
  return <WorkspaceDialog open title="会话管理" className={`replay-session-manager${analysisOpen ? ' replay-session-analysis-mode' : ''}`} closeDisabled={busy} onClose={onClose}>
    <div className="replay-session-toolbar">
      <button type="button" disabled={busy} onClick={() => setAnalysisOpen(open => !open)}>{analysisOpen ? '返回会话详情' : '会话分析'}</button>
    </div>
    <div className="replay-session-layout">
      <section className="replay-session-list" aria-label="会话列表">
        <label>搜索会话<input type="search" value={visibleQuery} disabled={busy} placeholder="名称、品种或备注"
          onChange={event => (analysisOpen ? setAnalysisQuery : setQuery)(event.target.value)} /></label>
        {analysisOpen && <div className="button-row replay-analysis-selection">
          <button type="button" disabled={busy || !sessions.length}
            onClick={() => toggleSessions(sessions.map(session => session.id), !allVisibleSelected)}>{allVisibleSelected ? '取消勾选可见会话' : '勾选可见会话'}</button>
          <button type="button" disabled={busy || !analysisSessions.length} onClick={() => setAnalysisIds(new Set())}>清空</button>
        </div>}
        {sessions.length ? <ul>{sessions.map(session => <li key={session.id}>
          {analysisOpen ? <label className="replay-analysis-session">
            <input type="checkbox" checked={analysisIds.has(session.id)} disabled={busy}
              onChange={event => toggleSessions([session.id], event.target.checked)} />
            <span><strong>{titleOf(session)}</strong><small>{sourceName(session)} · {session.symbol.ticker}{session.hasTrades && ' · 有成交'}</small></span>
          </label> : <button type="button" aria-pressed={session.id === selected?.id} disabled={busy} onClick={() => {
            setSelectedId(session.id)
            replay.clearError()
          }}>
            <strong>{titleOf(session)}</strong>
            <span>{sourceName(session)} · {session.symbol.ticker}</span>
          </button>}
        </li>)}</ul> : <p className="muted-text">{replay.busy ? '正在读取会话…' : visibleQuery.trim() ? '没有匹配的会话。' : '暂无回放会话。'}</p>}
      </section>
      {analysisOpen && <ReplaySessionAnalysis key={JSON.stringify(analysisSessions.map(session => session.id).sort())}
        selected={analysisSessions} titleOf={titleOf} store={simulationStore} activeState={activeSimulation}
        busy={busy || simulationBusy} analyzing={analysisBusy} onBusyChange={setAnalysisBusy} />}
      {selected && <div hidden={analysisOpen} className="replay-session-detail-view"><SessionDetails
        key={JSON.stringify([selected.id, selected.name, selected.notes])} session={selected} replay={replay} source={source} cloudBusy={cloudBusy}
        onLoaded={onLoaded} onOpenLocalData={onOpenLocalData} /></div>}
    </div>
    {cloud && <div hidden={analysisOpen}><ReplayCloudControls cloud={cloud} replay={replay} selected={selected} busy={busy}
      run={work => {
        setCloudBusy(true)
        setCloudError('')
        setCloudNotice('')
        void work().catch(reason => setCloudError(reason instanceof Error ? reason.message : String(reason)))
          .finally(() => setCloudBusy(false))
      }} onRestored={id => {
        setSelectedId(id)
        setQuery('')
        setCloudNotice('会话已恢复，可从本机会话列表加载。')
      }} /></div>}
    {cloudBusy && <p role="status">正在处理云端会话…</p>}
    {cloudNotice && <p role="status">{cloudNotice}</p>}
    {cloudError && <p className="panel-error" role="alert">{cloudError}</p>}
    {replay.busy && replay.preparationStatus && <p role="status">{replay.preparationStatus}</p>}
    {replay.error && <p className="panel-error" role="alert">{replay.error}</p>}
  </WorkspaceDialog>
}
