import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeKeyringValue, readToken, Exec } from '../src/keychain';
import { Profile } from '../src/profiles';

const enc = (o: unknown) => 'go-keyring-base64:' + Buffer.from(JSON.stringify(o)).toString('base64');
const sample = { token: { access_token: 'a', expiry: '2026-11-24T10:00:00Z' }, auth_method: 'consumer' };

const real: Profile = { name: 'agy', home: '/R', keychain: '/R/Library/Keychains/login.keychain-db', isReal: true };
const shadow: Profile = { name: 'agy-2', home: '/R/.agy-homes/2', keychain: '/R/.agy-homes/2/Library/Keychains/login.keychain-db', isReal: false, unlockAccount: '2' };

let lockState = '3';
function recorder(fail?: number) {
  const calls: { args: string[]; home?: string }[] = [];
  const exec: Exec = async (_f, args, env) => {
    calls.push({ args, home: env.HOME });
    if (fail === calls.length) throw new Error('exit 44');
    if (args[0] === '-c') return lockState + '\n'; // keychain status probe
    return args.includes('gemini') ? enc(sample) + '\n' : 'pw\n';
  };
  return { calls, exec };
}

test('decodes go-keyring-base64 token value', () => {
  const d = decodeKeyringValue(enc(sample));
  assert.equal(d.token.access_token, 'a');
  assert.equal(d.authMethod, 'consumer');
});

test('accepts raw JSON token value', () => {
  assert.equal(decodeKeyringValue(JSON.stringify(sample)).token.access_token, 'a');
});

test('garbage value throws without echoing input', () => {
  assert.throws(() => decodeKeyringValue('go-keyring-base64:SECRETxx'), (e: Error) =>
    e.message === 'unrecognised token format' && !e.message.includes('SECRET'));
});

test('shadow profile: fetch unlock password, unlock, then read token — never show-keychain-info', async () => {
  const { calls, exec } = recorder();
  const t = await readToken(shadow, '/R', exec);
  assert.equal(t.access_token, 'a');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map(c => c.args[0]), ['-c', 'find-generic-password', 'unlock-keychain', 'find-generic-password']);
  assert.ok(calls[1].args.includes('agy-profile-keychain') && calls[1].home === '/R');
  assert.ok(calls[2].args.includes('pw') && calls[2].home === shadow.home);
  assert.ok(calls[3].args.includes(shadow.keychain) && calls[3].home === shadow.home);
  assert.ok(calls.every(c => !c.args.includes('show-keychain-info')));
});

test('real profile: status probe then a single token read', async () => {
  const { calls, exec } = recorder();
  await readToken(real, '/R', exec);
  assert.deepEqual(calls.map(c => c.args[0]), ['-c', 'find-generic-password']);
});

test('locked real login keychain: no security call at all (it would pop a dialog)', async () => {
  lockState = '2';
  try {
    for (const p of [real, shadow]) {
      const { calls, exec } = recorder();
      await assert.rejects(readToken(p, '/R', exec), /keychain locked/);
      assert.deepEqual(calls.map(c => c.args[0]), ['-c']);
      assert.ok(calls[0].args.includes('/R/Library/Keychains/login.keychain-db'));
    }
  } finally { lockState = '3'; }
});

test('failing password lookup → keychain locked, no further calls', async () => {
  const { calls, exec } = recorder(2);
  await assert.rejects(readToken(shadow, '/R', exec), /keychain locked/);
  assert.equal(calls.length, 2);
});
