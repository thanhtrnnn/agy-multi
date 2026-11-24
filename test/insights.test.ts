import { test } from 'node:test';
import assert from 'node:assert/strict';
import { History, hoverSvg, insights } from '../src/insights';
import { AccountResult } from '../src/model';

const T0 = new Date('2026-11-24T10:00:00Z');
const at = (min: number) => new Date(+T0 + min * 60_000);
const acct = (profile: string, gem5: number, opts: { plan?: string; tp5?: number; gemReset?: Date; weekly?: number } = {}): AccountResult => ({
  profile, quota: { profile, plan: opts.plan ?? 'Pro', method: 'hub', fetchedAt: T0, groups: [
    { key: 'gemini', label: 'Gemini Models', buckets: [
      { window: '5h', remaining: gem5, ...(opts.gemReset ? { resetTime: opts.gemReset } : {}) },
      { window: 'weekly', remaining: opts.weekly ?? 0.8 }] },
    { key: 'thirdParty', label: 'Claude and GPT models', buckets: [{ window: '5h', remaining: opts.tp5 ?? 1 }] },
  ] },
});

test('history burn rate: % per hour over the samples since the last reset', () => {
  const h = new History();
  h.record([acct('agy', 0.9)], at(0));
  h.record([acct('agy', 0.8)], at(30));
  h.record([acct('agy', 0.7)], at(60));
  assert.ok(Math.abs(h.burnPerHour('agy', 'gemini')! - 0.2) < 1e-9);
});

test('history forgets samples before a reset (quota jumped back up)', () => {
  const h = new History();
  h.record([acct('agy', 0.3)], at(0));
  h.record([acct('agy', 0.1)], at(30));
  h.record([acct('agy', 1)], at(60));
  h.record([acct('agy', 0.95)], at(90));
  assert.ok(Math.abs(h.burnPerHour('agy', 'gemini')! - 0.1) < 1e-9);
});

test('no burn rate with too little history or no usage', () => {
  const h = new History();
  h.record([acct('agy', 0.9)], at(0));
  assert.equal(h.burnPerHour('agy', 'gemini'), undefined);
  h.record([acct('agy', 0.9)], at(30));
  assert.equal(h.burnPerHour('agy', 'gemini'), undefined);
});

test('history round-trips through JSON (persisted across reloads)', () => {
  const h = new History();
  h.record([acct('agy', 0.9)], at(0)); h.record([acct('agy', 0.7)], at(60));
  const h2 = History.fromJSON(JSON.parse(JSON.stringify(h.toJSON())));
  assert.ok(Math.abs(h2.burnPerHour('agy', 'gemini')! - 0.2) < 1e-9);
});

test('insights: best account, next reset, low warning, burn projection', () => {
  const h = new History();
  h.record([acct('agy', 0.5)], at(-60));
  const rs = [acct('agy', 0.3, { gemReset: at(240) }), acct('agy-2', 0.95, { gemReset: at(30) }), acct('agy-3', 0.1, { tp5: 0.05 })];
  h.record(rs, at(0));
  const lines = insights(rs, h, 'gemini', at(0)).join('\n');
  assert.match(lines, /Use \*\*agy-2\*\* now/);
  assert.match(lines, /Next reset: agy-2 Gemini in 30m/);
  assert.match(lines, /Low: agy-3 Gemini 10%, agy-3 Claude\/GPT 5%/);
  assert.match(lines, /agy Gemini −20%\/h → empty in ~1h30m, before its reset/);
});

test('hover chart: one 5h bar per account and group, width proportional, escaped labels', () => {
  const svg = hoverSvg([acct('agy', 0.5, { plan: 'Ultra' }), acct('a<b>', 1)], 'gemini');
  assert.match(svg, /^<svg[^>]*xmlns="http:\/\/www.w3.org\/2000\/svg"/);
  const w = [...svg.matchAll(/<rect class="b5" [^>]*width="([\d.]+)"/g)].map(m => Number(m[1]));
  assert.equal(w.length, 4);
  assert.ok(Math.abs(w[0] * 2 - w[2]) < 0.01, `agy gemini half of a<b> gemini: ${w}`);
  assert.match(svg, /a&lt;b&gt;/);
  assert.match(svg, /Ultra/);
  assert.match(svg, />50%</);
});

test('hover chart renders error accounts as a note, not bars', () => {
  const svg = hoverSvg([{ profile: 'agy-4', error: 'keychain locked' }], 'gemini');
  assert.match(svg, /keychain locked/);
  assert.doesNotMatch(svg, /class="b5"/);
});

test('no burn line when the account outlasts its reset', () => {
  const h = new History();
  h.record([acct('agy', 0.95, { gemReset: at(120) })], at(-60));
  const rs = [acct('agy', 0.9, { gemReset: at(60) })];
  h.record(rs, at(0));
  assert.doesNotMatch(insights(rs, h, 'gemini', at(0)).join('\n'), /flame/);
});
