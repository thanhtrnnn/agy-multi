import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromQuotaSummary, fromUserStatus, level, formatBucket, bestAccount, statusSummary, AccountResult, Group } from '../src/model';

const fx = (n: string) => JSON.parse(readFileSync(join(__dirname, 'fixtures', n), 'utf8'));
const now = new Date('2026-11-24T08:00:00Z');
const H = 3600_000, M = 60_000;

test('maps the live quota summary into gemini + thirdParty groups', () => {
  const g = fromQuotaSummary(fx('quota-summary.json'));
  assert.deepEqual(g.map(x => x.key), ['gemini', 'thirdParty']);
  assert.deepEqual(g[0].buckets.map(b => b.window), ['weekly', '5h']);
  assert.equal(g[0].buckets[1].remaining, 1);
  assert.ok(g[0].buckets[1].resetTime instanceof Date);
  assert.equal(g[1].buckets[0].resetTime, undefined);
});

test('missing remainingFraction means exhausted (proto3 omits zero)', () => {
  const g = fromQuotaSummary({ response: { groups: [{ displayName: 'Gemini Models', buckets: [{ bucketId: 'gemini-5h' }] }] } });
  assert.equal(g[0].buckets[0].remaining, 0);
  assert.equal(g[0].buckets[0].window, '5h');
});

test('user status gives email and plan', () => {
  assert.deepEqual(fromUserStatus(fx('user-status.json')), { email: 'thanhbx5c@gmail.com', plan: 'Pro' });
});

test('levels use 0.5 / 0.2 thresholds', () => {
  assert.equal(level(0.5), 'ok');
  assert.equal(level(0.2), 'warn');
  assert.equal(level(0.19), 'low');
});

test('formats buckets with and without reset time', () => {
  assert.equal(formatBucket({ window: 'weekly', remaining: 1 }, now), 'weekly 100%');
  assert.equal(formatBucket({ window: '5h', remaining: 0.823, resetTime: new Date(+now + 2 * H + 13 * M) }, now), '5h 82% · resets in 2h13m');
  assert.equal(formatBucket({ window: 'weekly', remaining: 0.5, resetTime: new Date(+now + 50 * H) }, now), 'weekly 50% · resets in 2d2h');
  assert.equal(formatBucket({ window: '5h', remaining: 0, resetTime: new Date(+now + 7 * M) }, now), '5h 0% · resets in 7m');
  assert.equal(formatBucket({ window: '5h', remaining: 0, resetTime: new Date(+now - M) }, now), '5h 0% · resets now');
});

const acct = (profile: string, five: number, weekly: number): AccountResult => ({
  profile, quota: { profile, method: 'hub', fetchedAt: now, groups: [
    { key: 'gemini', label: 'Gemini Models', buckets: [{ window: 'weekly', remaining: weekly }, { window: '5h', remaining: five }] } as Group] },
});

test('best account = highest 5h in group, tie broken by weekly, errors skipped', () => {
  const rs = [acct('agy', 0.3, 1), acct('agy-2', 0.9, 0.2), acct('agy-3', 0.9, 0.8), { profile: 'agy-4', error: 'x' }];
  assert.deepEqual(bestAccount(rs, 'gemini'), { profile: 'agy-3', remaining: 0.9 });
  assert.equal(bestAccount([{ profile: 'agy', error: 'x' }], 'gemini'), undefined);
});

test('plan comes from the Google AI subscription tier when present', () => {
  const json = { userStatus: { email: 'a@x', planStatus: { planInfo: { planName: 'Pro' } },
    userTier: { id: 'g1-ultra-tier', name: 'Google AI Ultra' } } };
  assert.equal(fromUserStatus(json).plan, 'Ultra');
});

const sacct = (profile: string, plan: string | undefined, gem5: number, tp5: number): AccountResult => ({
  profile, quota: { profile, plan, method: 'hub', fetchedAt: new Date(0), groups: [
    { key: 'gemini', label: 'Gemini Models', buckets: [{ window: '5h', remaining: gem5 }] },
    { key: 'thirdParty', label: 'Claude and GPT models', buckets: [{ window: '5h', remaining: tp5 }] },
  ] },
});

test('status bar text names the best account and its plan', () => {
  const s = statusSummary([sacct('agy', 'Ultra', 0.9, 0.1), sacct('agy-2', 'Pro', 0.4, 1)], 'gemini');
  assert.equal(s.text, '$(pulse) agy · Ultra · 5h 90%');
});

test('status bar tooltip has a row per account with plan and both groups', () => {
  const s = statusSummary([sacct('agy', 'Ultra', 0.9, 0.1), sacct('agy-2', 'Pro', 0.4, 1),
    { profile: 'agy-3', error: 'keychain locked' }], 'gemini');
  assert.match(s.tooltip, /\| agy \| Ultra \| 90% \| 10% \|/);
  assert.match(s.tooltip, /\| agy-2 \| Pro \| 40% \| 100% \|/);
  assert.match(s.tooltip, /\| agy-3 \| keychain locked \|/);
});

test('status bar warns when no account has quota data', () => {
  assert.equal(statusSummary([{ profile: 'agy', error: 'x' }], 'gemini').text, '$(warning) Agy quota');
});
