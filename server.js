const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const path = require('path');
const { parseAddress, upgradeParts, upgradeNames, groupOrganizations, db, getSettings, setSetting, getCompany, rnd, lineAmt, lineNet, docTotals } = require('./db');

const PORT = process.env.PORT || 3000;
const fs = require('fs');
const VERSION = (() => { try { return require('./version.json'); } catch { return { version: '0.0.0', build: 0, date: '' }; } })();      // bumped with every release; shown in the sidebar and under Settings → General → About
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const nodemailer = require('nodemailer');
const RT = require('./public/richtext.js');
const { PassThrough } = require('stream');


// The server is split into modules under lib/ and routes/. They load in this order, which is also the order routes and
// middleware are registered (first match wins), so do not reorder them. Each one reads the names it needs from ctx and adds its own.
const ROOT = __dirname;
const ctx = { RT, ROOT, express, crypto, bcrypt, path, parseAddress, upgradeParts, upgradeNames, groupOrganizations, db, getSettings, setSetting, getCompany, rnd, lineAmt, lineNet, docTotals, PORT, fs, VERSION, dataDir, nodemailer, PassThrough };
require('./lib/integrations')(ctx);

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', +process.env.TRUST_PROXY || process.env.TRUST_PROXY);   // only behind a reverse proxy; otherwise X-Forwarded-For could be spoofed

ctx.app = app;

require('./lib/helpers')(ctx);
require('./lib/auth')(ctx);
require('./routes/middleware')(ctx);
require('./routes/session')(ctx);
require('./routes/public')(ctx);
require('./routes/invoices')(ctx);
require('./routes/credit')(ctx);
require('./routes/trash')(ctx);
require('./routes/records')(ctx);
require('./routes/notes')(ctx);
require('./routes/leads')(ctx);
require('./routes/lists')(ctx);
require('./routes/reports')(ctx);
require('./routes/moneyreports')(ctx);
require('./routes/find')(ctx);
require('./routes/passkeys')(ctx);
require('./routes/domains')(ctx);
require('./routes/timecapture')(ctx);
require('./routes/companies')(ctx);
require('./routes/admin')(ctx);
require('./routes/passwords')(ctx);
require('./routes/billing')(ctx);
require('./routes/blocks')(ctx);
require('./routes/data')(ctx);
require('./routes/documents')(ctx);
require('./routes/accounting')(ctx);
require('./routes/email')(ctx);
require('./lib/mailsync')(ctx);
require('./lib/calsync')(ctx);
require('./routes/prospects')(ctx);
require('./routes/quotes')(ctx);
require('./routes/projects')(ctx);
require('./routes/week')(ctx);
require('./routes/statements')(ctx);
require('./routes/assistant')(ctx);
require('./routes/tools')(ctx);

const {
  RULES, api, cfg, dailyBackup, driveDaily, explainMailError, fmtPhone, runLateFees, runRecurring, runReminders, runReportSchedules, runScheduledSends, runMonthlyStatements, runMailSync
} = ctx;
app.use('/api', api);
// the app page links every script and stylesheet with a fingerprint of its contents, so phones and browsers pick up
// a new release straight away instead of showing a saved copy of the old files
const PUB = path.join(__dirname, 'public');
const appPage = (() => {
  const fp = f => { try { return crypto.createHash('sha256').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 10); } catch { return '0'; } };
  return fs.readFileSync(path.join(PUB, 'index.html'), 'utf8').replace(/(src|href)="\/([\w.-]+\.(?:js|css))"/g, (m, a, f) => `${a}="/${f}?v=${fp(f)}"`);
})();
app.get(['/', '/index.html'], (req, res) => res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }).send(appPage));
app.use(express.static(PUB, { setHeaders: (res, f) => { if (/\.(js|css)$/.test(f)) res.set('Cache-Control', 'no-cache'); } }));
app.get('/healthz', (req, res) => res.send('ok'));
app.use((err, req, res, next) => {              // anything that escapes (bad JSON, oversize bodies, …): a clean JSON answer, never a stack trace
  if (res.headersSent) return next(err);
  const status = err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status === 400 ? 'The request could not be read' : status === 413 ? 'That request is too large' : status < 500 ? 'Bad request' : 'Something went wrong' });
});

const pruneAudit = () => db.prepare("DELETE FROM audit_log WHERE at < datetime('now', ?)").run(`-${Math.max(30, +getSettings().audit_keep_days || 400)} days`);
setInterval(pruneAudit, 24 * 3600e3).unref(); setInterval(() => { try { ctx.pruneTrash(); } catch { } }, 6 * 3600e3).unref();   // the activity log keeps 400 days unless Settings says otherwise
const jobs = new Set();       // background work under way: a restart lets the ones that email clients finish first
const safely = (fn, wait = false) => () => {
  if (ctx.stopping) return Promise.resolve();
  const p = Promise.resolve().then(fn).catch(e => console.error(e)); if (wait) { jobs.add(p); p.finally(() => jobs.delete(p)); }
  return p;
};
// one-time tidy of phone numbers already saved (a number that will not parse is left exactly as it was)
if (getSettings().phones_tidied !== '1') {
  db.transaction(() => {
    for (const [tbl, col, ccol] of [['contacts', 'phone', 'country'], ['organizations', 'phone', 'country'], ['deals', 'lead_phone', null]]) {
      for (const r of db.prepare(`SELECT id,${col} v${ccol ? `,${ccol} c` : ''} FROM ${tbl} WHERE TRIM(${col})<>''`).all()) { const n = fmtPhone(r.v, r.c); if (n !== r.v) db.prepare(`UPDATE ${tbl} SET ${col}=? WHERE id=?`).run(n, r.id); }
    }
    for (const r of db.prepare("SELECT id,value v,contact_id FROM contact_points WHERE kind='phone'").all()) { const n = fmtPhone(r.v, r.contact_id ? (db.prepare('SELECT country FROM contacts WHERE id=?').get(r.contact_id) || {}).country : ''); if (n !== r.v) db.prepare('UPDATE contact_points SET value=? WHERE id=?').run(n, r.id); }
    setSetting('phones_tidied', '1');
  })();
}
if (require.main === module) {            // background jobs only run in the real server, not under tests
  safely(ctx.recoverMail)(); safely(runRecurring, true)(); safely(dailyBackup)(); setTimeout(safely(driveDaily), 20000);
  setInterval(safely(dailyBackup), 3600e3); setInterval(safely(driveDaily), 3600e3);
  setInterval(safely(runRecurring, true), 3 * 3600e3);
  setInterval(safely(runReminders, true), 3600e3); setInterval(safely(runReportSchedules, true), 15 * 60e3);
  safely(runLateFees)(); setInterval(safely(runLateFees), 3600e3);
  safely(runScheduledSends, true)(); setInterval(safely(runScheduledSends, true), 15 * 60e3);
  safely(runMonthlyStatements, true)(); setInterval(safely(runMonthlyStatements, true), 3600e3);
  setTimeout(safely(runMailSync), 60e3); setInterval(safely(runMailSync), 15 * 60e3);
  setTimeout(safely(ctx.runCalSync), 90e3); setInterval(safely(ctx.runCalSync), 60 * 60e3);
  setTimeout(safely(ctx.runDomainChecks), 120e3); setInterval(safely(ctx.runDomainChecks), 60 * 60e3);   // each domain about once a day
}
// Every deploy stops the server. Take no new work, let the email or request in hand finish and be recorded, then exit.
// fly.*.toml allows 30 seconds before the server is killed, so this gives up after 25.
function stopCleanly(server) {
  let going = false;
  const stop = async sig => {
    if (going) return; going = true; ctx.stopping = true; console.log(`${sig}: finishing what is in hand, then stopping`);
    let open = true; server.close(() => { open = false; });
    const until = Date.now() + 25e3; while ((open || jobs.size || ctx.mailActive) && Date.now() < until) { server.closeIdleConnections(); await new Promise(r => setTimeout(r, 50)); }
    if (jobs.size || ctx.mailActive) console.error('stopped with an email still being sent');
    try { db.close(); } catch { }
    process.exit(0);
  };
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => stop(sig));
}
if (require.main === module) stopCleanly(app.listen(PORT, () => console.log(`CRM v${VERSION.version} (build ${VERSION.build}) running at ${cfg.BASE_URL}  (Stripe ${cfg.stripe ? 'enabled' : 'not configured'}, email ${cfg.mailer ? 'enabled' : 'not configured'})`)));
app.runLateFees = runLateFees; app.runScheduledSends = runScheduledSends; app.runMonthlyStatements = runMonthlyStatements; app.runMailSync = runMailSync; app.runCalSync = ctx.runCalSync; app.parseIcs = ctx.parseIcs; app.calToUtc = ctx.calToUtc; app.mailSyncLog = ctx.mailSyncLog; app.mailSnippet = ctx.mailSnippet; app.explainMailError = explainMailError;
app.recordPayment = ctx.recordPayment;   // exposed so tests can play a Stripe payment arriving
app.dailyBackup = dailyBackup; app.recoverMail = ctx.recoverMail; app.runRecurring = runRecurring;
app.driveDaily = driveDaily;           // exposed so tests can run the scheduler's once-a-day check
app.runReportSchedules = runReportSchedules;   // exposed so tests can run the scheduler
app.runDomainChecks = ctx.runDomainChecks; app.setDomainDeps = ctx.setDomainDeps;   // exposed so tests can check domains without the internet
app.savedFindsToViews = ctx.savedFindsToViews;   // exposed so tests can run the move of old saved searches
app.ruleFor = p => RULES.find(r => r[0].test(p));   // exposed so tests can check which permission rule a path gets
module.exports = app;
