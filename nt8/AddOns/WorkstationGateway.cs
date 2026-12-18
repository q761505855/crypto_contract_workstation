using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Workstation.Nt8
{
    public sealed class Product
    {
        public string symbol, description, kind, currency;
        public double tickSize;
        public bool preferred, cme;
    }

    // Look for entire duplicated runs, never collapse two equal prints. Allow a
    // second for the two copies to arrive out of order across a second boundary.
    internal sealed class FeedHealth
    {
        readonly Dictionary<long, Dictionary<Tuple<long, double, long>, int>> windows =
            new Dictionary<long, Dictionary<Tuple<long, double, long>, int>>();
        long latest;
        int stale, clean;
        public string Reason { get; private set; }
        public long LagMs { get; private set; }
        public long LastMs { get; private set; }

        public FeedHealth() { LastMs = Feed.Micros(DateTime.UtcNow) / 1000; }
        public void Silent() { Reason = "silent"; clean = 0; }

        public void Observe(long time, long captured, double price, long size)
        {
            LastMs = captured / 1000;
            LagMs = (captured - time) / 1000;
            stale = LagMs >= 5000 ? Math.Min(stale + 1, 8) : 0;
            if (stale == 8 && Reason != "duplicate") { Reason = "delay"; clean = 0; }
            long second = time / 1000000;
            if (second > latest)
            {
                latest = second;
                foreach (long s in windows.Keys.Where(s => s < second - 1).OrderBy(s => s).ToArray())
                {
                    var group = windows[s];
                    windows.Remove(s);
                    if (group.Count >= 12 && group.Values.All(n => n % 2 == 0) &&
                        group.Keys.Select(k => k.Item1).Distinct().Take(8).Count() == 8)
                    {
                        Reason = "duplicate";
                        clean = 0;
                    }
                    else if (LagMs < 2000 && group.Values.Any(n => n % 2 != 0))
                    {
                        if (++clean >= 10) { Reason = null; clean = 0; }
                    }
                    else clean = 0;
                }
            }
            if (second < latest - 1) return;
            Dictionary<Tuple<long, double, long>, int> counts;
            if (!windows.TryGetValue(second, out counts))
                windows[second] = counts = new Dictionary<Tuple<long, double, long>, int>();
            var key = Tuple.Create(time, price, size);
            int count;
            if (counts.TryGetValue(key, out count) || counts.Count < 16384) counts[key] = count + 1;
        }
    }

    public sealed class Feed
    {
        // A native BarsRequest snapshot and its callback are not atomic with
        // the live cursor. Once a whole bucket is covered, build both here.
        sealed class LiveBar
        {
            readonly long width;
            long start, first, last, volume;
            double open, high, low, close;
            bool complete;

            public LiveBar(int seconds) { width = seconds * 1000000L; }

            public void Clear() { volume = 0; complete = false; }

            public void Add(long time, double price, long size)
            {
                if (volume == 0 || time >= start + width)
                {
                    complete = volume != 0;
                    start = time - time % width;
                    first = last = time;
                    open = high = low = close = price;
                    volume = size;
                    return;
                }
                if (time < start) return;
                if (time < first) { first = time; open = price; }
                if (time >= last) { last = time; close = price; }
                high = Math.Max(high, price);
                low = Math.Min(low, price);
                volume += size;
            }

            public object[] Snapshot(long cutoffMs)
            {
                if (!complete || cutoffMs * 1000 < start || cutoffMs * 1000 >= start + width) return null;
                return new object[] { start / 1000, open, high, low, close, volume };
            }
        }

        readonly LiveBar quarter = new LiveBar(15), minute = new LiveBar(60), hour = new LiveBar(3600);
        const int Capacity = 16384;
        readonly object[] ring = new object[Capacity];
        TaskCompletionSource<bool> changed;
        string streamId = Guid.NewGuid().ToString("N");
        long seq, bidTime, askTime, bidSize, askSize;
        double? bid, ask;
        string upstream = "waiting";
        bool subscribed;
        FeedHealth health;
        long nextPoll, fromMs, probedAt;
        int failures;
        bool polling, failed;
        public Feed(bool monitor = false) { if (monitor) health = new FeedHealth(); }
        public bool Recovering { get { lock (ring) return health != null && health.Reason != null; } }
        public bool ReadyForOrder()
        {
            lock (ring)
            {
                long now = Micros(DateTime.UtcNow);
                return subscribed && upstream == "connected" && !Recovering && bid > 0 && ask > bid &&
                    bidSize > 0 && askSize > 0 && Math.Abs(now - bidTime) < 15000000 && Math.Abs(now - askTime) < 15000000;
            }
        }

        public bool CoverFrom(long cutoff)
        {
            lock (ring)
            {
                if (health == null || health.Reason == null || polling || seq != 0) return false;
                if (fromMs == 0 || fromMs > cutoff) fromMs = cutoff;
                return true;
            }
        }

        public static long Micros(DateTime utc) { return (utc.Ticks - 621355968000000000L) / 10; }

        public long Cursor(out string id)
        {
            lock (ring) { id = streamId; return seq; }
        }

        internal long Snapshot(int seconds, long cutoffMs, out string id, out object[] row)
        {
            lock (ring)
            {
                id = streamId;
                row = (seconds == 15 ? quarter : seconds == 60 ? minute : hour).Snapshot(cutoffMs);
                return seq;
            }
        }

        // All readers at the same tail share one wakeup. Check under the ring
        // lock so a print arriving during socket.SendAsync cannot be missed.
        internal Task WaitForChange(string id, long after)
        {
            lock (ring)
            {
                if (id != streamId || after != seq) return Task.CompletedTask;
                if (changed == null)
                    changed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                return changed.Task;
            }
        }

        void WakeReaders()
        {
            if (changed == null) return;
            changed.TrySetResult(true);
            changed = null;
        }

        public void Status(string state, bool attached)
        {
            lock (ring)
            {
                if (upstream == state && subscribed == attached) return;
                Reset(upstream != "waiting");
                if (health != null) health = new FeedHealth();
                upstream = state;
                subscribed = attached;
            }
        }

        void Reset(bool rotate)
        {
            if (rotate) streamId = Guid.NewGuid().ToString("N");
            seq = bidTime = askTime = bidSize = askSize = nextPoll = fromMs = probedAt = 0;
            failures = 0;
            bid = ask = null;
            quarter.Clear();
            minute.Clear();
            hour.Clear();
            polling = failed = false;
            Array.Clear(ring, 0, Capacity);
            WakeReaders();
        }

        public void Push(string kind, long timeUs, double price, long size)
        {
            var capturedUs = Micros(DateTime.UtcNow);
            lock (ring)
            {
                if (!subscribed || upstream != "connected" || timeUs <= 0 || double.IsNaN(price) || double.IsInfinity(price)) return;
                if (health != null)
                {
                    if (kind == "Last" && size > 0)
                    {
                        bool recovering = health.Reason != null;
                        health.Observe(timeUs, capturedUs, price, size);
                        if (recovering != (health.Reason != null)) Reset(true);
                    }
                    if (health.Reason != null) return;
                }
                if (kind == "Bid") { bid = price; bidSize = size; bidTime = timeUs; }
                else if (kind == "Ask") { ask = price; askSize = size; askTime = timeUs; }
                else if (kind != "Last" || size <= 0) return;
                ++seq;
                WakeReaders();
                if (kind != "Last")
                {
                    ring[seq % Capacity] = new { type = "quote", seq, timeUs, capturedUs, bid, ask, bidSize, askSize };
                    return;
                }
                quarter.Add(timeUs, price, size);
                minute.Add(timeUs, price, size);
                hour.Add(timeUs, price, size);
                string side = null;
                if (bid < ask && bid != 0 && ask != 0 && bidSize > 0 && askSize > 0 && timeUs >= Math.Max(bidTime, askTime)
                    && timeUs - Math.Min(bidTime, askTime) <= 2000000)
                    side = price >= ask ? "buy" : price <= bid ? "sell" : null;
                ring[seq % Capacity] = new { type = "trade", seq, timeUs, capturedUs, price, size,
                    bid, ask, side, sideSource = side == null ? "unknown" : "quote" };
            }
        }

        // Shared by all clients of this symbol. Never request history on NT's dispatcher.
        internal string BeginPoll(long now, out long from, out long until)
        {
            lock (ring)
            {
                from = until = 0;
                if (health == null || !subscribed || upstream != "connected" || polling || now < nextPoll) return null;
                if (health.Reason == null)
                {
                    // One check per silence. A quiet/closed market alone is not
                    // evidence of a broken subscription.
                    if (now - health.LastMs < 6000 || health.LastMs == probedAt) return null;
                    probedAt = health.LastMs;
                    fromMs = 0;
                }
                if (fromMs == 0 || (seq == 0 && fromMs > now - 10000)) fromMs = now - 10000;
                from = fromMs;
                until = now - 500;
                if (until <= from) return null;
                polling = true;
                nextPoll = now + 4000;
                return streamId;
            }
        }

        internal void FinishPoll(string id, long until, byte[] data)
        {
            long capturedUs = Micros(DateTime.UtcNow);
            lock (ring)
            {
                if (streamId != id || !polling) return;
                polling = false;
                if (health.Reason == null)
                {
                    if (health.LastMs != probedAt) return;
                    if (data == null) { probedAt = 0; nextPoll = capturedUs / 1000 + 30000; return; }
                    if (data.Length <= 32 ||
                        BitConverter.ToDouble(data, data.Length - 40) < (probedAt + 1000) * 1000) return;
                    health.Silent();
                    Reset(true);
                    fromMs = (long)BitConverter.ToDouble(data, 8);
                    nextPoll = capturedUs / 1000 + 4000;
                }
                failed = data == null || data.Length <= 32;
                if (failed)
                {
                    failures = Math.Min(failures + 1, 5);
                    nextPoll = capturedUs / 1000 + (4000 << failures);
                    return;
                }
                failures = 0;
                nextPoll = Math.Max(nextPoll, capturedUs / 1000 + 1500);
                // NT8T v1, ordered [from, until). Advance only past observed
                // milliseconds, so a partially available history tail can catch up.
                for (int i = 32; i < data.Length; i += 40)
                {
                    long timeUs = (long)BitConverter.ToDouble(data, i);
                    if (timeUs < fromMs * 1000 || timeUs >= until * 1000) continue;
                    double price = BitConverter.ToDouble(data, i + 8);
                    long size = (long)BitConverter.ToDouble(data, i + 16);
                    double b = BitConverter.ToDouble(data, i + 24), a = BitConverter.ToDouble(data, i + 32);
                    bool valid = b < a && b != 0 && a != 0 && !double.IsInfinity(b) && !double.IsInfinity(a);
                    string side = valid ? (price >= a ? "buy" : price <= b ? "sell" : null) : null;
                    ++seq;
                    ring[seq % Capacity] = new { type = "trade", seq, timeUs, capturedUs, price, size,
                        bid = valid ? (double?)b : null, ask = valid ? (double?)a : null, side,
                        sideSource = side == null ? "unknown" : "quote" };
                }
                fromMs = (long)BitConverter.ToDouble(data, data.Length - 40) / 1000 + 1;
                WakeReaders();
            }
        }

        public object Batch(string symbol, string mode, ref string id, ref long after, bool heartbeat)
        {
            lock (ring)
            {
                bool gap = (id != null && id != streamId) || after > seq || after < seq - Capacity;
                if (!heartbeat && !gap && after == seq && id == streamId) return null;
                if (gap) after = Math.Max(0, seq - Capacity);
                id = streamId;
                var events = new List<object>();
                while (after < seq && events.Count < 512) events.Add(ring[++after % Capacity]);
                return new { v = 1, type = "status", mode, symbol, streamId, upstream, subscribed, gap, events,
                    recovery = health == null ? null : health.Reason, rawLagMs = health == null ? 0 : health.LagMs, failed };
            }
        }
    }

    public interface ITrading
    {
        object Snapshot(string symbol, string origin);
        object Execute(string symbol, string origin, OrderRequest request, Func<bool> ready, CancellationToken token);
    }

    public sealed class OrderRequest
    {
        public string ticket, account, action, kind, cancel;
        public int quantity, position;
        public decimal price, takeProfit, stopLoss;
        public bool live;

        public bool RequiresConfirmation()
        {
            return live && action != "buy" && action != "sell";
        }

        public bool Valid(decimal tick)
        {
            if (String.IsNullOrEmpty(ticket) || String.IsNullOrEmpty(account)) return false;
            if (tick <= 0 || stopLoss < 0 || takeProfit < 0 || stopLoss % tick != 0 || takeProfit % tick != 0) return false;
            bool linked = takeProfit > 0 || stopLoss > 0;
            if (action == "cancel") return !linked && !String.IsNullOrEmpty(cancel) && quantity == 0 && price == 0 && kind == null;
            if (action == "risk") return position != 0 && quantity == 0 && price == 0 && kind == "oco";
            if (action == "reduce") return !linked && quantity > 0 && quantity <= Math.Abs((long)position) && price == 0 && kind == "market";
            if (linked && position != 0) return false;
            return cancel == null && (action == "buy" || action == "sell") && quantity > 0 &&
                (kind == "market" && price == 0 || kind == "limit" && price > 0 && tick > 0 && price % tick == 0);
        }
    }

    public sealed class Gateway : IDisposable
    {
        const string Address = "http://127.0.0.1:18765/";
        readonly HttpListener listener = new HttpListener();
        readonly CancellationTokenSource stop = new CancellationTokenSource();
        readonly Func<IEnumerable<Product>> catalog;
        readonly Func<string, Feed, IDisposable> attach;
        readonly string mode;
        readonly ITrading trading;
        readonly Func<string, int, long, long, Feed, CancellationToken, Task<object>> history;
        readonly Func<string, long, long, CancellationToken, Task<byte[]>> ticks;
        // Full-day downloads can have millions of prints. Keep a separate
        // bounded queue for current bars and incremental recovery.
        readonly SemaphoreSlim tickSlot = new SemaphoreSlim(1);
        internal static readonly SemaphoreSlim TailSlots = new SemaphoreSlim(2);
        readonly SemaphoreSlim historySlots = new SemaphoreSlim(3);
        readonly Dictionary<string, Subscription> active = new Dictionary<string, Subscription>();
        HashSet<string> allowed = new HashSet<string>();

        sealed class Subscription
        {
            public Feed Feed;
            public IDisposable Handle;
            public int Users, Lease;
        }

        public Gateway(string mode, Func<IEnumerable<Product>> catalog, Func<string, Feed, IDisposable> attach,
            Func<string, int, long, long, Feed, CancellationToken, Task<object>> history = null,
            Func<string, long, long, CancellationToken, Task<byte[]>> ticks = null, ITrading trading = null)
        {
            this.mode = mode;
            this.trading = mode == "nt8" ? trading : null;
            this.history = history;
            this.ticks = ticks;
            this.catalog = catalog;
            this.attach = attach;
            listener.Prefixes.Add(Address);
            listener.Start();
            Task.Run((Func<Task>)Listen);
        }

        async Task Listen()
        {
            while (!stop.IsCancellationRequested)
            {
                HttpListenerContext context;
                try { context = await listener.GetContextAsync(); }
                catch (ObjectDisposedException) { break; }
                catch (HttpListenerException) { break; }
                var handling = Task.Run(() => Handle(context));
            }
        }

        internal static bool AllowsOrigin(string origin)
        {
            return origin == "https://q761505855.github.io" ||
                origin == "http://127.0.0.1:5173" || origin == "http://localhost:5173" ||
                origin == "http://127.0.0.1:4173" || origin == "http://localhost:4173";
        }

        async Task Handle(HttpListenerContext context)
        {
            var request = context.Request;
            var response = context.Response;
            var origin = request.Headers["Origin"];
            try
            {
                if (!AllowsOrigin(origin) || request.UserHostName != "127.0.0.1:18765")
                { response.StatusCode = 403; return; }
                var path = request.Url.AbsolutePath;
                if (trading != null && (path == "/accounts" || path == "/orders"))
                {
                    await HandleTrading(request, response, origin, path == "/orders");
                    return;
                }
                // Older Chromium clients may preflight a public-to-loopback GET.
                if (request.HttpMethod == "OPTIONS" && request.Headers["Access-Control-Request-Method"] == "GET" &&
                    request.Headers["Access-Control-Request-Private-Network"] == "true" &&
                    (path == "/symbols" || path == "/history" || path == "/ticks" || path == "/live"))
                {
                    response.Headers["Access-Control-Allow-Origin"] = origin;
                    response.Headers["Access-Control-Allow-Methods"] = "GET";
                    response.Headers["Access-Control-Allow-Private-Network"] = "true";
                    response.StatusCode = 204;
                    return;
                }
                if (request.HttpMethod != "GET")
                { response.StatusCode = 403; return; }
                var json = new JavaScriptSerializer { MaxJsonLength = 16777216 };
                if (path == "/symbols")
                {
                    var symbols = catalog().Where(p => p.tickSize > 0).GroupBy(p => p.symbol).Select(g => g.First()).ToArray();
                    var next = new HashSet<string>(symbols.Select(p => p.symbol));
                    lock (active) allowed = next;
                    response.Headers["Access-Control-Allow-Origin"] = origin;
                    response.Headers["Cache-Control"] = "no-store";
                    response.ContentType = "application/json; charset=utf-8";
                    byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(new { v = 1, mode, symbols, history = history != null, ticks = ticks != null, trading = trading != null }));
                    await response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
                    return;
                }
                string symbol = request.QueryString["symbol"];
                if (path == "/ticks")
                {
                    response.Headers["Access-Control-Allow-Origin"] = origin;
                    response.Headers["Cache-Control"] = "no-store";
                    if (ticks == null) { response.StatusCode = 501; return; }
                    long from, until;
                    if (!long.TryParse(request.QueryString["from"], out from) ||
                        !long.TryParse(request.QueryString["until"], out until) ||
                        from < 0 || until <= from || until > Feed.Micros(DateTime.UtcNow) / 1000 + 5000 ||
                        until - from > 90000000L) // Allow a 25-hour trading day across DST.
                    { response.StatusCode = 400; return; }
                    lock (active)
                        if (!allowed.Contains(symbol)) { response.StatusCode = 404; return; }
                    if (!await tickSlot.WaitAsync(15000, stop.Token)) { response.StatusCode = 429; return; }
                    try
                    {
                        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                        {
                            timeout.CancelAfter(60000);
                            byte[] bytes = await ticks(symbol, from, until, timeout.Token);
                            if (bytes == null) { response.StatusCode = 413; return; }
                            response.ContentType = "application/octet-stream";
                            response.Headers["Access-Control-Expose-Headers"] = "X-NT8-Symbol";
                            response.Headers["X-NT8-Symbol"] = Uri.EscapeDataString(symbol);
                            response.ContentLength64 = bytes.Length;
                            await response.OutputStream.WriteAsync(bytes, 0, bytes.Length, timeout.Token);
                        }
                    }
                    catch (OperationCanceledException) { response.StatusCode = 504; }
                    finally { tickSlot.Release(); }
                    return;
                }
                if (path == "/history")
                {
                    response.Headers["Access-Control-Allow-Origin"] = origin;
                    response.Headers["Cache-Control"] = "no-store";
                    response.ContentType = "application/json; charset=utf-8";
                    if (history == null) { response.StatusCode = 501; return; }
                    int seconds;
                    long from, to;
                    long now = Feed.Micros(DateTime.UtcNow) / 1000;
                    if (!int.TryParse(request.QueryString["seconds"], out seconds) ||
                        (seconds != 15 && seconds != 60 && seconds != 3600) ||
                        !long.TryParse(request.QueryString["from"], out from) ||
                        !long.TryParse(request.QueryString["to"], out to) ||
                        from < 0 || to < from || to > now + 60000 ||
                        to - from > (seconds == 15 ? 2 : seconds == 60 ? 16 : 180) * 86400000L)
                    { response.StatusCode = 400; return; }
                    lock (active)
                        if (!allowed.Contains(symbol)) { response.StatusCode = 404; return; }
                    if (!await historySlots.WaitAsync(2000, stop.Token)) { response.StatusCode = 429; return; }
                    Subscription tail = null;
                    try
                    {
                        // Hold the ring across the initial HTTP read and the chart's subsequent WS handshake.
                        if (to >= now - 60000) tail = Acquire(symbol);
                        using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                        {
                            timeout.CancelAfter(20000);
                            var result = await history(symbol, seconds, from, to, tail == null ? null : tail.Feed, timeout.Token);
                            var bytes = Encoding.UTF8.GetBytes(json.Serialize(result));
                            await response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
                        }
                    }
                    catch (OperationCanceledException) { response.StatusCode = 504; }
                    finally
                    {
                        historySlots.Release();
                        if (tail != null) Release(symbol, tail);
                    }
                    return;
                }
                long after;
                if (path != "/live" || !request.IsWebSocketRequest ||
                    !long.TryParse(request.QueryString["after"] ?? "0", out after) || after < 0)
                { response.StatusCode = 400; return; }
                var sub = Acquire(symbol);
                if (sub == null) { response.StatusCode = 404; return; }
                try
                {
                    using (var socket = (await context.AcceptWebSocketAsync(null)).WebSocket)
                    {
                        var closed = socket.ReceiveAsync(new ArraySegment<byte>(new byte[1]), stop.Token);
                        string id = request.QueryString["streamId"];
                        Task heartbeat = Task.CompletedTask;
                        while (!closed.IsCompleted && !stop.IsCancellationRequested)
                        {
                            bool due = heartbeat.IsCompleted;
                            if (due) heartbeat = Task.Delay(1000, stop.Token);
                            long fromMs, untilMs;
                            string generation = sub.Feed.BeginPoll(Feed.Micros(DateTime.UtcNow) / 1000, out fromMs, out untilMs);
                            if (generation != null)
                            {
                                var pending = Recover(symbol, sub.Feed, generation, fromMs, untilMs);
                            }
                            var batch = sub.Feed.Batch(symbol, mode, ref id, ref after, due);
                            if (batch != null)
                            {
                                var data = Encoding.UTF8.GetBytes(json.Serialize(batch));
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(5000);
                                    await socket.SendAsync(new ArraySegment<byte>(data), WebSocketMessageType.Text, true, timeout.Token);
                                }
                            }
                            Task ready = sub.Feed.WaitForChange(id, after);
                            if (!ready.IsCompleted) await Task.WhenAny(ready, closed, heartbeat);
                        }
                        if (closed.IsCompleted && (await closed).MessageType == WebSocketMessageType.Close)
                            await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", stop.Token);
                    }
                }
                finally { Release(symbol, sub); }
            }
            catch (Exception) { try { response.StatusCode = 500; } catch (Exception) { } }
            finally { try { response.Close(); } catch (Exception) { } }
        }

        async Task HandleTrading(HttpListenerRequest request, HttpListenerResponse response, string origin, bool write)
        {
            response.Headers["Access-Control-Allow-Origin"] = origin;
            response.Headers["Cache-Control"] = "no-store";
            string method = write ? "POST" : "GET";
            if (request.HttpMethod == "OPTIONS" && request.Headers["Access-Control-Request-Method"] == method)
            {
                response.Headers["Access-Control-Allow-Methods"] = method;
                response.Headers["Access-Control-Allow-Headers"] = "Content-Type";
                response.Headers["Access-Control-Allow-Private-Network"] = "true";
                response.StatusCode = 204;
                return;
            }
            if (request.HttpMethod != method) { response.StatusCode = 405; return; }
            string symbol = request.QueryString["symbol"];
            lock (active)
                if (!allowed.Contains(symbol)) { response.StatusCode = 404; return; }
            var json = new JavaScriptSerializer { RecursionLimit = 12 };
            object result;
            if (!write) result = trading.Snapshot(symbol, origin);
            else
            {
                if (request.ContentType != "application/json" || request.ContentLength64 <= 0 || request.ContentLength64 > 2048)
                { response.StatusCode = 400; return; }
                OrderRequest order;
                try
                {
                    using (var reader = new System.IO.StreamReader(request.InputStream, Encoding.UTF8))
                    {
                        var fields = json.DeserializeObject(await reader.ReadToEndAsync()) as Dictionary<string, object>;
                        // JavaScriptSerializer otherwise coerces fractional quantities and strings.
                        bool protection = fields != null && fields.ContainsKey("takeProfit") && fields.ContainsKey("stopLoss");
                        if (fields == null || fields.Count != (protection ? 10 : 8) ||
                            (protection && !(new[] { fields["takeProfit"], fields["stopLoss"] }).All(x => x is int || x is decimal)) ||
                            !(fields["ticket"] is string) ||
                            !(fields["account"] is string) || !(fields["action"] is string) ||
                            ((string)fields["action"] == "risk" && !protection) ||
                            !(fields[(string)fields["action"] == "cancel" ? "cancel" : "kind"] is string) ||
                            !(fields["quantity"] is int) || !(fields["position"] is int) ||
                            !(fields["live"] is bool) || !(fields["price"] is int || fields["price"] is decimal))
                            throw new ArgumentException();
                        order = json.ConvertToType<OrderRequest>(fields);
                    }
                }
                catch (Exception) { response.StatusCode = 400; return; }
                result = trading.Execute(symbol, origin, order, () => {
                    Subscription sub;
                    lock (active) return allowed.Contains(symbol) && active.TryGetValue(symbol, out sub) &&
                        sub.Users > 0 && sub.Feed.ReadyForOrder();
                }, stop.Token);
            }
            response.ContentType = "application/json; charset=utf-8";
            var bytes = Encoding.UTF8.GetBytes(json.Serialize(result));
            await response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
        }

        async Task Recover(string symbol, Feed feed, string generation, long from, long until)
        {
            byte[] data = null;
            try
            {
                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                {
                    if (!await TailSlots.WaitAsync(15000, timeout.Token)) return;
                    try
                    {
                        string current;
                        feed.Cursor(out current);
                        if (current != generation) return;
                        // Time spent queued behind a manual download should not
                        // age the next sample or consume its network timeout.
                        until = Math.Max(until, Feed.Micros(DateTime.UtcNow) / 1000 - 500);
                        timeout.CancelAfter(20000);
                        data = await ticks(symbol, from, until, timeout.Token);
                    }
                    finally { TailSlots.Release(); }
                }
            }
            catch (Exception) { /* Expose failure and retry without releasing suspect raw prints. */ }
            finally { feed.FinishPoll(generation, until, data); }
        }

        Subscription Acquire(string symbol)
        {
            lock (active)
            {
                if (stop.IsCancellationRequested || !allowed.Contains(symbol)) return null;
                Subscription sub;
                if (!active.TryGetValue(symbol, out sub))
                {
                    if (active.Count >= 32) return null;
                    sub = new Subscription { Feed = new Feed(mode == "nt8" && ticks != null) };
                    sub.Handle = attach(symbol, sub.Feed);
                    active.Add(symbol, sub);
                }
                sub.Users++;
                sub.Lease++;
                return sub;
            }
        }

        async void Release(string symbol, Subscription sub)
        {
            int lease;
            lock (active)
            {
                if (--sub.Users != 0) return;
                lease = sub.Lease;
            }
            // Keep the feed alive briefly to resume a disconnected browser.
            await Task.Delay(15000);
            lock (active)
            {
                if (lease == sub.Lease && sub.Users == 0 && active.Remove(symbol)) sub.Handle.Dispose();
            }
        }

        public void Dispose()
        {
            stop.Cancel();
            var service = trading as IDisposable;
            if (service != null) service.Dispose();
            listener.Close();
            lock (active)
            {
                foreach (var sub in active.Values) sub.Handle.Dispose();
                active.Clear();
            }
        }
    }
}
