# Windows swap flow, run with pwsh on Linux (Docker) against a file-backed stand-in for Credential
# Manager:  sh tests/windows-e2e.sh.  Real Credential Manager + DPAPI still need a Windows machine.
$ErrorActionPreference = 'Stop'
$env:AGY_MULTI_TEST = '1'
$env:LOCALAPPDATA = Join-Path $HOME 'AppData/Local'
$env:FAKE_CRED_DIR = Join-Path $HOME 'creds'
New-Item -ItemType Directory -Force $env:FAKE_CRED_DIR, $env:LOCALAPPDATA | Out-Null
function Fail($m) { Write-Host "FAIL: $m"; exit 1 }

# 1. the real Credential Manager interop compiles
$src = (Get-Content /repo/windows/agy-multi.ps1 -Raw)
$cs = [regex]::Match($src, "(?s)Add-Type -TypeDefinition @'\r?\n(.*?)\r?\n'@").Groups[1].Value
try { Add-Type -TypeDefinition ($cs -replace 'public static class AgyCred', 'public static class AgyCredReal') }
catch { Fail "AgyCred C# does not compile: $_" }
if (-not ([AgyCredReal].GetMethod('List') -and [AgyCredReal].GetMethod('Write') -and [AgyCredReal].GetMethod('Delete'))) { Fail 'AgyCred API' }
Write-Host 'OK Credential Manager interop compiles'

# stand-in AgyCred: one file per credential target (same API as the real one)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.IO;
public static class AgyCred {
  public class Item { public string Target { get; set; } public string User { get; set; } public UInt32 Type { get; set; } public UInt32 Persist { get; set; } public string Blob { get; set; } }
  static string Dir { get { return Environment.GetEnvironmentVariable("FAKE_CRED_DIR"); } }
  public static List<Item> List(string filter) {
    var r = new List<Item>(); var pre = filter.TrimEnd('*');
    foreach (var f in Directory.GetFiles(Dir)) { var t = Uri.UnescapeDataString(Path.GetFileName(f));
      if (t.StartsWith(pre)) r.Add(new Item { Target = t, User = "antigravity", Type = 1, Persist = 2, Blob = File.ReadAllText(f).Trim() }); }
    return r;
  }
  public static void Write(string target, string user, UInt32 type, UInt32 persist, string blob64) { File.WriteAllText(Path.Combine(Dir, Uri.EscapeDataString(target)), blob64); }
  public static void Delete(string target, UInt32 type) { var f = Path.Combine(Dir, Uri.EscapeDataString(target)); if (File.Exists(f)) File.Delete(f); }
}
'@
# fake agy: login X / whoami, writes the log line agy writes
$env:AGY_BIN = Join-Path $HOME 'fake-agy.sh'
@'
#!/bin/sh
f="$FAKE_CRED_DIR/gemini%3Aantigravity"
case "$1" in
  login) printf %s "$2" | base64 > "$f"; mkdir -p "$HOME/.gemini/antigravity-cli/log"
         echo "OAuth: authenticated successfully as $2" > "$HOME/.gemini/antigravity-cli/log/cli-$(date +%Y%m%d_%H%M%S%N).log" ;;
  whoami) [ -f "$f" ] && base64 -d "$f" || echo "(none)" ;;
  refresh) printf %s "$2" | base64 > "$f" ;;
esac
'@ | Set-Content -NoNewline $env:AGY_BIN
chmod +x $env:AGY_BIN
function Agy { (& $env:AGY_BIN @args) -join '' }
$m = '/repo/windows/agy-multi.ps1'
$bin = Join-Path $HOME '.local/bin'

# 2. setup + profiles
& /repo/setup.ps1 -Profiles 2, 3 -NoExtension | Out-Null
if (-not (Test-Path (Join-Path $bin 'agy-2.cmd'))) { Fail 'agy-2.cmd not created' }
if ((Get-Content (Join-Path $bin 'agy-2.cmd') -Raw) -notmatch 'agy-multi.ps1" run 2 %\*') { Fail 'agy-2.cmd content' }

# 3. swapping
Agy login main@x.com | Out-Null
& $m run 2 login two@x.com | Out-Null
if ((Agy whoami) -ne 'main@x.com') { Fail "main after agy-2 login: $(Agy whoami)" }
& $m run 3 login three@x.com | Out-Null
$seen2 = & $m run 2 whoami; $seen3 = & $m run 3 whoami
if ("$seen2" -ne 'two@x.com' -or "$seen3" -ne 'three@x.com') { Fail "profiles see '$seen2' / '$seen3'" }
if ((Agy whoami) -ne 'main@x.com') { Fail 'main not restored' }
if ((Get-Content (Join-Path $env:LOCALAPPDATA 'agy-multi/active.txt') -Raw) -ne 'agy') { Fail 'active not reset' }
Write-Host 'OK swap: main / agy-2 / agy-3 keep separate logins, main restored after each run'

# 4. a refreshed token is saved back to the profile
& $m run 2 refresh two-refreshed | Out-Null
if ("$(& $m run 2 whoami)" -ne 'two-refreshed') { Fail 'refreshed login not kept' }
& $m run 2 refresh two@x.com | Out-Null

# 5. crash recovery: window closed while agy-3 ran
Agy refresh three-after-crash | Out-Null
Set-Content -NoNewline -Path (Join-Path $env:LOCALAPPDATA 'agy-multi/active.txt') -Value 'agy-3'
& $m restore | Out-Null
if ((Agy whoami) -ne 'main@x.com') { Fail 'restore did not bring main back' }
if ("$(& $m run 3 whoami)" -ne 'three-after-crash') { Fail 'crashed session login not saved' }
Write-Host 'OK crash recovery'

# 6. refuses while any agy process runs
Copy-Item /bin/sleep /tmp/agy; $p = Start-Process /tmp/agy -ArgumentList 30 -PassThru
try { & $m run 2 whoami; Fail 'ran while agy was running' } catch { if ("$_" -notmatch 'close all agy windows') { throw } }
finally { Stop-Process $p }
if ((Agy whoami) -ne 'main@x.com') { Fail 'refusal touched the login' }
Write-Host 'OK refuses to swap while agy runs'

# 7. accounts + doctor
$acc = (& $m accounts) -join "`n"
if ($acc -notmatch 'agy-2\s+two@x.com' -or $acc -notmatch 'agy-3\s+three@x.com') { Fail "accounts:`n$acc" }
& $m doctor
Write-Host 'OK accounts / doctor'
