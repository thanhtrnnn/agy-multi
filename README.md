# Agy Quota Monitor

VSCode sidebar + status bar showing remaining Antigravity quota for every agy account on this Mac
(`agy` = real home, `agy-N` = `~/.agy-homes/N`).

## Methods (`agyQuota.method`)
| method | how | shows |
|---|---|---|
| `auto` (default) | hub, falling back to direct per account | everything (direct fallback: Claude/GPT only) |
| `hub` | short-lived `agy --hub --app_data_dir=antigravity-monitor` per account (max 2 at once), stopped after reading | Gemini + Claude/GPT, 5h + weekly, email, plan |
| `direct` | reads the account's token with `/usr/bin/security` and calls `cloudcode-pa` `retrieveUserQuotaSummary` | Claude/GPT group only (Google doesn't expose Gemini quota there), email |

Other settings: `agyQuota.refreshMinutes` (5), `agyQuota.agyPath` (`~/.local/bin/agy`),
`agyQuota.statusBarGroup` (`gemini` | `thirdParty`).

## Safety rules
- Profile keychains are always unlocked (password from the real login keychain) before anything
  touches them — a locked keychain would otherwise pop a macOS password dialog.
- Nothing is ever written to a keychain or to agy's state; tokens stay in memory, never logged.

## Develop
`npm test` · `npm run typecheck` · `npx tsx scripts/live-check.ts hub|direct` · `npm run package`

## Dashboard
Click the status bar item (bottom right) or the graph icon in the Agy Quota view to open the dashboard: one card per account with its plan, and ring gauges for 5h and weekly quota per model group. The account with the most quota left is highlighted.

## Status bar hover
Hovering the status bar item shows a bar chart of every account (thick bar = 5h, thin = weekly) and insights: which account to use now, the next reset, low quotas, and a warning when an account is burning quota fast enough to run out before its reset. The burn rate comes from recent refreshes; only percentages and timestamps are kept, in VSCode extension storage.
