# Agy Quota Monitor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** VSCode extension (.vsix) showing remaining Antigravity quota for every agy account on this Mac, fetched via short-lived `agy --hub` processes or directly from Google's API.

**Architecture:** Pure-logic modules (profile discovery, token decoding, quota normalization, formatting) are unit-tested with `node:test`; I/O modules (keychain via `/usr/bin/security`, hub spawning, HTTPS) are thin and verified by an integration script against the real accounts. `extension.ts` wires a TreeView + status bar to a `QuotaService` that fetches all accounts in parallel (hub mode concurrency 2).

**Tech Stack:** TypeScript 5, esbuild (bundle to `dist/extension.js`), `@types/vscode` ^1.90, Node 22 built-ins only at runtime, `node:test` + `tsx` for tests, `@vscode/vsce` for packaging.

**Spec:** `docs/design.md`

## Global Constraints

- Never trigger a keychain dialog: never call `show-keychain-info` or query a keychain before `unlock-keychain -p` succeeded; if reading the unlock password from the real login keychain fails, mark account `locked` and skip it.
- Never write to any keychain or to agy state/settings. Hub uses `--app_data_dir=antigravity-monitor`.
- Tokens only in memory: never logged, never in error messages, never on disk.
- Profiles: real home → name `agy`; each non-dot dir in `~/.agy-homes/` → `agy-<dir>`. Real home from `os.userInfo().homedir`.
- All `security` calls: `/usr/bin/security`, `execFile` (no shell), env `HOME=<profile home>`, timeout 10 s.
- Settings: `agyQuota.method` (`auto`|`hub`|`direct`, default `auto`), `agyQuota.refreshMinutes` (default 5, min 1), `agyQuota.agyPath` (default `~/.local/bin/agy`), `agyQuota.statusBarGroup` (`gemini`|`thirdParty`, default `gemini`).
- Level thresholds: `remainingFraction >= 0.5` ok, `>= 0.2` warn, else low.
- No runtime npm dependencies.

## Review Focus

1. Profile keychain locked after reboot → launcher-style unlock happens first; no dialog. (Task 2 test: `unlockArgs` never includes `show-keychain-info`; integration check after `lock-keychain`.)
2. Bucket without `resetTime` (seen in "Claude and GPT models" at 100%) → shows `100%` with no countdown, no `NaN`. (Task 3 test.)
3. Hub port never opens / agy crashes → that account shows an error after 45 s, process killed, others unaffected. (Task 4 test with fake binary.)
4. Refresh triggered while previous refresh still running → second call reuses the in-flight promise; no duplicate hubs. (Task 6 test.)
5. Extension deactivates mid-refresh → all spawned hub processes are killed. (Task 4 test: `dispose()` kills children.)

---

### Task 1: Scaffold + profile discovery

**Files:**
- Create: `package.json`, `tsconfig.json`, `.vscodeignore`, `.gitignore`, `src/profiles.ts`, `test/profiles.test.ts`

**Interfaces:**
- Produces: `interface Profile { name: string; home: string; keychain: string; isReal: boolean; unlockAccount?: string }` and `discoverProfiles(realHome: string): Profile[]` (sorted: `agy` first, then numeric/alpha by dir name; `keychain = <home>/Library/Keychains/login.keychain-db`; `unlockAccount` = dir name for shadow homes, undefined for real).

- [ ] **Step 1:** `git init`; write `package.json` (name `agy-quota-monitor`, publisher `local`, engines vscode `^1.90.0`, main `dist/extension.js`, scripts `build`=esbuild bundle `src/extension.ts` platform node external vscode, `test`=`node --import tsx --test test/*.test.ts`, `package`=`vsce package --no-dependencies --allow-missing-repository`), contributes left for Task 7. `npm i -D typescript esbuild tsx @types/node @types/vscode@1.90 @vscode/vsce`.
- [ ] **Step 2: Failing test** `test/profiles.test.ts` using a temp dir with `.agy-homes/{2,10,3,.shims}` and a file `.agy-homes/x.txt`:
  ```ts
  assert.deepEqual(discoverProfiles(tmp).map(p => p.name), ['agy','agy-2','agy-3','agy-10']);
  assert.equal(discoverProfiles(tmp)[1].keychain, join(tmp,'.agy-homes/2/Library/Keychains/login.keychain-db'));
  assert.equal(discoverProfiles(tmp)[0].unlockAccount, undefined);
  // no .agy-homes dir → only ['agy']
  ```
- [ ] **Step 3:** run `npm test` → FAIL (module missing).
- [ ] **Step 4:** implement `src/profiles.ts`.
- [ ] **Step 5:** `npm test` → PASS. Commit `feat: scaffold + profile discovery`.

### Task 2: Keychain access (unlock + token read)

**Files:**
- Create: `src/keychain.ts`, `test/keychain.test.ts`

**Interfaces:**
- Consumes: `Profile`.
- Produces:
  - `type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>` (stdout; rejects on non-zero).
  - `interface OAuthToken { access_token: string; refresh_token?: string; expiry?: string; token_type?: string }`
  - `decodeKeyringValue(raw: string): { token: OAuthToken; authMethod?: string }` — strips `go-keyring-base64:` prefix (also accepts raw JSON), base64-decodes, parses `{token, auth_method}`; throws `Error('unrecognised token format')` (message must not include input).
  - `ensureUnlocked(p: Profile, realHome: string, exec?: Exec): Promise<void>` — real profile: no-op. Shadow: `security find-generic-password -s agy-profile-keychain -a <unlockAccount> -w <realHome>/Library/Keychains/login.keychain-db` with HOME=realHome, then `security unlock-keychain -p <pw> <p.keychain>` with HOME=p.home. On failure throws `Error('keychain locked')`.
  - `readToken(p: Profile, realHome: string, exec?: Exec): Promise<OAuthToken>` — `ensureUnlocked` then `security find-generic-password -s gemini -a antigravity -w <p.keychain>` with HOME=p.home → `decodeKeyringValue`.

- [ ] **Step 1: Failing tests:** decode round-trip of `'go-keyring-base64:' + base64(JSON.stringify({token:{access_token:'a',expiry:'2026-11-24T10:00:00Z'},auth_method:'consumer'}))` → `token.access_token==='a'`; garbage → throws with message `unrecognised token format`; with a recording fake `exec`, `readToken(shadowProfile)` issues exactly 3 calls in order `find-generic-password(agy-profile-keychain)`, `unlock-keychain`, `find-generic-password(gemini)`, and no call's args contain `show-keychain-info`; real profile issues 1 call; first call rejecting → `readToken` rejects `keychain locked` and makes no further calls.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** implement; default `exec` = `execFile('/usr/bin/security', …, {timeout:10000, env})`.
- [ ] **Step 4:** `npm test` → PASS. Commit `feat: keychain unlock + token decode`.

### Task 3: Quota model + formatting

**Files:**
- Create: `src/model.ts`, `test/model.test.ts`

**Interfaces:**
- Produces:
  - `type Window = '5h'|'weekly'`; `interface Bucket { window: Window; remaining: number; resetTime?: Date }`; `interface Group { key: 'gemini'|'thirdParty'|string; label: string; buckets: Bucket[] }`
  - `interface AccountQuota { profile: string; email?: string; plan?: string; method: 'hub'|'direct'; fetchedAt: Date; groups: Group[] }`
  - `interface AccountResult { profile: string; quota?: AccountQuota; error?: string }`
  - `fromQuotaSummary(json: any): Group[]` — maps `response.groups[]`; `key` = `gemini` if displayName starts with "Gemini", `thirdParty` if it contains "Claude", else slug; bucket window from `window`, falling back to bucketId suffix (`-5h`/`-weekly`); missing `remainingFraction` → 0 (proto3 JSON omits zero values, so an exhausted bucket has no field).
  - `fromUserStatus(json: any): { email?: string; plan?: string }` — `userStatus.email`, `userStatus.planStatus.planInfo.planName`.
  - `level(f: number): 'ok'|'warn'|'low'` with thresholds from Global Constraints.
  - `formatBucket(b: Bucket, now: Date): string` → `"5h 82% · resets in 2h13m"`, `"weekly 100%"` when no resetTime; countdown `Xd Yh` when ≥ 24 h, `Xh Ym` when ≥ 1 h, `Ym` otherwise, `"now"` if past.
  - `bestAccount(results: AccountResult[], group: string): { profile: string; remaining: number } | undefined` — highest 5h remaining in that group; ties → lower weekly loses; then profile order.
- [ ] **Step 1: Failing tests** using the spike's real payload (fixture `test/fixtures/quota-summary.json`, copied from the spike output in the conversation: two groups, Gemini buckets with resetTime, Claude buckets without) and a trimmed `user-status.json` (`email thanhbx5c@gmail.com`, planName `Pro`): groups keys `['gemini','thirdParty']`; `formatBucket({window:'weekly',remaining:1}, now)==='weekly 100%'`; `formatBucket({window:'5h',remaining:0.823,resetTime:new Date(now+2h13m)})==='5h 82% · resets in 2h13m'`; `level(0.5)==='ok'`, `level(0.2)==='warn'`, `level(0.19)==='low'`; `bestAccount` picks the larger 5h and skips error results.
- [ ] **Step 2–4:** fail → implement → pass. Commit `feat: quota model + formatting`.

### Task 4: Hub fetcher

**Files:**
- Create: `src/hub.ts`, `test/hub.test.ts`, `test/fixtures/fake-agy.mjs`

**Interfaces:**
- Consumes: `Profile`, `ensureUnlocked`, `fromQuotaSummary`, `fromUserStatus`, `AccountQuota`.
- Produces: `class HubFetcher { constructor(opts: { agyPath: string; realHome: string; startTimeoutMs?: number /*45000*/; ensure?: typeof ensureUnlocked }); fetch(p: Profile): Promise<AccountQuota>; dispose(): void }`.
  - Picks a free port (listen on 0, close), random 32-hex CSRF, spawns `agyPath --hub --hub-port=<port> --app_data_dir=antigravity-monitor` with `{...process.env, HOME:p.home, AGY_ENABLE_HUB:'1', ANTIGRAVITY_SERVER_CSRF_TOKEN:csrf}`, `stdio ignore`, `detached:false`; polls `POST /exa.language_server_pb.LanguageServerService/GetUserStatus` every 500 ms until 200 or timeout; then `RetrieveUserQuotaSummary`; always kills the child (SIGTERM, SIGKILL after 3 s) in `finally`. Tracks live children so `dispose()` kills all.
  - Error messages: `hub did not start within ${startTimeoutMs/1000}s`, `hub exited (code N)`, `HTTP <status> from <method>`.
- [ ] **Step 1: Failing tests** with `fake-agy.mjs` (node script: parses `--hub-port`, checks `x-codeium-csrf-token === process.env.ANTIGRAVITY_SERVER_CSRF_TOKEN`, serves fixture JSONs; mode via env `FAKE_MODE=ok|never|crash`): ok → `quota.email==='thanhbx5c@gmail.com'`, 2 groups, `method==='hub'`, child no longer alive after fetch; `never` with `startTimeoutMs:1500` → rejects `hub did not start within 1.5s` and child killed; `crash` → rejects `hub exited`; `dispose()` during a pending `never` fetch kills the child and the fetch rejects. `ensure` stubbed to no-op.
- [ ] **Step 2–4:** fail → implement → pass. Commit `feat: hub fetcher`.

### Task 5: Direct fetcher (endpoint discovery first)

**Files:**
- Create: `src/direct.ts`, `test/direct.test.ts`, `scripts/discover-direct.md` (findings)

**Interfaces:**
- Consumes: `Profile`, `readToken`, `OAuthToken`, `fromQuotaSummary`, `fromUserStatus`.
- Produces: `class DirectFetcher { constructor(opts: { agyPath: string; realHome: string; http?: HttpFn; read?: typeof readToken; now?: () => Date }); fetch(p: Profile): Promise<AccountQuota> }` and `type HttpFn = (url: string, init: { method: string; headers: Record<string,string>; body?: string }) => Promise<{ status: number; json: any }>`.
  - Token: if `expiry` within 2 min of now (or missing), refresh via `POST https://oauth2.googleapis.com/token` (`grant_type=refresh_token`, client id/secret from `extractOAuthClient(agyPath)`), cache refreshed access token in memory per profile until its expiry. Never write back.
  - `extractOAuthClient(agyPath: string): Promise<{ clientId: string; clientSecret: string }>` — scans binary for `/\d+-[a-z0-9]+\.apps\.googleusercontent\.com/` and `/GOCSPX-[A-Za-z0-9_-]{28}/`; picks the pair used for consumer login (determine in Step 1); memoized.
- [ ] **Step 1 (discovery, no code):** from `strings` of the agy binary and a hub-mode run with `AGY` verbose logging, determine: quota endpoint URL + method + body (`cloudcode-pa.googleapis.com/v1internal:…`), user-info source for email/plan, and which client id/secret pair is the consumer one. Record in `scripts/discover-direct.md`. If no workable endpoint is found, record that, make `DirectFetcher.fetch` reject `direct mode unavailable`, and skip Steps 2–5 (auto then always falls back to hub).
- [ ] **Step 2: Failing tests** with stubbed `http`/`read`/`now`: unexpired token → exactly one quota call with `Authorization: Bearer <access>` and no refresh call; expired token → refresh call first, then quota call with new token; second fetch within expiry reuses cached token (no refresh); HTTP 401 → rejects `HTTP 401` and the error string does not contain the token value.
- [ ] **Step 3–5:** fail → implement → pass. Commit `feat: direct fetcher`.

### Task 6: QuotaService (method selection, fallback, concurrency)

**Files:**
- Create: `src/service.ts`, `test/service.test.ts`

**Interfaces:**
- Consumes: `discoverProfiles`, `HubFetcher`, `DirectFetcher`, `AccountResult`.
- Produces: `class QuotaService { constructor(opts: { realHome: string; method: () => 'auto'|'hub'|'direct'; hub: { fetch(p): Promise<AccountQuota>; dispose(): void }; direct: { fetch(p): Promise<AccountQuota> }; profiles?: () => Profile[] }); refresh(): Promise<AccountResult[]>; readonly onDidChange: (cb: (r: AccountResult[]) => void) => void; last: AccountResult[]; dispose(): void }`.
  - `auto`: direct, on reject → hub; error shown only if both fail (`direct: …; hub: …`). Hub calls limited to 2 concurrent; direct unlimited. One account's failure never rejects `refresh()`. Concurrent `refresh()` calls share the in-flight promise.
- [ ] **Step 1: Failing tests** with fake fetchers: auto + direct ok → method `direct`, hub never called; auto + direct fails → hub used, result method `hub`; both fail → `error` contains both messages; hub mode with 4 profiles never has >2 in flight; two overlapping `refresh()` calls → each fetcher called once per profile.
- [ ] **Step 2–4:** fail → implement → pass. Commit `feat: quota service`.

### Task 7: VSCode UI (tree, status bar, commands, settings)

**Files:**
- Create: `src/extension.ts`, `src/tree.ts`, `media/icon.svg`
- Modify: `package.json` (contributes)

**Interfaces:**
- Consumes: `QuotaService`, `formatBucket`, `level`, `bestAccount`, `AccountResult`.
- Produces: commands `agyQuota.refresh`, `agyQuota.openSettings`; view container `agyQuota` (activity bar, icon `media/icon.svg`, title "Agy Quota") with view `agyQuota.accounts`; configuration properties per Global Constraints; activation `onStartupFinished`.
  - Tree: account node label `agy-2`, description `thanhbx5c@gmail.com · Pro · hub · 3m ago`, children groups → buckets (`formatBucket`), bucket icon `pass`/`warning`/`error` by `level`; error accounts show one child with the error text and icon `error`; while refreshing, view `message` = "Refreshing…".
  - Status bar (left, priority 100): `$(pulse) agy-3 · 5h 100%` from `bestAccount(results, statusBarGroup)`, tooltip lists every account's 5h % for that group, command focuses the view; `$(sync~spin) Agy quota…` during first load; `$(warning) Agy quota` if all failed.
  - Timer: `refreshMinutes`, restarted on config change; refresh on activation; `deactivate` → `service.dispose()`.
- [ ] **Step 1:** implement; `npm run build` → no errors; `npx tsc --noEmit` clean.
- [ ] **Step 2:** `npm test` still PASS. Commit `feat: tree view + status bar`.

### Task 8: Package, install, live verification

**Files:**
- Create: `README.md` (settings, methods, safety rules), `scripts/live-check.ts`

**Interfaces:**
- Consumes: everything.
- [ ] **Step 1:** `scripts/live-check.ts` (run with `npx tsx scripts/live-check.ts hub|direct`) prints per profile `name email group window pct reset` using the real fetchers, never prints tokens.
- [ ] **Step 2:** `HOME=… security lock-keychain` profile 3's keychain, then run `live-check hub` → all 4 accounts succeed, no keychain dialog appears (ask the user to confirm no dialog). Emails must be: agy=nguyenthilanbotxuyen1, agy-2=thanhbx5c, agy-3=tranxuangioibotxuyen, agy-4=maimaiyeuem982 (@gmail.com).
- [ ] **Step 3:** `live-check direct` → same emails, and each bucket's % within 1 point of hub's (or direct reported unavailable per Task 5).
- [ ] **Step 4:** `npm run package` → `agy-quota-monitor-0.1.0.vsix`; `code --install-extension agy-quota-monitor-0.1.0.vsix`; ask user to reload VSCode and confirm the view + status bar show 4 accounts. `ps aux | grep 'app_data_dir=antigravity-monitor'` after refresh → no leftover processes.
- [ ] **Step 5:** commit `chore: package v0.1.0`.
