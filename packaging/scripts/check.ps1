param(
  [Parameter(Mandatory = $true)][string]$InstallRoot
)

$ErrorActionPreference = 'Stop'
$manifestPath = Join-Path $InstallRoot 'install.json'

if (-not (Test-Path -LiteralPath $manifestPath)) { throw 'install.json 不存在。' }
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
$currentPath = if ($manifest.runtimePath) { $manifest.runtimePath } else { Join-Path $InstallRoot 'current' }
if (-not (Test-Path -LiteralPath $currentPath)) { throw 'runtimePath 不存在。' }
$packageJson = Join-Path $currentPath 'package.json'
if (-not (Test-Path -LiteralPath $packageJson)) { throw 'current 指向的 runtime 缺少 package.json。' }
$package = Get-Content -LiteralPath $packageJson -Raw | ConvertFrom-Json

if ($package.name -ne 'infoplus-prd') { throw 'current 指向的 package.name 不正确。' }
if ($package.version -ne $manifest.version) { throw 'install.json 与 runtime 版本不一致。' }
if (-not (Test-Path -LiteralPath (Join-Path $currentPath 'src\cli.mjs'))) { throw 'CLI 入口缺失。' }

Write-Host "OK $($manifest.version) -> $currentPath"
