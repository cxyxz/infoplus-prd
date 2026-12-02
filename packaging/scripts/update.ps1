param(
  [string]$PackageUrl,
  [string]$VersionUrl,
  [string]$GitHubRepo,
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'InfoPlusPRD'),
  [string]$Version,
  [switch]$Check
)

$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'install.ps1'
$manifestPath = Join-Path $InstallRoot 'install.json'

if (-not (Test-Path -LiteralPath $manifestPath)) { throw '未找到已安装的 InfoPlus PRD runtime，请先安装。' }
$current = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

function Get-Feed([string]$Url) {
  if ($Url -match '^https?://') {
    return Invoke-RestMethod -Uri $Url -TimeoutSec 30 -Headers @{ 'User-Agent' = 'infoplus-prd-updater' }
  }
  return Get-Content -LiteralPath ([IO.Path]::GetFullPath($Url)) -Raw | ConvertFrom-Json
}

if (-not $PackageUrl) {
  if ($VersionUrl) {
    $feed = Get-Feed $VersionUrl
    if (-not $feed.version -or -not $feed.url) { throw 'version.json 缺少 version 或 url。' }
    $Version = $feed.version
    $PackageUrl = $feed.url
  } elseif ($GitHubRepo) {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$GitHubRepo/releases/latest" -TimeoutSec 30 -Headers @{ 'User-Agent' = 'infoplus-prd-updater' }
    $Version = $release.tag_name -replace '^v', ''
    $expected = "infoplus-prd-runtime-$Version.zip"
    $asset = @($release.assets | Where-Object { $_.name -eq $expected })[0]
    if (-not $asset) { throw "最新版本 $Version 中没有找到 $expected。" }
    $PackageUrl = $asset.browser_download_url
  } else {
    throw '请提供 PackageUrl、VersionUrl 或 GitHubRepo 之一。'
  }
}

if ($Check) {
  $state = if ($Version -eq $current.version) { 'up-to-date' } else { 'update-available' }
  [ordered]@{
    current = $current.version
    available = $Version
    state = $state
    packageUrl = $PackageUrl
  } | ConvertTo-Json
  exit 0
}

if ($Version -and $Version -eq $current.version) {
  Write-Host "Already on $($current.version)"
  exit 0
}

& $installer -PackageUrl $PackageUrl -InstallRoot $InstallRoot -Version $Version
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$updated = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
Write-Host "Updated $($current.version) -> $($updated.version)"
