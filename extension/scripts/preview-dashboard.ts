// npx tsx scripts/preview-dashboard.ts OUT.html — live hub fetch rendered with a dark VSCode-like theme (no tokens printed)
import { userInfo } from 'node:os'; import { join } from 'node:path'; import { writeFileSync } from 'node:fs';
import { HubFetcher } from '../src/hub'; import { DirectFetcher } from '../src/direct'; import { QuotaService } from '../src/service';
import { dashboardHtml } from '../src/dashboard';
const realHome = userInfo().homedir, agyPath = join(realHome, '.local/bin/agy');
const hub = new HubFetcher({ agyPath, realHome });
const svc = new QuotaService({ realHome, method: () => 'hub', hub, direct: new DirectFetcher({ agyPath, realHome }) });
const theme = `<style>:root{--vscode-font-family:-apple-system,sans-serif;--vscode-foreground:#ccc;--vscode-editor-background:#1e1e1e;--vscode-sideBar-background:#252526;--vscode-panel-border:#3c3c3c;--vscode-descriptionForeground:#9d9d9d;--vscode-focusBorder:#0078d4;--vscode-badge-background:#4d4d4d;--vscode-badge-foreground:#fff;--vscode-button-background:#0078d4;--vscode-button-foreground:#fff;--vscode-errorForeground:#f85149;font-size:13px}</style>`;
svc.refresh().then(rs => {
  writeFileSync(process.argv[2], dashboardHtml(rs, { now: new Date(), group: 'gemini', nonce: 'x', cspSource: '' })
    .replace(/<meta http-equiv[^>]*>/, '').replace('<head>', '<head>' + theme).replace(/[\w.+-]+@gmail\.com/g, 'user@gmail.com'));
}).finally(() => hub.dispose());
