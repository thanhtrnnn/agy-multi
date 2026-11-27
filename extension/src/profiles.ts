import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Profile {
  name: string;
  home: string;
  keychain: string;
  isReal: boolean;
  /** account name of this profile's keychain password in the real login keychain (macOS) */
  unlockAccount?: string;
  /** Linux: start agy through this agy-N launcher (it sets up the profile's private keyring) */
  launcher?: string;
  /** do not fetch; show this instead (Windows: an agy-N session holds the shared login slot) */
  skip?: string;
}

const keychainOf = (home: string) => join(home, 'Library/Keychains/login.keychain-db');

/**
 * macOS / Linux: `agy` = real home; every non-dot directory in ~/.agy-homes = `agy-<dir>`.
 * Windows: profiles take turns in the one Credential Manager slot, so only the account currently
 * in it is visible; it is named after the active profile (agy-multi writes active.txt).
 */
export function discoverProfiles(realHome: string, platform: string = process.platform,
  localAppData: string | undefined = process.env.LOCALAPPDATA): Profile[] {
  if (platform === 'win32') {
    let active = 'agy';
    try { if (localAppData) active = readFileSync(join(localAppData, 'agy-multi', 'active.txt'), 'utf8').trim() || 'agy'; }
    catch { /* no agy-multi state: main account */ }
    const name = active.replace(/^(swapping|restoring):/, '');
    // Starting `agy --hub` now would share agy-N's login mid-session and race its swap-back.
    const skip = active === 'agy' ? undefined : `${name} is running; quota is shown again after it exits`;
    return [{ name, home: realHome, keychain: '', isReal: true, ...(skip ? { skip } : {}) }];
  }
  const profiles: Profile[] = [{ name: 'agy', home: realHome, keychain: keychainOf(realHome), isReal: true }];
  const root = join(realHome, '.agy-homes');
  if (!existsSync(root)) return profiles;
  const dirs = readdirSync(root)
    .filter(d => !d.startsWith('.') && statSync(join(root, d)).isDirectory())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const d of dirs) {
    const home = join(root, d);
    profiles.push({ name: `agy-${d}`, home, keychain: keychainOf(home), isReal: false, unlockAccount: d,
      ...(platform === 'darwin' ? {} : { launcher: join(realHome, '.local/bin', `agy-${d}`) }) });
  }
  return profiles;
}

/** agyPath setting (may start with ~/), else ~/.local/bin/agy, else ~/.gemini/bin/agy[.exe], else `agy` on PATH. */
export function resolveAgy(setting: string, realHome: string, platform: string = process.platform): string {
  if (setting) return setting.startsWith('~/') ? join(realHome, setting.slice(2)) : setting;
  const exe = platform === 'win32' ? 'agy.exe' : 'agy';
  for (const c of [join(realHome, '.local/bin', exe), join(realHome, '.gemini/bin', exe)]) if (existsSync(c)) return c;
  return 'agy';
}
