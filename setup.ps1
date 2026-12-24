# Meowtube - one-shot setup for Windows
# Installs / checks the essentials: Node.js, npm packages, ffmpeg, yt-dlp,
# Python, spotdl and Deno (the JavaScript runtime yt-dlp needs for YouTube).
# Run it from the repo folder: double-click Setup.bat  (or: right-click > Run with PowerShell)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$root = $PSScriptRoot
if (-not $root) { $root = Split-Path -Parent $MyInvocation.MyCommand.Path }
$script:okCount = 0
$script:warnCount = 0

function Write-Step([string]$msg) { Write-Host ""; Write-Host "==> $msg" -ForegroundColor Cyan }
function Write-Ok([string]$msg) { Write-Host "    [OK] $msg" -ForegroundColor Green; $script:okCount++ }
function Write-Warn([string]$msg) { Write-Host "    [!!] $msg" -ForegroundColor Yellow; $script:warnCount++ }

# Re-read PATH after winget / installers changed it, and make sure ~\.spotdl is visible
function Refresh-Path {
  $parts = @()
  $parts += [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $parts += [Environment]::GetEnvironmentVariable('Path', 'User')
  if ($env:USERPROFILE) {
    $spotdlDir = Join-Path $env:USERPROFILE '.spotdl'
    $list = ($parts -join ';')
    if ($list -notmatch [regex]::Escape($spotdlDir)) { $parts += $spotdlDir }
  }
  $env:Path = (@($parts) | Where-Object { $_ }) -join ';'
}

function Has-Command([string]$name) {
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}

function Install-Winget([string]$id, [string]$label) {
  if (-not (Has-Command 'winget')) {
    Write-Warn "winget is not available on this PC - install $label manually, then run Setup again"
    return $false
  }
  Write-Host "    installing $label with winget ($id) ... this can take a few minutes"
  & winget install --id $id --exact --source winget --accept-package-agreements --accept-source-agreements --silent --disable-interactivity 2>&1 | Out-Host
  Refresh-Path
  return ($LASTEXITCODE -eq 0)
}

function Test-Python {
  try {
    $out = & python -c "import sys; print(sys.version_info[0])" 2>$null
    return ($LASTEXITCODE -eq 0 -and ("$out".Trim() -match '^\d+$'))
  } catch { return $false }
}

Write-Host "Meowtube setup" -ForegroundColor Magenta
Write-Host "Folder: $root"
Refresh-Path

# ---------------------------------------------------------------- Node.js
Write-Step 'Node.js (20 or newer)'
$needNode = $true
if (Has-Command 'node') {
  try {
    $nv = ((& node -v) 2>$null) -replace '^v', ''
    if ([int]($nv.Split('.')[0]) -ge 20) { $needNode = $false; Write-Ok "Node.js v$nv is already installed" }
    else { Write-Host "    found Node.js v$nv (too old), upgrading to the LTS version ..." }
  } catch {}
}
if ($needNode) {
  [void](Install-Winget 'OpenJS.NodeJS.LTS' 'Node.js LTS')
  if (Has-Command 'node') { Write-Ok "Node.js $(& node -v) installed" }
  else { Write-Warn 'Node.js was not found after installing - close this window and run Setup.bat again' }
}

# ---------------------------------------------------------------- npm packages
Write-Step 'npm packages (express, multer, discord-rpc, electron, ...)'
if ((Has-Command 'node') -and (Has-Command 'npm.cmd')) {
  Push-Location $root
  & npm.cmd install --no-audit --no-fund 2>&1 | Out-Host
  $npmCode = $LASTEXITCODE
  Pop-Location
  if ($npmCode -eq 0) { Write-Ok 'npm install finished' }
  else { Write-Warn "npm install failed (exit code $npmCode) - open a terminal in this folder and run: npm install" }
} else {
  Write-Warn 'skipped npm install because Node.js / npm is missing'
}

# ---------------------------------------------------------------- ffmpeg
Write-Step 'ffmpeg + ffprobe (thumbnails, merging audio + video, MP3)'
if ((Has-Command 'ffmpeg') -and (Has-Command 'ffprobe')) {
  Write-Ok 'ffmpeg and ffprobe are already installed'
} else {
  [void](Install-Winget 'yt-dlp.FFmpeg' 'ffmpeg')
  if ((Has-Command 'ffmpeg') -and (Has-Command 'ffprobe')) { Write-Ok 'ffmpeg and ffprobe installed' }
  else { Write-Warn 'ffmpeg was not found after installing - install it manually and add it to PATH' }
}

# ---------------------------------------------------------------- yt-dlp
Write-Step 'yt-dlp (YouTube downloads)'
$haveYt = $false
if (Has-Command 'yt-dlp') {
  $haveYt = $true
  Write-Ok "yt-dlp $((& yt-dlp --version) 2>$null | Select-Object -First 1) is already installed"
  $ver = [string]((& yt-dlp --version) 2>$null | Select-Object -First 1)
  if ($ver -match '^(20\d\d)\.(\d\d)\.') {
    $year = [int]$Matches[1]; $month = [int]$Matches[2]
    if ($year -lt 2026 -or ($year -eq 2026 -and $month -lt 11)) {
      Write-Host "    yt-dlp $ver is older than Nov 2026 and can fail on YouTube - updating with winget ..."
      [void](Install-Winget 'yt-dlp.yt-dlp' 'yt-dlp')
    }
  }
} else {
  [void](Install-Winget 'yt-dlp.yt-dlp' 'yt-dlp')
  if (Has-Command 'yt-dlp') { $haveYt = $true; Write-Ok "yt-dlp $((& yt-dlp --version) 2>$null | Select-Object -First 1) installed" }
  else { Write-Warn 'yt-dlp was not found after installing - install it manually (winget install yt-dlp)' }
}

# ---------------------------------------------------------------- Python
Write-Step 'Python (needed by spotdl)'
$havePy = Test-Python
if ($havePy) {
  Write-Ok "Python is already installed ($((& python --version) 2>$null))"
} else {
  Write-Host '    installing Python 3.12 ...'
  if (Has-Command 'winget') {
    & winget install --id Python.Python.3.12 --exact --source winget --accept-package-agreements --accept-source-agreements --silent --disable-interactivity 2>&1 | Out-Host
    Refresh-Path
  }
  $havePy = Test-Python
  if ($havePy) { Write-Ok "Python installed ($((& python --version) 2>$null))" }
  else { Write-Warn 'Python is missing - install it from https://www.python.org/downloads/ (tick "Add python.exe to PATH") and run Setup again' }
}

# ---------------------------------------------------------------- spotdl
Write-Step 'spotdl (Spotify downloads)'
$haveSpotdl = $false
if (Has-Command 'spotdl') { $haveSpotdl = $true }
elseif ($havePy) {
  try { & python -m spotdl --version *> $null; if ($LASTEXITCODE -eq 0) { $haveSpotdl = $true } } catch {}
}
if ($haveSpotdl) {
  Write-Ok "spotdl $((& python -m spotdl --version) 2>$null | Select-Object -First 1) is already installed"
} elseif ($havePy) {
  Write-Host '    installing spotdl + yt-dlp + yt-dlp-ejs for Python (pip --user) ...'
  & python -m pip install --user --upgrade spotdl yt-dlp yt-dlp-ejs 2>&1 | Out-Host
  Refresh-Path
  try { & python -m spotdl --version *> $null; if ($LASTEXITCODE -eq 0) { $haveSpotdl = $true } } catch {}
  if ($haveSpotdl) { Write-Ok 'spotdl installed' }
  else { Write-Warn 'spotdl install failed - open a terminal and run: python -m pip install --user spotdl' }
} else {
  Write-Warn 'skipped spotdl because Python is missing'
}

# ---------------------------------------------------------------- Deno
Write-Step 'Deno (JavaScript runtime yt-dlp needs for YouTube)'
$denoLocal = if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.spotdl\deno.exe' } else { '' }
if ((Has-Command 'deno') -or ($denoLocal -and (Test-Path $denoLocal))) {
  Write-Ok 'Deno is already installed'
} elseif ($havePy) {
  Write-Host '    downloading Deno through spotdl (spotdl --download-deno) ...'
  & python -m spotdl --download-deno 2>&1 | Out-Host
  if ($denoLocal -and (Test-Path $denoLocal)) { Write-Ok "Deno installed to $denoLocal" }
  elseif (Has-Command 'deno') { Write-Ok 'Deno installed' }
  else { Write-Warn 'Deno download failed - run  spotdl --download-deno  manually, or install Deno from https://deno.com/' }
} else {
  Write-Warn 'skipped Deno because Python / spotdl is missing'
}

# ---------------------------------------------------------------- summary
Refresh-Path
Write-Host ''
Write-Host '----------------------------------------------------------------' -ForegroundColor DarkGray
if ($script:warnCount -eq 0) {
  Write-Host "Setup complete - everything is ready ($($script:okCount) checks passed)." -ForegroundColor Green
} else {
  Write-Host "Setup finished with $($script:warnCount) warning(s) - see [!!] lines above." -ForegroundColor Yellow
}
Write-Host ''
Write-Host 'Start Meowtube:'
Write-Host '  npm start        ->  web UI at http://localhost:3000'
Write-Host '  npm run app      ->  desktop window (Electron)'
Write-Host '  RunMeFirest.bat  ->  adds a Start Menu shortcut'
if ($script:warnCount -gt 0) { exit 1 } else { exit 0 }
