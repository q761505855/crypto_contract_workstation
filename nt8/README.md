# NinjaTrader 8 开发目录

NT8 插件和后续 NinjaScript 代码在这里维护。工作站前端适配器在 [src/market-data/nt8](../src/market-data/nt8/)，桥接方案见[开发参考](../docs/nt8-rithmic-gateway.md)。

## 换电脑或更新源码

1. 在这台电脑安装并至少启动一次 NinjaTrader 8。把工程放在任意位置，保留 `nt8` 内的目录结构。
2. 双击 [update-nt8.bat](update-nt8.bat)。核对窗口中的程序、源码和目标目录，等待显示「源码同步完成」。
3. 在 NT8 控制中心选择「新建 → NinjaScript 编辑器」，按 **F5** 编译。无需额外导入 DLL。

脚本每次从运行中的 NT8、安装注册表和系统程序目录依次查找程序，使用当前用户的 Windows 文档目录定位 `NinjaTrader 8\bin\Custom`，包括系统已重定向的文档目录。检测失败会停止并提示。脚本不启动、关闭或控制 NT8。

按 NT8 的目录结构存放源码，例如 `AddOns\插件名.cs`、`Indicators\分类\指标名.cs`、`Strategies\策略名.cs`。脚本递归复制 `.cs` 并保留相对路径，跳过测试、构建、依赖、隐藏目录及链接。内容相同的文件不重写，覆盖前将原文件按原目录结构备份到 `nt8\build\backups\时间戳\`。同步不会删除目标中的其他文件，重命名或移除源码后请在 NT8 中检查旧文件是否仍需保留。

| 文件 | 用途 |
| --- | --- |
| [AddOns/WorkstationBridge.cs](AddOns/WorkstationBridge.cs) | NT8 生命周期、动态产品目录、历史 K 线和历史逐笔、按需订阅与退订 |
| [AddOns/WorkstationGateway.cs](AddOns/WorkstationGateway.cs) | 本机 HTTP / WebSocket 服务、报价推断和补发、交易请求校验 |
| [AddOns/WorkstationTrading.cs](AddOns/WorkstationTrading.cs) | NT8 账户、期货下单与撤单、实盘本机确认 |
| [tests/Synthetic.cs](tests/Synthetic.cs) | 独立合成行情与网关验证，共用相同网关代码 |
| [bridge.ps1](bridge.ps1) | 编译、测试、运行合成服务、安装插件源码 |
| [verify-live.ps1](verify-live.ps1) | 只读检查正在运行的 NT8 插件，拒绝合成网关 |

## 在 GitHub Pages 线上版直接看本机行情

1. 确认供数方允许本机网页使用行情。首次使用或从仅支持本机版的旧插件升级时，按上面的步骤同步源码并编译。之后日常使用只需打开 NT8 并连接行情源。
2. 在运行 NT8 的同一台电脑上，用新版 Edge 或 Chrome 打开[线上工作台](https://q761505855.github.io/crypto_contract_workstation/)，选择「行情来源 → NT8」。无需运行 `start-dev.bat`。
3. 如果浏览器询问是否允许访问本机设备或本地网络，确认站点是 `https://q761505855.github.io` 后允许访问。曾经拒绝时，可在地址栏旁的站点权限中检查该项，再刷新页面。详见 [Edge 本地网络访问说明](https://learn.microsoft.com/en-us/deployedge/ms-edge-local-network-access)和 [Chrome 本地网络访问说明](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)。
4. 确认底栏出现「上游已连接」及买一、卖一，交易活跃时实时成交笔数会增加。若本机版可用而线上版无法连接，先检查站点权限和插件版本。浏览器不支持该连接时仍可用本机版。

浏览器直接从本机插件读取目录、历史 K 线、逐笔和实时行情，GitHub Pages 仅托管页面。另一台电脑或手机打开同一网址时会访问那台设备自己的回环地址。浏览器站点权限由设备管理，不随工作台配置存档或恢复。

## 实时订阅和延迟诊断

插件在合约的 Dispatcher 上直接订阅一次 `Instrument.MarketDataUpdate`。实测 NT8 8.0.28 的 `Instrument.MarketData.Update` 包装接口会把同一事件从 Rithmic 回调和 NT8 定时器各转发一次。请勿同时订阅两条路径，也不要按时间、价格和数量合并成交。网关在新事件到达时唤醒所有等待的浏览器，发送期间积累的批次直接接着发。空闲时保留每秒心跳。

「行情时间差」取插件收到事件的本机时间减去 NT8 的事件时间。行情源与电脑时钟有偏差时可能显示负数。「本机转发耗时」只统计同一事件从插件到浏览器消息回调的时间，包含补发等待和浏览器调度，不包含图表绘制。心跳和重复序号不会刷新这个数值。两项均为运行状态，不进入存档。

插件从上一根 K 线起持续收到成交时，用同一批实时逐笔生成当前 15 秒、1 分钟或 1 小时的基础 K 线和续传序号。首次订阅或重连时，尚未完整覆盖的当前 K 线仍取 NT8 原生快照，成交量可能与稍后重读的历史略有出入。

## 原始推送异常时

插件比较 NT8 的成交时间和本机收到回调的时间。连续 8 笔落后至少 5 秒，或某个完整秒内至少 8 个时间戳、12 组不同的时间与价格和数量组合全部成对出现时，插件会暂停转发这路报价和成交。连续 6 秒没收到成交时，仅在最近历史逐笔证明这期间确有新成交后切换。单笔相同或市场休市不会直接触发切换。

底栏显示「历史逐笔补数」时，图表使用同合约的 NT8 历史逐笔，暂时没有实时买一和卖一。行情状态分别显示原始推送延迟和距最新成交的时间。各页面共用同一合约的请求，正常约每 4 秒发起一次，读取慢或失败时会延长间隔。补数以毫秒分界，保留同一毫秒内的所有成交。原始推送连续 10 个有成交的检测窗口通过检查后自动切回。切换会重建图表与订单流，历史权限不足或补数失败时不能保证完整。插件不自动断开或重连 NT8 账户。

更新插件并编译后刷新工作台。补数状态、原始延迟和订阅游标只在运行期间使用，不写入配置、本地存档或云端。旧插件可以继续连接，但没有自动补数功能。

## 用脚本检查真实行情

首次把源码复制到 AddOns 后，在 NT8 控制中心选择「新建 → NinjaScript 编辑器」，按 F5。已经打开编辑器时，外部保存源码也可触发自动编译，见 [NinjaScript 开发 FAQ](https://vendor-support.ninjatrader.com/s/article/NinjaScript-Developer-FAQ?language=en_US)。本项目的独立编译只检查兼容性，不能将插件加载到运行中的 NT8。

从工程根目录执行下列任一命令。第一条优先选 NT8 当前 NQ，第二条指定合约和观察秒数，第三条同时检查历史和实时。

```powershell
powershell.exe -NoProfile -File .\nt8\verify-live.ps1
powershell.exe -NoProfile -File .\nt8\verify-live.ps1 -Symbol "NQ 03-27" -Seconds 20
powershell.exe -NoProfile -File .\nt8\verify-live.ps1 -History
powershell.exe -NoProfile -File .\nt8\verify-live.ps1 -History -AllowRecovery -Seconds 20
```

加上 `-History` 会先检查近四天的一分钟 K 线、时间顺序和 OHLCV，再从历史请求开始时的序号接上实时订阅。实时部分只统计新采集的事件，报告目录大小、上游状态、买一卖一是否出现、成交笔数与总量，以及流重置次数。短时间内没成交不能据此断定无权限。模式为 NT8 仅说明经过本机插件，实际行情提供方、数据是否延时仍需在 NT8 核实。

默认检查仍要求实时买一、卖一与成交齐备。加上 `-AllowRecovery` 也接受已明确标记的历史逐笔补数，要求读取成功且观察期间收到新成交。

## 先体验合成行情

1. 双击本目录的 [start-demo.bat](start-demo.bat)，保留窗口。只启动合成网关，独立于正在运行的 NT8 和 Rithmic。
2. 双击工程根目录的 [start-dev.bat](../start-dev.bat)，打开 [本机工作站](http://localhost:5173/)。已有本地开发页时直接使用。
3. 顶部「行情来源」选 **NT8**。确认底栏显示「合成行情」。默认优先选 NQ 当前月份，初始周期 1m。点击图表左上角的品种名，在「全部」搜索或收藏其他产品。示例包含 NQ、ES、GC、AAPL。点击「指标」可开启足迹图、成交量 Delta、累计成交量差（CVD）。
4. 切到其他来源会关闭浏览器订阅。关闭合成窗口可停止服务。合成服务与真实插件共用端口，同一时间只能运行一个。

工作站仍按原有规则同步应用配置，选品和收藏可能随配置上传。桥接不上传报价、逐笔数据或连接状态。图表绘图仍走原有独立存档。

## 授权确认后接入 NT8

只有在确认供数方允许本机自用网页接收行情并短暂缓存后，才执行安装和实测。合成模式不需要安装插件。以下命令从工程根目录运行。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\nt8\bridge.ps1 compile
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\nt8\bridge.ps1 install
```

- 通常只需双击更新脚本。特殊安装可以给 `bridge.ps1 update` 传入 `-Bin` 和 `-Custom`，分别指定包含 NinjaTrader.exe 的目录和用户的 NinjaScript 源码目录。参数只对本次命令生效。
- `update` 只同步源码。`compile` 使用 .NET Framework 4.8 在忽略提交的 `nt8/build/` 下生成桥接验证 DLL。`install` 先验证桥接代码，再同步全部 NinjaScript 源码。检查自定义工程已引用 System.Web.Extensions。
- 停止合成服务。在控制中心打开 NinjaScript 编辑器，按 F5 编译。如未加载，等可以安全断开当前连接时重启 NT8。连接有行情权限的上游，在本机网页选 NT8。无需打开同品种图表。若网关启动失败，到 NinjaScript 输出窗口检查端口占用或 HTTP 监听权限。撤销安装时从 Custom\AddOns 移出这三个源文件并重新编译。
- 目录包含 NT8 主品种、期货当前月份、未来两年换月表中列出的月份，以及 NT8 已实例化的其他有效产品。期权只展示已实例化合约，跳过连续期货和不支持的名称。用「工具 → 数据管理 → 刷新品种列表」重新获取目录，再打开选品器。目录范围与具体连接的订阅权限不同，NT8 按自身连接优先级路由，多个行情连接时先确认实际来源。
- 对照同合约、相同时间窗的 NT8 图表和 Time & Sales 时，优先核对已收盘 K 线。未收盘柱会继续变化，供应商回补或修订可能导致刷新后数据不同。

## 查看历史 K 线

切到 NT8、切换合约或周期时，工作站自动加载最近一页，最多 499 根。向左拖到边缘加载更早数据，点「定位最新」返回实时端。没有成交的时段留空。历史失败时可以点「重试历史」，实时订阅仍可使用。仅有报价而没有新成交时，历史仍能显示。实际覆盖时间取决于合约、NT8 本地数据和上游权限，15 秒线需要历史逐笔支持。合成网关仅用于实时测试。

插件用 [BarsRequest](https://ninjatrader.com/support/helpGuides/nt8/barsrequest.htm) 读取指定合约的 Last，使用 Default 24 x 7 和 DoNotMerge。按 [NT8 柱时间戳规则](https://ninjatrader.com/support/helpGuides/nt8/how_bars_are_built.htm) 把收盘时间换算为开盘时间。工作站按 UTC 对齐 15 秒、分钟、小时及更大周期。日周月线由小时线聚合，和按交易所交易日或结算价生成的原生日线可能有差别。

## 足迹、Delta 和 CVD

选择 NT8 品种并建立订阅后，工作站自动获取 1 天历史逐笔。CME 类合约按芝加哥时间 17 点换日，周末默认取前一个工作日。其他品种按 UTC 日期。切周期复用已下载的逐笔，拖动图表只补 K 线。

在图表周期栏点「下载成交数据」，选择锚点日期和往前、往后天数，确认范围后点「下载」。起止日期均包含在内，未来日期会跳过。总天数不限，队列每批只处理 **1 天**，处理完自动进入下一天。点进度提示旁的 × 可以取消后续下载，已完成的日期继续可用。再次选择同一个范围时跳过已加载的完整日期，未结束的当天可刷新。遇到空白日或某天失败会继续其余日期。下载按钮的提示和对话框会显示已加载天数、已判向笔数和未知笔数。

插件按指定合约请求 Last 的 1 Tick 柱，读取 [GetBid](https://ninjatrader.com/support/helpGuides/nt8/getbid.htm) 和 [GetAsk](https://ninjatrader.com/support/helpGuides/nt8/getask.htm)。成交价触及卖一算主动买，触及买一算主动卖。报价缺失、锁定、倒挂及价差内成交均不参与方向计算。[NT8 文档](https://ninjatrader.com/support/helpGuides/nt8/developing_for__tick_replay.htm) 提醒，缺少报价的历史可能带有替代值。整批有效报价全是 Bid 等于 Last 且 Ask 高一跳时，工作站提示报价不可靠。部分替代报价仍可能无法识别，方向是推断值。历史和实时按时间分段，同时间同价的多笔成交分别保留。K 线总量包含未知方向成交，可能与足迹买卖量之和不同。

CVD 保持原有 UTC 日切或连续累计设置，与下载日期的分界独立。工作站按小时保存当前页面会话内的二进制逐笔片段，按图表需要展开计算。切换品种或刷新页面后释放，不写入配置、本地备份或云端。NT8 自身的历史缓存由 NT8 管理。

## NT8 账户和下单

更新插件并编译后刷新工作台。选「NT8」和具体月份的期货，例如 NQ 03-27。在右侧下单栏（手机底部「下单」）选择交易账户。旧插件和合成网关继续只读。切换合约、断开账户、刷新、重新进入实时模式后需要重新选账户。

- 账户每秒更新。余额取 CashValue，权益取 NetLiquidation。当日盈亏用权益减去 NT8 日初权益，包含出入金的影响。连接未提供有效日初权益（包括返回零）时，显示「当日盈亏（估）」，使用 NT8 的已实现加浮动盈亏。重置时点取决于连接，可能含隔夜浮盈。见 [NT8 账户字段](https://ninjatrader.com/support/helpGuides/nt8/accounts_tab.htm)。
- 选择市价或限价、多或空，输入正整数张数。限价可输入或在图表选点，按合约最小跳动对齐。确认页列出账户、合约、买卖、数量、价格和按当前净仓估计的成交后持仓。反向下单可能减仓、平仓或反手。工作台发送 Day 单，未附带止盈、止损或 ATM。回放中的保证金估算和固定风险开仓仅用于回放。
- 本机 Simulator 及明确识别的 Rithmic Paper Trading 连接按模拟账户处理。实盘及其余未识别连接在网页确认后还需在 NT8 本机逐笔点「是」，默认「否」。请核对弹窗中的来源、账户和指令。确认过期、持仓变化或实时盘口不可用时拒绝新单。不要批准未主动发起的请求。
- 面板显示当前合约最近五笔工作台订单及仍在工作的订单，可撤销工作台限价单。实盘撤单也需本机确认。提交回执仅表示已发送，查看状态和成交张数确认实际结果。回执丢失时请直接核对 NT8，工作台不会自动重发。关闭网页、切换账户或进入回放都不会撤销已经提交的委托。
- 交易账户选择、快照、请求票据和订单表只在运行时使用，不随本地配置、JSON 或 GitHub 存档。进入历史回放后，下单栏显示「回放临时账户」，资金、权益和本次盈亏来自回放会话，恢复会话时继续使用其模拟记录，全程不向 NT8 发单。

## Range、历史回放与模拟交易

1. 选「NT8」和具体月份的合约。等待「下载成交数据」提示已加载 1 天，或按上面的方式补齐日期。时间 K 线能向左翻页，回放和 Range 需要相应日期的逐笔。
2. 「图表周期」可选 40 Range、80 Range。使用目录中的最小跳动和工作站同一套 Range 规则，逐笔加入，超过跨度时开始下一根，按交易日分开。NQ 每跳 0.25，40 Range 对应 10 点。两种来源都以工作站分柱规则为准。
3. 用「时间定位」或拖动图表，让右边缘落在已收盘的历史位置。选「K 线模式」或「逐笔模式」，通过「回放设置」调整初始资金等参数后创建回放。Range 使用 15 秒对齐起点。模拟下单面板仅在回放中出现，订单由工作站处理，不发送到 NT8 或 Rithmic。CME 期货沿用 Databento 的模拟规格，NQ 和 MNQ 使用已有乘数，其余产品请核对工作站支持的规格。未内置费率的 CME 品种可填写单边手续费，留空仅回放。非 CME 品种仅回放。
4. 回放到末尾后，可继续按日下载并播放。回放设置中的「结束会话」会返回实时行情并刷新当天逐笔。刷新页面后用「会话管理 → 加载会话」恢复。工作站根据原始合约和交易日逐日补取缺失数据，核对回放游标。恢复时只启用存档记录的日期，后续可手动追加。合约缺失或逐笔不可用时会提示，不会自动换月或混入其他来源。

## 本机协议和边界

只监听 `127.0.0.1:18765`。HTTP 和 WebSocket 均检查 Host 和来源，允许 `https://q761505855.github.io` 及 HTTP 的 localhost 或 127.0.0.1 开发页（5173 / 4173）。工作台前端还检查线上路径 `/crypto_contract_workstation/`。浏览器发送的 Origin 不含路径，同一个 GitHub Pages 域名下的其他项目也在网关信任范围内。仅在信任该域名下的内容时允许访问。网关不向局域网或公网开放，来源检查不能替代远程身份认证。

- `GET /symbols` 返回版本、模式和目录。产品名称使用 NT8 原生名称（例如 `NQ 03-27`），保留月份、类别、币种和最小变动单位。只允许订阅目录内产品。
- 目录里的 `history: true` 表示支持 `GET /history?symbol=...&seconds=60&from=...&to=...`。请求起止时间均为 UTC 毫秒，按开盘时间含两端过滤。15 秒、一分钟、一小时的单次请求分别限制为 2、16、180 天。返回 `rows` 每行依次为开盘毫秒、开高低收和成交量。最近一页同时返回 `streamId`、请求开始时的 `resume` 和收到快照时的 `through`。工作站按序补收请求期间的成交，已覆盖时间段内截至 `through` 的成交不重复计量。网关序号与供应商历史快照没有共同的逐笔编号，交接柱仍可能有偏差。
- 目录中的 `ticks: true` 表示支持 `GET /ticks?symbol=...&from=...&until=...`。UTC 毫秒，含起点、不含终点。每批请求一个交易日，网关兼容夏令时的 25 小时日。二进制采用小端 Float64，头部依次为 81001、from、until、笔数，之后每笔依次为 UTC 微秒、成交价、数量、买一、卖一。X-NT8-Symbol 回传编码后的品种。单次响应超过 200 万笔时前端把当天拆成更短区间依次重试。
- `ws://127.0.0.1:18765/live?symbol=NQ%2003-27` 按产品发送 v1 状态帧，含 `mode`、`symbol`、`streamId`、`upstream`、`subscribed`、`gap` 和 `events`。空闲时每秒心跳，6 秒未收到帧会自动重连。浏览器重连附带 `streamId` 与 `after`，序号覆盖成交和报价。网关为每个产品保留最近 16,384 个事件，最后一个客户端离开约 15 秒后退订。环形缓存溢出、换流或上游断开会标记缺口并重建统计。网关序号无法检测上游原始丢包。
- 时间采用 UTC Unix 微秒，未指定时区的时间使用 NT8 通用时区转换。`capturedUs` 是采集时刻，时间单位不代表上游精度。仅当买卖价量有效、价差为正，且两侧报价在成交前 2 秒以内，才按触及卖价或买价推断方向。所有有效 Last 参与 OHLCV，报价只更新买卖盘。只有方向明确的成交进入订单流指标。首根和重建后的首根可能不完整，统计起点见行情状态。CME 交易日按芝加哥时间展示，K 线周期和 CVD 日切沿用工作站设置。
- 浏览器每品种的实时缓冲最多保留 15 万笔成交，达到上限分批淘汰并重算。历史逐笔单独管理，无跨月拼接。
- 目录 `trading: true` 时，`GET /accounts?symbol=...` 返回已连接账户、净仓、工作台订单与短时单次票据。`POST /orders?symbol=...` 仅接受 JSON，校验来源、账户、环境、合约和票据。允许的来源可读取账户信息并提交模拟请求，包括同一 GitHub Pages 域名下的其他页面。仅在信任这些来源的本机使用，不要转发端口。

## 回归测试

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\nt8\bridge.ps1 test
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\nt8\tests\update.test.ps1
npm run check
npx playwright test nt8-workstation
$env:NT8_SYNTHETIC = '1'
npx playwright test nt8-workstation
Remove-Item Env:NT8_SYNTHETIC
```

默认 Playwright 使用确定的模拟序列。设置 NT8_SYNTHETIC 后，Windows 上会拉起独立 C# 合成网关，测试需要 4173 和 18765 端口空闲。

本机 NT8 正在运行且 NQ 有实时成交时，保持 18765 上的真实网关开启，使用以下命令验证首次加载、向左翻页、切换周期、按日下载，从真实逐笔独立核对足迹、Delta 和 CVD，以及 Range 实时续接、回放、模拟开仓和会话恢复。其他用例仍用受控序列复现超时、重复消息和断线。若目录中也有 MNQ 且具备历史与实时权限，运行前再设置 `$env:NT8_MNQ = '1'`，可追加 MNQ 80 Range 回放及持仓恢复验证。

```powershell
$env:NT8_LIVE = '1'
npx playwright test nt8-workstation --workers=1
Remove-Item Env:NT8_LIVE
```
