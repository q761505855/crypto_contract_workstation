using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using NinjaTrader.Cbi;
using NinjaTrader.Data;
using NinjaTrader.NinjaScript;
using Workstation.Nt8;

namespace NinjaTrader.NinjaScript.AddOns
{
    public class WorkstationBridge : AddOnBase
    {
        Gateway gateway;

        protected override void OnStateChange()
        {
            if (State == State.SetDefaults) Name = "WorkstationBridge";
            else if (State == State.Active)
            {
                try { gateway = new Gateway("nt8", Catalog, (symbol, feed) => new Subscription(symbol, feed), History, Ticks); }
                catch (Exception e) { Print("WorkstationBridge startup failed: " + e.Message); }
            }
            else if (State == State.Terminated && gateway != null) gateway.Dispose();
        }

        static Product Describe(MasterInstrument master, string symbol, bool preferred)
        {
            return new Product { symbol = symbol, kind = master.InstrumentType.ToString(),
                description = master.Description ?? "", tickSize = master.TickSize,
                currency = master.Currency.ToString(), preferred = preferred,
                cme = master.InstrumentType == InstrumentType.Future && master.Exchanges.Any(exchange =>
                    exchange == Exchange.Globex || exchange == Exchange.ECbot || exchange == Exchange.Nymex) };
        }

        static IEnumerable<Product> Catalog()
        {
            MasterInstrument[] masters;
            Instrument[] instruments;
            lock (MasterInstrument.All) masters = MasterInstrument.All.ToArray();
            lock (Instrument.All) instruments = Instrument.All.ToArray();
            var today = NinjaTrader.Core.Globals.Now.Date;
            foreach (var master in masters)
            {
                if (master.InstrumentType == InstrumentType.Future)
                {
                    DateTime expiry;
                    try { expiry = master.GetNextExpiry(today); }
                    catch (Exception) { expiry = DateTime.MinValue; }
                    if (expiry.Year >= today.Year && expiry.Year < today.Year + 10)
                        yield return Describe(master, master.Name + expiry.ToString(" MM-yy", CultureInfo.InvariantCulture), true);
                    var months = master.RolloverCollection;
                    if (months == null) continue;
                    Rollover[] rollovers;
                    lock (months) rollovers = months.ToArray();
                    foreach (var roll in rollovers)
                    {
                        if (roll.ContractMonth < new DateTime(today.Year, today.Month, 1) || roll.ContractMonth > today.AddYears(2)) continue;
                        yield return Describe(master, master.Name + roll.ContractMonth.ToString(" MM-yy", CultureInfo.InvariantCulture), false);
                    }
                }
                else if (master.InstrumentType != InstrumentType.Option && master.InstrumentType != InstrumentType.Unknown)
                    yield return Describe(master, master.Name, false);
            }
            foreach (var instrument in instruments)
            {
                var master = instrument.MasterInstrument;
                if (master == null || master.InstrumentType == InstrumentType.Unknown) continue;
                if (master.InstrumentType == InstrumentType.Future &&
                    (instrument.Expiry < new DateTime(today.Year, today.Month, 1) || instrument.FullName.Contains("##"))) continue;
                yield return Describe(master, instrument.FullName, false);
            }
        }

        static DateTime ToUtc(DateTime time)
        {
            return time.Kind == DateTimeKind.Unspecified
                ? TimeZoneInfo.ConvertTimeToUtc(time, NinjaTrader.Core.Globals.GeneralOptions.TimeZoneInfo)
                : time.ToUniversalTime();
        }

        static int TickIndex(Bars bars, long targetUs)
        {
            int lo = 0, hi = bars.Count;
            while (lo < hi)
            {
                int mid = lo + (hi - lo) / 2;
                if (Feed.Micros(ToUtc(bars.GetTime(mid))) < targetUs) lo = mid + 1;
                else hi = mid;
            }
            return lo;
        }

        static async Task<byte[]> Ticks(string symbol, long from, long until, CancellationToken token)
        {
            var instrument = Instrument.GetInstrument(symbol);
            if (instrument == null || instrument.FullName != symbol) throw new ArgumentException("symbol");
            var epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            var hours = TradingHours.Get("Default 24 x 7");
            var start = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(from), hours.TimeZoneInfo).Date;
            // NT8 can stop at the start of the last historical session. Include its closing midnight.
            var end = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(until - 1), hours.TimeZoneInfo).Date.AddDays(1);
            var completion = new TaskCompletionSource<byte[]>(TaskCreationOptions.RunContinuationsAsynchronously);
            using (var request = new BarsRequest(instrument, start, end))
            using (token.Register(() => completion.TrySetCanceled()))
            {
                request.BarsPeriod = new BarsPeriod { BarsPeriodType = BarsPeriodType.Tick, Value = 1, MarketDataType = MarketDataType.Last };
                request.TradingHours = hours;
                request.MergePolicy = MergePolicy.DoNotMerge;
                request.Request((result, error, message) => {
                    try
                    {
                        token.ThrowIfCancellationRequested();
                        if (error != ErrorCode.NoError) throw new InvalidOperationException(error.ToString());
                        var bars = result.Bars;
                        int first = TickIndex(bars, from * 1000), stop = TickIndex(bars, until * 1000);
                        if (stop - first > 2000000) { completion.TrySetResult(null); return; }
                        // NT8T v1. Four header doubles then five doubles per print, little endian.
                        var bytes = new byte[32 + (stop - first) * 40];
                        using (var writer = new System.IO.BinaryWriter(new System.IO.MemoryStream(bytes)))
                        {
                            writer.Write(81001.0);
                            writer.Write((double)from);
                            writer.Write((double)until);
                            writer.Write((double)(stop - first));
                            for (int i = first; i < stop; i++)
                            {
                                token.ThrowIfCancellationRequested();
                                writer.Write((double)Feed.Micros(ToUtc(bars.GetTime(i))));
                                writer.Write(bars.GetClose(i));
                                writer.Write((double)bars.GetVolume(i));
                                writer.Write(bars.GetBid(i));
                                writer.Write(bars.GetAsk(i));
                            }
                        }
                        completion.TrySetResult(bytes);
                    }
                    catch (Exception ex) { completion.TrySetException(ex); }
                });
                return await completion.Task.ConfigureAwait(false);
            }
        }

        static async Task<object> History(string symbol, int seconds, long from, long to, Feed feed, CancellationToken token)
        {
            var instrument = Instrument.GetInstrument(symbol);
            if (instrument == null || instrument.FullName != symbol) throw new ArgumentException("symbol");
            var epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            var zone = NinjaTrader.Core.Globals.GeneralOptions.TimeZoneInfo;
            // Date-based requests operate on whole trading days. Trim by exact UTC opens below.
            var start = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(from), zone).Date.AddDays(-1);
            var end = TimeZoneInfo.ConvertTimeFromUtc(epoch.AddMilliseconds(to), zone).Date.AddDays(1);
            string initialId = null;
            long initialSeq = feed == null ? 0 : feed.Cursor(out initialId);
            var completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
            using (var request = seconds == 15 && feed != null
                ? new BarsRequest(instrument, 550) : new BarsRequest(instrument, start, end))
            using (token.Register(() => completion.TrySetCanceled()))
            {
                request.BarsPeriod = new BarsPeriod {
                    BarsPeriodType = seconds == 15 ? BarsPeriodType.Second : BarsPeriodType.Minute,
                    Value = seconds == 15 ? 15 : seconds / 60, MarketDataType = MarketDataType.Last
                };
                request.TradingHours = TradingHours.Get("Default 24 x 7");
                request.MergePolicy = MergePolicy.DoNotMerge;
                request.Request((result, error, message) => {
                    try
                    {
                        if (token.IsCancellationRequested) return;
                        if (error != ErrorCode.NoError) throw new InvalidOperationException(error.ToString());
                        string streamId = null;
                        long through = feed == null ? 0 : feed.Cursor(out streamId);
                        // Replay the request interval too: it may have crossed into a new bar.
                        long resume = initialId == streamId ? initialSeq : 0;
                        var bars = result.Bars;
                        var rows = new List<object>();
                        for (int i = 0; i < bars.Count; i++)
                        {
                            token.ThrowIfCancellationRequested();
                            long open = Feed.Micros(ToUtc(bars.GetTime(i))) / 1000 - seconds * 1000L;
                            if (open < from || open > to) continue;
                            rows.Add(new object[] { open, bars.GetOpen(i), bars.GetHigh(i), bars.GetLow(i),
                                bars.GetClose(i), bars.GetVolume(i) });
                        }
                        completion.TrySetResult(new { v = 1, mode = "nt8", symbol, seconds, streamId, resume, through, rows });
                    }
                    catch (Exception ex) { completion.TrySetException(ex); }
                });
                return await completion.Task.ConfigureAwait(false);
            }
        }

        sealed class Subscription : IDisposable
        {
            readonly Instrument instrument;
            readonly Feed feed;
            bool attached;
            volatile bool disposed;
            volatile Connection connection;

            public Subscription(string symbol, Feed feed)
            {
                this.feed = feed;
                try { instrument = Instrument.GetInstrument(symbol); }
                catch (Exception) { feed.Status("unavailable", false); return; }
                if (instrument == null || instrument.FullName != symbol)
                { feed.Status("unavailable", false); return; }
                instrument.Dispatcher.InvokeAsync(() => {
                    if (disposed) return;
                    try
                    {
                        Connection.ConnectionStatusUpdate += OnConnection;
                        instrument.MarketData.Update += OnData;
                        attached = true;
                        UpdateConnection();
                    }
                    catch (Exception) { feed.Status("unavailable", false); }
                });
            }

            void UpdateConnection()
            {
                if (disposed || !attached) return;
                var next = instrument.GetMarketDataConnection();
                if (connection != null && next != connection) feed.Status("disconnected", true);
                connection = next;
                feed.Status(next != null && next.PriceStatus == ConnectionStatus.Connected ? "connected" : "disconnected", true);
            }

            void OnConnection(object sender, ConnectionStatusEventArgs e)
            {
                if (disposed) return;
                if (e.Connection == connection && e.PriceStatus != ConnectionStatus.Connected)
                    feed.Status("disconnected", true);
                instrument.Dispatcher.InvokeAsync(() => {
                    try { UpdateConnection(); }
                    catch (Exception) { feed.Status("unavailable", false); }
                });
            }

            void OnData(object sender, MarketDataEventArgs e)
            {
                if (disposed || !attached || e.IsReset) return;
                if (e.MarketDataType != MarketDataType.Last && e.MarketDataType != MarketDataType.Bid && e.MarketDataType != MarketDataType.Ask) return;
                DateTime utc;
                try
                {
                    // Routing can finish after the subscription was installed.
                    if (connection == null) UpdateConnection();
                    utc = ToUtc(e.Time);
                }
                catch (Exception) { feed.Status("unavailable", false); return; }
                feed.Push(e.MarketDataType.ToString(), Feed.Micros(utc), e.Price, e.Volume);
            }

            public void Dispose()
            {
                disposed = true;
                if (instrument == null || instrument.Dispatcher.HasShutdownStarted) return;
                instrument.Dispatcher.InvokeAsync(() => {
                    Connection.ConnectionStatusUpdate -= OnConnection;
                    if (attached) instrument.MarketData.Update -= OnData;
                    attached = false;
                });
            }
        }
    }
}
