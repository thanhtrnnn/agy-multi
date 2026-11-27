# agy-multi — design

Date: 2026-11-27. Approved in conversation; this records the decisions.

## Intent
One repo that sets up several Antigravity CLI (`agy`) accounts on macOS, Linux and Windows, with
conversations/config shared and only the login separate, plus the Agy Quota VSCode extension that shows
every account's quota. Scripts + instructions so another machine can be set up in one command.

## Anti-goals
- Anything that makes Google see a third-party client using Antigravity sign-in (account suspensions are
  reported for exactly that): no own OAuth flow, no proxy/pool, extension defaults to `hub` (agy makes
  every request).
- macOS keychain password dialogs (a pending one blocks all keychain writes).
- Reading or printing token contents in any script.

## How agy stores its login (established 2026-11-27, agy 1.5.18)
- Token via go-keyring: service `gemini`, account `antigravity`; macOS login keychain, Linux Secret
  Service, Windows Credential Manager (`gemini:antigravity`).
- macOS resolves keychains through `$HOME` → per-profile `HOME` with its own keychain isolates (verified
  daily since 2026-11-24).
- Linux Secret Service is per D-Bus session → per profile: private `dbus-run-session` + own
  `gnome-keyring-daemon` with `XDG_DATA_HOME` in the profile home (Docker e2e with a secret-tool stand-in).
  agy's `compositeTokenStorage` falls back to a file when the keyring is unreachable; used as fallback.
- Windows Credential Manager is per Windows user, independent of `%USERPROFILE%` → swap the slot,
  one profile at a time (approach also used by Ximeeek/m4tinbeigi switchers).

## Approaches considered (research of GitHub tools, 2026-11-27)
1. Own home + own keychain (macOS) — chosen for macOS.
2. `SSH_CONNECTION=1 agy --app_data_dir=X` (meomeo-dev) — rejected: tested on 1.5.18, still reads the
   shared keychain login (`ChainedAuth: authenticated via keyring`), so a new profile is the main account.
3. Private D-Bus + gnome-keyring per profile (Surya54p) — chosen for Linux/WSL.
4. Credential swap + DPAPI (Ximeeek, m4tinbeigi) — chosen for native Windows.
5. Own OAuth / proxy pools (lbjlaq Antigravity-Manager, etc.) — rejected (ToS / suspensions).

## Decisions
- Repo `projects/agy-multi`: `profiles/` (POSIX tools), `windows/` (PowerShell), `extension/` (moved
  from agy-quota-monitor with history via git subtree), `setup.sh`, `setup.ps1`, `tests/`.
- One Python CLI `agy-profiles` (add / sync / accounts / doctor / autosync), compat names
  `agy-profiles-sync`, `agy-accounts`; POSIX `sh` launcher `agy-profile` (agy-N symlinks).
- Linux keyring password: random, 0600 file under `~/.local/state/agy-multi/keyring/N` (same-user
  threat model as the keyring itself). Never regenerated once the keyring exists.
- gh/git inside a profile: shims run with the real HOME (+ real D-Bus); git credentials answered by
  `git credential fill|approve|reject` under the real home with the launcher's override stripped.
- Extension: platform-aware discovery (Windows: only the active account), Linux hub runs through the
  agy-N launcher, `direct`/`auto` macOS-only and documented as ToS-risky, prunes its own hub logs.

## Left open
- Real Windows run (Credential Manager + DPAPI) and real WSL/Linux run with the actual agy binary.
