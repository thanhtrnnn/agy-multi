import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Profile } from './profiles';
import { OAuthToken, readToken } from './keychain';
import { AccountQuota, Group, fromQuotaSummary } from './model';

export type HttpFn = (url: string, init: { method: string; headers: Record<string, string>; body?: string })
  => Promise<{ status: number; json: any }>;

export interface OAuthClient { clientId: string; clientSecret: string }

export interface DirectOptions {
  agyPath: string;
  realHome: string;
  http?: HttpFn;
  read?: (p: Profile, realHome: string) => Promise<OAuthToken>;
  now?: () => Date;
  /** OAuth client candidates resolver; default extracts from the agy binary */
  client?: (refreshToken: string) => Promise<OAuthClient>;
  version?: () => Promise<string>;
}

const QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
const MODEL_QUOTA_URL = 'https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const SKEW_MS = 2 * 60_000;

export const defaultHttp: HttpFn = async (url, init) => {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  let json: any;
  try { json = await r.json(); } catch { json = undefined; }
  return { status: r.status, json };
};

/** All embedded OAuth client ids / secrets in the agy binary (scanned as latin1 text). */
export async function extractOAuthCandidates(agyPath: string): Promise<{ ids: string[]; secrets: string[] }> {
  const s = (await readFile(agyPath)).toString('latin1');
  const uniq = (a: RegExpMatchArray | null) => [...new Set(a ?? [])];
  return {
    ids: uniq(s.match(/\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/g)),
    secrets: uniq(s.match(/GOCSPX-[A-Za-z0-9_-]{28}/g)),
  };
}

interface CachedToken { access: string; expiresAt: number }

/** Reads each profile's agy token silently and calls Google's quota API directly. */
export class DirectFetcher {
  private readonly http: HttpFn;
  private readonly now: () => Date;
  private readonly cache = new Map<string, CachedToken>();
  private clientPromise?: Promise<OAuthClient>;
  private versionPromise?: Promise<string>;

  constructor(private readonly opts: DirectOptions) {
    this.http = opts.http ?? defaultHttp;
    this.now = opts.now ?? (() => new Date());
  }

  private version(): Promise<string> {
    this.versionPromise ??= (this.opts.version ?? (async () => {
      try {
        const j = JSON.parse(await readFile(join(this.opts.realHome, '.gemini/bin/agy.version.json'), 'utf8'));
        return String(j.version);
      } catch { return '1.5.15'; }
    }))();
    return this.versionPromise;
  }

  private client(refreshToken: string): Promise<OAuthClient> {
    if (this.opts.client) return this.opts.client(refreshToken);
    this.clientPromise ??= (async () => {
      const { ids, secrets } = await extractOAuthCandidates(this.opts.agyPath);
      for (const clientId of ids) for (const clientSecret of secrets) {
        const r = await this.refreshWith({ clientId, clientSecret }, refreshToken);
        if (r.status === 200) return { clientId, clientSecret };
      }
      throw new Error('no working OAuth client found in agy binary');
    })();
    this.clientPromise.catch(() => { this.clientPromise = undefined; });
    return this.clientPromise;
  }

  private refreshWith(c: OAuthClient, refreshToken: string) {
    return this.http(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: c.clientId, client_secret: c.clientSecret }).toString(),
    });
  }

  private async refresh(p: Profile, t: OAuthToken): Promise<CachedToken> {
    if (!t.refresh_token) throw new Error('token expired and has no refresh token');
    const r = await this.refreshWith(await this.client(t.refresh_token), t.refresh_token);
    if (r.status !== 200 || !r.json?.access_token) throw new Error(`token refresh failed (HTTP ${r.status})`);
    const c = { access: r.json.access_token as string, expiresAt: +this.now() + (Number(r.json.expires_in) || 3600) * 1000 };
    this.cache.set(p.name, c);
    return c;
  }

  private async call(access: string, ua: string) {
    return this.http(QUOTA_URL, { method: 'POST', headers: {
      Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', 'User-Agent': ua }, body: '{}' });
  }

  /**
   * The direct summary carries only the Claude/GPT group; Gemini quota is per model (5h window only).
   * Gemini group = lowest remaining fraction across gemini-* models, earliest reset.
   */
  private async geminiGroup(access: string, ua: string): Promise<Group | undefined> {
    const r = await this.http(MODEL_QUOTA_URL, { method: 'POST', headers: {
      Authorization: `Bearer ${access}`, 'Content-Type': 'application/json', 'User-Agent': ua }, body: '{}' });
    if (r.status !== 200) return undefined;
    const gem = ((r.json?.buckets ?? []) as any[]).filter(b => /^gemini-/.test(String(b.modelId)));
    if (!gem.length) return undefined;
    const remaining = Math.min(...gem.map(b => (typeof b.remainingFraction === 'number' ? b.remainingFraction : 0)));
    const resets = gem.map(b => (b.resetTime ? Date.parse(b.resetTime) : NaN)).filter(Number.isFinite);
    return { key: 'gemini', label: 'Gemini Models', buckets: [{ window: '5h', remaining,
      ...(resets.length ? { resetTime: new Date(Math.min(...resets)) } : {}) }] };
  }

  async fetch(p: Profile): Promise<AccountQuota> {
    const ua = `antigravity/${await this.version()} darwin/arm64`;
    const now = +this.now();
    let tok = this.cache.get(p.name);
    let stored: OAuthToken | undefined;
    if (!tok || tok.expiresAt - now < SKEW_MS) {
      stored = await (this.opts.read ?? readToken)(p, this.opts.realHome);
      const exp = stored.expiry ? Date.parse(stored.expiry) : NaN;
      tok = Number.isFinite(exp) && exp - now >= SKEW_MS
        ? { access: stored.access_token, expiresAt: exp }
        : await this.refresh(p, stored);
    }
    let r = await this.call(tok.access, ua);
    if (r.status === 401) {
      stored ??= await (this.opts.read ?? readToken)(p, this.opts.realHome);
      tok = await this.refresh(p, stored);
      r = await this.call(tok.access, ua);
    }
    if (r.status !== 200) {
      this.cache.delete(p.name);
      throw new Error(`HTTP ${r.status} from retrieveUserQuotaSummary`);
    }
    const groups = fromQuotaSummary(r.json);
    if (!groups.some(g => g.key === 'gemini')) {
      const g = await this.geminiGroup(tok.access, ua).catch(() => undefined);
      if (g) groups.unshift(g);
    }
    const info = await this.http(USERINFO_URL, { method: 'GET', headers: { Authorization: `Bearer ${tok.access}` } }).catch(() => undefined);
    return { profile: p.name, email: info?.status === 200 ? info.json?.email : undefined,
      method: 'direct', fetchedAt: new Date(), groups };
  }
}
