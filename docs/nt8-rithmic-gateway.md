# 通过 NT8 接入 Rithmic 实时行情

2026-12-18 · 本机只读桥接已实现，真实供数待授权验证

运行步骤和实际协议见 [NT8 开发目录](../nt8/README.md)。工作站选择 `nt8` 后动态读取本机目录，按产品切换订阅。首选 NQ，支持其他期货月份和非期货品种。已用本机 NT8 验证 NQ 和 ES 的历史读取，以及 NQ 图表的实时接续、向左翻页与切换周期。以下保留原方案和后续验收计划。

目标是在自己的工作站里看 NQ 逐笔成交、足迹、Delta 和 CVD，继续使用已有的图表、回放和本机模拟交易。**先在现有 Windows 电脑上验证一个实际月份的 NQ 合约，再决定是否租用 Windows VPS。** 迁移后 NT8 运行在服务器，个人电脑只需浏览器。

目前用户已用 Rithmic 免费试用账号在本机连上 NT8。尚未验证插件能收到哪些逐笔字段、账号是否允许向自用网页转发和保存行情、VPS 上能否持续登录。下文的远程部署参数为建议。

## 数据怎么走

```text
Rithmic Paper Trading
        ↓ 现有 NT8 连接
Windows 本机，验证通过后可迁到 VPS
  NinjaTrader 8 Desktop
    └─ C# AddOn 订阅指定合约的 Last / Bid / Ask
        ↓ 本机队列或进程间通信
  只读网关 ── 短期缓冲、连接状态、按序补发
        ↓ 本地开发用回环连接，远程用经认证的 WSS
工作站网页
  行情适配器 → K 线、成交量、订单流 → 后续接入本机模拟
```

NT8 负责登录上游、订阅行情。AddOn 负责采集，网关负责向浏览器推送。第一轮可以把本机推送做在插件内，网络写入和磁盘操作移出行情回调。迁移时可把认证、TLS 和缓存拆到同机独立服务。GitHub Pages 继续托管静态前端，不能承担常驻网关。

网关仅提供行情。工作站使用同一套回放和模拟交易引擎，不访问 NT8 Sim101 或 Rithmic 账户。使用步骤见 [NT8 开发目录说明](../nt8/README.md)。

[期货历史行情](../src/market-data/futures-history.ts) 统一实现时间 K 线、Range 分柱、逐笔索引、游标裁剪和历史翻页。[Databento](../src/market-data/databento/market.ts) 负责从磁盘归档挑选合约，[NT8](../src/market-data/nt8/replay.ts) 按原合约从已下载交易日提供数据。实时流由 NT8 另行接续。未来若通过 Databento 补缺口，应在生成共用索引和时间 K 线前核实具体到期月份、交易时段、时间精度及缺口范围。不能直接使用主力连续合约替代指定月份。当前不会自动混合两种行情。

## 开发前先确认

| 问题 | 验证方法与决策 |
| --- | --- |
| 行情权限 | 向 Rithmic 或实际供数方确认，是否允许在个人 VPS 运行 NT8、把 CME Level 1 逐笔传给本人独享的网页，以及短期缓存、长期录制和回放各自的限制。按获准范围启用。未确认时可用合成事件开发传输和图表。 |
| 账号期限与登录 | [Rithmic 官方试用](https://www.rithmic.com/products/exchange-simulator)为新用户提供 14 天实时行情。检查剩余期限、CME 权限、并发会话和机房 IP 限制。迁移测试时先断开本机同一账号，试用结束前另行确定长期数据源。 |
| 逐笔质量 | 在 NT8 选择实际月份，并核对数据连接、实时状态及是否聚合。用同一合约的 Time & Sales 对照插件事件。记录时间精度、报价与成交顺序、方向未知比例。连接成功本身不能证明数据完整。 |

**选择 NT8 的原因**是现有账号已能登录，C# 插件可以通过 [AddOn MarketData](https://ninjatrader.com/support/helpGuides/nt8/marketdata.htm) 订阅事件，字段语义参考 [OnMarketData](https://ninjatrader.com/support/helpGuides/nt8/onmarketdata.htm)。这里的 WebSocket 由我们提供。若以后希望连服务器上的 NT8 也去掉，可再评估官方 R | API+。按 [Rithmic 接口对照与认证流程](https://www.rithmic.com/products/api-suite)，R | API+ 支持实时 Demo，R | Protocol API 不支持此类 Demo。自研直连应用接入 Rithmic Paper Trading 还需通过应用认证。

## 最小行情协议草案

实现中由网页按目录选择合约，每个连接只订阅一个产品。版本、原生合约名和流标识位于批次外层，事件带序号、行情时间和采集时间。以下是虚构的成交示例，合约和价格仅用于测试。

```json
{
  "v": 1,
  "type": "trade",
  "streamId": "demo-01",
  "seq": 42,
  "contract": "NQH7",
  "timeUs": 1797516000123000,
  "price": 22000.25,
  "size": 3,
  "bid": 22000,
  "ask": 22000.25,
  "side": "buy",
  "sideSource": "quote"
}
```

- **合约与时间**。保存 NT8 原始合约名与工作站代码的映射，界面显示实际月份。先手动选月，不自动拼接连续合约。`timeUs` 为 UTC Unix 微秒，先验证 NT8 时区和时间来源，毫秒转微秒不会增加精度。另记采集时间以分析延迟，缺少真实交易所时间时不填 `eventTimeNs`。
- **成交与报价**。每个 Last 产生一个 `trade`，`size` 单位为张。Bid/Ask 变化产生 `quote`，更新买一卖一价量，不计入成交量。成交附带的报价只使用当时可用的数据，缺失用 `null`。
- **主动方向**。若上游有经过验证的主动方向，标记 `sideSource=feed`。否则仅在双边报价有效、新鲜且买价低于卖价时推断，成交价达到或高于卖价记 `buy`，达到或低于买价记 `sell`，标记 `quote`。价差内成交、报价过期或顺序不明时用 `side=null` 和 `sideSource=unknown`。统计推断与未知占比，避免把估算的 Delta 当成交易所原始值。
- **顺序与恢复**。每个合约的 `trade` 和 `quote` 共用递增序号，用 `streamId + seq` 去重。同价、同量、同时间的两笔成交仍需保留。浏览器重连时带上最后连续收到的位置。缓存覆盖时先补缺再接实时，超出范围就标记缺口。网关重启或上游中断后换 `streamId`，提示重新同步。网关序号只能发现采集后的丢失。
- **状态**。单独推送 `status` 和心跳，区分浏览器连接、NT8 上游、合约订阅及最后行情时间。队列溢出或无法补齐时明确标记相关 K 线和订单流统计不完整。历史 K 线通过 `/history` 分页读取，实时流按快照游标衔接。历史逐笔通过 `/ticks` 按日读取，用成交时的报价推断方向。默认仅取 1 天，手动选择范围不限制总天数，每批 1 天。足迹、Delta 和 CVD 复用相同逐笔。

## 与现有工程衔接

| 现有入口 | 后续改动建议 |
| --- | --- |
| [行情运行时](../src/market-data/runtime.ts)、[行情来源](../src/market-data/price-source-preferences.ts)、[工作站](../src/app/App.tsx) | 独立在线来源使用 `nt8`。切源、切合约或进入回放时隔离实时订阅，丢弃迟到的旧流事件。 |
| [OKX 实时逐笔](../src/market-data/okx/live.ts) | 参考连接管理和逐笔缓存。为 CME 单独实现适配器，保留实际合约、张数和方向来源。 |
| [Databento 成交解析](../src/market-data/databento/dbn.ts)、[订单流输入类型](../src/market-data/bybit/trades.ts)、[订单流计算](../src/chart/order-flow.ts) | 全部成交参与 OHLCV。只有方向明确的成交转为现有 `BybitTrade`，使用 `venue: 'CME'`、小写方向和微秒时间。未知方向不进买卖差统计。DBN 的 `time` 是接收时间的毫秒值，不能直接当作 `timeUs`。 |
| [CME 交易日](../src/market-data/databento/trading-day.ts)、[历史市场](../src/market-data/databento/market.ts)、[Range 柱](../src/market-data/range-bars.ts) | 复用芝加哥交易日与夏令时处理。按指定合约补齐历史 K 线，按需加载历史逐笔，自动换月和 Range 仍待支持。跨数据源拼接前先核对合约、时间基准、重叠边界及方向口径。 |

只要新增可记住的来源、品种或其他设置，就按 [配置持久化与存档约定](configuration-archiving.md) 和 [云端存储约定](cloud-storage.md) 同步接入本地、配置 JSON、完整备份以及 GitHub 应用配置。补齐 `Required<BackupPreferences>` 样本，验证旧档缺字段、合法空值、非法值和恢复刷新行为。密码、令牌、连接游标和重连状态不进存档。行情原文不随配置上传。

## 开发顺序与验收

1. **本机采集**。先用合成消息验证协议，再按授权接 NQ。在同一时间窗对比 NT8 与插件的逐笔数、成交总张数及每分钟 OHLCV，排除统计窗口和显示过滤差异。能解释差异后再接图表。
2. **本机端到端**。用本地开发页连接只监听回环地址的网关。验证 1 分钟 K 线、足迹、Delta、CVD。用固定样本覆盖方向未知、相同时间多笔、重复消息、断线补发、缓存过期和上游断开。验证旧行情来源和历史回放不受影响。执行 `npm run check`，涉及设置或恢复时补跑相关 Playwright 测试。
3. **迁移 VPS**。前两步及授权确认通过后再租机。可从带桌面的 Windows Server 2022、4 vCPU、8 GB 内存和 SSD 起步，参考 [NT8 系统要求](https://support.ninjatrader.com/s/article/NinjaTrader-Desktop-Installation-Guide?language=en_US)。比较候选机房到 Rithmic 和本人网络的延迟与丢包，再决定是否放在芝加哥。按高峰队列积压、CPU、内存和实际录制量调整配置。
4. **远程验收**。只开放本人可访问的加密通道，远程网页使用 WSS、身份认证和来源校验。上游凭据只保留在服务器，禁止写入静态站点、仓库或日志。断开远程桌面时保留登录会话，核对断开会话超时策略。分别演练远程桌面断开、NT8 退出、系统重启和网络中断，确认网页会提示停流、重新登录后能恢复且不会重复累计。不要假设 Windows 重启后 NT8 能自动登录。

## 后续交易扩展

行情稳定后，优先让实时数据驱动工作站本机模拟。接入 Rithmic 模拟账户、NT8 或 Tradovate 考试账户之前，逐家确认 API、云主机和自动交易规则。订单通道独立授权，另行设计账户选择、重复下单防护、成交回报与断线对账。

若以后看 NQ 交易 NAS100 CFD，或看 GC 交易 XAUUSD，可单独评估 cTrader 和 MT5 执行端。分别显示分析合约与执行品种的报价。固定亏损下单按执行端的可成交价、止损距离、点值、币种换算、交易成本和手数步长计算，并考虑基差、滑点和跳空。当前 cTrader 只读接入不涵盖这些交易能力。
