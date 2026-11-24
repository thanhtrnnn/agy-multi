// Pure HTML renderer for the quota dashboard webview (no vscode import, so it is unit-testable).
import { AccountResult, Bucket, Group, bestAccount, countdown, level } from './model';

export interface DashboardOpts { now: Date; group: string; nonce: string; cspSource: string }

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const R = 30, C = 2 * Math.PI * R;

/** SVG ring gauge: arc length = remaining fraction, color = level. */
export function ring(remaining: number, label: string, sub: string): string {
  const f = Math.max(0, Math.min(1, remaining));
  const arc = (C * f).toFixed(2);
  return `<div class="ring ${level(f)}">
  <svg viewBox="0 0 76 76" aria-hidden="true">
    <circle class="track" cx="38" cy="38" r="${R}"/>
    <circle class="arc" cx="38" cy="38" r="${R}" stroke-dasharray="${arc} ${C.toFixed(2)}" transform="rotate(-90 38 38)"/>
  </svg>
  <div class="pct">${Math.round(f * 100)}%</div>
  <div class="win">${esc(label)}</div>
  <div class="sub">${esc(sub)}</div>
</div>`;
}

function resetText(b: Bucket, now: Date): string {
  if (!b.resetTime || isNaN(+b.resetTime)) return '';
  const left = +b.resetTime - +now;
  return left <= 0 ? 'resets now' : `resets in ${countdown(left)}`;
}

function groupHtml(g: Group, now: Date): string {
  const order = (w: string) => (w === '5h' ? 0 : 1);
  const rings = [...g.buckets].sort((a, b) => order(a.window) - order(b.window))
    .map(b => ring(b.remaining, b.window, resetText(b, now))).join('');
  return `<section class="group"><h3>${esc(g.label)}</h3><div class="rings">${rings}</div></section>`;
}

function cardHtml(r: AccountResult, best: string | undefined, now: Date): string {
  const q = r.quota;
  const plan = q?.plan ? `<span class="badge${/ultra/i.test(q.plan) ? ' ultra' : ''}">${esc(q.plan)}</span>` : '';
  const star = r.profile === best ? '<span class="star" title="Most quota left">★ best</span>' : '';
  const body = r.error || !q
    ? `<div class="error">${esc(r.error ?? 'no data')}</div>`
    : q.groups.map(g => groupHtml(g, now)).join('');
  const meta = q ? `<div class="meta">${esc(q.email ?? '')}<span class="via">${esc(q.method)}</span></div>` : '';
  return `<article class="card${r.profile === best ? ' best' : ''}" data-profile="${esc(r.profile)}">
  <header><h2>${esc(r.profile)}</h2>${plan}${star}</header>${meta}${body}
</article>`;
}

const CSS = `
:root { --ok: var(--vscode-charts-green, #3fb950); --warn: var(--vscode-charts-yellow, #d29922); --low: var(--vscode-charts-red, #f85149); }
body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 16px 20px; }
.top { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.top h1 { font-size: 1.3em; font-weight: 600; margin: 0; }
.top .when { color: var(--vscode-descriptionForeground); font-size: .9em; }
.top button { margin-left: auto; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: 0; border-radius: 4px; padding: 5px 12px; cursor: pointer; font: inherit; }
.top button:hover { background: var(--vscode-button-hoverBackground); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
.card { background: var(--vscode-sideBar-background, var(--vscode-editorWidget-background)); border: 1px solid var(--vscode-panel-border, #8883); border-radius: 10px; padding: 14px 16px; }
.card.best { border-color: var(--vscode-focusBorder); box-shadow: 0 0 0 1px var(--vscode-focusBorder) inset; }
.card header { display: flex; align-items: center; gap: 8px; }
.card h2 { font-size: 1.15em; margin: 0; }
.badge { font-size: .75em; padding: 1px 8px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.badge.ultra { background: linear-gradient(90deg, #8b5cf6, #ec4899); color: #fff; }
.star { margin-left: auto; font-size: .8em; color: var(--vscode-focusBorder); }
.meta { color: var(--vscode-descriptionForeground); font-size: .85em; margin: 2px 0 6px; display: flex; gap: 8px; }
.via { margin-left: auto; opacity: .7; }
.group h3 { font-size: .8em; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--vscode-descriptionForeground); margin: 10px 0 4px; }
.rings { display: flex; gap: 12px; }
.ring { position: relative; width: 96px; text-align: center; }
.ring svg { width: 76px; height: 76px; display: block; margin: 0 auto; }
.ring .track { fill: none; stroke: var(--vscode-editorWidget-border, #8883); stroke-width: 7; opacity: .5; }
.ring .arc { fill: none; stroke-width: 7; stroke-linecap: round; transition: stroke-dasharray .6s ease; }
.ring.ok .arc { stroke: var(--ok); } .ring.warn .arc { stroke: var(--warn); } .ring.low .arc { stroke: var(--low); }
.ring .pct { position: absolute; top: 26px; left: 0; right: 0; font-weight: 600; font-variant-numeric: tabular-nums; }
.ring .win { font-size: .8em; margin-top: 2px; }
.ring .sub { font-size: .75em; color: var(--vscode-descriptionForeground); min-height: 1.2em; }
.error { color: var(--vscode-errorForeground); margin-top: 8px; word-break: break-word; }
.empty { color: var(--vscode-descriptionForeground); padding: 40px 0; text-align: center; }
`;

export function dashboardHtml(results: AccountResult[], o: DashboardOpts): string {
  const best = bestAccount(results, o.group)?.profile;
  const fetched = results.map(r => r.quota?.fetchedAt).filter((d): d is Date => !!d).sort((a, b) => +b - +a)[0];
  const when = fetched ? `updated ${fetched.toLocaleTimeString()}` : '';
  const body = results.length
    ? `<div class="grid">${results.map(r => cardHtml(r, best, o.now)).join('')}</div>`
    : '<div class="empty">Loading quota…</div>';
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${o.cspSource} 'unsafe-inline'; script-src 'nonce-${o.nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1"><style>${CSS}</style></head>
<body><div class="top"><h1>Agy Quota</h1><span class="when">${esc(when)}</span><button id="refresh">Refresh</button></div>
${body}
<script nonce="${o.nonce}">const vs = acquireVsCodeApi(); document.getElementById('refresh').onclick = () => vs.postMessage({ type: 'refresh' });</script>
</body></html>`;
}
