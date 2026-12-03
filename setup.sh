#!/bin/sh
# agy-multi setup for macOS, Linux and WSL. Safe to re-run (updates in place).
#   ./setup.sh                      install tools + extension, keep existing profiles
#   ./setup.sh --profiles "2 3 4"   also create profiles agy-2, agy-3, agy-4
#   ./setup.sh --no-extension       skip the VSCode extension
#   ./setup.sh --uninstall          remove launchers, tools and background sync (keeps ~/.agy-homes)
set -eu
repo=$(cd "$(dirname "$0")" && pwd)
profiles="" ext=1 uninstall=0
while [ $# -gt 0 ]; do
  case "$1" in
    --profiles) profiles=$2; shift 2 ;;
    --no-extension) ext=0; shift ;;
    --uninstall) uninstall=1; shift ;;
    -h|--help) sed -n '2,7p' "$0"; exit 0 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "${AGY_REAL_HOME:-}" ] && { echo "run setup.sh from a normal shell, not inside agy-N" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
real=$(python3 -c 'import os,pwd;print(pwd.getpwuid(os.getuid()).pw_dir)')
bin="$real/.local/bin" state="$real/.local/state/agy-multi" os=$(uname -s)
backup="$state/backup-$(date +%Y%m%d-%H%M%S)"
say() { printf '\033[1m==>\033[0m %s\n' "$*"; }

if [ $uninstall = 1 ]; then
  for f in "$bin"/agy-*; do
    [ -L "$f" ] && [ "$(readlink "$f")" = agy-profile ] && rm -f "$f"
  done
  rm -f "$bin/agy-profile" "$bin/agy-profiles" "$bin/agy-profiles-sync" "$bin/agy-accounts"
  if [ "$os" = Darwin ]; then
    launchctl bootout "gui/$(id -u)/local.agy-multi.sync" 2>/dev/null || true
    rm -f "$real/Library/LaunchAgents/local.agy-multi.sync.plist"
  elif command -v systemctl >/dev/null; then
    systemctl --user disable --now agy-multi-sync.timer agy-multi-sync.path 2>/dev/null || true
    rm -f "$real/.config/systemd/user"/agy-multi-sync.*
  fi
  say "removed. Profile homes are kept in $real/.agy-homes (delete them yourself if you want;"
  say "on macOS also delete the 'agy-profile-keychain' items in Keychain Access)."
  exit 0
fi

# ---- tools
say "installing tools into $bin"
mkdir -p "$bin" "$state"
for f in agy-profile agy-profiles agy-profiles-sync agy-accounts; do
  t="$bin/$f"
  # a pre-agy-multi copy (hand-made setup): keep it in the backup dir
  if [ -e "$t" ] && ! grep -q 'agy-multi' "$t" 2>/dev/null && [ ! -L "$t" ]; then
    mkdir -p "$backup"; mv "$t" "$backup/"; echo "    backed up old $f -> $backup/"
  fi
done
rm -f "$bin/agy-profiles" "$bin/agy-profile"  # never write through a symlink into someone else's file
cp "$repo/profiles/agy-profiles" "$repo/profiles/agy-profile" "$bin/"
chmod 755 "$bin/agy-profiles" "$bin/agy-profile"
ln -sf agy-profiles "$bin/agy-profiles-sync"
ln -sf agy-profiles "$bin/agy-accounts"

# ---- older background sync jobs (hand-made setups)
if [ "$os" = Darwin ]; then
  for p in "$real"/Library/LaunchAgents/*agy-profiles-sync*.plist; do
    [ -f "$p" ] || continue
    label=$(/usr/libexec/PlistBuddy -c 'Print :Label' "$p" 2>/dev/null || basename "$p" .plist)
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
    mkdir -p "$backup"; mv "$p" "$backup/"; echo "    replaced old LaunchAgent $label (backup in $backup/)"
  done
fi

# ---- agy
agy=""
for c in "${AGY_BIN:-}" "$real/.local/bin/agy" "$real/.gemini/bin/agy"; do
  [ -z "$agy" ] && [ -n "$c" ] && [ -x "$c" ] && agy=$c
done
[ -z "$agy" ] && agy=$(command -v agy 2>/dev/null || true)
[ -n "$agy" ] && say "agy: $agy" || say "agy not found yet: install the Antigravity CLI first, then run agy once to sign in"

# ---- Linux keyring tools
if [ "$os" != Darwin ]; then
  if ! command -v dbus-run-session >/dev/null || ! command -v gnome-keyring-daemon >/dev/null; then
    say "recommended: a private keyring per profile needs dbus + gnome-keyring:"
    if command -v apt-get >/dev/null; then echo "    sudo apt-get install -y dbus gnome-keyring"
    elif command -v dnf >/dev/null; then echo "    sudo dnf install -y dbus-daemon gnome-keyring"
    elif command -v pacman >/dev/null; then echo "    sudo pacman -S dbus gnome-keyring"
    else echo "    install dbus-run-session and gnome-keyring-daemon"; fi
    echo "    (without them each profile keeps its login in a file inside its own home instead)"
  fi
fi

# ---- profiles
# shellcheck disable=SC2086
[ -n "$profiles" ] && "$bin/agy-profiles" add $profiles
"$bin/agy-profiles" sync
for d in "$real"/.agy-homes/*/; do  # launchers for profiles that already exist
  [ -d "$d" ] || continue
  n=$(basename "$d"); [ -e "$bin/agy-$n" ] || ln -s agy-profile "$bin/agy-$n"
done
"$bin/agy-profiles" autosync

# ---- shell: ~/.local/bin on PATH; inside agy-N keep the gh/git shims first after rc files run
for rc in "$real/.zshrc" "$real/.bashrc" "$real/.profile"; do
  [ -f "$rc" ] || continue
  grep -q '>>> agy-multi >>>' "$rc" && continue
  cat >> "$rc" <<'EOF'

# >>> agy-multi >>>
if [ -n "${AGY_REAL_HOME:-}" ]; then PATH="$AGY_REAL_HOME/.agy-homes/.shims:$AGY_REAL_HOME/.local/bin:$PATH"
else case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH" ;; esac; fi
# <<< agy-multi <<<
EOF
  echo "    updated $rc"
done

# ---- plain `agy` follows `agy-profiles share-app` too (a shell function: the agy binary itself
# is replaced by its own updater, so it can't be wrapped)
for rc in "$real/.zshrc" "$real/.bashrc"; do
  [ -f "$rc" ] || continue
  grep -q '>>> agy-multi app >>>' "$rc" && continue
  cat >> "$rc" <<'EOF'

# >>> agy-multi app >>>
agy() {
  _app=$(cat "${AGY_REAL_HOME:-$HOME}/.local/state/agy-multi/app_data_dir" 2>/dev/null)
  case " $* " in *" --app_data_dir"*) _app= ;; esac
  if [ -n "$_app" ]; then command agy "--app_data_dir=$_app" "$@"; else command agy "$@"; fi
}
# <<< agy-multi app <<<
EOF
  echo "    updated $rc (agy function)"
done

# ---- VSCode extension
if [ $ext = 1 ]; then
  code=""
  for c in code code-insiders codium cursor; do command -v "$c" >/dev/null && { code=$c; break; }; done
  if [ -z "$code" ]; then
    say "VSCode CLI (code) not found: skipping the extension (in VSCode: Shell Command: Install 'code' command in PATH)"
  else
    vsix=""
    if command -v npm >/dev/null; then
      say "building the extension"
      (cd "$repo/extension" && npm ci --silent && npm run -s package >/dev/null)
      vsix=$(ls -t "$repo"/extension/*.vsix 2>/dev/null | head -1)
    elif command -v gh >/dev/null; then
      say "downloading the extension from the latest GitHub release"
      gh release download --repo thanhtrnnn/agy-multi --pattern '*.vsix' --dir "$state" --clobber && vsix=$(ls -t "$state"/*.vsix | head -1)
    fi
    if [ -n "$vsix" ]; then "$code" --install-extension "$vsix" --force >/dev/null && say "extension installed ($code). Reload VSCode windows."
    else say "extension skipped: needs npm (to build) or gh (to download the release)"; fi
  fi
fi

echo
"$bin/agy-profiles" doctor || true
echo
say "done. New terminal, then: agy-N (sign in once per profile), agy-profiles accounts, agy-profiles doctor"
