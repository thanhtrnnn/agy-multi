<#
agy-multi setup for Windows (native). Safe to re-run.
  .\setup.ps1                        install tools + extension
  .\setup.ps1 -Profiles 2,3,4        also create agy-2, agy-3, agy-4
  .\setup.ps1 -NoExtension           skip the VSCode extension
  .\setup.ps1 -Uninstall             remove launchers and tools (saved logins stay in %LOCALAPPDATA%\agy-multi)
Native Windows runs ONE profile at a time (agy's login slot in Credential Manager is shared).
To run several accounts at once, use WSL and ./setup.sh inside it instead.
If scripts are blocked: powershell -ExecutionPolicy Bypass -File .\setup.ps1
#>
param([string[]]$Profiles = @(), [switch]$NoExtension, [switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$Profiles = @($Profiles | ForEach-Object { $_ -split '[,\s]+' } | Where-Object { $_ })  # -File passes "2,3,4" as one string
$OnWindows = [Environment]::OSVersion.Platform -eq 'Win32NT'
$Repo = $PSScriptRoot
$Bin = Join-Path $HOME '.local\bin'
$State = Join-Path $env:LOCALAPPDATA 'agy-multi'
function Say($m) { Write-Host "==> $m" -ForegroundColor Cyan }

if ($Uninstall) {
  & (Join-Path $Bin 'agy-multi.ps1') restore 2>$null
  Get-ChildItem (Join-Path $Bin 'agy-*.cmd') -ErrorAction SilentlyContinue | Where-Object { (Get-Content $_.FullName -Raw) -match 'agy-multi.ps1' } | Remove-Item
  Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $Bin 'agy-multi.ps1'), (Join-Path $Bin 'agy-multi.cmd')
  Say "removed. Saved logins remain in $State (delete the folder to forget them)."
  return
}

Say "installing tools into $Bin"
New-Item -ItemType Directory -Force -Path $Bin, $State | Out-Null
Copy-Item -Force (Join-Path $Repo 'windows\agy-multi.ps1') $Bin
Set-Content -NoNewline -Path (Join-Path $Bin 'agy-multi.cmd') -Value "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File ""%~dp0agy-multi.ps1"" %*`r`n"

if ($OnWindows) {
  # Read/write the raw registry value so entries like %JAVA_HOME% stay unexpanded.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  if (($raw -split ';') -notcontains $Bin) {
    $key.SetValue('Path', ($Bin + ';' + $raw).TrimEnd(';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
    # broadcast the change so new terminals see it (setting any user variable does that)
    [Environment]::SetEnvironmentVariable('AGY_MULTI_PATH_REFRESH', '1', 'User')
    [Environment]::SetEnvironmentVariable('AGY_MULTI_PATH_REFRESH', $null, 'User')
    Say "added $Bin to your user PATH (open a new terminal)"
  }
  $key.Close()
}
if (($env:Path -split [IO.Path]::PathSeparator) -notcontains $Bin) { $env:Path = $Bin + [IO.Path]::PathSeparator + $env:Path }

$agy = @($env:AGY_BIN, (Join-Path $HOME '.gemini\bin\agy.exe'), (Join-Path $HOME '.local\bin\agy.exe')) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if (-not $agy) { $g = Get-Command agy.exe -ErrorAction SilentlyContinue; if ($g) { $agy = $g.Source } }
if ($agy) { Say "agy: $agy" } else { Say 'agy not found yet: install the Antigravity CLI and run agy once to sign in the main account' }

if ($Profiles) { & (Join-Path $Bin 'agy-multi.ps1') add @Profiles }

if (-not $NoExtension) {
  $code = @('code', 'code-insiders', 'codium', 'cursor') | ForEach-Object { Get-Command "$_.cmd" -ErrorAction SilentlyContinue } | Select-Object -First 1
  if (-not $code) { Say "VSCode CLI not found: skipping the extension" }
  else {
    $vsix = $null
    if (Get-Command npm -ErrorAction SilentlyContinue) {
      Say 'building the extension'
      Push-Location (Join-Path $Repo 'extension')
      try { npm ci --silent; npm run -s package | Out-Null } finally { Pop-Location }
      $vsix = Get-ChildItem (Join-Path $Repo 'extension\*.vsix') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    } elseif (Get-Command gh -ErrorAction SilentlyContinue) {
      Say 'downloading the extension from the latest GitHub release'
      gh release download --repo thanhtrnnn/agy-multi --pattern '*.vsix' --dir $State --clobber
      $vsix = Get-ChildItem (Join-Path $State '*.vsix') | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    }
    if ($vsix) { & $code.Source --install-extension $vsix.FullName --force | Out-Null; Say "extension installed. Reload VSCode windows." }
    else { Say 'extension skipped: needs npm (to build) or gh (to download the release)' }
  }
}

Write-Host ''
& (Join-Path $Bin 'agy-multi.ps1') doctor
Write-Host ''
Say 'done. New terminal, then: agy-N (close other agy windows first; sign in once per profile), agy-multi accounts'
