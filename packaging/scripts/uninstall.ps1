param(
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'InfoPlusPRD'),
  [switch]$PurgeVersions,
  [switch]$PurgeData
)

$ErrorActionPreference = 'Stop'
$installRoot = [IO.Path]::GetFullPath($InstallRoot)
$currentPath = Join-Path $installRoot 'current'
$pointerPath = "$currentPath.path"
$manifestPath = Join-Path $installRoot 'install.json'

if (Test-Path -LiteralPath $currentPath) {
  $item = Get-Item -LiteralPath $currentPath -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    Remove-Item -LiteralPath $currentPath -Force
  } else {
    throw "$currentPath 不是符号链接；为避免误删，$InstallRoot 未自动清理。"
  }
}

Remove-Item -LiteralPath $manifestPath -Force -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $pointerPath -Force -ErrorAction SilentlyContinue
$tempPath = Join-Path $installRoot '.tmp'
Remove-Item -LiteralPath $tempPath -Recurse -Force -ErrorAction SilentlyContinue

if ($PurgeVersions) {
  Remove-Item -LiteralPath (Join-Path $installRoot 'versions') -Recurse -Force -ErrorAction SilentlyContinue
}
if ($PurgeData) {
  Remove-Item -LiteralPath (Join-Path $installRoot 'data') -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath (Join-Path $installRoot 'chrome-profile') -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host 'InfoPlus PRD runtime uninstalled. Skills installed by Codex are managed separately.'
