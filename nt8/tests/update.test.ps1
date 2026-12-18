$ErrorActionPreference = 'Stop'
$project = Split-Path -LiteralPath $PSScriptRoot
$build = [IO.Directory]::CreateDirectory((Join-Path $project 'build')).FullName
$sandbox = Join-Path $build ("update-test-" + [guid]::NewGuid().ToString('N'))
$source = Join-Path $sandbox '工程 副本\nt8'
$bin = Join-Path $sandbox '程序\NT8 自定义位置\bin'
$custom = Join-Path $sandbox '文档 副本\NinjaTrader 8\bin\Custom'

function Set-Nt8TestFile([string]$Path, [string]$Content) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Path))
    [IO.File]::WriteAllText($Path, $Content)
}

try {
    Set-Nt8TestFile "$bin\NinjaTrader.exe" ''
    Set-Nt8TestFile "$bin\NinjaTrader.Core.dll" ''
    Set-Nt8TestFile "$custom\NinjaTrader.Custom.csproj" ''
    Set-Nt8TestFile "$custom\AddOns\Shared.cs" 'old'
    Set-Nt8TestFile "$custom\AddOns\User.cs" 'untouched'
    Set-Nt8TestFile "$source\AddOns\Shared.cs" 'updated'
    Set-Nt8TestFile "$source\Indicators\自定义\Shared.cs" 'indicator'
    Set-Nt8TestFile "$source\Strategies\Example.cs" 'strategy'
    Set-Nt8TestFile "$source\tests\Synthetic.cs" 'excluded'
    Set-Nt8TestFile "$source\build\AddOns\Test.cs" 'excluded'
    Set-Nt8TestFile "$source\Indicators\obj\generated.cs" 'excluded'
    Set-Nt8TestFile "$source\AddOns\Debug.dll" 'excluded'
    Copy-Item -LiteralPath "$project\bridge.ps1" -Destination $source
    & "$source\bridge.ps1" update -Bin $bin -Custom $custom
    if ([IO.File]::ReadAllText("$custom\AddOns\Shared.cs") -ne 'updated' -or
        [IO.File]::ReadAllText("$custom\Indicators\自定义\Shared.cs") -ne 'indicator' -or
        [IO.File]::ReadAllText("$custom\Strategies\Example.cs") -ne 'strategy' -or
        [IO.File]::ReadAllText("$custom\AddOns\User.cs") -ne 'untouched') { throw 'Incorrect copy' }
    if (@(Get-ChildItem -LiteralPath $custom -Recurse -File).Count -ne 5) { throw 'Unexpected files copied' }
    $target = "$custom\AddOns\Shared.cs"
    [IO.File]::SetLastWriteTimeUtc($target, [datetime]'2001-01-01')
    & "$source\bridge.ps1" update -Bin $bin -Custom $custom
    if ([IO.File]::GetLastWriteTimeUtc($target).Year -ne 2001) { throw 'Rewrote identical file' }
    $copies = @(Get-ChildItem -LiteralPath "$source\build\backups" -Recurse -File)
    if ($copies.Count -ne 1 -or [IO.File]::ReadAllText($copies[0].FullName) -ne 'old') { throw 'Missing backup' }
    $rejected = $false
    try { & "$source\bridge.ps1" update -Bin $bin -Custom "$sandbox\missing" }
    catch { $rejected = $true }
    if (!$rejected -or (Test-Path -LiteralPath "$sandbox\missing")) { throw 'Accepted invalid Custom folder' }
    Write-Host 'NT8 update test passed.'
} finally {
    if (Test-Path -LiteralPath $sandbox) {
        $resolved = (Resolve-Path -LiteralPath $sandbox).Path
        if ((Split-Path -LiteralPath $resolved) -eq $build -and [IO.Path]::GetFileName($resolved) -match '^update-test-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
