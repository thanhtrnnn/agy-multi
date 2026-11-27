#!/usr/bin/env node
// Stand-in for `agy --hub`: FAKE_MODE=ok|never|crash
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
const mode = process.env.FAKE_MODE ?? 'ok';
import { spawn } from 'node:child_process';
if (process.env.FAKE_PIDFILE) writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
if (process.env.FAKE_ENVFILE) writeFileSync(process.env.FAKE_ENVFILE, JSON.stringify({ HOME: process.env.HOME, argv: process.argv.slice(2) }));
// like agy starting MCP servers: a grandchild that ignores nothing and must die with the group
if (process.env.FAKE_CHILD_PIDFILE) {
  const c = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  writeFileSync(process.env.FAKE_CHILD_PIDFILE, String(c.pid));
  process.on('SIGTERM', () => process.exit(0)); // exits WITHOUT killing its child
}
if (mode === 'crash') process.exit(3);
if (mode === 'never') setInterval(() => {}, 1000);
else {
  const port = Number(process.argv.find(a => a.startsWith('--hub-port='))?.split('=')[1]);
  const fx = n => readFileSync(new URL(`./${n}`, import.meta.url), 'utf8');
  http.createServer((req, res) => {
    if (req.headers['x-codeium-csrf-token'] !== process.env.ANTIGRAVITY_SERVER_CSRF_TOKEN) { res.writeHead(403); return res.end(); }
    const body = req.url.endsWith('/GetUserStatus') ? fx('user-status.json')
      : req.url.endsWith('/RetrieveUserQuotaSummary') ? fx('quota-summary.json') : null;
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(body);
  }).listen(port, '127.0.0.1');
}
