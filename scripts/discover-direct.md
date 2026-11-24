# Direct-mode discovery (2026-11-24, agy 1.5.15)

- Quota: `POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary`,
  body `{}` (proto field `project` optional), headers `Authorization: Bearer <access>`,
  `Content-Type: application/json`, **`User-Agent: antigravity/<version> darwin/arm64`**.
  Without that User-Agent the API answers 403 SUBSCRIPTION_REQUIRED ("valid license").
  Response = the hub's `response` object (`groups[].buckets[]`), i.e. no `response` wrapper.
- Version: `~/.gemini/bin/agy.version.json` → `version`.
- Email: `GET https://www.googleapis.com/oauth2/v2/userinfo` (token has `email` scope). Plan name is
  not available from a direct call (hub-only).
- Token: keychain JSON `token.{access_token, token_type, refresh_token, expiry, expires_in}`.
  The stored `expiry` is not trustworthy: agy-2's token had a future expiry but tokeninfo said invalid.
  → refresh when near expiry AND on any 401, once.
- OAuth client: token `aud` = `1071006060591-…apps.googleusercontent.com`; the binary embeds 3 client ids and
  3 `GOCSPX-` secrets; exactly one pair refreshes successfully (others → `invalid_client`). Extract all from the
  binary at runtime and try pairs until one works; memoize.
