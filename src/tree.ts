import * as vscode from 'vscode';
import { AccountResult, Bucket, Group, formatBucket, level } from './model';

type Node =
  | { kind: 'account'; r: AccountResult }
  | { kind: 'group'; g: Group }
  | { kind: 'bucket'; b: Bucket }
  | { kind: 'error'; text: string };

const ICON = { ok: ['pass', 'testing.iconPassed'], warn: ['warning', 'list.warningForeground'], low: ['error', 'list.errorForeground'] } as const;

export function ago(d: Date, now = new Date()): string {
  const m = Math.floor((+now - +d) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

function worst(g: Group): number { return Math.min(...g.buckets.map(b => b.remaining), 1); }

export class AccountsTree implements vscode.TreeDataProvider<Node> {
  private results: AccountResult[] = [];
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;

  set(results: AccountResult[]): void { this.results = results; this.emitter.fire(undefined); }
  tick(): void { this.emitter.fire(undefined); }

  getChildren(n?: Node): Node[] {
    if (!n) return this.results.map(r => ({ kind: 'account', r }));
    if (n.kind === 'account') {
      if (n.r.error) return [{ kind: 'error', text: n.r.error }];
      return (n.r.quota?.groups ?? []).map(g => ({ kind: 'group', g }));
    }
    if (n.kind === 'group') return n.g.buckets.map(b => ({ kind: 'bucket', b }));
    return [];
  }

  getTreeItem(n: Node): vscode.TreeItem {
    const now = new Date();
    switch (n.kind) {
      case 'account': {
        const q = n.r.quota;
        const it = new vscode.TreeItem(n.r.profile, vscode.TreeItemCollapsibleState.Expanded);
        it.description = q ? [q.email, q.plan, q.method, ago(q.fetchedAt, now)].filter(Boolean).join(' · ') : 'error';
        it.iconPath = new vscode.ThemeIcon(q ? 'account' : 'error', q ? undefined : new vscode.ThemeColor('list.errorForeground'));
        return it;
      }
      case 'group': {
        const it = new vscode.TreeItem(n.g.label, vscode.TreeItemCollapsibleState.Expanded);
        const [icon, color] = ICON[level(worst(n.g))];
        it.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
        return it;
      }
      case 'bucket': {
        const it = new vscode.TreeItem(formatBucket(n.b, now));
        const [icon, color] = ICON[level(n.b.remaining)];
        it.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
        if (n.b.resetTime) it.tooltip = `Resets ${n.b.resetTime.toLocaleString()}`;
        return it;
      }
      case 'error': {
        const it = new vscode.TreeItem(n.text);
        it.tooltip = n.text;
        it.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('list.errorForeground'));
        return it;
      }
    }
  }
}
