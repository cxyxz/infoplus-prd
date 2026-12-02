param(
  [Parameter(Mandatory = $true)][string]$PackageUrl,
  [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'InfoPlusPRD'),
  [string]$Version,
  [switch]$Force,
  [switch]$SkipDependencies
)

$ErrorActionPreference = 'Stop'
$installRoot = [IO.Path]::GetFullPath($InstallRoot)
$versionsRoot = Join-Path $installRoot 'versions'
$currentPath = Join-Path $installRoot 'current'
$manifestPath = Join-Path $installRoot 'install.json'
$tempRoot = Join-Path $installRoot '.tmp'

function Read-VersionFromPackage([string]$Directory) {
  $packageJson = Join-Path $Directory 'package.json'
  if (-not (Test-Path -LiteralPath $packageJson)) { throw '发布包缺少 package.json。' }
  return (Get-Content -LiteralPath $packageJson -Raw | ConvertFrom-Json).version
}

function Assert-Version([string]$Value) {
  if ($Value -notmatch '^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$') { throw "非法版本号：$Value" }
}

function Invoke-Download([string]$Url, [string]$Destination) {
  if ($Url -match '^https?://') {
    Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Destination -TimeoutSec 300
    return
  }
  Copy-Item -LiteralPath ([IO.Path]::GetFullPath($Url)) -Destination $Destination -Force
}

function Expand-Package([string]$Archive, [string]$Destination) {
  if ($Archive.EndsWith('.zip', [StringComparison]::OrdinalIgnoreCase)) {
    Expand-Archive -LiteralPath $Archive -DestinationPath $Destination -Force
    $entries = @(Get-ChildItem -LiteralPath $Destination -Force)
    if ($entries.Count -eq 1 -and $entries[0].PSIsContainer -and
        (Test-Path -LiteralPath (Join-Path $entries[0].FullName 'package.json'))) {
      Move-Item -LiteralPath (Join-Path $entries[0].FullName '*') -Destination $Destination -Force
      Remove-Item -LiteralPath $entries[0].FullName -Recurse -Force
    }
    return
  }
  if ($Archive.EndsWith('.tar.gz', [StringComparison]::OrdinalIgnoreCase) -or
      $Archive.EndsWith('.tgz', [StringComparison]::OrdinalIgnoreCase)) {
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    & tar.exe -xzf $Archive -C $Destination --strip-components=1
    if ($LASTEXITCODE -ne 0) { throw '解压 tar.gz 发布包失败。' }
    return
  }
  throw '发布包必须是 .zip、.tar.gz 或 .tgz。'
}

function New-VersionLink([string]$Link, [string]$Target, [switch]$ForceSwitch) {
  if (Test-Path -LiteralPath $Link) {
    $item = Get-Item -LiteralPath $Link -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      Remove-Item -LiteralPath $Link -Force -Recurse
    } elseif (-not $ForceSwitch) {
      throw "$Link 已存在且不是符号链接；加 -Force 才允许替换。"
    } else {
      Remove-Item -LiteralPath $Link -Force -Recurse
    }
  }
  try {
    New-Item -ItemType SymbolicLink -Path $Link -Target $Target -ErrorAction Stop | Out-Null
    return
  } catch {
    $pointerPath = "$Link.path"
    [IO.Path]::GetFullPath($Target) | Set-Content -LiteralPath $pointerPath -Encoding UTF8
    Write-Warning "无法创建符号链接，已写入 $pointerPath 作为稳定入口。"
  }
}

New-Item -ItemType Directory -Force -Path $versionsRoot, $tempRoot | Out-Null
$staging = Join-Path $tempRoot ("stage-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $staging | Out-Null

try {
  $archiveName = [IO.Path]::GetFileName($PackageUrl)
  if (-not $archiveName -or $archiveName -eq $PackageUrl) { $archiveName = 'infoplus-prd-package.zip' }
  $archive = Join-Path $staging $archiveName
  Invoke-Download $PackageUrl $archive
  $expanded = Join-Path $staging 'expanded'
  Expand-Package $archive $expanded

  $detectedVersion = Read-VersionFromPackage $expanded
  if ($Version -and $Version -ne $detectedVersion) {
    throw "请求版本 $Version 与发布包版本 $detectedVersion 不一致。"
  }
  Assert-Version $detectedVersion

  $target = Join-Path $versionsRoot $detectedVersion
  Copy-Item -LiteralPath $expanded -Destination $target -Force -Recurse
  $packageJson = Join-Path $target 'package.json'
  if (-not (Test-Path -LiteralPath $packageJson)) { throw '安装后的 runtime 缺少 package.json。' }
  $package = Get-Content -LiteralPath $packageJson -Raw | ConvertFrom-Json
  if ($package.name -ne 'infoplus-prd') { throw '发布包 package.name 不是 infoplus-prd。' }
  if (-not $package.dependencies -or -not $package.dependencies.PSObject.Properties.Count) {
    throw '发布包缺少 dependencies，拒绝安装不可移植的 runtime。'
  }

  if ($SkipDependencies) {
    $node = 'node'
  } else {
    $node = (Get-Command node -ErrorAction Stop).Source
    $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
    Push-Location $target
    try {
      & $npm ci --omit=dev --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { throw 'npm ci 安装依赖失败。' }
    } finally {
      Pop-Location
    }
  }

  $previousTarget = $null
  $previousPointer = $null
  $pointerPath = "$currentPath.path"
  if (Test-Path -LiteralPath $currentPath) {
    $item = Get-Item -LiteralPath $currentPath -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
      $previousTarget = $item.Target
    }
  }
  if (Test-Path -LiteralPath $pointerPath) {
    $previousPointer = (Get-Content -LiteralPath $pointerPath -Raw).Trim()
  }

  try {
    New-VersionLink $currentPath $target -ForceSwitch:$Force
    $manifest = [ordered]@{
      name = 'infoplus-prd'
      version = $detectedVersion
      installedAt = (Get-Date).ToUniversalTime().ToString('o')
      packageUrl = $PackageUrl
      node = $node
      runtimePath = $target
    }
    $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $target 'INFOPLUS_PRD_HOME.txt') -Value $target -Encoding UTF8
  } catch {
    if ($previousTarget) {
      Remove-Item -LiteralPath $currentPath -Force -Recurse -ErrorAction SilentlyContinue
      New-VersionLink $currentPath $previousTarget -ForceSwitch
    } elseif ($previousPointer) {
      Set-Content -LiteralPath $pointerPath -Value $previousPointer -Encoding UTF8
    }
    throw
  }

  Write-Host "InfoPlus PRD $detectedVersion installed at $currentPath"
} finally {
  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
}
