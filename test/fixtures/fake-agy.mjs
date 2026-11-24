#!/usr/bin/env node
// Stand-in for `agy --hub`: FAKE_MODE=ok|never|crash
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
const mode = process.env.FAKE_MODE ?? 'ok';
if (process.env.FAKE_PIDFILE) writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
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
