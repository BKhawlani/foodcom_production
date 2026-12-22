$env:FOODCOM_CMS_E2E = '1'
$candidates = @(
  "$env:LOCALAPPDATA\ms-playwright\chromium_headless_shell-1228\chrome-headless-shell-win64\chrome-headless-shell.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$browser = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $browser) { Write-Error 'No local Chromium, Chrome, or Edge executable is available.'; exit 2 }
$env:FOODCOM_CHROMIUM_PATH = $browser
Set-Location (Join-Path $PSScriptRoot '..')
rtk npm run test:e2e -- --grep 'publishing requires confirmation'
exit $LASTEXITCODE
