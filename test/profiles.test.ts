import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverProfiles } from '../src/profiles';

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
