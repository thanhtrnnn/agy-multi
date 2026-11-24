# Antigravity Quota Monitor (VSCode extension) — design

Date: 2026-11-24

## Intent
See the remaining Antigravity quota of all agy accounts on this Mac (`agy`,
`agy-2`, `agy-3`, `agy-4`) at a glance inside regular VSCode, so it is obvious
which account still has room before starting work. Antigravity IDE is out of scope.

## Goals
- One view listing every account: email, plan, and for each model group
  (Gemini Models; Claude and GPT models) the 5-hour and weekly
  `remainingFraction` with reset time / countdown.
- Status bar item showing the account with the most 5-hour quota left
  (click → open the view).
- Two fetch methods in one extension, chosen by setting:
  - `hub`: start a short-lived `agy --hub` per account, call its local RPCs, stop it.
  - `direct`: read each account's token silently and call Google's quota API.
  - `auto` (default): `hub`, falling back to `direct` per account on any error.
    (Changed during build: the direct API only exposes the Claude/GPT group — Gemini quota is hub-only.)
- Manual refresh command + periodic refresh (default 5 min).
- Packaged as a `.vsix` installed into VSCode.

## Non-goals
Switching the account the agy VSCode extension uses; Claude Code profiles;
Antigravity IDE; history graphs; notifications (v1).

## Anti-goals (failure even if it "works")
- Any macOS keychain password/permission dialog. A pending dialog blocks every
  keychain write on this Mac (see memory: claude-profiles-keychain).
- Writing anything to any keychain, or to agy's real state/settings.
- Tokens leaving memory: no logging, no disk cache, no telemetry.

## Constraints / facts established
- Profiles: real home = `agy`; `~/.agy-homes/<N>` (dirs not starting with `.`) = `agy-N`.
  Each profile home has its own keychain `<home>/Library/Keychains/login.keychain-db`,
  password stored in the REAL login keychain (svce `agy-profile-keychain`, acct `<N>`).
- Profile keychains can be locked (after reboot). Before any access, unlock with
  `security unlock-keychain -p <pw> <kc>` (HOME=<profile home>). Never run
  `show-keychain-info` or any query on a locked keychain — it prompts.
  If the real login keychain is locked, skip that account and show "locked".
- Token: `HOME=<home> /usr/bin/security find-generic-password -s gemini -a antigravity -w <kc>`
  → `go-keyring-base64:<b64 JSON {token:{…oauth2…}, auth_method, writer_id}>`.
  The item ACL trusts `/usr/bin/security` (apple-tool partition) → no prompt. Verified for all 4.
- Hub mode (verified by spike on agy-2): spawn `~/.local/bin/agy --hub --hub-port=<free>
  --app_data_dir=antigravity-monitor` with env HOME=<home>, AGY_ENABLE_HUB=1,
  ANTIGRAVITY_SERVER_CSRF_TOKEN=<random>; POST JSON (headers `Content-Type: application/json`,
  `Connect-Protocol-Version: 1`, `x-codeium-csrf-token`) to
  `/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary` and `/GetUserStatus`
  with body `{}`. Response shape: `response.groups[].{displayName, buckets[].{bucketId, window
  (5h|weekly), remainingFraction, resetTime?}}`; `userStatus.{email, name, planStatus.planInfo.planName}`.
  Kill the process afterwards (also on timeout / extension deactivate).
- Direct mode: endpoint and request shape are NOT yet known (private `cloudcode-pa` API used by
  agy's `retrieveUserQuotaSummary`). Access tokens expire (~1h); refresh via Google OAuth token
  endpoint using agy's own client id/secret, extracted at runtime from the agy binary (not
  hard-coded). Never write the refreshed token back anywhere.
- Accounts can be queried in parallel in direct mode; hub mode runs them sequentially or with
  low parallelism (each agy process is large).

## Approaches considered
1. Hub per refresh — agy handles its own auth; slower (~5–10 s/account), short-lived processes.
2. Persistent hubs — instant, but 4 large processes stay resident. Rejected.
3. Direct API — <1 s, no processes, but private endpoint + token refresh in the extension.
Chosen (user): both 1 and 3 in one extension, selectable, `auto` = 3 with fallback to 1.

## Decided by Claude (correct me)
- Location: `~/Desktop/Thanh Tran/projects/agy-quota-monitor`, TypeScript, esbuild bundle,
  no runtime npm deps, `@vscode/vsce` to package; installed with `code --install-extension`.
- UI: native TreeView in its own activity-bar container ("Agy Quota"):
  account (email · plan · method used · age) → group → bucket ("5h 82% · resets in 2h13m").
  Color/icon: ≥50% normal, 20–50% warning, <20% error. Status bar: `$(pulse) agy-3 · 5h 100%`.
- Settings: `agyQuota.method` (auto|hub|direct), `agyQuota.refreshMinutes` (5),
  `agyQuota.agyPath` (`~/.local/bin/agy`), `agyQuota.statusBarGroup` (gemini|thirdParty).
- Errors per account are shown inline on that account's node; one failing account never
  blocks the others.

## Left to the builder
- Discover the direct-mode endpoint/request (strings in the agy binary, agy logs) and verify
  against hub-mode numbers for the same account; until verified, `auto` behaves like `hub`.
- Exact tree/status-bar wording.
