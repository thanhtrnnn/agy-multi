# agy-multi

Run several **Antigravity CLI (`agy`) accounts** on one machine, and watch all their quotas in **VSCode**.

- `agy` is your main account; `agy-2`, `agy-3`, … are extra accounts, each signed in once.
- Conversations, skills, config and history are **shared** between accounts (like the default `agy`); only the login differs.
- The **Agy Quota** VSCode extension shows every account's Gemini and Claude/GPT quota (5-hour and weekly) in the status bar, a hover chart and a dashboard.

| | macOS | Linux | Windows (WSL) | Windows (native) |
|---|---|---|---|---|
| accounts at the same time | ✅ | ✅ | ✅ | ❌ one at a time |
| how logins are kept apart | own keychain per profile | own gnome-keyring per profile | as Linux | login swapped in Credential Manager |
| quota extension | all accounts | all accounts | all accounts | active account only |
| tested | daily use | Docker end-to-end (with a stand-in agy) | not yet | PowerShell flow in Docker (stand-in credential store); needs a real Windows run |

## Install

You need the Antigravity CLI already installed and signed in (`agy`), Python 3 (macOS/Linux), and for the extension VSCode's `code` command plus either `npm` (to build it) or `gh` (to download the release).

**macOS / Linux / WSL**

```sh
git clone https://github.com/thanhtrnnn/agy-multi && cd agy-multi
./setup.sh --profiles "2 3 4"
```

On Linux, install the keyring tools first if you want each profile's login in its own keyring
(`sudo apt-get install -y dbus gnome-keyring`; the script tells you if they are missing). Without them every
profile keeps its login in a file inside its own home instead — still separate, just not in a keyring.

**Windows (native, one account at a time)**

```powershell
git clone https://github.com/thanhtrnnn/agy-multi; cd agy-multi
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Profiles 2,3,4
```

Want several accounts at once on Windows? Use WSL: install the Antigravity CLI inside WSL and run `./setup.sh` there.

Then, in a **new terminal**, sign in each profile once:

```sh
agy-2        # sign in with account #2 in the browser, then /exit (Windows: close other agy windows first)
agy-3
agy-4
agy-profiles accounts      # Windows: agy-multi accounts
agy-profiles doctor        # Windows: agy-multi doctor
```

## Daily use

| | macOS / Linux / WSL | Windows |
|---|---|---|
| use account N | `agy-N` (any agy arguments work: `agy-2 -p "..."`) | `agy-N` — close other agy windows first |
| main account | `agy` | `agy` |
| add a profile | `agy-profiles add 5` | `agy-multi add 5` |
| which account is where | `agy-profiles accounts` | `agy-multi accounts` |
| check everything | `agy-profiles doctor` | `agy-multi doctor` |
| after a crash / closed window | — | `agy-multi restore` |
| uninstall | `./setup.sh --uninstall` | `.\setup.ps1 -Uninstall` |

### Share conversations with the Antigravity desktop app (macOS / Linux)

The desktop app runs the same agy engine but keeps its data in `~/.gemini/antigravity`, so by default the
CLI's `/resume` only shows the app's conversations under its *Other* tab (to import one by one). To make
the CLI and every `agy-N` use the app's data folder instead:

```sh
agy-profiles share-app antigravity   # copies your CLI conversations into the app's folder (never overwrites)
agy-profiles share-app off           # back to ~/.gemini/antigravity-cli
```

`agy-N` then passes `--app_data_dir=antigravity` (unless you pass one), and plain `agy` does too through a
small shell function in `.zshrc`/`.bashrc` (agy's updater replaces the binary, so it can't be wrapped). Your
CLI skills and prompt history are linked into the app folder, `settings.json` is merged into it, and the old
`~/.gemini/antigravity-cli` is left untouched. Restart open agy sessions after switching.

Inside `agy-N`, `gh` and `git` still use your real credentials (via small shims), and `~` is the profile's shadow home whose entries link to your real files.

## VSCode extension: Agy Quota

- **Status bar** (bottom right): the account with the most 5-hour quota left, its plan and percentage. Turns yellow when even the best account is low.
- **Hover**: bar chart of every account (5h and weekly, Gemini and Claude/GPT) plus insights: which account to use, the next reset, low quotas, and a warning when an account is burning quota fast enough to run out before its reset.
- **Dashboard** (click the status bar): one card per account with ring gauges and reset countdowns.
- **Side panel** "Agy Quota": the same data as a tree.

It fetches quota by starting a short-lived `agy --hub` per account (2 at a time), so **agy itself makes every request** — the extension never handles tokens in this default `hub` mode.

| setting | default | |
|---|---|---|
| `agyQuota.method` | `hub` | `direct`/`auto` (macOS only) call Google with agy's token, identifying as Antigravity. Google's terms forbid third-party tools using Antigravity sign-in and has suspended accounts for it. Not recommended. |
| `agyQuota.refreshMinutes` | 5 | |
| `agyQuota.statusBarGroup` | `gemini` | which model group the status bar ranks by |
| `agyQuota.agyPath` | auto | `~/.local/bin/agy`, `~/.gemini/bin/agy(.exe)`, then `agy` on PATH |

## How it works

**macOS / Linux.** agy has no "profile" or config-dir option: it keeps everything under `$HOME/.gemini` and its login in the system keyring. So `agy-N` runs agy with `HOME=~/.agy-homes/N`, a *shadow home* that symlinks every entry of your real home except where the login lives:

- macOS looks keychains up through `$HOME`, so `~/.agy-homes/N/Library/Keychains/login.keychain-db` (a real file, created by `agy-profiles`) is that profile's only keychain. Its random password is stored in your login keychain (`agy-profile-keychain` / `N`); `agy-N` unlocks it before starting agy, because a locked keychain makes agy pop a password dialog.
- Linux's Secret Service is per *session*, not per home, so `agy-N` starts agy inside a private D-Bus session (`dbus-run-session`) with its own `gnome-keyring-daemon`, whose keyring lives in `~/.agy-homes/N/.local/share/keyrings` (password in `~/.local/state/agy-multi/keyring/N`, mode 600). `AGY_MULTI_NO_KEYRING=1` skips the keyring: agy then can't reach any keyring and keeps its login in a file in the profile's home.
- `~/.agy-homes/N/.gemini` is a real directory whose conversations, brain, history, skills and config link back to `~/.gemini` (the summaries cache `jetbox_summaries_proto.pb` stays per profile: agy rewrites it by replacing the file). `settings.json` is merged across all profiles (newest change wins; `trustedWorkspaces` is unioned) on every launch and every 5 minutes (LaunchAgent `local.agy-multi.sync` / systemd user timer `agy-multi-sync`).

**Windows.** agy keeps its login in Windows Credential Manager (`gemini:antigravity`), one slot per Windows user, independent of `%USERPROFILE%`. `agy-N.cmd` therefore swaps the slot: it refuses to start while any `agy.exe` runs, saves the main account's `gemini:*` credentials, puts profile N's in place, runs agy, then saves N's (possibly refreshed) login and restores the main account. Saved logins are encrypted with DPAPI in `%LOCALAPPDATA%\agy-multi\tokens` (the previous copy is kept as `.bak`); a damaged saved login stops the swap before anything is changed. While `agy-N` runs, plain `agy` and the Antigravity apps also see account N, and the quota extension pauses (it would otherwise start another agy on N's login). Arguments are passed to agy as-is, except that Windows PowerShell 5.1 drops empty arguments and mangles embedded `"`.

## Things that were tried and rejected

- **`SSH_CONNECTION=1 agy --app_data_dir=...`** (switches agy to a token file in some versions): on agy 1.5.18 it still reads the shared keychain login, so a new profile silently starts as the main account.
- **The extension signing in to Google itself** (or any OAuth pool/proxy): needs Antigravity's own OAuth client; Google suspends accounts for this. See `docs/design.md`.

## Troubleshooting

- **A keychain password dialog appeared (macOS)**: cancel it. Run `agy-profiles doctor`. Dialogs come from a locked keychain; `agy-N` always unlocks first, so it usually means your login keychain itself is locked.
- **`doctor` says two profiles have the same account**: you signed in the same Google account twice. Run `agy-N`, `/logout`, sign in with the right account.
- **Linux: "keyring password missing"**: follow the command `doctor` prints (resets that profile's keyring; sign in again).
- **Windows: wrong account in plain `agy`**: a session did not finish (closed window), or agy was still running when agy-N exited (you'll have seen a warning). Close every agy window, then `agy-multi restore`.
- **Windows: "close all agy windows first"** although none are open: the quota extension briefly runs `agy --hub` every few minutes; try again a few seconds later.

## Development

```sh
python3 -m unittest discover -s tests        # profile manager
sh tests/linux-e2e.sh                        # Linux end-to-end in Docker
sh tests/windows-e2e.sh                      # Windows swap flow with pwsh in Docker
cd extension && npm ci && npm test           # extension
```
