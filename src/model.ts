export type Window = '5h' | 'weekly';
export interface Bucket { window: Window; remaining: number; resetTime?: Date }
export interface Group { key: string; label: string; buckets: Bucket[] }
export interface AccountQuota {
  profile: string; email?: string; plan?: string;
  method: 'hub' | 'direct'; fetchedAt: Date; groups: Group[];
}
export interface AccountResult { profile: string; quota?: AccountQuota; error?: string }

function groupKey(label: string): string {
  if (/^gemini/i.test(label)) return 'gemini';
  if (/claude/i.test(label)) return 'thirdParty';
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function windowOf(b: any): Window {
  const w = String(b.window ?? b.bucketId ?? '');
  return /5h/.test(w) ? '5h' : 'weekly';
}

export function fromQuotaSummary(json: any): Group[] {
  const groups: any[] = json?.response?.groups ?? json?.groups ?? [];
  return groups.map(g => ({
    key: groupKey(String(g.displayName ?? '')),
    label: String(g.displayName ?? ''),
    buckets: (g.buckets ?? []).map((b: any): Bucket => ({
      window: windowOf(b),
      // proto3 JSON omits zero values: no field = exhausted
      remaining: typeof b.remainingFraction === 'number' ? b.remainingFraction : 0,
      ...(b.resetTime ? { resetTime: new Date(b.resetTime) } : {}),
    })),
  }));
}

export function fromUserStatus(json: any): { email?: string; plan?: string } {
  const u = json?.userStatus ?? {};
  // userTier is the Google AI subscription (e.g. "Google AI Ultra"); planInfo.planName is
  // Antigravity's own team tier and reads "Pro" even for Ultra subscribers.
  const tier = typeof u.userTier?.name === 'string' ? u.userTier.name.replace(/^Google AI\s+/, '') : undefined;
  return { email: u.email, plan: tier || u.planStatus?.planInfo?.planName };
}

export function level(f: number): 'ok' | 'warn' | 'low' {
  return f >= 0.5 ? 'ok' : f >= 0.2 ? 'warn' : 'low';
}

export function countdown(ms: number): string {
  if (ms <= 0) return 'now';
  const m = Math.floor(ms / 60_000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 1) return `${d}d${h % 24}h`;
  if (h >= 1) return `${h}h${m % 60}m`;
  return `${m}m`;
}

export function formatBucket(b: Bucket, now: Date): string {
  const base = `${b.window} ${Math.round(b.remaining * 100)}%`;
  if (!b.resetTime) return base;
  const left = +b.resetTime - +now;
  return left <= 0 ? `${base} · resets now` : `${base} · resets in ${countdown(left)}`;
}

const find = (r: AccountResult, group: string, w: Window) =>
  r.quota?.groups.find(g => g.key === group)?.buckets.find(b => b.window === w)?.remaining;

export function bestAccount(results: AccountResult[], group: string): { profile: string; remaining: number } | undefined {
  let best: { profile: string; remaining: number; weekly: number } | undefined;
  for (const r of results) {
    const five = find(r, group, '5h');
    if (five === undefined) continue;
    const weekly = find(r, group, 'weekly') ?? 0;
    if (!best || five > best.remaining || (five === best.remaining && weekly > best.weekly)) {
      best = { profile: r.profile, remaining: five, weekly };
    }
  }
  return best && { profile: best.profile, remaining: best.remaining };
}

const pct = (f: number | undefined) => (f === undefined ? '—' : `${Math.round(f * 100)}%`);

/** Status bar text + markdown tooltip (one table row per account). */
export function statusSummary(results: AccountResult[], group: string): { text: string; tooltip: string } {
  const rows = results.map(r => r.error || !r.quota
    ? `| ${r.profile} | ${(r.error ?? 'no data').replace(/\|/g, '/')} | | |`
    : `| ${r.profile} | ${r.quota.plan ?? '—'} | ${pct(find(r, 'gemini', '5h'))} | ${pct(find(r, 'thirdParty', '5h'))} |`);
  const best = bestAccount(results, group);
  const head = best
    ? `Most ${group === 'gemini' ? 'Gemini' : 'Claude/GPT'} 5h quota left: **${best.profile}**`
    : 'Agy quota unavailable';
  const tooltip = [head, '', '| Account | Plan | Gemini 5h | Claude/GPT 5h |', '|---|---|--:|--:|', ...rows].join('\n');
  if (!best) return { text: '$(warning) Agy quota', tooltip };
  const plan = results.find(r => r.profile === best.profile)?.quota?.plan;
  return { text: ['$(pulse) ' + best.profile, plan, `5h ${pct(best.remaining)}`].filter(Boolean).join(' · '), tooltip };
}
