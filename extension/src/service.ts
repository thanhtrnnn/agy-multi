import { Profile, discoverProfiles } from './profiles';
import { AccountQuota, AccountResult } from './model';

export type Method = 'auto' | 'hub' | 'direct';
interface Fetcher { fetch(p: Profile): Promise<AccountQuota> }

export interface ServiceOptions {
  realHome: string;
  method: () => Method;
  hub: Fetcher & { dispose(): void };
  direct: Fetcher;
  profiles?: () => Profile[];
  hubConcurrency?: number;
  platform?: string;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Fetches every account with the configured method; one account's failure never fails the refresh. */
export class QuotaService {
  last: AccountResult[] = [];
  private inFlight?: Promise<AccountResult[]>;
  private readonly listeners: ((r: AccountResult[]) => void)[] = [];
  private hubActive = 0;
  private readonly hubQueue: (() => void)[] = [];

  constructor(private readonly opts: ServiceOptions) {}

  onDidChange(cb: (r: AccountResult[]) => void): void { this.listeners.push(cb); }

  private async viaHub(p: Profile): Promise<AccountQuota> {
    const limit = this.opts.hubConcurrency ?? 2;
    if (this.hubActive >= limit) await new Promise<void>(r => this.hubQueue.push(r));
    this.hubActive++;
    try { return await this.opts.hub.fetch(p); }
    finally { this.hubActive--; this.hubQueue.shift()?.(); }
  }

  private async one(p: Profile, method: Method): Promise<AccountResult> {
    if (p.skip) return { profile: p.name, error: p.skip };
    const mac = (this.opts.platform ?? process.platform) === 'darwin';
    if (method === 'direct' && !mac) return { profile: p.name, error: 'direct mode is macOS-only; use hub' };
    if (!mac) method = 'hub';
    if (method === 'direct') {
      return this.opts.direct.fetch(p).then(quota => ({ profile: p.name, quota }), e => ({ profile: p.name, error: msg(e) }));
    }
    // hub is complete (Gemini + Claude/GPT); direct only sees Claude/GPT, so it is the fallback
    try {
      return { profile: p.name, quota: await this.viaHub(p) };
    } catch (he) {
      if (method === 'hub') return { profile: p.name, error: msg(he) };
      try { return { profile: p.name, quota: await this.opts.direct.fetch(p) }; }
      catch (de) { return { profile: p.name, error: `hub: ${msg(he)}; direct: ${msg(de)}` }; }
    }
  }

  refresh(): Promise<AccountResult[]> {
    this.inFlight ??= (async () => {
      try {
        const method = this.opts.method();
        const profiles = (this.opts.profiles ?? (() => discoverProfiles(this.opts.realHome)))();
        const results = await Promise.all(profiles.map(p => this.one(p, method)));
        this.last = results;
        for (const l of this.listeners) l(results);
        return results;
      } finally {
        this.inFlight = undefined;
      }
    })();
    return this.inFlight;
  }

  dispose(): void { this.opts.hub.dispose(); }
}
