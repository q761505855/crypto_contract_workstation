using System;
using System.Threading;
using Workstation.Nt8;

class Synthetic : IDisposable
{
    static readonly Product[] Products = {
        new Product { symbol = "NQ 03-27", description = "E-mini Nasdaq-100", kind = "Future", currency = "USD", tickSize = .25, cme = true, preferred = true },
        new Product { symbol = "ES 03-27", description = "E-mini S&P 500", kind = "Future", currency = "USD", tickSize = .25, cme = true },
        new Product { symbol = "GC 02-27", description = "Gold", kind = "Future", currency = "USD", tickSize = .1, cme = true },
        new Product { symbol = "AAPL", description = "Apple", kind = "Stock", currency = "USD", tickSize = .01 }
    };

    readonly Timer timer;
    int i;

    Synthetic(string symbol, Feed feed)
    {
        var product = Array.Find(Products, p => p.symbol == symbol);
        double basis = symbol.StartsWith("NQ") ? 22000 : symbol.StartsWith("ES") ? 6000 : symbol.StartsWith("GC") ? 3500 : 190;
        feed.Status("connected", true);
        timer = new Timer(_ => {
            long time = Feed.Micros(DateTime.UtcNow);
            var mid = Math.Round(basis + Math.Round(8 * Math.Sin(i / 8.0)) * product.tickSize, 4);
            var bid = Math.Round(mid - product.tickSize, 4);
            var ask = Math.Round(mid + product.tickSize, 4);
            feed.Push("Bid", time, bid, 8);
            feed.Push("Ask", time, ask, 5);
            feed.Push("Last", time, i % 5 == 0 ? mid : i % 3 == 0 ? bid : ask, 2);
            if (i++ % 4 == 0) feed.Push("Last", time, ask, 2);
        }, null, 0, 250);
    }

    public void Dispose() { timer.Dispose(); }

    static void Main(string[] args)
    {
        if (args.Length > 0 && args[0] == "test") { Verify(); return; }
        using (var server = new Gateway("synthetic", () => Products, (name, feed) => new Synthetic(name, feed)))
        {
            Console.WriteLine("Synthetic NT8 feed on 127.0.0.1:18765. Ctrl+C to stop.");
            Thread.Sleep(Timeout.Infinite);
        }
    }

    static void Verify()
    {
        var order = new OrderRequest { ticket = "one", account = "a", action = "buy", kind = "limit", quantity = 1, price = 100.25m };
        if (!order.Valid(.25m) || order.Valid(.5m)) throw new Exception("tick size");
        foreach (bool live in new[] { false, true })
        {
            foreach (var action in new[] { "buy", "sell", "cancel", "risk", "reduce" })
            {
                var request = new OrderRequest { action = action, live = live };
                bool expected = live && (action == "cancel" || action == "risk" || action == "reduce");
                if (request.RequiresConfirmation() != expected) throw new Exception("confirmation: " + action);
            }
        }
        order.live = true;
        order.stopLoss = 99;
        if (!order.Valid(.25m) || order.RequiresConfirmation()) throw new Exception("direct live bracket");
        order.kind = "market";
        if (order.Valid(.25m)) throw new Exception("market price");
        order.price = 0;
        if (!order.Valid(.25m)) throw new Exception("market order");
        order.quantity = 0;
        if (order.Valid(.25m)) throw new Exception("zero quantity");
        var reduce = new OrderRequest { ticket = "one", account = "a", action = "reduce", kind = "market", quantity = 2, position = -1 };
        if (reduce.Valid(.25m)) throw new Exception("over-close");
        reduce.quantity = 1;
        if (!reduce.Valid(.25m)) throw new Exception("close short");
        var risk = new OrderRequest { ticket = "one", account = "a", action = "risk", kind = "oco", takeProfit = 101, stopLoss = 98.75m };
        if (risk.Valid(.25m)) throw new Exception("flat protection");
        risk.position = 2;
        if (!risk.Valid(.25m) || risk.Valid(.5m)) throw new Exception("invalid bracket tick");
        var book = new Feed();
        book.Status("connected", true);
        long now = Feed.Micros(DateTime.UtcNow);
        book.Push("Bid", now - 20000000, 99, 1);
        book.Push("Ask", now, 100, 1);
        if (book.ReadyForOrder()) throw new Exception("stale bid");
        book.Push("Bid", now, 99, 2);
        if (!book.ReadyForOrder()) throw new Exception("ready book");
        book.Status("disconnected", false);
        if (book.ReadyForOrder()) throw new Exception("disconnected");
        VerifyDelivery();
        VerifySnapshot();
        VerifyRecovery();
        foreach (var origin in new[] { "https://q761505855.github.io", "http://localhost:5173",
            "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173" })
            if (!Gateway.AllowsOrigin(origin)) throw new Exception("Blocked workstation origin: " + origin);
        foreach (var origin in new[] { null, "null", "http://q761505855.github.io", "https://other.github.io",
            "https://q761505855.github.io.example.org", "https://q761505855.github.io:1234", "http://localhost:5174" })
            if (Gateway.AllowsOrigin(origin)) throw new Exception("Unexpected origin allowed: " + origin);
        var feed = new Feed();
        feed.Status("connected", true);
        long t = Feed.Micros(DateTime.UtcNow), after = 0;
        string id = null;
        feed.Push("Bid", t, 99, 2);
        feed.Push("Ask", t, 101, 1);
        feed.Push("Last", t, 101, 1);
        feed.Push("Last", t, 101, 1);
        feed.Push("Last", t, 99, 1);
        feed.Push("Last", t, 100, 2);
        feed.Push("Last", t+2000001, 101, 2);
        dynamic first = feed.Batch("TEST", "synthetic", ref id, ref after, true);
        if (after != 7 || first.gap || first.events[2].side != "buy" || first.events[3].side != "buy" ||
            first.events[4].side != "sell" || first.events[5].side != null || first.events[6].side != null) throw new Exception("side");
        feed.Push("Bid", t+3, 101, 3);
        feed.Push("Last", t+4, 101, 1);
        feed.Push("Bid", t+10, 99, 3);
        feed.Push("Last", t+5, 101, 1);
        dynamic uncertain = feed.Batch("TEST", "synthetic", ref id, ref after, true);
        if (uncertain.events[1].side != null || uncertain.events[3].side != null) throw new Exception("locked or unordered quotes");
        after = 8;
        dynamic resumed = feed.Batch("TEST", "synthetic", ref id, ref after, true);
        if (resumed.gap || resumed.events.Count != 3 || resumed.events[0].seq != 9) throw new Exception("resume");
        for (int i = 0; i < 17000; i++) feed.Push("Last", t, 101, 1);
        dynamic expired = feed.Batch("TEST", "synthetic", ref id, ref after, true);
        if (!expired.gap || expired.events[0].seq != 628) throw new Exception("overflow");
        feed.Status("disconnected", true);
        dynamic offline = feed.Batch("TEST", "synthetic", ref id, ref after, true);
        if (!offline.gap || after != 0 || offline.streamId == first.streamId) throw new Exception("reset");
        Console.WriteLine("Gateway checks passed.");
    }

    static void VerifyDelivery()
    {
        var feed = new Feed();
        feed.Status("connected", true);
        string id;
        long cursor = feed.Cursor(out id);
        var a = feed.WaitForChange(id, cursor);
        var b = feed.WaitForChange(id, cursor);
        if (a.IsCompleted || b.IsCompleted) throw new Exception("idle feed");
        long t = Feed.Micros(DateTime.UtcNow);
        feed.Push("Last", t, 101, 1);
        if (!a.IsCompleted || !b.IsCompleted) throw new Exception("missed fan-out");
        // An event arrived while the prior batch was still being sent.
        if (!feed.WaitForChange(id, cursor).IsCompleted) throw new Exception("lost wakeup");
        feed.Push("Last", t, 101, 1);
        dynamic pair = feed.Batch("TEST", "nt8", ref id, ref cursor, false);
        if (pair.events.Count != 2 || cursor != 2) throw new Exception("equal fills");
        var waiting = feed.WaitForChange(id, cursor);
        feed.Status("disconnected", true);
        if (!waiting.IsCompleted || !feed.WaitForChange(id, cursor).IsCompleted) throw new Exception("missed reset");
    }

    static void VerifySnapshot()
    {
        var feed = new Feed();
        feed.Status("connected", true);
        const long t = 3600000000L;
        string id;
        object[] row;
        feed.Push("Last", t - 1, 99, 3);
        feed.Snapshot(60, t / 1000 - 1, out id, out row);
        if (row != null) throw new Exception("partial minute overwrote history");
        feed.Push("Last", t + 2, 102, 2);
        feed.Push("Last", t + 2, 102, 2);
        feed.Push("Last", t + 1, 101, 1);
        feed.Push("Last", t + 2, 100, 1);
        feed.Push("Last", t - 1, 99, 5);
        feed.Push("Ask", t + 3, 104, 1);
        foreach (int seconds in new[] { 15, 60, 3600 })
        {
            long seq = feed.Snapshot(seconds, t / 1000, out id, out row);
            if (seq != 7 || row == null || (long)row[0] != t / 1000 || (double)row[1] != 101 ||
                (double)row[2] != 102 || (double)row[3] != 100 || (double)row[4] != 100 || (long)row[5] != 6)
                throw new Exception("live bar and cursor disagree");
        }
        feed.Snapshot(60, t / 1000 + 60000, out id, out row);
        if (row != null) throw new Exception("stale snapshot");
        feed.Status("disconnected", true);
        feed.Status("connected", true);
        feed.Push("Last", t + 4, 103, 1);
        feed.Snapshot(60, t / 1000, out id, out row);
        if (row != null) throw new Exception("snapshot crossed reconnect");
    }

    static void VerifyRecovery()
    {
        var health = new FeedHealth();
        long t = 100000000;
        for (int i = 0; i < 20; i++)
        {
            long at = t + 1000 * i;
            health.Observe(at, at, 100, 1);
            health.Observe(at, at + 8000, 100, 1);
        }
        health.Observe(t + 2000000, t + 2000000, 101, 1);
        if (health.Reason != "duplicate") throw new Exception("missed mirrored window");
        for (int i = 3; i < 15; i++)
            health.Observe(t + i * 1000000, t + i * 1000000, 101, 1);
        if (health.Reason != null) throw new Exception("did not return to live");

        var feed = new Feed(true);
        feed.Status("connected", true);
        long now = Feed.Micros(DateTime.UtcNow) / 1000;
        for (int i = 0; i < 8; i++) feed.Push("Last", (now - 80000 + i) * 1000, 100, 1);
        long from, until, unused;
        if (!feed.CoverFrom(now - 45000) || !feed.CoverFrom(now - 15000)) throw new Exception("cold recovery");
        string id = feed.BeginPoll(now, out from, out until);
        if (from != now - 45000 || feed.CoverFrom(now - 50000)) throw new Exception("lost snapshot tail");
        if (id == null || feed.BeginPoll(now + 5000, out unused, out unused) != null) throw new Exception("poll sharing");
        feed.Push("Last", (now - 79000) * 1000, 99, 1);
        var rows = new double[] { 81001, from, until, 3, from * 1000, 101, 2, 100, 101,
            from * 1000, 101, 2, 100, 101, (from + 2) * 1000, 100, 1, 100, 101 };
        var bytes = new byte[rows.Length * 8];
        Buffer.BlockCopy(rows, 0, bytes, 0, bytes.Length);
        var waiting = feed.WaitForChange(id, 0);
        feed.FinishPoll(id, until, bytes);
        if (!waiting.IsCompleted) throw new Exception("missed recovery batch");
        long after = 0;
        dynamic batch = feed.Batch("TEST", "nt8", ref id, ref after, true);
        if (batch.recovery != "delay" || after != 3 || batch.events[0].side != "buy" ||
            batch.events[1].size != 2 || batch.events[2].side != "sell") throw new Exception("recovery trades");
        long next;
        if (feed.BeginPoll(now + 5000, out next, out until) == null || next != from + 3) throw new Exception("overlap");
        feed.Status("disconnected", true);
        feed.FinishPoll(id, until, bytes);
        if (feed.Cursor(out id) != 0 || feed.Recovering) throw new Exception("stale poll");
        feed.Status("connected", true);
        id = feed.BeginPoll(now + 11000, out from, out until);
        if (id == null) throw new Exception("missing silence probe");
        feed.FinishPoll(id, until, new byte[32]);
        if (feed.Recovering || feed.BeginPoll(now + 30000, out from, out until) != null) throw new Exception("quiet market");
        feed.Status("disconnected", true);
        feed.Status("connected", true);
        id = feed.BeginPoll(now + 12000, out from, out until);
        rows[1] = from;
        rows[2] = until;
        rows[4] = rows[9] = rows[14] = (until - 1) * 1000;
        Buffer.BlockCopy(rows, 0, bytes, 0, bytes.Length);
        feed.FinishPoll(id, until, bytes);
        if (!feed.Recovering || feed.Cursor(out id) != 3) throw new Exception("silent feed");
    }
}
