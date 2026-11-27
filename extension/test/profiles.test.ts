import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverProfiles, resolveAgy } from '../src/profiles';

function home(): string { return mkdtempSync(join(tmpdir(), 'agyq-')); }

test('lists real home first then shadow homes in natural order, skipping dot dirs and files', () => {
  const tmp = home();
  for (const d of ['2', '10', '3', '.shims']) mkdirSync(join(tmp, '.agy-homes', d), { recursive: true });
  writeFileSync(join(tmp, '.agy-homes', 'x.txt'), '');
  const ps = discoverProfiles(tmp);
  assert.deepEqual(ps.map(p => p.name), ['agy', 'agy-2', 'agy-3', 'agy-10']);
  assert.equal(ps[1].keychain, join(tmp, '.agy-homes/2/Library/Keychains/login.keychain-db'));
  assert.equal(ps[1].unlockAccount, '2');
  assert.equal(ps[1].isReal, false);
  assert.equal(ps[0].unlockAccount, undefined);
  assert.equal(ps[0].isReal, true);
  assert.equal(ps[0].home, tmp);
});

test('only the real profile when ~/.agy-homes is missing', () => {
  assert.deepEqual(discoverProfiles(home()).map(p => p.name), ['agy']);
});

test('linux: shadow profiles run through their agy-N launcher', () => {
  const tmp = home();
  mkdirSync(join(tmp, '.agy-homes', '2'), { recursive: true });
  const ps = discoverProfiles(tmp, 'linux');
  assert.equal(ps[1].launcher, join(tmp, '.local/bin/agy-2'));
  assert.equal(ps[0].launcher, undefined);
});

test('macOS: no launcher (the extension unlocks the keychain and sets HOME itself)', () => {
  const tmp = home();
  mkdirSync(join(tmp, '.agy-homes', '2'), { recursive: true });
  assert.equal(discoverProfiles(tmp, 'darwin')[1].launcher, undefined);
});

test('windows: only the account currently in Credential Manager, named after the active profile', () => {
  const tmp = home(), lad = home();
  mkdirSync(join(tmp, '.agy-homes', '2'), { recursive: true });
  assert.deepEqual(discoverProfiles(tmp, 'win32', lad).map(p => p.name), ['agy']);
  mkdirSync(join(lad, 'agy-multi'), { recursive: true });
  writeFileSync(join(lad, 'agy-multi', 'active.txt'), 'agy-3');
  const ps = discoverProfiles(tmp, 'win32', lad);
  assert.deepEqual(ps.map(p => p.name), ['agy-3']);
  assert.equal(ps[0].isReal, true);
  assert.equal(ps[0].home, tmp);
  // a running agy-3 session holds the slot: starting another agy would race it
  assert.match(ps[0].skip!, /agy-3 is running/);
  writeFileSync(join(lad, 'agy-multi', 'active.txt'), 'swapping:agy-2');
  assert.equal(discoverProfiles(tmp, 'win32', lad)[0].name, 'agy-2');
  writeFileSync(join(lad, 'agy-multi', 'active.txt'), 'agy');
  assert.equal(discoverProfiles(tmp, 'win32', lad)[0].skip, undefined);
});

test('resolveAgy prefers the setting, then ~/.local/bin, then ~/.gemini/bin, then PATH', () => {
  const tmp = home();
  assert.equal(resolveAgy('', tmp, 'linux'), 'agy');
  mkdirSync(join(tmp, '.gemini/bin'), { recursive: true });
  writeFileSync(join(tmp, '.gemini/bin/agy.exe'), '');
  assert.equal(resolveAgy('', tmp, 'win32'), join(tmp, '.gemini/bin/agy.exe'));
  mkdirSync(join(tmp, '.local/bin'), { recursive: true });
  writeFileSync(join(tmp, '.local/bin/agy'), '');
  assert.equal(resolveAgy('', tmp, 'linux'), join(tmp, '.local/bin/agy'));
  assert.equal(resolveAgy('~/x/agy', tmp, 'linux'), join(tmp, 'x/agy'));
});
