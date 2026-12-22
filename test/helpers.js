// Shared test harness: a temp data dir, a fake SMTP server (records every message), and a tiny HTTP client.
const net = require('net'), fs = require('fs'), os = require('os'), path = require('path');

function startSmtp({ delay = 0 } = {}) {      // delay: how long the mail server takes to accept each message
  const messages = [];
  const server = net.createServer(sock => {
    let data = '', inData = false, cur = { raw: '' };
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', chunk => {
      data += chunk.toString('binary');
      for (;;) {
        if (inData) {
          cur.raw += data; data = '';
          const i = cur.raw.indexOf('\r\n.\r\n');
          if (i < 0) break;
          const rest = cur.raw.slice(i + 5); cur.raw = cur.raw.slice(0, i); inData = false; messages.push(cur); cur = { raw: '' }; if (delay) setTimeout(() => sock.write('250 queued\r\n'), delay); else sock.write('250 queued\r\n'); data = rest; continue;
        }
        const nl = data.indexOf('\r\n'); if (nl < 0) break;
        const line = data.slice(0, nl); data = data.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-fake\r\n250-AUTH PLAIN XOAUTH2\r\n250 8BITMIME\r\n');
        else if (cmd === 'AUTH') { sock.auth = line; sock.write('235 ok\r\n'); }
        else if (cmd === 'MAIL') { cur = { raw: '', from: line, auth: sock.auth }; sock.write('250 ok\r\n'); }
        else if (cmd === 'RCPT') { (cur.to ||= []).push(line); sock.write('250 ok\r\n'); }
        else if (cmd === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (cmd === 'QUIT') { sock.write('221 bye\r\n'); sock.end(); }
        else sock.write('250 ok\r\n');
      }
    });
    sock.on('error', () => { });
  });
  return new Promise(res => server.listen(0, '127.0.0.1', () => res({ server, messages, port: server.address().port })));
}

async function boot({ smtp = true, stripe = false, env = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crmtest-'));
  const sm = smtp ? await startSmtp() : null;
  Object.assign(process.env, { DATA_DIR: dir, CRM_PASSWORD: 'correct-horse-battery', BASE_URL: 'http://localhost:3999', SMTP_FROM: 'billing@example.com' }, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  if (sm) Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sm.port) });
  if (stripe) Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_123', STRIPE_WEBHOOK_SECRET: 'whsec_test' });
  let password = process.env.CRM_PASSWORD || '';
  const origLog = console.log; console.log = (...a) => { const m = String(a[0]).match(/with password\s+(\S+)/); if (m) password = m[1]; };
  const app = require('../server.js');
  console.log = origLog;
  const srv = await new Promise(res => { const s = app.listen(0, '127.0.0.1', () => res(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  let cookie = '';
  const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: 'manual', headers: { cookie, ...headers }, body });
  const call = async (method, url, body, { auth = true } = {}) => {
    const r = await fetch(base + url, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(auth && cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; }
    return { status: r.status, data: d, headers: r.headers };
  };
  const login = async (pw) => { const r = await call('POST', '/api/login', { password: pw ?? password }, { auth: false }); cookie = (r.headers.get('set-cookie') || '').split(';')[0]; return r; };
  const api = { get: (u, o) => call('GET', '/api' + u, undefined, o), post: (u, b, o) => call('POST', '/api' + u, b ?? {}, o), put: (u, b, o) => call('PUT', '/api' + u, b, o), del: (u, o) => call('DELETE', '/api' + u, undefined, o) };
  const close = () => { srv.close(); if (sm) sm.server.close(); };
  return { api, call, raw, login, base, close, smtp: sm, dir, getCookie: () => cookie, setCookie: c => { cookie = c; } };
}
const iso = d => d.toISOString().slice(0, 10);
const daysAgo = n => iso(new Date(Date.now() - n * 864e5));
module.exports = { boot, startSmtp, iso, daysAgo };
