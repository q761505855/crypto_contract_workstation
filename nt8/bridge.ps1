param(
    [ValidateSet('test','demo','compile','install','update')] [string]$Action = 'test',
    [string]$Bin,
    [string]$Custom
)
$ErrorActionPreference = 'Stop'

function Find-Nt8Bin {
    if ($Bin) {
        $candidates = @($Bin)
    } else {
        $candidates = @(
            foreach ($process in Get-Process -Name NinjaTrader -ErrorAction SilentlyContinue) {
                if ($process.Path) { Split-Path -LiteralPath $process.Path }
            }
            foreach ($base in 'HKCU:\SOFTWARE','HKLM:\SOFTWARE','HKLM:\SOFTWARE\WOW6432Node') {
                foreach ($product in 'NinjaTrader 8','NinjaTrader') {
                    $key = "$base\NinjaTrader, LLC\$product"
                    $root = (Get-ItemProperty -LiteralPath $key -Name InstallDir -ErrorAction SilentlyContinue).InstallDir
                    if ($root) { [IO.Path]::Combine($root, 'bin') }
                }
            }
            foreach ($programs in $env:ProgramW6432,$env:ProgramFiles,[Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) {
                if ($programs) { Join-Path $programs 'NinjaTrader 8\bin' }
            }
        )
    }
    foreach ($path in $candidates) {
        if ((Test-Path -LiteralPath ([IO.Path]::Combine($path,'NinjaTrader.exe')) -PathType Leaf) -and
            (Test-Path -LiteralPath ([IO.Path]::Combine($path,'NinjaTrader.Core.dll')) -PathType Leaf)) {
            return (Get-Item -LiteralPath $path).FullName
        }
    }
    throw '未找到 NT8 安装目录。请启动 NinjaTrader 8 后重试，或用 -Bin 指定包含 NinjaTrader.exe 的 bin 目录。'
}

function Get-NinjaScriptSources([string]$Directory) {
    foreach ($entry in Get-ChildItem -LiteralPath $Directory) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
        if ($entry.PSIsContainer) {
            if ($entry.Name -notin 'build','bin','obj','test','tests','node_modules' -and !$entry.Name.StartsWith('.')) {
                Get-NinjaScriptSources $entry.FullName
            }
        } elseif ($entry.Extension -eq '.cs') {
            $entry
        }
    }
}

function Get-Nt8SourceHash([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { [BitConverter]::ToString($sha.ComputeHash($stream)) }
    finally { $stream.Dispose(); $sha.Dispose() }
}

function Update-NinjaScriptSources {
    if (!$Custom) {
        $documents = [Environment]::GetFolderPath('MyDocuments')
        if (!$documents) { throw '未找到当前用户的 Windows 文档目录。可用 -Custom 指定 NT8 的 bin\Custom 目录。' }
        $Custom = Join-Path $documents 'NinjaTrader 8\bin\Custom'
    }
    if (!(Test-Path -LiteralPath (Join-Path $Custom 'AddOns') -PathType Container) -or
        !(Test-Path -LiteralPath (Join-Path $Custom 'NinjaTrader.Custom.csproj') -PathType Leaf)) {
        throw "未找到有效的 NinjaScript 目录 $Custom 。请先运行一次 NT8，或用 -Custom 指定其 bin\Custom 目录。"
    }
    $destination = (Get-Item -LiteralPath $Custom).FullName.TrimEnd('\')
    Write-Host "源码目录  $PSScriptRoot"
    Write-Host "目标目录  $destination"
    $backup = Join-Path $build ('backups\' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    $sources = @(Get-NinjaScriptSources $PSScriptRoot)
    if (!$sources.Count) { throw '未找到要更新的 NinjaScript 源码。' }
    $added = $replaced = $unchanged = 0

    # Prepare backups before the first overwrite.
    $changes = foreach ($file in $sources) {
        $relative = $file.FullName.Substring($PSScriptRoot.Length + 1)
        $target = $destination
        foreach ($part in $relative.Split('\')) {
            $target = Join-Path $target $part
            if ((Test-Path -LiteralPath $target) -and ((Get-Item -LiteralPath $target -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
                throw "目标路径包含链接，已停止更新 $target"
            }
        }
        $hash = Get-Nt8SourceHash $file.FullName
        if (Test-Path -LiteralPath $target) {
            if (!(Test-Path -LiteralPath $target -PathType Leaf)) { throw "目标不是文件 $target" }
            $oldHash = Get-Nt8SourceHash $target
            if ($oldHash -eq $hash) { $unchanged++; continue }
            $saved = Join-Path $backup "$relative.bak"
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($saved))
            [IO.File]::Copy($target, $saved, $false)
            if ((Get-Nt8SourceHash $saved) -ne $oldHash) { throw "备份校验失败 $saved" }
            $replaced++
        } else {
            $added++
        }
        [pscustomobject]@{ Source = $file.FullName; Target = $target; Hash = $hash; Relative = $relative }
    }
    if ($replaced) { Write-Host "备份目录  $backup" }
    foreach ($item in $changes) {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($item.Target))
        [IO.File]::Copy($item.Source, $item.Target, $true)
        if ((Get-Nt8SourceHash $item.Target) -ne $item.Hash) { throw "复制后校验失败 $($item.Target)" }
        Write-Host "  $($item.Relative)"
    }
    Write-Host "源码同步完成。新增 $added，更新 $replaced，未变化 $unchanged。"
    Write-Host '请在 NT8 控制中心打开「新建 → NinjaScript 编辑器」，按 F5 编译。'
}

$framework = "$env:windir\Microsoft.NET\Framework64\v4.0.30319"
$build = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Path $build -Force | Out-Null
$gateway = Join-Path $PSScriptRoot 'AddOns\WorkstationGateway.cs'
$plugin = "$PSScriptRoot\AddOns\WorkstationBridge.cs","$PSScriptRoot\AddOns\WorkstationTrading.cs"
if ($Action -in 'test','demo') {
    $exe = Join-Path $build 'Synthetic.exe'
    if (-not (Test-Path $exe) -or (Get-Item $exe).LastWriteTime -lt (Get-Item $gateway,"$PSScriptRoot\tests\Synthetic.cs" | Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime) {
        & "$framework\csc.exe" /nologo /r:System.Web.Extensions.dll /out:$exe $gateway "$PSScriptRoot\tests\Synthetic.cs"
        if ($LASTEXITCODE) { throw 'Synthetic build failed' }
    }
    & $exe $Action
    if ($LASTEXITCODE) { throw 'Synthetic run failed' }
    return
}
$Bin = Find-Nt8Bin
Write-Host "NT8 程序  $Bin"
if ($Action -eq 'update') {
    Update-NinjaScriptSources
    return
}
& "$framework\csc.exe" /nologo /target:library /r:System.Xaml.dll /out:"$build\WorkstationBridge.dll" /r:System.Web.Extensions.dll /r:"$Bin\NinjaTrader.Core.dll" /r:"$Bin\NinjaTrader.Gui.dll" /r:"$framework\WPF\WindowsBase.dll" /r:"$framework\WPF\PresentationFramework.dll" /r:"$framework\WPF\PresentationCore.dll" $gateway $plugin
if ($LASTEXITCODE) { throw 'AddOn build failed' }
Write-Output 'AddOn compiled successfully.'
if ($Action -eq 'install') { Update-NinjaScriptSources }
