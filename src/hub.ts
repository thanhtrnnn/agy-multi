import { spawn, ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { Profile } from './profiles';
import { ensureUnlocked } from './keychain';
import { AccountQuota, fromQuotaSummary, fromUserStatus } from './model';

const SERVICE = '/exa.language_server_pb.LanguageServerService/';

export interface HubOptions {
  agyPath: string;
  realHome: string;
  startTimeoutMs?: number;
  ensure?: (p: Profile, realHome: string) => Promise<void>;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

function rpc(port: number, csrf: string, method: string, timeoutMs = 20_000): Promise<{ status: number; json: any }> {
  return new Promise((resolve, reject) => {
    const body = '{}';
    const req = http.request({
      host: '127.0.0.1', port, path: SERVICE + method, method: 'POST', agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        'Connect-Protocol-Version': '1', 'x-codeium-csrf-token': csrf },
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', c => (data += c));
      res.on('end', () => {
        let json: any;
        try { json = data ? JSON.parse(data) : undefined; } catch { json = undefined; }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`${method} timed out`)));
    req.end(body);
  });
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Signals agy's whole process group (it starts MCP servers as children). */
function signalGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  if (!child.pid) return;
  try { process.kill(-child.pid, sig); } catch { /* group already gone */ }
}

function kill(child: ChildProcess): void {
  signalGroup(child, 'SIGTERM');
  const t = setTimeout(() => signalGroup(child, 'SIGKILL'), 3000);
  t.unref();
}

/** Starts a short-lived `agy --hub` for one profile, reads its quota, stops it. */
export class HubFetcher {
  private readonly children = new Set<ChildProcess>();
  private disposed = false;

  constructor(private readonly opts: HubOptions) {}

  async fetch(p: Profile): Promise<AccountQuota> {
    const timeout = this.opts.startTimeoutMs ?? 45_000;
    await (this.opts.ensure ?? ensureUnlocked)(p, this.opts.realHome);
    if (this.disposed) throw new Error('disposed');
    const port = await freePort();
    if (this.disposed) throw new Error('disposed');
    const csrf = randomBytes(16).toString('hex');
    const child = spawn(this.opts.agyPath, ['--hub', `--hub-port=${port}`, '--app_data_dir=antigravity-monitor'], {
      env: { ...process.env, HOME: p.home, AGY_ENABLE_HUB: '1', ANTIGRAVITY_SERVER_CSRF_TOKEN: csrf },
      stdio: 'ignore', detached: true, // own process group, so kill() reaches its children
    });
    this.children.add(child);
    let exitInfo: string | undefined;
    child.once('exit', (code, sig) => { exitInfo = `hub exited (${code !== null ? `code ${code}` : sig})`; this.children.delete(child); });
    child.once('error', e => { exitInfo = `hub failed to start: ${e.message}`; this.children.delete(child); });
    try {
      const deadline = Date.now() + timeout;
      let status: { status: number; json: any } | undefined;
      while (!status) {
        if (this.disposed) throw new Error('disposed');
        if (exitInfo) throw new Error(exitInfo);
        if (Date.now() > deadline) throw new Error(`hub did not start within ${timeout / 1000}s`);
        try {
          const r = await rpc(port, csrf, 'GetUserStatus', 5000);
          if (r.status === 200) status = r;
          else if (r.status !== 404 && r.status !== 503) throw new Error(`HTTP ${r.status} from GetUserStatus`);
        } catch (e) {
          if ((e as Error).message.startsWith('HTTP ')) throw e;
          await sleep(500);
        }
      }
      const q = await rpc(port, csrf, 'RetrieveUserQuotaSummary');
      if (q.status !== 200) throw new Error(`HTTP ${q.status} from RetrieveUserQuotaSummary`);
      return { profile: p.name, ...fromUserStatus(status.json), method: 'hub', fetchedAt: new Date(), groups: fromQuotaSummary(q.json) };
    } finally {
      kill(child);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const c of this.children) kill(c);
  }
}
