// Hover chart (SVG) + insight lines for the status bar tooltip. Pure: no vscode import.
import { AccountResult, Window, bestAccount, countdown, level } from './model';

const GROUPS = ['gemini', 'thirdParty'] as const;
const short = (key: string, label = key) => (key === 'gemini' ? 'Gemini' : key === 'thirdParty' ? 'Claude/GPT' : label);
const bucket = (r: AccountResult, group: string, w: Window) =>
  r.quota?.groups.find(g => g.key === group)?.buckets.find(b => b.window === w);

interface Sample { t: number; f: number }
const MAX_AGE = 8 * 3600_000, MIN_SPAN = 10 * 60_000, RESET_JUMP = 0.05;

/** In-memory 5h-quota samples per profile+group (fractions and timestamps only, no tokens). */
export class History {
  private s = new Map<string, Sample[]>();

  record(results: AccountResult[], now: Date): void {
    for (const r of results) for (const g of GROUPS) {
      const b = bucket(r, g, '5h');
      if (!b) continue;
      const k = `${r.profile}|${g}`;
      let arr = (this.s.get(k) ?? []).filter(x => +now - x.t <= MAX_AGE);
      const last = arr[arr.length - 1];
      if (last && b.remaining > last.f + RESET_JUMP) arr = []; // quota reset: earlier usage no longer relevant
      arr.push({ t: +now, f: b.remaining });
      this.s.set(k, arr.slice(-200));
    }
  }

  /** Fraction of 5h quota used per hour since the last reset; undefined without usable history. */
  burnPerHour(profile: string, group: string): number | undefined {
    const arr = this.s.get(`${profile}|${group}`);
    if (!arr || arr.length < 2) return undefined;
    const a = arr[0], b = arr[arr.length - 1];
    if (b.t - a.t < MIN_SPAN || a.f <= b.f) return undefined;
    return (a.f - b.f) / ((b.t - a.t) / 3600_000);
  }

  toJSON(): Record<string, Sample[]> { return Object.fromEntries(this.s); }
  static fromJSON(j: unknown): History {
    const h = new History();
    if (j && typeof j === 'object') for (const [k, v] of Object.entries(j as Record<string, unknown>))
      if (Array.isArray(v)) h.s.set(k, v.filter((x: any) => typeof x?.t === 'number' && typeof x?.f === 'number'));
    return h;
  }
}

const pct = (f: number) => `${Math.round(f * 100)}%`;

export function insights(results: AccountResult[], h: History, group: string, now: Date): string[] {
  const out: string[] = [];
  const best = bestAccount(results, group);
  if (best) out.push(`$(star-full) Use **${best.profile}** now — ${short(group)} 5h ${pct(best.remaining)}`);

  let next: { text: string; t: number } | undefined;
  for (const r of results) for (const g of r.quota?.groups ?? []) for (const b of g.buckets) {
    const t = b.resetTime ? +b.resetTime : NaN;
    if (!(t > +now) || (next && next.t <= t)) continue;
    next = { t, text: `${r.profile} ${short(g.key, g.label)}${b.window === 'weekly' ? ' weekly' : ''}` };
  }
  if (next) out.push(`$(history) Next reset: ${next.text} in ${countdown(next.t - +now)}`);

  const low = results.flatMap(r => (r.quota?.groups ?? []).flatMap(g =>
    g.buckets.filter(b => b.window === '5h' && b.remaining < 0.2).map(b => `${r.profile} ${short(g.key, g.label)} ${pct(b.remaining)}`)));
  if (low.length) out.push(`$(warning) Low: ${low.join(', ')}`);

  for (const r of results) for (const g of GROUPS) {
    const rate = h.burnPerHour(r.profile, g), b = bucket(r, g, '5h');
    if (!rate || !b || b.remaining <= 0) continue;
    const emptyIn = Math.round((b.remaining / rate) * 60) * 60_000; // whole minutes
    const reset = b.resetTime ? +b.resetTime - +now : undefined;
    if (reset !== undefined && reset > 0 && emptyIn >= reset) continue; // outlasts its reset: nothing to act on
    const tail = reset !== undefined && reset > 0 ? `, before its reset in ${countdown(reset)}` : '';
    out.push(`$(flame) ${r.profile} ${short(g)} −${Math.round(rate * 100)}%/h → empty in ~${countdown(emptyIn)}${tail}`);
  }
  return out;
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const COLOR = { ok: '#3fb950', warn: '#d29922', low: '#f85149' };
const LABEL_W = 118, BAR_W = 140, COL_W = BAR_W + 52, ROW_H = 30, TOP = 22;

/** Bar chart: per account, per group a thick 5h bar and a thin weekly bar. Theme-neutral colors. */
export function hoverSvg(results: AccountResult[], group: string): string {
  const best = bestAccount(results, group)?.profile;
  const W = LABEL_W + GROUPS.length * COL_W, H = TOP + results.length * ROW_H + 4;
  const parts: string[] = [];
  GROUPS.forEach((g, i) => parts.push(`<text x="${LABEL_W + i * COL_W}" y="13" class="h">${short(g)} <tspan class="m">· 5h (thick) / weekly (thin)</tspan></text>`));
  results.forEach((r, row) => {
    const y = TOP + row * ROW_H;
    const name = `${r.profile === best ? '★ ' : ''}${r.profile}`;
    parts.push(`<text x="0" y="${y + 13}" class="n">${esc(name)}</text>`);
    if (r.quota?.plan) parts.push(`<text x="0" y="${y + 25}" class="m">${esc(r.quota.plan)}</text>`);
    if (r.error || !r.quota) {
      parts.push(`<text x="${LABEL_W}" y="${y + 13}" class="e">${esc((r.error ?? 'no data').slice(0, 60))}</text>`);
      return;
    }
    GROUPS.forEach((g, i) => {
      const x = LABEL_W + i * COL_W, b5 = bucket(r, g, '5h'), bw = bucket(r, g, 'weekly');
      if (!b5 && !bw) { parts.push(`<text x="${x}" y="${y + 13}" class="m">—</text>`); return; }
      if (b5) {
        const f = Math.max(0, Math.min(1, b5.remaining));
        parts.push(`<rect class="t" x="${x}" y="${y + 3}" width="${BAR_W}" height="11" rx="3"/>`,
          `<rect class="b5" x="${x}" y="${y + 3}" width="${(BAR_W * f).toFixed(2)}" height="11" rx="3" fill="${COLOR[level(f)]}"/>`,
          `<text x="${x + BAR_W + 6}" y="${y + 13}" class="p">${pct(f)}</text>`);
      }
      if (bw) {
        const f = Math.max(0, Math.min(1, bw.remaining));
        parts.push(`<rect class="t" x="${x}" y="${y + 18}" width="${BAR_W}" height="4" rx="2"/>`,
          `<rect class="bw" x="${x}" y="${y + 18}" width="${(BAR_W * f).toFixed(2)}" height="4" rx="2" fill="${COLOR[level(f)]}"/>`,
          `<text x="${x + BAR_W + 6}" y="${y + 24}" class="m">${pct(f)}</text>`);
      }
    });
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="-apple-system, Segoe UI, sans-serif">`
    + `<style>.n{font-size:12px;font-weight:600;fill:#8b949e}.h{font-size:11px;font-weight:600;fill:#8b949e}.m{font-size:10px;fill:#8b949e}`
    + `.p{font-size:11px;font-weight:600;fill:#8b949e}.e{font-size:11px;fill:#f85149}.t{fill:#8b949e;opacity:.25}</style>`
    + parts.join('') + '</svg>';
}
