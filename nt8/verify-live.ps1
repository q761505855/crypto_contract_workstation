param(
    [string]$Symbol,
    [switch]$History,
    [switch]$AllowRecovery,
    [ValidateRange(2,120)] [int]$Seconds = 12
)

# Read-only smoke test. No credentials, raw tick files or user interface automation.
$ErrorActionPreference = 'Stop'
$origin = 'http://127.0.0.1:5173'
$catalog = Invoke-RestMethod 'http://127.0.0.1:18765/symbols' -Headers @{ Origin = $origin } -TimeoutSec 12
if ($catalog.v -ne 1 -or $catalog.mode -cne 'nt8') { throw 'Expected the live NT8 AddOn. Synthetic data is not accepted.' }
if (!$Symbol) {
    $Symbol = ($catalog.symbols | Where-Object { $_.preferred -and $_.symbol -match '^NQ \d\d-\d\d$' } | Select-Object -First 1).symbol
    if (!$Symbol) { throw 'No preferred NQ month. Supply -Symbol with an exact NT8 contract name.' }
}
if ($catalog.symbols.symbol -cnotcontains $Symbol) { throw 'This product is missing from the current NT8 catalogue.' }
Write-Output ("NT8 live gateway | {0} instruments | {1}" -f $catalog.symbols.Count, $Symbol)
if ($History) {
    if (!$catalog.history) { throw 'Update the NT8 AddOn and compile it in NinjaScript Editor (F5).' }
    $to = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $from = $to - 4 * 86400000L
    $name = [uri]::EscapeDataString($Symbol)
    $url = "http://127.0.0.1:18765/history?symbol=$name&seconds=60&from=$from&to=$to"
    $page = Invoke-RestMethod $url -Headers @{ Origin = $origin } -TimeoutSec 25
    if ($page.v -ne 1 -or $page.mode -cne 'nt8' -or $page.symbol -cne $Symbol -or $page.seconds -ne 60 -or
        $page.rows.Count -lt 2 -or !$page.streamId -or $page.resume -gt $page.through) {
        throw 'Expected a live snapshot with at least two minute bars. Check history coverage for this contract.'
    }
    $previous = -1
    foreach ($bar in $page.rows) {
        if ($bar.Count -ne 6 -or $bar[0] -le $previous -or $bar[0] % 60000 -or $bar[0] -lt $from -or $bar[0] -gt $to -or
            $bar[2] -lt $bar[1] -or $bar[2] -lt $bar[4] -or $bar[3] -gt $bar[1] -or $bar[3] -gt $bar[4] -or $bar[5] -lt 0) {
            throw 'Invalid or unordered historical OHLCV.'
        }
        $previous = $bar[0]
    }
    Write-Output ("History | {0} minute bars | {1} to {2} UTC" -f $page.rows.Count,
        [DateTimeOffset]::FromUnixTimeMilliseconds($page.rows[0][0]).UtcDateTime.ToString('s'),
        [DateTimeOffset]::FromUnixTimeMilliseconds($previous).UtcDateTime.ToString('s'))
}
$socket = [System.Net.WebSockets.ClientWebSocket]::new()
$socket.Options.SetRequestHeader('Origin', $origin)
$deadline = [System.Threading.CancellationTokenSource]::new()
$buffer = [byte[]]::new(524288)
$quotes = $trades = $volume = $unknown = $seq = $resets = 0
$bidSeen = $askSeen = $false
$stream = $status = $last = $null
$startUs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() * 1000
try {
    $deadline.CancelAfter(10000)
    $url = 'ws://127.0.0.1:18765/live?symbol=' + [uri]::EscapeDataString($Symbol)
    if ($History) {
        $stream = $page.streamId
        $seq = $page.resume
        $url += "&streamId=$stream&after=$seq"
    }
    $null = $socket.ConnectAsync([uri]$url, $deadline.Token).GetAwaiter().GetResult()
    $deadline.CancelAfter($Seconds * 1000)
    while (!$deadline.IsCancellationRequested) {
        $length = 0
        do {
            $segment = [ArraySegment[byte]]::new($buffer, $length, $buffer.Length - $length)
            $part = $socket.ReceiveAsync($segment, $deadline.Token).GetAwaiter().GetResult()
            if ($part.MessageType -ne 'Text') { throw 'NT8 socket closed or sent a non-text message.' }
            $length += $part.Count
            if (!$part.EndOfMessage -and $length -eq $buffer.Length) { throw 'Frame too large.' }
        } until ($part.EndOfMessage)
        $frame = [Text.Encoding]::UTF8.GetString($buffer, 0, $length) | ConvertFrom-Json
        if ($frame.v -ne 1 -or $frame.mode -cne 'nt8' -or $frame.symbol -cne $Symbol -or !$frame.streamId) {
            throw 'Unexpected NT8 frame, mode or symbol.'
        }
        if ($frame.gap -or ($stream -and $stream -ne $frame.streamId)) {
            $resets++
            $seq = 0
            if ($frame.events.Count) { $seq = $frame.events[0].seq - 1 }
        }
        $stream = $frame.streamId
        $status = $frame.upstream
        foreach ($event in $frame.events) {
            if ($event.seq -ne ($seq + 1)) { throw 'Non-contiguous event sequence.' }
            $seq = $event.seq
            # Do not count replayed items from a previous client.
            if ($event.capturedUs -lt $startUs) { continue }
            $last = $event
            if ($event.type -eq 'quote') {
                $quotes++
                if ($event.bidSize -gt 0) { $bidSeen = $true }
                if ($event.askSize -gt 0) { $askSeen = $true }
            } elseif ($event.type -eq 'trade') {
                $trades++
                $volume += $event.size
                if ($null -eq $event.side) { $unknown++ }
            }
        }
    }
} catch {
    if (!$deadline.IsCancellationRequested -or !$stream) { throw }
} finally {
    $socket.Dispose()
    $deadline.Dispose()
}
[pscustomobject]@{
    Symbol = $Symbol; Upstream = $status; Subscribed = $frame.subscribed; Seconds = $Seconds
    Quotes = $quotes; Bid = $bidSeen; Ask = $askSeen; Trades = $trades; Volume = $volume
    UnknownDirection = $unknown; Resets = $resets
    Recovery = $frame.recovery; RawDelayMs = $frame.rawLagMs; RecoveryFailed = $frame.failed
    LastCaptureDelayMs = $(if ($last) { [math]::Round(($last.capturedUs - $last.timeUs) / 1000) })
    LastEventUtc = if ($last) { [DateTimeOffset]::FromUnixTimeMilliseconds([long]($last.timeUs / 1000)).UtcDateTime.ToString('o') }
} | Format-List
if ($frame.recovery) {
    if (!$AllowRecovery -or $status -ne 'connected' -or !$frame.subscribed -or !$trades -or $frame.failed) {
        throw 'Live feed degraded. Inspect Recovery and RawDelayMs. Use -AllowRecovery to check historical trade updates without live quotes.'
    }
} elseif ($status -ne 'connected' -or !$frame.subscribed -or !$trades -or !$bidSeen -or !$askSeen) {
    throw 'Live Bid, Ask and Last were not all observed. Check NT8 routing, trading hours and data permissions.'
}
