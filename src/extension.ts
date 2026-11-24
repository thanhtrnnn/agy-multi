import * as vscode from 'vscode';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { AccountsTree } from './tree';
import { QuotaService, Method } from './service';
import { HubFetcher } from './hub';
import { DirectFetcher } from './direct';
import { AccountResult, bestAccount, statusSummary } from './model';
import { dashboardHtml } from './dashboard';
import { History, hoverSvg, insights } from './insights';
import { randomBytes } from 'node:crypto';

let service: QuotaService | undefined;

function cfg() { return vscode.workspace.getConfiguration('agyQuota'); }

function expand(p: string, home: string): string { return p.startsWith('~/') ? join(home, p.slice(2)) : p; }

export function activate(ctx: vscode.ExtensionContext): void {
  const realHome = userInfo().homedir;
  const agyPath = () => expand(cfg().get<string>('agyPath', '~/.local/bin/agy'), realHome);
  const hub = new HubFetcher({ agyPath: agyPath(), realHome });
  const direct = new DirectFetcher({ agyPath: agyPath(), realHome });
  service = new QuotaService({ realHome, method: () => cfg().get<Method>('method', 'auto'), hub, direct });

  const tree = new AccountsTree();
  const view = vscode.window.createTreeView('agyQuota.accounts', { treeDataProvider: tree });
  const status = vscode.window.createStatusBarItem('agyQuota.status', vscode.StatusBarAlignment.Right, 100);
  status.name = 'Agy Quota';
  status.text = '$(sync~spin) Agy quota…';
  status.command = 'agyQuota.openDashboard';

  let panel: vscode.WebviewPanel | undefined;
  const paint = () => {
    if (!panel) return;
    panel.webview.html = dashboardHtml(service!.last, { now: new Date(), group: cfg().get<string>('statusBarGroup', 'gemini'),
      nonce: randomBytes(16).toString('base64'), cspSource: panel.webview.cspSource });
  };
  const openDashboard = () => {
    if (panel) { panel.reveal(); return; }
    panel = vscode.window.createWebviewPanel('agyQuota.dashboard', 'Agy Quota', vscode.ViewColumn.Active, { enableScripts: true });
    panel.iconPath = vscode.Uri.joinPath(ctx.extensionUri, 'media', 'icon.svg');
    panel.webview.onDidReceiveMessage(m => { if (m?.type === 'refresh') void refresh(); });
    panel.onDidDispose(() => { panel = undefined; });
    paint();
  };
  status.show();

  const HKEY = 'agyQuota.history';
  const history = History.fromJSON(ctx.globalState.get(HKEY));
  const group = () => cfg().get<string>('statusBarGroup', 'gemini');
  const paintStatus = () => {
    const results = service!.last, g = group(), now = new Date();
    const s = statusSummary(results, g);
    status.text = s.text;
    const best = bestAccount(results, g);
    status.backgroundColor = !best ? new vscode.ThemeColor('statusBarItem.errorBackground')
      : best.remaining < 0.2 ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
    if (!results.length) return;
    const svg = Buffer.from(hoverSvg(results, g)).toString('base64');
    const md = new vscode.MarkdownString(['**Agy Quota**', '', `![quota chart](data:image/svg+xml;base64,${svg})`, '',
      ...insights(results, history, g, now).map(l => l + '  '), '', '_Click to open the dashboard_'].join('\n'));
    md.supportThemeIcons = true;
    status.tooltip = md;
  };
  const render = (results: AccountResult[]) => {
    tree.set(results);
    history.record(results, new Date());
    void ctx.globalState.update(HKEY, history.toJSON());
    paintStatus();
    paint();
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
  const ticker = setInterval(() => { tree.tick(); paintStatus(); paint(); }, 60_000); // keep countdowns / "ago" fresh

  ctx.subscriptions.push(
    view, status,
    vscode.commands.registerCommand('agyQuota.refresh', refresh),
    vscode.commands.registerCommand('agyQuota.openDashboard', openDashboard),
    { dispose: () => panel?.dispose() },
    vscode.commands.registerCommand('agyQuota.openSettings', () =>
      vscode.commands.executeCommand('workbench.action.openSettings', 'agyQuota')),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('agyQuota.refreshMinutes')) schedule();
      if (e.affectsConfiguration('agyQuota.statusBarGroup')) { paintStatus(); paint(); }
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
