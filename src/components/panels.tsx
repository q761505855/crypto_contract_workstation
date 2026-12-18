import type { LiveMarketStatus } from '../market-data/live-models'
import { formatDisplayTime } from '../format-display-time'

const connectionLabels: Record<
  LiveMarketStatus['connection'],
  string
> = {
  connecting: '正在连接',
  connected: '已连接',
  reconnecting: '正在重连',
  disconnected: '已断开',
}

export function LiveStatus({ status, onSwitchAccount, trading }: { status: LiveMarketStatus; onSwitchAccount?: () => void; trading?: boolean }) {
  const nt = status.nt8
  return (
    <aside className="side-panel" data-testid="live-status">
      <h2>{nt?.mode === 'synthetic' ? '合成行情' : nt?.recovery ? '历史逐笔补数' : '实时行情'}</h2>
      {!trading && <p>只读模式</p>}
      <dl>
        <div>
          <dt>{nt ? '本机网关' : '连接状态'}</dt>
          <dd>{connectionLabels[status.connection]}</dd>
        </div>
        {nt && <>
          <div><dt>上游</dt><dd>{({ connected: '已连接', waiting: '等待中', disconnected: '已断开', unavailable: '不可用' })[nt.upstream]}</dd></div>
          <div><dt>订阅</dt><dd>{nt.subscribed ? '已订阅' : '未订阅'}</dd></div>
          {nt.recovery && <>
            <div><dt>切换原因</dt><dd>{({ duplicate: '疑似重复推送', delay: '持续延迟', silent: '未收到推送' })[nt.recovery]}</dd></div>
            {nt.recovery !== 'silent' && <div><dt>原始推送延迟</dt><dd>{nt.rawLagMs} ms</dd></div>}
          </>}
          {nt.tradingDay && <div><dt>CME 交易日</dt><dd>{nt.tradingDay}</dd></div>}
          <div><dt>{nt.recovery ? '补数起点' : '实时起点'}</dt><dd>{formatDisplayTime(nt.since, undefined, 'second')}</dd></div>
          <div><dt>{nt.recovery ? '补数' : '实时'}推断 / 未知</dt><dd>{nt.count ? ((nt.count - nt.unknown) * 100 / nt.count).toFixed(1) + '% / ' + (nt.unknown * 100 / nt.count).toFixed(1) + '%' : '—'}</dd></div>
        </>}
        <div>
          <dt>最后消息</dt>
          <dd>{formatDisplayTime(status.lastMessageTime, undefined, nt ? 'millisecond' : 'minute')}</dd>
        </div>
        <div>
          <dt>{nt ? nt.recovery ? '距最新成交' : '行情时间差' : '数据延迟'}</dt>
          <dd>
            {status.latencyMs === null ? '—' : `${status.latencyMs} ms`}
          </dd>
        </div>
        {nt && <div><dt>本机转发耗时</dt><dd>{nt.transportMs === undefined ? '—' : nt.transportMs + ' ms'}</dd></div>}
        <div>
          <dt>当前 K 线</dt>
          <dd>
            {status.candleClosed === null
              ? '—'
              : status.candleClosed
                ? '已完成'
                : '进行中'}
          </dd>
        </div>
        <div>
          <dt>最新价格</dt>
          <dd>{status.lastPrice ?? '—'}</dd>
        </div>
        {status.reconnectAttempt > 0 && (
          <div>
            <dt>重连次数</dt>
            <dd>{status.reconnectAttempt}</dd>
          </div>
        )}
      </dl>
      {nt?.recovery && <p className="panel-warning">当前使用 NT8 历史逐笔，每隔数秒更新。暂停显示实时盘口，原始推送恢复稳定后自动切回。</p>}
      {nt && !nt.recovery && <p className="muted-text">行情时间差为插件接收时间减去行情时间，受时钟偏差影响，可能为负。本机转发耗时从插件收到消息算到浏览器收到消息。</p>}
      {nt && <p className="muted-text">足迹、Delta 和 CVD 使用 NT8 历史及实时逐笔，按成交时的买卖报价推断方向。无法判向的成交只计入 K 线成交量。</p>}
      {status.warning.length > 0 && (
        <p className="panel-warning">{status.warning}</p>
      )}
      {onSwitchAccount && <button type="button" onClick={onSwitchAccount}>切换 cTrader 账户</button>}
      {!trading && <p className="muted-text">此模式不提供任何下单操作。</p>}
    </aside>
  )
}
