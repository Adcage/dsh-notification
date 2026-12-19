<#
.SYNOPSIS
  在仓库内隔离目录 .dev-home/<dsh-version>/ 中创建测试 profile 并安装本地打包产物，不触碰日常 DSH 配置。
.EXAMPLE
  pwsh -File scripts/dev-profile.ps1
  pwsh -File scripts/dev-profile.ps1 -Tarball dist/dsh-notification-0.1.0-alpha.1.tgz -Clean
  pwsh -File scripts/dev-profile.ps1 -StartServer -Port 0
#>
[CmdletBinding()]
param(
  [string]$ProfileName = 'web-dev',
  [string]$Tarball = '',
  [switch]$Clean,
  [switch]$StartServer,
  [int]$Port = 0
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$dshVersion = (& dsh --version).Trim()
if ([string]::IsNullOrWhiteSpace($dshVersion)) {
  throw 'Unable to detect dsh CLI version.'
}

$devHomeRoot = Join-Path $repoRoot '.dev-home'
$safeVersion = $dshVersion -replace '[^0-9A-Za-z._-]', '_'
$isolatedHome = Join-Path $devHomeRoot $safeVersion

# 安全围栏：隔离目录必须严格位于仓库 .dev-home/ 内，绝不触碰日常用户配置
$fullDevRoot = [System.IO.Path]::GetFullPath($devHomeRoot)
$fullIsolated = [System.IO.Path]::GetFullPath($isolatedHome)
if (-not $fullIsolated.StartsWith($fullDevRoot + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw 'Safety check failed: isolated DSH_HOME must reside inside .dev-home/.'
}

if ([string]::IsNullOrWhiteSpace($Tarball)) {
  $pkg = Get-Content (Join-Path $repoRoot 'package.json') -Raw | ConvertFrom-Json
  $packName = $pkg.name -replace '^@', '' -replace '/', '-'
  $Tarball = Join-Path $repoRoot ("dist/$packName-$($pkg.version).tgz")
}
$tarballPath = (Resolve-Path $Tarball).Path
$tarballHash = (Get-FileHash -LiteralPath $tarballPath -Algorithm SHA256).Hash

Write-Output "Target DSH version : $dshVersion"
Write-Output "Isolated DSH_HOME  : .dev-home/$safeVersion"
Write-Output "Profile name       : $ProfileName"
Write-Output "Tarball            : $(Split-Path -Leaf $tarballPath)"
Write-Output "Tarball SHA-256    : $tarballHash"

function Invoke-IsolatedDsh {
  param([string[]]$DshArgs)
  $saved = @{}
  $varsToClear = @('DSH_HOME', 'DSH_PROFILE', 'DSH_WEB_URL', 'DSH_SESSION_ID')
  foreach ($v in $varsToClear) {
    $saved[$v] = [Environment]::GetEnvironmentVariable($v, 'Process')
    [Environment]::SetEnvironmentVariable($v, $null, 'Process')
  }
  try {
    [Environment]::SetEnvironmentVariable('DSH_HOME', $fullIsolated, 'Process')
    & dsh @DshArgs
    if ($LASTEXITCODE -ne 0) {
      throw "dsh exited with code $LASTEXITCODE (args: $($DshArgs -join ' '))"
    }
  } finally {
    foreach ($v in $varsToClear) {
      [Environment]::SetEnvironmentVariable($v, $saved[$v], 'Process')
    }
  }
}

if ($Clean -and (Test-Path -LiteralPath $fullIsolated)) {
  Remove-Item -LiteralPath $fullIsolated -Recurse -Force
}
New-Item -ItemType Directory -Path $fullIsolated -Force | Out-Null

# 1. 基于官方默认 web 模板初始化隔离 profile（仅在尚未创建时）
$profileDir = Join-Path $fullIsolated "profiles\$ProfileName"
if (-not (Test-Path -LiteralPath $profileDir)) {
  Invoke-IsolatedDsh @($ProfileName, '--from-default-profile', 'web', '--dump-config') | Out-Null
}

# 2. 通过原生插件管理命令安装确切本地压缩包
Invoke-IsolatedDsh @('plugin', '--profile', $ProfileName, 'add', $tarballPath)

# 3. 导出组合后的配置并核实插件行存在
$composed = Invoke-IsolatedDsh @('--profile', $ProfileName, '--dump-config')
$matched = $composed | Select-String -Pattern 'id:\s*dsh-notification' -Context 0, 2
if (-not $matched) {
  throw 'Composed profile config does not contain row id: dsh-notification'
}

Write-Output 'Verified composed row:'
$matched | ForEach-Object { Write-Output $_.ToString() }

if ($StartServer) {
  Write-Output "Starting isolated DSH web server on 127.0.0.1:$Port (Ctrl+C to stop)..."
  Invoke-IsolatedDsh @('--profile', $ProfileName, '--host', '127.0.0.1', '--port', "$Port", '--no-open')
}
