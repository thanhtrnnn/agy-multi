import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HubFetcher } from '../src/hub';
import { Profile } from '../src/profiles';

const FAKE = join(__dirname, 'fixtures', 'fake-agy.mjs');
const profile: Profile = { name: 'agy-2', home: tmpdir(), keychain: '/x', isReal: false, unlockAccount: '2' };
const noUnlock = async () => {};

function withMode(mode: string): string {
  const pidfile = join(mkdtempSync(join(tmpdir(), 'agyq-hub-')), 'pid');
  process.env.FAKE_MODE = mode; process.env.FAKE_PIDFILE = pidfile;
  return pidfile;
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidOf = (f: string) => Number(readFileSync(f, 'utf8'));
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('fetches status + quota from the hub and stops it', async () => {
  const pf = withMode('ok');
  const q = await new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: noUnlock }).fetch(profile);
  assert.equal(q.email, 'thanhbx5c@gmail.com');
  assert.equal(q.plan, 'Pro');
  assert.equal(q.method, 'hub');
  assert.equal(q.profile, 'agy-2');
  assert.equal(q.groups.length, 2);
  await sleep(300);
  assert.equal(alive(pidOf(pf)), false);
});

test('hub that never opens its port times out and is killed', async () => {
  const pf = withMode('never');
  await assert.rejects(new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: noUnlock, startTimeoutMs: 1500 }).fetch(profile),
    /hub did not start within 1.5s/);
  await sleep(300);
  assert.equal(alive(pidOf(pf)), false);
});

test('crashing hub reports its exit', async () => {
  withMode('crash');
  await assert.rejects(new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: noUnlock }).fetch(profile), /hub exited \(code 3\)/);
});

test('dispose kills a pending hub and rejects the fetch', async () => {
  const pf = withMode('never');
  const h = new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: noUnlock, startTimeoutMs: 30_000 });
  const p = h.fetch(profile);
  for (let i = 0; i < 50 && !existsSync(pf); i++) await sleep(50);
  h.dispose();
  await assert.rejects(p);
  await sleep(300);
  assert.equal(alive(pidOf(pf)), false);
});

test('unlock failure is reported without spawning', async () => {
  withMode('ok');
  const h = new HubFetcher({ agyPath: '/nonexistent', realHome: '/R', ensure: async () => { throw new Error('keychain locked'); } });
  await assert.rejects(h.fetch(profile), /keychain locked/);
});

test('stopping the hub also kills processes it started (whole process group)', async () => {
  withMode('ok');
  const childPf = join(mkdtempSync(join(tmpdir(), 'agyq-gc-')), 'pid');
  process.env.FAKE_CHILD_PIDFILE = childPf;
  try {
    await new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: noUnlock }).fetch(profile);
    await sleep(500);
    assert.equal(alive(pidOf(childPf)), false);
  } finally { delete process.env.FAKE_CHILD_PIDFILE; }
});

test('dispose before the hub is spawned prevents the spawn', async () => {
  const pf = withMode('never');
  const h = new HubFetcher({ agyPath: FAKE, realHome: '/R', ensure: async () => { await sleep(50); } });
  const p = h.fetch(profile);
  h.dispose();
  await assert.rejects(p, /disposed/);
  await sleep(300);
  assert.equal(existsSync(pf), false);
});
