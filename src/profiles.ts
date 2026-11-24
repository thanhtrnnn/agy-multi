import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface Profile {
  name: string;
  home: string;
  keychain: string;
  isReal: boolean;
  /** account name of this profile's keychain password in the real login keychain */
  unlockAccount?: string;
}

const keychainOf = (home: string) => join(home, 'Library/Keychains/login.keychain-db');

/** `agy` = real home; every non-dot directory in ~/.agy-homes = `agy-<dir>`. */
export function discoverProfiles(realHome: string): Profile[] {
  const profiles: Profile[] = [{ name: 'agy', home: realHome, keychain: keychainOf(realHome), isReal: true }];
  const root = join(realHome, '.agy-homes');
  if (!existsSync(root)) return profiles;
  const dirs = readdirSync(root)
    .filter(d => !d.startsWith('.') && statSync(join(root, d)).isDirectory())
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const d of dirs) {
    const home = join(root, d);
    profiles.push({ name: `agy-${d}`, home, keychain: keychainOf(home), isReal: false, unlockAccount: d });
  }
  return profiles;
}
