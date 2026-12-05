# Lets the NexGen window start NexGen when it isn't running (owner, 2026-12-05).
# Registers a Windows link type, nexgen-start:, for this Windows user only (no
# administrator needed). Opening it runs Start-NexGenStationStack.ps1, which does
# nothing if NexGen is already running or was started less than 2 minutes ago.
# The link's own text is never passed to the script, so a web page can only ask
# for NexGen to be started, nothing else. Chrome asks once before opening it.
# Way back: scripts\Uninstall-NexGenStartLink.ps1 (npm run startlink:uninstall).
param(
  [switch]$WithTunnel = $true
)

$ErrorActionPreference = "Stop"

$Root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$StartScript = Join-Path $Root "scripts\Start-NexGenStationStack.ps1"
$PowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$TunnelArg = if ($WithTunnel) { " -WithTunnel" } else { "" }
$Key = "HKCU:\Software\Classes\nexgen-start"

$command = "`"$PowerShell`" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$StartScript`"$TunnelArg"

# Each key is created in order; -Force replaces an earlier copy of the link.
New-Item -Path $Key -Value "URL:NexGen start" -Force | Out-Null
New-ItemProperty -Path $Key -Name "URL Protocol" -Value "" -PropertyType String -Force | Out-Null
New-Item -Path "$Key\shell" -Force | Out-Null
New-Item -Path "$Key\shell\open" -Force | Out-Null
New-Item -Path "$Key\shell\open\command" -Value $command -Force | Out-Null

Write-Host "Installed the NexGen start link for $env:USERNAME."
Write-Host "Opening nexgen-start: runs: $command"
