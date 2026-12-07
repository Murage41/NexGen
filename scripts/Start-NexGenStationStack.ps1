param(
  [switch]$WithTunnel,
  # The way back: start NexGen as before #31 (backend under tsx watch, desktop
  # under vite preview and ngrok, all through concurrently). npm run station:classic:bg
  [switch]$Classic
)

$ErrorActionPreference = "Stop"

$Root = Resolve-Path (Join-Path $PSScriptRoot "..")
$Logs = Join-Path $Root "logs"
$LogFile = Join-Path $Logs "nexgen-station-stack.log"
$NgrokLog = Join-Path $Logs "nexgen-ngrok.log"
New-Item -ItemType Directory -Force -Path $Logs | Out-Null

function Test-PortListening {
  param([int]$Port)
  $connection = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -eq $Port } |
    Select-Object -First 1
  return $null -ne $connection
}

if (Test-PortListening -Port 3001) {
  Write-Host "NexGen backend already appears to be running on port 3001."
  Write-Host "Use scripts\Get-NexGenStatus.ps1 for details, or scripts\Stop-NexGenLocal.ps1 before restarting."
  exit 0
}

# Skip a second start within 2 minutes: the NexGen window (nexgen-start: link) and
# the sign-in task can both ask while NexGen is still starting, before the backend
# listens on 3001. npm run dev:stop clears this mark, so a manual restart works.
$StartMark = Join-Path $Logs "last-start.txt"
if ((Test-Path $StartMark) -and (((Get-Date) - (Get-Item $StartMark).LastWriteTime).TotalMinutes -lt 2)) {
  $skipped = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
  Add-Content -Path $LogFile -Value "`n[$skipped] Start skipped: NexGen was started less than 2 minutes ago."
  Write-Host "NexGen was started less than 2 minutes ago and is still starting."
  exit 0
}
Set-Content -Path $StartMark -Value (Get-Date -Format "yyyy-MM-dd HH:mm:ss")

# When the Cloudflare connector is installed as a Windows service, Windows keeps
# the remote link running, so NexGen no longer starts ngrok.
$cloudflare = Get-Service -Name "cloudflared" -ErrorAction SilentlyContinue
$useNgrok = $WithTunnel -and -not $cloudflare
$remoteLink = if ($cloudflare) { "Cloudflare (Windows service cloudflared: $($cloudflare.Status))" } elseif ($useNgrok) { "ngrok" } else { "none" }
$timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
  $npm = Get-Command npm -ErrorAction SilentlyContinue
}
if (-not $npm) {
  Add-Content -Path $LogFile -Value "`n[$timestamp] ERROR: npm was not found in PATH for user $env:USERDOMAIN\$env:USERNAME"
  throw "npm was not found in PATH."
}

Add-Content -Path $LogFile -Value "`n[$timestamp] Starting NexGen station stack as $env:USERDOMAIN\$env:USERNAME"
Add-Content -Path $LogFile -Value "Root: $Root"
Add-Content -Path $LogFile -Value "npm: $($npm.Source)"
Add-Content -Path $LogFile -Value "Remote link: $remoteLink"

# One program (#31): the compiled backend serves the API, the phone app and, on
# this PC only, the desktop screens on localhost:5173. About 400 MB less memory
# than the separate programs it replaces.
$BackendDir = Join-Path $Root "backend"
$Program = Join-Path $BackendDir "dist\index.js"
$node = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $node) { $node = Get-Command node -ErrorAction SilentlyContinue }

function Get-NewestSourceTime {
  (Get-ChildItem -Path (Join-Path $BackendDir "src") -Recurse -File |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1).LastWriteTime
}

function Test-ProgramCurrent {
  (Test-Path $Program) -and ((Get-Item $Program).LastWriteTime -ge (Get-NewestSourceTime))
}

if (-not $Classic -and -not $node) {
  Add-Content -Path $LogFile -Value "node was not found in PATH: starting the classic way."
  $Classic = $true
}

# After an update the backend must be built again (npm run build:backend); if
# that was missed, build it now so the program never runs older code.
if (-not $Classic -and -not (Test-ProgramCurrent)) {
  Add-Content -Path $LogFile -Value "Backend build is missing or older than the code: building it (about a minute)."
  $build = Start-Process -FilePath "cmd.exe" -ArgumentList "/c cd /d `"$BackendDir`" && npm run build >> `"$LogFile`" 2>&1" -WindowStyle Hidden -Wait -PassThru
  if (-not (Test-ProgramCurrent)) {
    Add-Content -Path $LogFile -Value "Build failed (exit code $($build.ExitCode)): starting the classic way."
    $Classic = $true
  }
}

if ($Classic) {
  $npmCommand = if ($useNgrok) { "npm run station:tunnel" } else { "npm run station" }
  Add-Content -Path $LogFile -Value "Command: $npmCommand"
  $cmdArgs = "/c cd /d `"$Root`" && $npmCommand >> `"$LogFile`" 2>&1"
  Start-Process -FilePath "cmd.exe" -ArgumentList $cmdArgs -WindowStyle Hidden
} else {
  if (-not (Test-Path (Join-Path $Root "desktop\dist\index.html"))) {
    Add-Content -Path $LogFile -Value "WARNING: desktop\dist is missing; run npm run build:desktop."
  }
  $programCommand = "`"$($node.Source)`" `"$Program`" --serve-desktop"
  Add-Content -Path $LogFile -Value "Command: $programCommand"
  # The backend reads backend\.env from its own folder, so it starts there.
  $cmdArgs = "/c cd /d `"$BackendDir`" && $programCommand >> `"$LogFile`" 2>&1"
  Start-Process -FilePath "cmd.exe" -ArgumentList $cmdArgs -WindowStyle Hidden
  if ($useNgrok) {
    Add-Content -Path $LogFile -Value "ngrok: ngrok start nexgen (log: $NgrokLog)"
    $ngrokArgs = "/c cd /d `"$Root`" && ngrok start nexgen >> `"$NgrokLog`" 2>&1"
    Start-Process -FilePath "cmd.exe" -ArgumentList $ngrokArgs -WindowStyle Hidden
  }
}

Write-Host "NexGen station stack started in the background."
Write-Host "Remote link: $remoteLink"
Write-Host "Log file: $LogFile"
Write-Host "Status: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\Get-NexGenStatus.ps1"
