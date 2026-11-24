// npx tsx scripts/live-check.ts hub|direct — real fetchers, prints quota (never tokens)
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { discoverProfiles } from '../src/profiles';
import { HubFetcher } from '../src/hub';
import { DirectFetcher } from '../src/direct';
import { QuotaService } from '../src/service';

const mode = (process.argv[2] ?? 'hub') as 'hub' | 'direct';
const realHome = userInfo().homedir;
const agyPath = join(realHome, '.local/bin/agy');
const hub = new HubFetcher({ agyPath, realHome });
const svc = new QuotaService({ realHome, method: () => mode, hub, direct: new DirectFetcher({ agyPath, realHome }) });
const t0 = Date.now();
svc.refresh().then(rs => {
  for (const r of rs) {
    if (r.error) { console.log(`${r.profile.padEnd(6)} ERROR ${r.error}`); continue; }
    const q = r.quota!;
    for (const g of q.groups) for (const b of g.buckets)
      console.log([r.profile.padEnd(6), q.email, q.plan ?? '-', q.method, g.key.padEnd(10), b.window.padEnd(6),
        `${(b.remaining * 100).toFixed(1)}%`, b.resetTime?.toISOString() ?? '-'].join('  '));
  }
  console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}).finally(() => hub.dispose());
