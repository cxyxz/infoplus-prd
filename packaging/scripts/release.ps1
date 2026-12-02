param(
  [string]$SourceRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path,
  [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\dist')
)

$ErrorActionPreference = 'Stop'
$sourceRoot = [IO.Path]::GetFullPath($SourceRoot)
$outputDirectory = [IO.Path]::GetFullPath($OutputDirectory)
$package = Get-Content -LiteralPath (Join-Path $sourceRoot 'package.json') -Raw | ConvertFrom-Json
$stage = Join-Path $outputDirectory (".stage-" + [guid]::NewGuid().ToString('N'))

New-Item -ItemType Directory -Force -Path $stage, $outputDirectory | Out-Null

try {
  $runtime = Join-Path $stage 'runtime'
  $plugin = Join-Path $stage 'plugin'
  New-Item -ItemType Directory -Force -Path $runtime, $plugin | Out-Null

  foreach ($item in @('package.json', 'package-lock.json', 'src', 'scripts', 'config', 'README.md', 'CHANGELOG.md', 'docs', 'infoplus-prd.cmd', 'start-infoplus-chrome.ps1')) {
    Copy-Item -LiteralPath (Join-Path $sourceRoot $item) -Destination (Join-Path $runtime $item) -Recurse -Force
  }

  foreach ($manifest in @('plugin.json', '.codex-plugin\plugin.json')) {
    $manifestPath = Join-Path $sourceRoot (Join-Path 'packaging\plugin' $manifest)
    $manifestTarget = Join-Path $plugin $manifest
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $manifestTarget) | Out-Null
    Copy-Item -LiteralPath $manifestPath -Destination $manifestTarget -Force
  }
  $pluginSkill = Join-Path $plugin 'skills\infoplus-prd'
  New-Item -ItemType Directory -Force -Path $pluginSkill | Out-Null
  Copy-Item -Path (Join-Path $sourceRoot '.agents\skills\infoplus-prd\*') -Destination $pluginSkill -Force -Recurse

  $packageFiles = @(
    (Join-Path $stage 'plugin'),
    (Join-Path $stage 'runtime\package.json'),
    (Join-Path $stage 'runtime\package-lock.json'),
    (Join-Path $stage 'runtime\src'),
    (Join-Path $stage 'runtime\scripts'),
    (Join-Path $stage 'runtime\config'),
    (Join-Path $stage 'runtime\README.md'),
    (Join-Path $stage 'runtime\CHANGELOG.md'),
    (Join-Path $stage 'runtime\docs'),
    (Join-Path $stage 'runtime\infoplus-prd.cmd'),
    (Join-Path $stage 'runtime\start-infoplus-chrome.ps1')
  )

  $runtimeZip = Join-Path $outputDirectory "infoplus-prd-runtime-$($package.version).zip"
  $pluginZip = Join-Path $outputDirectory "infoplus-prd-plugin-$($package.version).zip"
  Compress-Archive -LiteralPath $packageFiles[1..($packageFiles.Count - 1)] -DestinationPath $runtimeZip -Force
  $pluginRoot = Join-Path $stage 'plugin'
  Compress-Archive -Path (Join-Path $pluginRoot '*') -DestinationPath $pluginZip -Force

  @{
    version = $package.version
    runtime = $runtimeZip
    plugin = $pluginZip
    marketplace = Join-Path $sourceRoot 'packaging\.agents\plugins\marketplace.json'
  } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $outputDirectory 'release.json') -Encoding UTF8

  Write-Host "Created $runtimeZip"
  Write-Host "Created $pluginZip"
} finally {
  Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
