import * as vscode from 'vscode';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { AccountsTree } from './tree';
import { QuotaService, Method } from './service';
import { HubFetcher } from './hub';
import { DirectFetcher } from './direct';
import { AccountResult, bestAccount } from './model';

let service: QuotaService | undefined;

function cfg() { return vscode.workspace.getConfiguration('agyQuota'); }

function expand(p: string, home: string): string { return p.startsWith('~/') ? join(home, p.slice(2)) : p; }

function statusText(results: AccountResult[], group: string): { text: string; tooltip: string } {
  const label = group === 'gemini' ? 'Gemini' : 'Claude/GPT';
  const lines = results.map(r => {
    if (r.error) return `${r.profile}: error`;
    const b = r.quota?.groups.find(g => g.key === group)?.buckets.find(x => x.window === '5h');
    return `${r.profile}: ${b ? Math.round(b.remaining * 100) + '%' : '—'}`;
  });
  const best = bestAccount(results, group);
  if (!best) return { text: '$(warning) Agy quota', tooltip: ['Agy quota unavailable', ...lines].join('\n') };
  return { text: `$(pulse) ${best.profile} · 5h ${Math.round(best.remaining * 100)}%`, tooltip: [`${label} 5h remaining`, ...lines].join('\n') };
}

export function activate(ctx: vscode.ExtensionContext): void {
  const realHome = userInfo().homedir;
  const agyPath = () => expand(cfg().get<string>('agyPath', '~/.local/bin/agy'), realHome);
  const hub = new HubFetcher({ agyPath: agyPath(), realHome });
  const direct = new DirectFetcher({ agyPath: agyPath(), realHome });
  service = new QuotaService({ realHome, method: () => cfg().get<Method>('method', 'auto'), hub, direct });

  const tree = new AccountsTree();
  const view = vscode.window.createTreeView('agyQuota.accounts', { treeDataProvider: tree });
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = '$(sync~spin) Agy quota…';
  status.command = 'agyQuota.accounts.focus';
  status.show();

  const render = (results: AccountResult[]) => {
    tree.set(results);
    const s = statusText(results, cfg().get<string>('statusBarGroup', 'gemini'));
    status.text = s.text; status.tooltip = s.tooltip;
  };
  service.onDidChange(render);

  const refresh = async () => {
    view.message = 'Refreshing…';
    try { await service!.refresh(); } finally { view.message = undefined; }
  };

  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    if (timer) clearInterval(timer);
    const mins = Math.max(1, cfg().get<number>('refreshMinutes', 5));
    timer = setInterval(() => void refresh(), mins * 60_000);
  };
  const ticker = setInterval(() => tree.tick(), 60_000); // keep countdowns / "ago" fresh

  ctx.subscriptions.push(
    view, status,
    vscode.commands.registerCommand('agyQuota.refresh', refresh),
    vscode.commands.registerCommand('agyQuota.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', 'agyQuota')),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('agyQuota.refreshMinutes')) schedule();
      if (e.affectsConfiguration('agyQuota.statusBarGroup')) render(service!.last);
      if (e.affectsConfiguration('agyQuota.method')) void refresh();
    }),
    { dispose: () => { if (timer) clearInterval(timer); clearInterval(ticker); } },
  );
  schedule();
  void refresh();
}

export function deactivate(): void {
  service?.dispose();
}
