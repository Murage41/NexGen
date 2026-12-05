# Removes the nexgen-start: link type (see Install-NexGenStartLink.ps1). The NexGen
# window then only waits for NexGen; the sign-in start-up task is unchanged.
$ErrorActionPreference = "Stop"

$Key = "HKCU:\Software\Classes\nexgen-start"
if (Test-Path $Key) {
  Remove-Item -Path $Key -Recurse -Force
  Write-Host "Removed the NexGen start link."
} else {
  Write-Host "No NexGen start link found."
}
