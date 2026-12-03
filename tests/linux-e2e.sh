#!/bin/sh
# End-to-end Linux test in a throwaway container (needs Docker):  sh tests/linux-e2e.sh
# A fake `agy` stores/reads its "login" with secret-tool (Secret Service, attributes service=gemini
# username=antigravity, like agy's go-keyring) so keyring isolation can be checked without Google.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
exec docker run --rm -v "$repo:/repo:ro" ubuntu:24.04 sh -euc '
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq python3 git dbus gnome-keyring libsecret-tools >/dev/null 2>&1
useradd -m u && cp -r /repo /home/u/agy-multi && chown -R u /home/u/agy-multi
su u -c "sh -eu" <<"USER"
cd ~/agy-multi
fail() { echo "FAIL: $*"; exit 1; }
python3 -m unittest discover -s tests 2>&1 | tail -1
mkdir -p ~/.local/bin ~/.gemini/antigravity-cli
cat > ~/.local/bin/agy <<"AGY"
#!/bin/sh
case "$1" in
  login) printf %s "$2" | secret-tool store --label=agy service gemini username antigravity ;;
  whoami) secret-tool lookup service gemini username antigravity 2>/dev/null || echo "(none)" ;;
  env) echo "HOME=$HOME DBUS=${DBUS_SESSION_BUS_ADDRESS:-}" ;;
  git) printf "protocol=https\nhost=example.com\n\n" | git credential fill ;;
  *) echo "ARGS: $*" ;;
esac
AGY
chmod +x ~/.local/bin/agy
./setup.sh --profiles "2 3" --no-extension >/tmp/setup.log 2>&1 || { cat /tmp/setup.log; fail setup; }
export PATH=~/.local/bin:$PATH

# main account: same unlock-and-wait recipe a desktop session effectively gives you
main() { dbus-run-session -- sh -c "printf mainpw | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1
  until dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner string:org.freedesktop.secrets 2>/dev/null | grep -q true; do sleep 0.1; done
  agy $*"; }
main login main@x.com
mkdir -p /tmp/rt/keyring && chmod 700 /tmp/rt && echo desktop > /tmp/rt/keyring/control
XDG_RUNTIME_DIR=/tmp/rt agy-2 login two@x.com
[ "$(cat /tmp/rt/keyring/control)" = desktop ] || fail "profile keyring touched the desktop keyring control socket"
agy-3 login three@x.com
[ "$(agy-2 whoami)" = two@x.com ]     || fail "agy-2 sees $(agy-2 whoami)"
[ "$(agy-3 whoami)" = three@x.com ]   || fail "agy-3 sees $(agy-3 whoami)"
[ "$(main whoami)" = main@x.com ]     || fail "main sees $(main whoami)"
ls ~/.agy-homes/2/.local/share/keyrings/login.keyring >/dev/null || fail "no profile keyring file"
[ ! -e ~/.local/share/keyrings/two ] || fail "profile wrote into the real keyring dir"
echo "OK keyring isolation: main / agy-2 / agy-3 keep separate logins across sessions"
agy-2 env | grep -q "HOME=$HOME/.agy-homes/2 " || fail "HOME not set"

# fallback without keyring tools: real session bus hidden, login would go to a file in the profile home
AGY_MULTI_NO_KEYRING=1 agy-3 env | grep -q "DBUS=unix:path=$HOME/.agy-homes/3/.agy-no-bus" || fail "fallback did not hide the bus"
[ "$(AGY_MULTI_NO_KEYRING=1 agy-3 whoami)" = "(none)" ] || fail "fallback could still reach a keyring"
[ "$(agy-3 whoami)" = three@x.com ] || fail "agy-3 keyring damaged after fallback run"
echo "OK fallback: no keyring reachable from a profile without keyring tools"

# git credentials inside a profile come from the REAL home
git config --global credential.helper store
printf "https://realuser:realtoken@example.com\n" > ~/.git-credentials
agy-2 git | grep -q "username=realuser" || fail "git credential not taken from the real home"
echo "OK git credential shim uses the real home"

# shared app data dir: agy-N passes it, unless the caller chose one
agy-2 hello | grep -q "ARGS: hello" || fail "args changed without share-app"
agy-profiles share-app antigravity >/dev/null
agy-2 hello | grep -q "ARGS: --app_data_dir=antigravity hello" || fail "agy-2 did not pass the app dir"
agy-2 --app_data_dir=x hello | grep -q "ARGS: --app_data_dir=x hello" || fail "caller app dir overridden"
[ "$(bash -ic "agy hello" 2>/dev/null | tail -1)" = "ARGS: --app_data_dir=antigravity hello" ] || fail "plain agy (shell function) did not pass the app dir"
echo "OK share-app: agy and agy-N use the app data dir"

agy-profiles doctor | tail -12
USER
'
