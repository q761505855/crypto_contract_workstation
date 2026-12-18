using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Windows;
using NinjaTrader.Cbi;

namespace Workstation.Nt8
{
    internal sealed class WorkstationTrading : ITrading
    {
        sealed class Ticket
        {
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

        static int Net(Account account, string symbol)
        {
            lock (account.Positions)
                return account.Positions.Where(p => p.Instrument.FullName == symbol).Sum(p =>
                    p.MarketPosition == MarketPosition.Long ? p.Quantity : p.MarketPosition == MarketPosition.Short ? -p.Quantity : 0);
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

        static Order[] Orders(Account account, string symbol)
        {
            lock (account.Orders)
                return account.Orders.Where(o => o.Instrument.FullName == symbol && o.Name != null &&
                    o.Name.StartsWith("CCW-", StringComparison.Ordinal) && o.Name.Length == 36).Reverse().ToArray();
        }

        public object Snapshot(string symbol, string origin)
        {
            Account[] accounts;
            lock (Account.All) accounts = Account.All.Where(Connected).ToArray();
            var rows = new List<object>();
            var now = DateTime.UtcNow;
            lock (tickets)
            {
                foreach (var key in tickets.Where(x => now - x.Value.Created > TimeSpan.FromSeconds(10)).Select(x => x.Key).ToArray())
                    tickets.Remove(key);
                foreach (var key in identities.Keys.Except(accounts).ToArray()) identities.Remove(key);
            }
            foreach (var a in accounts)
            {
                var t = new Ticket { Account = a, Connection = a.Connection, Symbol = symbol,
                    Origin = origin, Kind = Kind(a), Created = now };
                string ticket = Guid.NewGuid().ToString("N");
                lock (tickets)
                {
                    Ticket previous;
                    t.Id = identities.TryGetValue(a, out previous) && previous.Connection == t.Connection && previous.Kind == t.Kind
                        ? previous.Id : Guid.NewGuid().ToString("N");
                    identities[a] = t;
                    if (tickets.Count >= 4096) throw new InvalidOperationException();
                    tickets.Add(ticket, t);
                }
                var orders = Orders(a, symbol).Where((o, i) => i < 5 || Working(o)).Select(o => new {
                    id = o.Name, action = o.OrderAction == OrderAction.Buy || o.OrderAction == OrderAction.BuyToCover ? "buy" : "sell",
                    quantity = o.Quantity, filled = o.Filled,
                    price = o.LimitPrice, state = o.OrderState.ToString(), canCancel = o.IsLimit && Working(o)
                }).ToArray();
                rows.Add(new {
                    id = t.Id, ticket, name = a.Name, connection = t.Connection.Options.Name, kind = t.Kind,
                    currency = a.Denomination.ToString(), enabled = a.AccountStatus == AccountStatus.Enabled,
                    balance = Amount(a, AccountItem.CashValue), equity = Amount(a, AccountItem.NetLiquidation),
                    openingEquity = Amount(a, AccountItem.SodLiquidatingValue),
                    realized = Amount(a, AccountItem.RealizedProfitLoss), unrealized = Amount(a, AccountItem.UnrealizedProfitLoss),
                    position = Net(a, symbol), orders
                });
            }
            return new { symbol, accounts = rows };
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
                bool cancel = r.action == "cancel";
                var instrument = Instrument.GetInstrument(symbol);
                if (instrument == null || instrument.FullName != symbol || instrument.MasterInstrument.InstrumentType != InstrumentType.Future ||
                    !r.Valid((decimal)instrument.MasterInstrument.TickSize)) return Reject("请检查期货合约、张数和最小价格变动单位。");
                Func<bool> valid = () => !token.IsCancellationRequested && Connected(a) && a.Connection == t.Connection &&
                    Kind(a) == t.Kind && (cancel || (a.AccountStatus == AccountStatus.Enabled && ready() && Net(a, symbol) == r.position));
                if (!valid()) return Reject("账户、持仓或实时盘口已变化，请重新核对。");
                var pending = cancel ? Orders(a, symbol).SingleOrDefault(o => o.Name == r.cancel && o.IsLimit && Working(o)) : null;
                if (cancel && pending == null) return Reject("找不到可撤销的工作台限价单。");
                if (r.live)
                {
                    var detail = cancel ? String.Format("撤销 {0} {1} 张 @ {2} · {3}", pending.OrderAction, pending.Quantity, pending.LimitPrice, pending.Name)
                        : String.Format("{0} {1} 张 · {2} · Day\n当前净仓 {3} 张",
                            r.action == "buy" ? "买入" : "卖出", r.quantity, r.kind == "market" ? "市价" : "限价 " + r.price, r.position);
                    if (!Confirm(a, symbol, origin, detail)) return Reject("已取消实盘指令。");
                }
                if (!valid() || DateTime.UtcNow - t.Created > TimeSpan.FromSeconds(40)) return Reject("确认超时或交易状态已变化，未发送。");
                if (cancel)
                {
                    if (!Working(pending)) return Reject("订单已不可撤销。");
                    a.Cancel(new[] { pending });
                    return new { id = pending.Name };
                }
                var action = r.action == "buy" ? (r.position < 0 ? OrderAction.BuyToCover : OrderAction.Buy)
                    : (r.position > 0 ? OrderAction.Sell : OrderAction.SellShort);
                string id = "CCW-" + r.ticket;
                var order = a.CreateOrder(instrument, action, r.kind == "market" ? OrderType.Market : OrderType.Limit,
                    OrderEntry.Manual, TimeInForce.Day, r.quantity, (double)r.price, 0, "", id, NinjaTrader.Core.Globals.MaxDate, null);
                a.Submit(new[] { order });
                return new { id };
            }
            finally { Interlocked.Exchange(ref submitting, 0); }
        }
    }
}
