import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardHtml, ring } from '../src/dashboard';
import { AccountResult } from '../src/model';

const now = new Date('2026-11-24T10:00:00Z');
const acct = (profile: string, plan: string, gem5: number, email = `${profile}@x.com`): AccountResult => ({
  profile, quota: { profile, email, plan, method: 'hub', fetchedAt: now, groups: [
    { key: 'gemini', label: 'Gemini Models', buckets: [
      { window: '5h', remaining: gem5, resetTime: new Date('2026-11-24T12:13:00Z') },
      { window: 'weekly', remaining: 0.5 }] },
    { key: 'thirdParty', label: 'Claude and GPT models', buckets: [{ window: '5h', remaining: 0.1 }] },
  ] },
});
const opts = { now, group: 'gemini', nonce: 'N0NCE', cspSource: 'vscode-resource:' };

test('ring arc length is proportional to remaining and colored by level', () => {
  const full = ring(1, '5h', ''), half = ring(0.3, '5h', ''), low = ring(0.1, '5h', '');
  const dash = (s: string) => Number(/stroke-dasharray="([\d.]+) /.exec(s)![1]);
  assert.ok(dash(full) > dash(half) && dash(half) > dash(low) && dash(low) > 0);
  assert.match(full, /class="ring ok"/); assert.match(half, /class="ring warn"/); assert.match(low, /class="ring low"/);
  assert.match(half, />30%</);
});

test('one card per account with plan badge, email and reset countdown', () => {
  const html = dashboardHtml([acct('agy', 'Ultra', 0.94), acct('agy-2', 'Pro', 1)], opts);
  assert.equal(html.match(/class="card[ "]/g)?.length, 2);
  assert.match(html, /class="badge ultra">Ultra</);
  assert.match(html, /class="badge">Pro</);
  assert.match(html, /agy@x\.com/);
  assert.match(html, /resets in 2h13m/);
  assert.match(html, /Gemini Models/); assert.match(html, /Claude and GPT models/);
});

test('the account with the most quota is marked best', () => {
  const html = dashboardHtml([acct('agy', 'Ultra', 0.4), acct('agy-2', 'Pro', 0.9)], opts);
  assert.match(html, /class="card best"[^>]*data-profile="agy-2"/);
  assert.doesNotMatch(html, /class="card best"[^>]*data-profile="agy"/);
});

test('error accounts render a card with the escaped error', () => {
  const html = dashboardHtml([{ profile: 'agy-3', error: 'boom <script>alert(1)</script>' }], opts);
  assert.match(html, /data-profile="agy-3"/);
  assert.match(html, /boom &lt;script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
});

test('page is locked down by CSP and only runs the nonce script', () => {
  const html = dashboardHtml([acct('agy', 'Pro', 1, '"><img src=x onerror=1>')], opts);
  assert.match(html, /Content-Security-Policy[^>]*default-src 'none'[^>]*script-src 'nonce-N0NCE'/);
  assert.equal(html.match(/<script/g)?.length, 1);
  assert.doesNotMatch(html, /<img src=x/);
});

test('empty state while loading', () => {
  assert.match(dashboardHtml([], opts), /Loading quota/);
});
