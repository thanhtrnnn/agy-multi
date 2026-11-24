import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DirectFetcher, HttpFn } from '../src/direct';
import { Profile } from '../src/profiles';
import { OAuthToken } from '../src/keychain';

const profile: Profile = { name: 'agy-2', home: '/h', keychain: '/k', isReal: false, unlockAccount: '2' };
const summary = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'quota-summary.json'), 'utf8')).response;
const now = new Date('2026-11-24T08:00:00Z');
const tok = (expiryMs: number): OAuthToken => ({ access_token: 'OLD-SECRET', refresh_token: 'R', expiry: new Date(+now + expiryMs).toISOString() });

function fakeHttp(opts: { quotaStatus?: (auth: string) => number } = {}) {
  const calls: { url: string; auth?: string; ua?: string; body?: string }[] = [];
  const http: HttpFn = async (url, init) => {
    calls.push({ url, auth: init.headers.Authorization, ua: init.headers['User-Agent'], body: init.body });
    if (url.includes('oauth2.googleapis.com/token')) return { status: 200, json: { access_token: 'NEW', expires_in: 3599 } };
    if (url.includes('userinfo')) return { status: 200, json: { email: 'thanhbx5c@gmail.com' } };
    const st = opts.quotaStatus?.(init.headers.Authorization) ?? 200;
    return { status: st, json: st === 200 ? summary : { error: { message: 'nope' } } };
  };
  return { calls, http };
}
const base = (http: HttpFn, token: OAuthToken) => new DirectFetcher({
  agyPath: '/agy', realHome: '/R', http, now: () => now, read: async () => token,
  client: async () => ({ clientId: 'cid', clientSecret: 'sec' }), version: async () => '1.5.15',
});
const quotaCalls = <T extends { url: string }>(c: T[]): T[] => c.filter(x => x.url.includes('retrieveUserQuotaSummary'));

test('fresh token: one quota call with bearer + antigravity user agent, no refresh', async () => {
  const { calls, http } = fakeHttp();
  const q = await base(http, tok(30 * 60_000)).fetch(profile);
  assert.equal(calls.filter(c => c.url.includes('/token')).length, 0);
  const qc = quotaCalls(calls);
  assert.equal(qc.length, 1);
  assert.equal(qc[0].auth, 'Bearer OLD-SECRET');
  assert.equal(qc[0].ua, 'antigravity/1.5.15 darwin/arm64');
  assert.equal(q.method, 'direct');
  assert.equal(q.email, 'thanhbx5c@gmail.com');
  assert.deepEqual(q.groups.map(g => g.key), ['gemini', 'thirdParty']);
});

test('token expiring within 2 min is refreshed first', async () => {
  const { calls, http } = fakeHttp();
  await base(http, tok(60_000)).fetch(profile);
  assert.ok(calls[0].url.includes('oauth2.googleapis.com/token'));
  assert.equal(quotaCalls(calls)[0].auth, 'Bearer NEW');
});

test('refreshed token is cached for the next fetch', async () => {
  const { calls, http } = fakeHttp();
  const f = base(http, tok(60_000));
  await f.fetch(profile); await f.fetch(profile);
  assert.equal(calls.filter(c => c.url.includes('/token')).length, 1);
});

test('401 with a stored token triggers one refresh and retry', async () => {
  const { calls, http } = fakeHttp({ quotaStatus: a => (a === 'Bearer OLD-SECRET' ? 401 : 200) });
  const q = await base(http, tok(30 * 60_000)).fetch(profile);
  assert.equal(q.groups.length, 2);
  assert.deepEqual(quotaCalls(calls).map(c => c.auth), ['Bearer OLD-SECRET', 'Bearer NEW']);
});

test('persistent 401 rejects without leaking the token', async () => {
  const { http } = fakeHttp({ quotaStatus: () => 401 });
  await assert.rejects(base(http, tok(30 * 60_000)).fetch(profile),
    (e: Error) => /HTTP 401/.test(e.message) && !e.message.includes('SECRET') && !e.message.includes('NEW'));
});

test('direct mode reports only the groups the API returns (no guessed Gemini group)', async () => {
  const thirdOnly = { groups: summary.groups.filter((g: any) => !/^Gemini/.test(g.displayName)) };
  const urls: string[] = [];
  const http: HttpFn = async (url) => {
    urls.push(url);
    if (url.includes('userinfo')) return { status: 200, json: { email: 'e' } };
    if (url.endsWith('retrieveUserQuotaSummary')) return { status: 200, json: thirdOnly };
    return { status: 200, json: { buckets: [{ modelId: 'gemini-2.5-flash', remainingFraction: 1 }] } };
  };
  const q = await base(http, tok(30 * 60_000)).fetch(profile);
  assert.deepEqual(q.groups.map(g => g.key), ['thirdParty']);
  assert.ok(!urls.some(u => u.endsWith('retrieveUserQuota')));
});
