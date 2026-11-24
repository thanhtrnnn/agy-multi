import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { Profile } from './profiles';

/** Runs a command without a shell; resolves stdout, rejects on non-zero exit. */
export type Exec = (file: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>;

export interface OAuthToken { access_token: string; refresh_token?: string; expiry?: string; token_type?: string }

const SECURITY = '/usr/bin/security';

export const defaultExec: Exec = (file, args, env) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { env, timeout: 10_000, maxBuffer: 1 << 20 }, (err, stdout) =>
      // never include stdout/stderr in errors: they can hold secrets
      err ? reject(new Error(`${file} ${args[0]} failed (${(err as NodeJS.ErrnoException).code ?? 'error'})`)) : resolve(stdout)));

export function decodeKeyringValue(raw: string): { token: OAuthToken; authMethod?: string } {
  try {
    const s = raw.trim();
    const json = s.startsWith('go-keyring-base64:')
      ? Buffer.from(s.slice('go-keyring-base64:'.length), 'base64').toString('utf8')
      : s;
    const d = JSON.parse(json);
    if (!d?.token?.access_token) throw new Error();
    return { token: d.token, authMethod: d.auth_method };
  } catch {
    throw new Error('unrecognised token format');
  }
}

const envFor = (home: string): NodeJS.ProcessEnv => ({ ...process.env, HOME: home });

// SecKeychainGetStatus never shows UI (unlike `security show-keychain-info` or any item query on a
// locked keychain). Prints the status bits; bit 1 = kSecUnlockStateStatus.
const STATUS_PROBE = [
  'import ctypes,sys',
  "S=ctypes.cdll.LoadLibrary('/System/Library/Frameworks/Security.framework/Security')",
  'kc=ctypes.c_void_p();st=ctypes.c_uint32()',
  'ok=S.SecKeychainOpen(sys.argv[1].encode(),ctypes.byref(kc))==0 and S.SecKeychainGetStatus(kc,ctypes.byref(st))==0',
  'print(st.value if ok else 0)',
].join('\n');

/** True only when the keychain file is known to be unlocked; never prompts. */
export async function isUnlocked(keychain: string, exec: Exec = defaultExec): Promise<boolean> {
  try {
    return (Number((await exec('/usr/bin/python3', ['-c', STATUS_PROBE, keychain], { ...process.env })).trim()) & 1) === 1;
  } catch {
    return false;
  }
}

/**
 * Unlocks a shadow profile's keychain with its password from the real login keychain.
 * Never queries the profile keychain before unlocking: that would pop a GUI dialog.
 */
export async function ensureUnlocked(p: Profile, realHome: string, exec: Exec = defaultExec): Promise<void> {
  // every path reads the real login keychain (unlock password, or agy's own token for `agy`);
  // if it is locked, any query would pop a macOS dialog — skip the account instead
  if (!(await isUnlocked(join(realHome, 'Library/Keychains/login.keychain-db'), exec))) throw new Error('keychain locked');
  if (p.isReal || !p.unlockAccount) return;
  try {
    const pw = (await exec(SECURITY, ['find-generic-password', '-s', 'agy-profile-keychain', '-a', p.unlockAccount, '-w',
      join(realHome, 'Library/Keychains/login.keychain-db')], envFor(realHome))).trim();
    await exec(SECURITY, ['unlock-keychain', '-p', pw, p.keychain], envFor(p.home));
  } catch {
    throw new Error('keychain locked');
  }
}

export async function readToken(p: Profile, realHome: string, exec: Exec = defaultExec): Promise<OAuthToken> {
  await ensureUnlocked(p, realHome, exec);
  const raw = await exec(SECURITY, ['find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', p.keychain], envFor(p.home));
  return decodeKeyringValue(raw).token;
}
