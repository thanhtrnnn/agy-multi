<#
agy-multi for Windows: several Antigravity CLI (agy) accounts, ONE AT A TIME.

agy keeps its login in Windows Credential Manager ("gemini:antigravity"), one slot per Windows
user, so profiles cannot run side by side natively (use WSL + setup.sh for that). This script
swaps the slot: before `agy-N` starts, the current gemini:* credentials are saved and profile N's
are put in place; when agy exits, N's (possibly refreshed) login is saved back and the main
account's is restored. Saved logins are encrypted with DPAPI (only your Windows user can read them).

  agy-multi run N [agy args]   what agy-N.cmd calls
  agy-multi add N [N...]       create agy-N.cmd launchers
  agy-multi accounts           last known account per profile
  agy-multi doctor             health check
  agy-multi restore            put the main account back after a crash / closed window

Rules: close every agy window before starting agy-N; while agy-N runs, plain `agy` and the
Antigravity apps see account N.
#>
# No param() block on purpose: it would make this an advanced script, and PowerShell would bind agy's
# own flags (-p, -v, -e, ...) to its common parameters instead of passing them to agy.
$Command = if ($args.Count) { [string]$args[0] } else { 'help' }
$Rest = @(if ($args.Count -gt 1) { $args[1..($args.Count - 1)] | ForEach-Object { [string]$_ } })
$ErrorActionPreference = 'Stop'
$OnWindows = [Environment]::OSVersion.Platform -eq 'Win32NT'
if ($OnWindows) { Add-Type -AssemblyName System.Security }
elseif (-not $env:AGY_MULTI_TEST) { throw 'agy-multi.ps1 is for Windows; on macOS/Linux/WSL use setup.sh' }

# DPAPI: only this Windows user can decrypt. (Off Windows only the test suite runs this script.)
function Protect-Bytes([byte[]]$b) { if ($OnWindows) { [Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser') } else { $b } }
function Unprotect-Bytes([byte[]]$b) { if ($OnWindows) { [Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser') } else { $b } }

$State = Join-Path $env:LOCALAPPDATA 'agy-multi'
$Tokens = Join-Path $State 'tokens'
$ActiveFile = Join-Path $State 'active.txt'
$Bin = Join-Path $HOME '.local\bin'
$Filter = 'gemini:*'
New-Item -ItemType Directory -Force -Path $Tokens | Out-Null

if (-not ('AgyCred' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class AgyCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct CREDENTIAL {
    public UInt32 Flags; public UInt32 Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize; public IntPtr CredentialBlob; public UInt32 Persist;
    public UInt32 AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredEnumerateW(string filter, UInt32 flags, out UInt32 count, out IntPtr creds);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredWriteW(ref CREDENTIAL cred, UInt32 flags);
  [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CredDeleteW(string target, UInt32 type, UInt32 flags);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  const int NOT_FOUND = 1168;

  public class Item { public string Target { get; set; } public string User { get; set; } public UInt32 Type { get; set; } public UInt32 Persist { get; set; } public string Blob { get; set; } }

  public static List<Item> List(string filter) {
    var r = new List<Item>(); UInt32 n; IntPtr arr;
    if (!CredEnumerateW(filter, 0, out n, out arr)) {
      int e = Marshal.GetLastWin32Error(); if (e == NOT_FOUND) return r; throw new Win32Exception(e);
    }
    try {
      for (int i = 0; i < n; i++) {
        IntPtr p = Marshal.ReadIntPtr(arr, i * IntPtr.Size);
        var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
        var b = new byte[c.CredentialBlobSize];
        if (c.CredentialBlobSize > 0) Marshal.Copy(c.CredentialBlob, b, 0, (int)c.CredentialBlobSize);
        r.Add(new Item { Target = c.TargetName, User = c.UserName, Type = c.Type, Persist = c.Persist, Blob = Convert.ToBase64String(b) });
      }
    } finally { CredFree(arr); }
    return r;
  }
  public static void Write(string target, string user, UInt32 type, UInt32 persist, string blob64) {
    byte[] b = Convert.FromBase64String(blob64);
    var c = new CREDENTIAL { Type = type == 0 ? 1u : type, TargetName = target, UserName = user,
                             Persist = persist == 0 ? 2u : persist, CredentialBlobSize = (UInt32)b.Length };
    c.CredentialBlob = Marshal.AllocHGlobal(Math.Max(1, b.Length));
    try {
      Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
      if (!CredWriteW(ref c, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static void Delete(string target, UInt32 type) {
    if (!CredDeleteW(target, type, 0)) { int e = Marshal.GetLastWin32Error(); if (e != NOT_FOUND) throw new Win32Exception(e); }
  }
}
'@
}

function TokenFile($name) { Join-Path $Tokens "$name.bin" }

# Save the current gemini:* credentials as profile $name (DPAPI-encrypted, never printed).
# The previous copy is kept as .bak, so even a bad save never loses the last good login.
function Save-Creds($name) {
  $items = @([AgyCred]::List($Filter))
  $json = ConvertTo-Json -InputObject $items -Compress -Depth 3
  $enc = Protect-Bytes ([Text.Encoding]::UTF8.GetBytes($json))
  $f = TokenFile $name
  [IO.File]::WriteAllBytes("$f.tmp", $enc)
  if ([IO.File]::Exists($f)) { [IO.File]::Copy($f, "$f.bak", $true) }
  [IO.File]::Copy("$f.tmp", $f, $true); [IO.File]::Delete("$f.tmp")
}

# Decrypt + parse profile $name's saved login. Throws on damage, BEFORE anything is changed.
function Read-Creds($name) {
  $f = TokenFile $name
  if (-not [IO.File]::Exists($f)) { return @() }
  $json = [Text.Encoding]::UTF8.GetString((Unprotect-Bytes ([IO.File]::ReadAllBytes($f))))
  $arr = ConvertFrom-Json $json  # PS 5.1 returns the whole array as one object: foreach unrolls it
  $items = @(foreach ($c in $arr) { if ($c) { $c } })
  foreach ($c in $items) {
    if (-not $c.Target -or $null -eq $c.Blob) { throw "saved login of $name is damaged" }
    [void][Convert]::FromBase64String($c.Blob)
  }
  return $items
}

# Replace the current gemini:* credentials with profile $name's (none saved = signed out).
function Restore-Creds($name) {
  $items = Read-Creds $name
  foreach ($c in [AgyCred]::List($Filter)) { [AgyCred]::Delete($c.Target, $c.Type) }
  foreach ($c in $items) { [AgyCred]::Write($c.Target, $c.User, [uint32]$c.Type, [uint32]$c.Persist, $c.Blob) }
}

function Get-Active { if (Test-Path $ActiveFile) { (Get-Content $ActiveFile -Raw).Trim() } else { 'agy' } }
function Set-Active($name) { Set-Content -NoNewline -Path $ActiveFile -Value $name }

function Find-Agy {
  $c = @(@($env:AGY_BIN, (Join-Path $HOME '.gemini\bin\agy.exe'), (Join-Path $HOME '.local\bin\agy.exe')) | Where-Object { $_ -and (Test-Path $_) })
  if ($c.Count) { return $c[0] }
  $g = Get-Command agy.exe -ErrorAction SilentlyContinue
  if ($g) { return $g.Source }
  throw 'agy not found (install the Antigravity CLI, or set AGY_BIN)'
}

# active.txt: agy | agy-N (N's login is in the slot) | swapping:agy-N / restoring:agy-N (mid-swap:
# the slot holds no login worth saving; the main account's saved copy is fresh).
function Repair {
  $a = Get-Active
  if ($a -eq 'agy') { return }
  if ($a -like 'swapping:*' -or $a -like 'restoring:*') {
    Write-Host "agy-multi: an interrupted swap ($a); restoring the main account."
  } else {
    Write-Host "agy-multi: last session of $a did not finish; saving its login and restoring the main account."
    Save-Creds $a
  }
  Restore-Creds 'agy'; Set-Active 'agy'
}

# Only one swap at a time, and never while any agy runs (it holds the slot's login in memory).
function Lock-Slot {
  $mutex = New-Object Threading.Mutex($false, 'Local\agy-multi')
  if (-not $mutex.WaitOne(0)) { $mutex.Dispose(); throw 'another agy-N session is running; only one profile at a time on Windows' }
  $running = @(Get-Process -Name agy -ErrorAction SilentlyContinue)
  if ($running) {
    $mutex.ReleaseMutex(); $mutex.Dispose()
    throw ("close all agy windows first (running pid: {0}); profiles swap the shared login slot" -f ($running.Id -join ', '))
  }
  return $mutex
}
function Unlock-Slot($mutex) { $mutex.ReleaseMutex(); $mutex.Dispose() }

# Email agy logged during this session (profiles share one log folder, so older logs may be another account's).
function Last-Email([datetime]$Since) {
  $log = Get-ChildItem (Join-Path $HOME '.gemini\antigravity-cli\log\cli-*.log') -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $Since } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $log) { return $null }
  $m = Select-String -Path $log.FullName -Pattern 'authenticated successfully as (\S+)' | Select-Object -Last 1
  if ($m) { $m.Matches[0].Groups[1].Value } else { $null }
}

function Invoke-Profile($n, $agyArgs) {
  $name = "agy-$n"
  if (-not (Test-Path (Join-Path $Bin "$name.cmd"))) { throw "profile $n not found (agy-multi add $n)" }
  $mutex = Lock-Slot
  try {
    $agy = Find-Agy
    Repair
    Save-Creds 'agy'
    Set-Active "swapping:$name"
    try { Restore-Creds $name }
    catch { Restore-Creds 'agy'; Set-Active 'agy'; throw }
    Set-Active $name
    $start = Get-Date
    try {
      & $agy @agyArgs
      $code = $LASTEXITCODE
    } finally {
      Save-Creds $name
      Set-Active "restoring:$name"
      try { $e = Last-Email $start; if ($e) { Set-Content -NoNewline -Path (Join-Path $State "$name.email") -Value $e } } catch { }
      $others = @()
      for ($i = 0; $i -lt 20; $i++) {  # agy's own children may take a moment to exit
        $others = @(Get-Process -Name agy -ErrorAction SilentlyContinue)
        if (-not $others) { break }
        Start-Sleep -Milliseconds 500
      }
      if ($others) { Write-Warning ("agy is still running (pid {0}) with $name's login; close it, then run: agy-multi restore" -f ($others.Id -join ', ')) }
      else { Restore-Creds 'agy'; Set-Active 'agy' }
    }
    exit $code
  } finally { Unlock-Slot $mutex }
}

function Profiles { Get-ChildItem (Join-Path $Bin 'agy-*.cmd') -ErrorAction SilentlyContinue | Where-Object { (Get-Content $_.FullName -Raw) -match 'agy-multi\.ps1" run ' } | ForEach-Object { $_.BaseName } | Sort-Object { [int]($_ -replace '\D', '0') } }

switch ($Command) {
  'run' {
    if (-not $Rest) { throw 'usage: agy-multi run N [agy args]' }
    Invoke-Profile $Rest[0] @($Rest | Select-Object -Skip 1)
  }
  'add' {
    if (-not $Rest) { throw 'usage: agy-multi add N [N...]' }
    New-Item -ItemType Directory -Force -Path $Bin | Out-Null
    foreach ($n in $Rest) {
      if ($n -notmatch '^[A-Za-z0-9_-]+$') { throw "bad profile name: $n" }
      $cmd = "@echo off`r`npowershell -NoProfile -ExecutionPolicy Bypass -File ""%~dp0agy-multi.ps1"" run $n %*`r`n"
      Set-Content -NoNewline -Path (Join-Path $Bin "agy-$n.cmd") -Value $cmd
      Write-Host "agy-$n ready: run agy-$n and sign in with that account (close other agy windows first)."
    }
  }
  'accounts' {
    '{0,-10} {1}' -f 'profile', 'last signed-in account'
    '{0,-10} {1}' -f 'agy', $(if ((Get-Active) -eq 'agy') { '(main account)' } else { "(main account; $(Get-Active) is active now)" })
    foreach ($p in Profiles) {
      $f = Join-Path $State "$p.email"
      '{0,-10} {1}' -f $p, $(if (Test-Path $f) { Get-Content $f -Raw } elseif (Test-Path (TokenFile $p)) { '(signed in, email unknown)' } else { '(never signed in)' })
    }
  }
  'doctor' {
    $bad = 0
    try { "  OK  agy: $(Find-Agy)" } catch { "  !!  $_"; $bad++ }
    $a = Get-Active
    if ($a -eq 'agy') { '  OK  main account is in Credential Manager' } else { "  !!  $a is still active (crashed session?): run agy-multi restore"; $bad++ }
    if (@([AgyCred]::List($Filter)).Count -gt 0) { '  OK  main account signed in' } else { '  ..  main account not signed in (run agy)' }
    $emails = @{}
    foreach ($p in Profiles) {
      if (Test-Path (TokenFile $p)) { "  OK  $p has a saved login" } else { "  ..  $p never signed in (run $p)" }
      $f = Join-Path $State "$p.email"
      if (Test-Path $f) { $e = (Get-Content $f -Raw).Trim(); if (-not $emails.ContainsKey($e)) { $emails[$e] = @() }; $emails[$e] += $p }
    }
    foreach ($k in $emails.Keys) { if (@($emails[$k]).Count -gt 1) { "  !!  same account $k in $($emails[$k] -join ', ')"; $bad++ } }
    if ($env:Path -notlike "*$Bin*") { "  !!  $Bin is not on PATH (open a new terminal, or rerun setup.ps1)"; $bad++ }
    if ($bad) { "$bad problem(s)"; exit 1 } else { 'all good' }
  }
  'restore' { $mx = Lock-Slot; try { Repair } finally { Unlock-Slot $mx }; 'main account restored' }
  default { Get-Help $PSCommandPath -Full | Out-String | Write-Host; if ($Command -ne 'help') { exit 2 } }
}
