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

    // Only the bounded ring and quote state are touched by NT market data callbacks.
    public sealed class Feed
    {
        const int Capacity = 16384;
        readonly object[] ring = new object[Capacity];
        string streamId = Guid.NewGuid().ToString("N");
        long seq, bidTime, askTime, bidSize, askSize;
        double? bid, ask;
        string upstream = "waiting";
        bool subscribed;

        public static long Micros(DateTime utc) { return (utc.Ticks - 621355968000000000L) / 10; }

        public long Cursor(out string id)
        {
            lock (ring) { id = streamId; return seq; }
        }

        public void Status(string state, bool attached)
        {
            lock (ring)
            {
                if (upstream == state && subscribed == attached) return;
                if (upstream != "waiting") streamId = Guid.NewGuid().ToString("N");
                seq = bidTime = askTime = bidSize = askSize = 0;
                bid = ask = null;
                upstream = state;
                subscribed = attached;
                Array.Clear(ring, 0, Capacity);
            }
        }

        public void Push(string kind, long timeUs, double price, long size)
        {
            var capturedUs = Micros(DateTime.UtcNow);
            lock (ring)
            {
                if (!subscribed || upstream != "connected" || timeUs <= 0 || double.IsNaN(price) || double.IsInfinity(price)) return;
                if (kind == "Bid") { bid = price; bidSize = size; bidTime = timeUs; }
                else if (kind == "Ask") { ask = price; askSize = size; askTime = timeUs; }
                else if (kind != "Last" || size <= 0) return;
                ++seq;
                if (kind != "Last")
                {
                    ring[seq % Capacity] = new { type = "quote", seq, timeUs, capturedUs, bid, ask, bidSize, askSize };
                    return;
                }
                string side = null;
                if (bid < ask && bid != 0 && ask != 0 && bidSize > 0 && askSize > 0 && timeUs >= Math.Max(bidTime, askTime)
                    && timeUs - Math.Min(bidTime, askTime) <= 2000000)
                    side = price >= ask ? "buy" : price <= bid ? "sell" : null;
                ring[seq % Capacity] = new { type = "trade", seq, timeUs, capturedUs, price, size,
                    bid, ask, side, sideSource = side == null ? "unknown" : "quote" };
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
                return new { v = 1, type = "status", mode, symbol, streamId, upstream, subscribed, gap, events };
            }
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
        readonly Func<string, int, long, long, Feed, CancellationToken, Task<object>> history;
        readonly Func<string, long, long, CancellationToken, Task<byte[]>> ticks;
        readonly SemaphoreSlim tickSlot = new SemaphoreSlim(1);
        readonly SemaphoreSlim historySlots = new SemaphoreSlim(3);
        readonly Dictionary<string, Subscription> active = new Dictionary<string, Subscription>();
        HashSet<string> allowed = new HashSet<string>();

        sealed class Subscription
        {
            public readonly Feed Feed = new Feed();
            public IDisposable Handle;
            public int Users, Lease;
        }

        public Gateway(string mode, Func<IEnumerable<Product>> catalog, Func<string, Feed, IDisposable> attach,
            Func<string, int, long, long, Feed, CancellationToken, Task<object>> history = null,
            Func<string, long, long, CancellationToken, Task<byte[]>> ticks = null)
        {
            this.mode = mode;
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
                    byte[] bytes = Encoding.UTF8.GetBytes(json.Serialize(new { v = 1, mode, symbols, history = history != null, ticks = ticks != null }));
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
                        DateTime heartbeat = DateTime.MinValue;
                        while (!closed.IsCompleted && !stop.IsCancellationRequested)
                        {
                            var batch = sub.Feed.Batch(symbol, mode, ref id, ref after, DateTime.UtcNow >= heartbeat);
                            if (batch != null)
                            {
                                var data = Encoding.UTF8.GetBytes(json.Serialize(batch));
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(5000);
                                    await socket.SendAsync(new ArraySegment<byte>(data), WebSocketMessageType.Text, true, timeout.Token);
                                }
                                heartbeat = DateTime.UtcNow.AddSeconds(1);
                            }
                            await Task.Delay(25, stop.Token);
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

        Subscription Acquire(string symbol)
        {
            lock (active)
            {
                if (stop.IsCancellationRequested || !allowed.Contains(symbol)) return null;
                Subscription sub;
                if (!active.TryGetValue(symbol, out sub))
                {
                    if (active.Count >= 32) return null;
                    sub = new Subscription();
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
            listener.Close();
            lock (active)
            {
                foreach (var sub in active.Values) sub.Handle.Dispose();
                active.Clear();
            }
        }
    }
}
