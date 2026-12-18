using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Windows;
using NinjaTrader.Cbi;

namespace Workstation.Nt8
{
    internal sealed class WorkstationTrading : ITrading, IDisposable
    {
        sealed class Ticket
        {
            public Route Route;
            public string Revision;
            public Account Account;
            public Connection Connection;
            public string Symbol, Origin, Id, Kind;
            public DateTime Created;
        }

        readonly Dictionary<string, Ticket> tickets = new Dictionary<string, Ticket>();
        readonly Dictionary<Account, Ticket> identities = new Dictionary<Account, Ticket>();
        int submitting;

        static string Kind(Account account)
        {
            if (account.Provider == Provider.Simulator) return "sim";
            var options = account.Connection.Options as IRithmicOptions;
            if (options != null)
            {
                switch (options.RithmicConnection)
                {
                    case RithmicConnection.Rithmic01ChicagoPaperTrading:
                    case RithmicConnection.Rithmic01ChicagoPaperTradingAggregatedData:
                    case RithmicConnection.Rithmic01EuropePaperTrading:
                    case RithmicConnection.Rithmic01EuropePaperTradingAggregatedData:
                    case RithmicConnection.Rithmic01TokyoPaperTrading:
                    case RithmicConnection.Rithmic01TokyoPaperTradingAggregatedData:
                        return "paper";
                }
            }
            // Unknown routes require the same local confirmation as real accounts.
            return "live";
        }

        static bool Connected(Account a)
        {
            return a.Connection != null && a.ConnectionStatus == ConnectionStatus.Connected &&
                a.AccountStatus != AccountStatus.Disabled && a.AccountStatus != AccountStatus.Excluded;
        }

        // Each route owns only the protective orders created by this AddOn.
        // The monitor runs in NT8 even when no browser is open.
        sealed class Route
        {
            public Account Account;
            public Connection Connection;
            public Instrument Instrument;
            public Order Entry;
            public Order[] Submitted = new Order[0];
            public DateTime AwaitPosition;
            public bool Cancelling;
            public decimal Take, Stop;
            public string Warning = "";
            public int LastNet;
            public bool Watching;
            public string Symbol { get { return Instrument.FullName; } }
        }

        readonly List<Route> routes = new List<Route>();
        readonly CancellationTokenSource shutdown = new CancellationTokenSource();
        public void Dispose() { shutdown.Cancel(); }

        static long Timestamp(DateTime dt)
        {
            if (dt.Year < 1971) return 0;
            var utc = dt.Kind == DateTimeKind.Unspecified ?
                TimeZoneInfo.ConvertTimeToUtc(dt, NinjaTrader.Core.Globals.GeneralOptions.TimeZoneInfo) : dt.ToUniversalTime();
            return Feed.Micros(utc) / 1000;
        }

        static Position Holding(Account a, string symbol)
        {
            lock (a.Positions) return a.Positions.FirstOrDefault(p => p.Instrument.FullName == symbol && p.MarketPosition != MarketPosition.Flat);
        }

        static int Net(Account a, string symbol)
        {
            var p = Holding(a, symbol);
            return p == null ? 0 : p.MarketPosition == MarketPosition.Long ? p.Quantity : -p.Quantity;
        }

        static double? Amount(Account account, AccountItem item)
        {
            double value = account.Get(item, account.Denomination);
            return Double.IsNaN(value) || Double.IsInfinity(value) || Math.Abs(value) == Double.MaxValue ? (double?)null : value;
        }

        static bool Working(Order o)
        {
            return o.OrderState == OrderState.Accepted || o.OrderState == OrderState.Submitted ||
                o.OrderState == OrderState.Working || o.OrderState == OrderState.PartFilled;
        }

        static bool Active(Order o) { return o.OrderState != OrderState.Initialized && !Order.IsTerminalState(o.OrderState); }
        static bool Buy(Order o) { return o.OrderAction == OrderAction.Buy || o.OrderAction == OrderAction.BuyToCover; }
        static string Role(Order o)
        {
            Guid id;
            var name = o.Name;
            if (name == null || name.Length != 36 || !Guid.TryParseExact(name.Substring(4), "N", out id)) return "external";
            switch (name.Substring(0, 4))
            {
                case "CCWS": return "stop";
                case "CCWT": return "target";
                case "CCWR": return "reduce";
                case "CCW-": return "entry";
                default: return "external";
            }
        }

        static bool Exit(Order o) { return Role(o) == "stop" || Role(o) == "target"; }
        static Order[] Orders(Route route)
        {
            lock (route.Account.Orders)
                return route.Account.Orders.Where(o => o.Instrument.FullName == route.Symbol).Reverse().ToArray();
        }

        static string Revision(Route route)
        {
            var p = Holding(route.Account, route.Symbol);
            return (p == null ? "-" : p.AveragePrice + ":" + Timestamp(p.FirstEntry == null ? DateTime.MinValue : p.FirstEntry.Time)) +
                "|" + String.Join("|", Orders(route).Where(Active).Select(o => o.Id + ":" + o.Filled + ":" + o.Quantity + ":" +
                    o.LimitPrice + ":" + o.StopPrice + ":" + o.OrderState));
        }

        static object[] Executions(Account a, string symbol)
        {
            Execution[] fills;
            lock (a.Executions)
                fills = a.Executions.Where(e => e.Instrument.FullName == symbol && !e.IsSod && e.Quantity > 0 && e.Price > 0)
                    .Reverse().Take(500).Reverse().OrderBy(e => e.Time).ToArray();
            return fills.Select(e => (object)new {
                time = Timestamp(e.Time), price = e.Price, quantity = e.Quantity,
                action = (e.Order != null ? Buy(e.Order) : e.MarketPosition == MarketPosition.Long) ? "buy" : "sell",
                commission = e.Commission, fee = e.Fee, role = e.Order == null ? "external" : Role(e.Order)
            }).ToArray();
        }

        object Row(Ticket t, string ticket)
        {
            var a = t.Account;
            Route route = t.Route;
            lock (route)
            {
                var p = Holding(a, route.Symbol);
                var md = route.Instrument.MarketData;
                double mark = md.Last == null ? 0 : md.Last.Price;
                var master = route.Instrument.MasterInstrument;
                var all = Orders(route);
                int net = Net(a, route.Symbol);
                t.Revision = Revision(route);
                var orders = all.Where(o => o.OrderState != OrderState.Initialized).Where((o, i) => Active(o) || i < 30).Select(o => new {
                    id = Role(o) == "external" ? "nt-" + o.Id : o.Name, role = Role(o), type = o.OrderType.ToString(),
                    action = Buy(o) ? "buy" : "sell", time = Timestamp(o.Time), active = Active(o),
                    quantity = o.Quantity, filled = o.Filled, average = o.AverageFillPrice,
                    price = o.StopPrice > 0 ? o.StopPrice : o.LimitPrice, state = o.OrderState.ToString(),
                    canCancel = Role(o) == "entry" && o.IsLimit && Working(o),
                    takeProfit = route.Entry == o ? route.Take : 0, stopLoss = route.Entry == o ? route.Stop : 0
                }).ToArray();
                var executions = Executions(a, route.Symbol);
                return new {
                    id = t.Id, ticket, name = a.Name, connection = t.Connection.Options.Name, kind = t.Kind,
                    currency = a.Denomination.ToString(), enabled = a.AccountStatus == AccountStatus.Enabled,
                    balance = Amount(a, AccountItem.CashValue), equity = Amount(a, AccountItem.NetLiquidation),
                    openingEquity = Amount(a, AccountItem.SodLiquidatingValue),
                    realized = Amount(a, AccountItem.RealizedProfitLoss), unrealized = Amount(a, AccountItem.UnrealizedProfitLoss),
                    position = net, orders, executions, pointValue = master.PointValue, quoteCurrency = master.Currency.ToString(),
                    average = p == null ? 0 : p.AveragePrice, mark,
                    openedAt = p == null || p.FirstEntry == null ? 0 : Timestamp(p.FirstEntry.Time),
                    positionPnl = p == null || mark <= 0 ? (double?)null : p.GetUnrealizedProfitLoss(PerformanceUnit.Currency, mark),
                    warning = route.Warning
                };
            }
        }

        public object Snapshot(string symbol, string origin)
        {
            var instrument = Instrument.GetInstrument(symbol);
            if (instrument == null || instrument.FullName != symbol) throw new ArgumentException("symbol");
            Account[] accounts;
            lock (Account.All) accounts = Account.All.Where(Connected).ToArray();
            var rows = new List<object>();
            var now = DateTime.UtcNow;
            lock (tickets)
            {
                foreach (var key in tickets.Where(x => now - x.Value.Created > TimeSpan.FromSeconds(10)).Select(x => x.Key).ToArray())
                    tickets.Remove(key);
                foreach (var key in identities.Keys.Except(accounts).ToArray()) identities.Remove(key);
                routes.RemoveAll(r => !r.Watching && (!accounts.Contains(r.Account) || r.Connection != r.Account.Connection));
            }
            foreach (var a in accounts)
            {
                var t = new Ticket { Account = a, Connection = a.Connection, Symbol = symbol, Origin = origin, Kind = Kind(a), Created = now };
                string ticket = Guid.NewGuid().ToString("N");
                lock (tickets)
                {
                    Ticket previous;
                    t.Id = identities.TryGetValue(a, out previous) && previous.Connection == t.Connection && previous.Kind == t.Kind
                        ? previous.Id : Guid.NewGuid().ToString("N");
                    identities[a] = t;
                    t.Route = routes.FirstOrDefault(r => r.Account == a && r.Connection == t.Connection && r.Symbol == symbol);
                    if (t.Route == null)
                    {
                        t.Route = new Route { Account = a, Connection = t.Connection, Instrument = instrument };
                        routes.Add(t.Route);
                    }
                    if (tickets.Count >= 4096) throw new InvalidOperationException();
                    tickets.Add(ticket, t);
                }
                rows.Add(Row(t, ticket));
            }
            return new { symbol, accounts = rows };
        }

        static string CheckLevels(Route r, int net, decimal take, decimal stop, decimal basis)
        {
            if (take == 0 && stop == 0) return null;
            if (basis <= 0)
            {
                var md = r.Instrument.MarketData;
                var quote = net > 0 ? md.Bid : md.Ask;
                if (quote == null || quote.Price <= 0) return "无法核对实时盘口，请检查 NT8。";
                basis = (decimal)quote.Price;
            }
            if (take > 0 && (net > 0 ? take <= basis : take >= basis)) return "止盈价方向错误或已越过盘口。";
            if (stop > 0 && (net > 0 ? stop >= basis : stop <= basis)) return "止损价方向错误或已越过盘口。";
            return null;
        }

        static bool CancelAndWait(Route r, Order[] orders)
        {
            if (orders.Length == 0) return true;
            if (orders.Any(o => !Working(o))) return false;
            int[] before = orders.Select(o => o.Filled).ToArray();
            r.Account.Cancel(orders);
            for (int i = 0; i < 60 && orders.Any(Active); i++) Thread.Sleep(50);
            return orders.All(o => o.OrderState == OrderState.Cancelled) && before.SequenceEqual(orders.Select(o => o.Filled));
        }

        void PlaceExits(Route r, int net, decimal take, decimal stop)
        {
            if (net == 0 || (take == 0 && stop == 0)) return;
            var a = r.Account;
            var direction = net > 0 ? OrderAction.Sell : OrderAction.BuyToCover;
            string group = take > 0 && stop > 0 ? Guid.NewGuid().ToString("N") : "";
            var orders = new List<Order>();
            if (stop > 0) orders.Add(a.CreateOrder(r.Instrument, direction, OrderType.StopMarket, OrderEntry.Automated,
                TimeInForce.Gtc, Math.Abs(net), 0, (double)stop, group, "CCWS" + Guid.NewGuid().ToString("N"), NinjaTrader.Core.Globals.MaxDate, null));
            if (take > 0) orders.Add(a.CreateOrder(r.Instrument, direction, OrderType.Limit, OrderEntry.Automated,
                TimeInForce.Gtc, Math.Abs(net), (double)take, 0, group, "CCWT" + Guid.NewGuid().ToString("N"), NinjaTrader.Core.Globals.MaxDate, null));
            if (shutdown.IsCancellationRequested || !Connected(a) || a.Connection != r.Connection ||
                Net(a, r.Symbol) != net || Orders(r).Any(o => !orders.Contains(o) && Active(o) && Exit(o)))
                throw new InvalidOperationException("Position changed before protection");
            r.LastNet = net;
            r.Cancelling = false;
            r.Submitted = orders.ToArray();
            a.Submit(orders);
            Watch(r);
        }

        static void Resize(Route r, Order[] legs, int net)
        {
            var changes = legs.Where(o => o.Quantity - o.Filled != Math.Abs(net)).ToArray();
            if (changes.Length == 0) return;
            foreach (var o in changes) o.QuantityChanged = o.Filled + Math.Abs(net);
            r.Account.Change(changes);
        }

        // Follow confirmed NT8 fills, not browser quotes. Never recreate a cancelled or rejected exit.
        void Watch(Route r)
        {
            if (r.Watching) return;
            r.Watching = true;
            System.Threading.Tasks.Task.Run(async () => {
                while (!shutdown.IsCancellationRequested)
                {
                    await System.Threading.Tasks.Task.Delay(100);
                    lock (r)
                    {
                        if (shutdown.IsCancellationRequested) return;
                        try
                        {
                            if (!Connected(r.Account) || r.Account.Connection != r.Connection)
                            {
                                r.Warning = "连接中断，请立即在 NT8 核对持仓和保护委托。";
                                if (r.Account.Connection == r.Connection) continue;
                                r.Entry = null;
                                r.Watching = false;
                                return;
                            }
                            if (Sync(r)) continue;
                        }
                        catch (Exception)
                        {
                            r.Warning = "保护单同步失败，请立即在 NT8 核对持仓和委托。";
                            r.Entry = null;
                        }
                        r.Watching = false;
                        return;
                    }
                }
            });
        }

        bool Sync(Route r)
        {
            int net = Net(r.Account, r.Symbol);
            var legs = Orders(r).Where(o => Exit(o) && Active(o)).ToArray();
            if (r.Submitted.Any(o => o.OrderState == OrderState.Rejected))
            {
                r.Warning = "保护委托被拒，请立即在 NT8 核对。";
                r.Submitted = new Order[0];
            }
            if (r.Entry != null)
            {
                var entry = r.Entry;
                if (entry.Filled == 0)
                {
                    if (Active(entry) || entry.OrderState == OrderState.Initialized) return true;
                    r.Entry = null;
                }
                else if (r.LastNet == 0)
                {
                    // Never attach a delayed fill to a later, unrelated position.
                    if (net == 0 && DateTime.UtcNow < r.AwaitPosition) return true;
                    if (net == 0 && r.AwaitPosition == DateTime.MinValue)
                    {
                        r.AwaitPosition = DateTime.UtcNow.AddSeconds(2);
                        return true;
                    }
                    if (Math.Sign(net) != (Buy(entry) ? 1 : -1) || Math.Abs(net) > entry.Filled || legs.Length != 0)
                    {
                        r.Entry = null;
                        r.Warning = "成交与预设仓位不一致，未附加保护。请立即在 NT8 核对。";
                        return false;
                    }
                    r.Entry = null;
                    PlaceExits(r, net, r.Take, r.Stop);
                    if (Active(entry)) r.Entry = entry;
                    return true;
                }
                else if (!Active(entry)) r.Entry = null;
            }
            if (legs.Length == 0)
            {
                if (r.Entry != null && Working(r.Entry))
                {
                    r.Account.Cancel(new[] { r.Entry });
                    r.Warning = "保护已结束，已申请撤销剩余入场委托，请核对。";
                }
                r.Entry = null;
                return false;
            }
            if (net == 0 || legs.Any(o => Buy(o) != (net < 0)))
            {
                if (r.Entry != null && Working(r.Entry)) r.Account.Cancel(new[] { r.Entry });
                r.Entry = null;
                if (!r.Cancelling && legs.All(Working))
                {
                    r.Cancelling = true;
                    r.Account.Cancel(legs);
                }
                return true;
            }
            if (net != r.LastNet && legs.All(Working))
            {
                Resize(r, legs, net);
                r.LastNet = net;
            }
            return true;
        }

        static object Reject(string error) { return new { error }; }

        static bool Confirm(Account account, string symbol, string origin, string instruction)
        {
            var text = String.Format("实盘交易确认（含未识别的账户）\n\n{0} · {1}\n{2}\n{3}\n\n来源 {4}\n确认发送到 NT8？",
                account.Connection.Options.Name, account.Name, symbol, instruction, origin);
            return MessageBox.Show(text, "NT8 工作台 · 实盘确认", MessageBoxButton.YesNo,
                MessageBoxImage.Warning, MessageBoxResult.No, MessageBoxOptions.DefaultDesktopOnly) == MessageBoxResult.Yes;
        }

        public object Execute(string symbol, string origin, OrderRequest r, Func<bool> ready, CancellationToken token)
        {
            Ticket t;
            lock (tickets)
            {
                if (r.ticket == null || !tickets.TryGetValue(r.ticket, out t) || t.Origin != origin ||
                    t.Id != r.account || t.Symbol != symbol || r.live != (t.Kind == "live") ||
                    DateTime.UtcNow - t.Created > TimeSpan.FromSeconds(10)) return Reject("账户快照已过期或不匹配，请重新核对。");
                tickets.Remove(r.ticket);
            }
            if (Interlocked.Exchange(ref submitting, 1) != 0) return Reject("有指令正在处理，请稍后再试。");
            try
            {
                var a = t.Account;
                var route = t.Route;
                var instrument = route.Instrument;
                bool cancel = r.action == "cancel", risk = r.action == "risk", reduce = r.action == "reduce";
                bool attached = r.takeProfit > 0 || r.stopLoss > 0;
                if (instrument.MasterInstrument.InstrumentType != InstrumentType.Future ||
                    !r.Valid((decimal)instrument.MasterInstrument.TickSize)) return Reject("请检查期货合约、张数和最小价格变动单位。");
                Func<bool> connected = () => !token.IsCancellationRequested && Connected(a) && a.Connection == t.Connection && Kind(a) == t.Kind;
                Func<bool> valid = () => connected() && (cancel || (Net(a, symbol) == r.position && t.Revision == Revision(route) &&
                    ((risk && !attached) || (a.AccountStatus == AccountStatus.Enabled && ready()))));
                if (!valid()) return Reject("账户、委托、持仓或实时盘口已变化，请重新核对。");
                var pending = cancel ? Orders(route).SingleOrDefault(o => o.Name == r.cancel && Role(o) == "entry" && o.IsLimit && Working(o)) : null;
                if (cancel && pending == null) return Reject("找不到可撤销的工作台限价单。");
                if (r.live)
                {
                    string detail = cancel ? String.Format("撤销 {0} {1} 张 @ {2} · {3}", pending.OrderAction, pending.Quantity, pending.LimitPrice, pending.Name)
                        : risk ? "更改全仓保护（必要时先撤再挂）"
                        : reduce ? "市价减仓 " + r.quantity + " 张，平仓前撤销工作台保护"
                        : String.Format("{0} {1} 张 · {2} · Day", r.action == "buy" ? "买入" : "卖出", r.quantity, r.kind == "market" ? "市价" : "限价 " + r.price);
                    if (risk || attached) detail += String.Format("\nGTC 止盈 {0} · 止损 {1}（0 表示无）\n双单 OCO，数量跟随净仓", r.takeProfit, r.stopLoss);
                    if (!Confirm(a, symbol, origin, detail + "\n当前净仓 " + r.position + " 张")) return Reject("已取消实盘指令。");
                }
                lock (route)
                {
                    if (!valid() || DateTime.UtcNow - t.Created > TimeSpan.FromSeconds(40)) return Reject("确认超时或交易状态已变化，未发送。");
                    if (cancel)
                    {
                        if (!Working(pending)) return Reject("订单已不可撤销。");
                        a.Cancel(new[] { pending });
                        return new { id = pending.Name };
                    }
                    var active = Orders(route).Where(Active).ToArray();
                    var legs = active.Where(Exit).ToArray();
                    var others = active.Where(o => !Exit(o)).ToArray();
                    if (route.Entry != null || active.Any(o => !Working(o))) return Reject("有委托正在处理，请等待回报。");
                    if (!risk && !reduce && attached && active.Length > 0) return Reject("附带保护下单前请先处理当前合约的挂单。");
                    if ((risk && attached || reduce) && others.Any(o => Buy(o) == (r.position < 0)))
                        return Reject("已有反向委托，请先在 NT8 核对，避免重复平仓。");
                    if (!risk && !reduce && legs.Length > 0 && (r.action == "buy") == (r.position < 0))
                        return Reject("当前仓位已有保护单，请使用减仓或平仓。");
                    if (legs.Length > 0 && !route.Watching)
                    {
                        route.LastNet = r.position;
                        route.Cancelling = false;
                        Watch(route);
                    }
                    string error = CheckLevels(route, risk ? r.position : r.action == "buy" ? 1 : -1, r.takeProfit, r.stopLoss, r.price);
                    if (error != null) return Reject(error);
                    string id = "CCW-" + r.ticket;
                    bool close = reduce && r.quantity == Math.Abs(r.position);
                    if (risk && attached && legs.Count(o => Role(o) == "stop") == (r.stopLoss > 0 ? 1 : 0) &&
                        legs.Count(o => Role(o) == "target") == (r.takeProfit > 0 ? 1 : 0) &&
                        legs.All(o => Buy(o) == (r.position < 0)))
                    {
                        foreach (var o in legs)
                        {
                            if (Role(o) == "stop") o.StopPriceChanged = (double)r.stopLoss;
                            else o.LimitPriceChanged = (double)r.takeProfit;
                            o.QuantityChanged = o.Filled + Math.Abs(r.position);
                        }
                        a.Change(legs);
                        route.Warning = "";
                        return new { id };
                    }
                    if ((risk || close) && legs.Length > 0)
                    {
                        if (!CancelAndWait(route, legs) || !connected() || Net(a, symbol) != r.position ||
                            (attached || close) && !ready() || (attached && CheckLevels(route, r.position, r.takeProfit, r.stopLoss, 0) != null))
                            return Reject("保护单可能已撤，状态已变化，未继续操作。请立即到 NT8 核对。");
                        route.Submitted = new Order[0];
                    }
                    route.Warning = "";
                    if (risk)
                    {
                        PlaceExits(route, r.position, r.takeProfit, r.stopLoss);
                        return new { id };
                    }
                    var action = reduce ? (r.position > 0 ? OrderAction.Sell : OrderAction.BuyToCover)
                        : r.action == "buy" ? (r.position < 0 ? OrderAction.BuyToCover : OrderAction.Buy)
                        : (r.position > 0 ? OrderAction.Sell : OrderAction.SellShort);
                    var order = a.CreateOrder(instrument, action, r.kind == "market" ? OrderType.Market : OrderType.Limit,
                        OrderEntry.Manual, TimeInForce.Day, r.quantity, (double)r.price, 0, "", reduce ? "CCWR" + r.ticket : id,
                        NinjaTrader.Core.Globals.MaxDate, null);
                    if (!connected() || Net(a, symbol) != r.position) return Reject("净仓已变化，未发送新单，请核对保护。");
                    a.Submit(new[] { order });
                    if (attached)
                    {
                        route.Entry = order;
                        route.LastNet = 0;
                        route.AwaitPosition = DateTime.MinValue;
                        route.Take = r.takeProfit;
                        route.Stop = r.stopLoss;
                        Watch(route);
                    }
                    return new { id };
                }
            }
            finally { Interlocked.Exchange(ref submitting, 0); }
        }
    }
}
