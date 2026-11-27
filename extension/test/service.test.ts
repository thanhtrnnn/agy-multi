import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QuotaService } from '../src/service';
import { Profile } from '../src/profiles';
import { AccountQuota } from '../src/model';

const profiles: Profile[] = ['agy', 'agy-2', 'agy-3', 'agy-4'].map((name, i) =>
  ({ name, home: `/h${i}`, keychain: '/k', isReal: i === 0, unlockAccount: i ? String(i + 1) : undefined }));
const q = (p: Profile, method: 'hub' | 'direct'): AccountQuota => ({ profile: p.name, method, fetchedAt: new Date(), groups: [] });
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function fetchers(o: { directFails?: boolean; hubFails?: boolean; hubDelay?: number } = {}) {
  const calls = { hub: 0, direct: 0, hubInFlight: 0, hubMax: 0 };
  const hub = {
    async fetch(p: Profile) {
      calls.hub++; calls.hubInFlight++; calls.hubMax = Math.max(calls.hubMax, calls.hubInFlight);
      try { await sleep(o.hubDelay ?? 5); if (o.hubFails) throw new Error('hub boom'); return q(p, 'hub'); }
      finally { calls.hubInFlight--; }
    },
    disposed: false, dispose() { this.disposed = true; },
  };
  const direct = { async fetch(p: Profile) { calls.direct++; if (o.directFails) throw new Error('direct boom'); return q(p, 'direct'); } };
  return { calls, hub, direct };
}
const svc = (method: 'auto' | 'hub' | 'direct', f: ReturnType<typeof fetchers>) =>
  new QuotaService({ realHome: '/R', method: () => method, hub: f.hub, direct: f.direct, profiles: () => profiles });

test('auto uses the hub when it works and never calls direct', async () => {
  const f = fetchers();
  const r = await svc('auto', f).refresh();
  assert.deepEqual(r.map(x => x.quota?.method), ['hub', 'hub', 'hub', 'hub']);
  assert.equal(f.calls.direct, 0);
});

test('auto falls back to direct per account when the hub fails', async () => {
  const f = fetchers({ hubFails: true });
  const r = await svc('auto', f).refresh();
  assert.deepEqual(r.map(x => x.quota?.method), ['direct', 'direct', 'direct', 'direct']);
});

test('both failing reports both errors on the account, refresh still resolves', async () => {
  const f = fetchers({ directFails: true, hubFails: true });
  const r = await svc('auto', f).refresh();
  assert.equal(r.length, 4);
  assert.equal(r[0].error, 'hub: hub boom; direct: direct boom');
});

test('hub mode runs at most 2 hubs at once', async () => {
  const f = fetchers({ hubDelay: 30 });
  await svc('hub', f).refresh();
  assert.equal(f.calls.hub, 4);
  assert.equal(f.calls.hubMax, 2);
});

test('overlapping refreshes share one run', async () => {
  const f = fetchers({ hubDelay: 30 });
  const s = svc('hub', f);
  const [a, b] = await Promise.all([s.refresh(), s.refresh()]);
  assert.equal(f.calls.hub, 4);
  assert.equal(a, b);
});

test('results are published to listeners and kept as last', async () => {
  const f = fetchers();
  const s = svc('direct', f);
  let seen: unknown;
  s.onDidChange(r => (seen = r));
  const r = await s.refresh();
  assert.equal(seen, r);
  assert.equal(s.last, r);
});

test('dispose disposes the hub fetcher', () => {
  const f = fetchers();
  svc('hub', f).dispose();
  assert.equal(f.hub.disposed, true);
});

test('direct and the auto fallback are macOS-only (they read the macOS keychain)', async () => {
  const f = fetchers({ hubFails: true });
  const mk = (method: 'auto' | 'direct') => new QuotaService({ realHome: '/R', method: () => method, hub: f.hub, direct: f.direct,
    profiles: () => profiles.slice(0, 1), platform: 'linux' });
  assert.match((await mk('direct').refresh())[0].error!, /direct mode is macOS-only/);
  assert.match((await mk('auto').refresh())[0].error!, /^hub boom$/);
  assert.equal(f.calls.direct, 0);
});

test('a profile marked skip is reported, never fetched', async () => {
  const f = fetchers();
  const r = await new QuotaService({ realHome: '/R', method: () => 'hub', hub: f.hub, direct: f.direct,
    profiles: () => [{ ...profiles[0], skip: 'agy-2 is running' }] }).refresh();
  assert.equal(r[0].error, 'agy-2 is running');
  assert.equal(f.calls.hub + f.calls.direct, 0);
});
