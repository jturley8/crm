// Domain health: every client domain (from their email addresses and organization websites, plus any you add) is checked
// once a day: email provider, SPF, DKIM, DMARC, website, HTTPS certificate and registration expiry. New problems are emailed
// to you once; the dashboard counts the serious ones.
module.exports = ctx => {
const { api, wrap, bad, db, today, getCompany } = ctx;
const DC = require('../lib/domaincheck');
const OFFLINE = Object.fromEntries(Object.keys(DC.realDeps).map(k => [k, () => Promise.reject(Object.assign(new Error('offline'), { code: 'ENOTFOUND' }))]));
let deps = process.env.NODE_TEST_CONTEXT ? OFFLINE : DC.realDeps, running = null;   // under the test runner nothing reaches the internet

db.exec(`CREATE TABLE IF NOT EXISTS watched_domains (id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL, organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  source TEXT DEFAULT 'auto', enabled INTEGER NOT NULL DEFAULT 1, result TEXT DEFAULT '', checked_at TEXT DEFAULT '', alerted TEXT DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now')))`);

// clients' own domains: their email addresses (not Gmail and the like) and their organizations' websites; leads and inactive people are left out
function discover() {
  const have = new Set(db.prepare('SELECT domain FROM watched_domains').all().map(r => r.domain.toLowerCase()));
  const add = db.prepare("INSERT OR IGNORE INTO watched_domains (domain, contact_id, organization_id, source) VALUES (?,?,?, 'auto')");
  const take = (d, cid, oid) => { d = DC.cleanDomain(d); if (!d || DC.FREE.has(d) || have.has(d)) return; have.add(d); add.run(d, cid || null, oid || null); };
  for (const o of db.prepare("SELECT o.id, o.website FROM organizations o WHERE TRIM(o.website)<>'' AND EXISTS (SELECT 1 FROM contacts c WHERE c.organization_id=o.id AND c.archived=0 AND c.status NOT IN ('lead','inactive'))").all()) take(o.website, null, o.id);
  for (const c of db.prepare("SELECT c.id, c.organization_id, c.email FROM contacts c WHERE c.archived=0 AND c.status NOT IN ('lead','inactive') AND TRIM(c.email)<>''").all()) take(c.email, c.organization_id ? null : c.id, c.organization_id);
  for (const p of db.prepare("SELECT c.id, c.organization_id, p.value FROM contact_points p JOIN contacts c ON c.id=p.contact_id WHERE p.kind='email' AND c.archived=0 AND c.status NOT IN ('lead','inactive')").all()) take(p.value, p.organization_id ? null : p.id, p.organization_id);
}

const rowOut = r => { let res = null; try { res = r.result ? JSON.parse(r.result) : null; } catch { /* checked again tonight */ } return { id: r.id, domain: r.domain, contact_id: r.contact_id, organization_id: r.organization_id, client: r.client || '', source: r.source, enabled: !!r.enabled, checked_at: r.checked_at, result: res }; };
const list = () => db.prepare(`SELECT w.*, COALESCE(o.name, c.name, '') AS client FROM watched_domains w LEFT JOIN organizations o ON o.id=w.organization_id LEFT JOIN contacts c ON c.id=w.contact_id
  WHERE w.enabled=1 ORDER BY client COLLATE NOCASE, w.domain`).all().map(rowOut);

async function checkOne(row) {
  const res = await DC.checkDomain(row.domain, { deps, today: today() });
  db.prepare("UPDATE watched_domains SET result=?, checked_at=datetime('now') WHERE id=?").run(JSON.stringify(res), row.id);
  return res;
}
// check what's due (or everything), a few at a time; then email any problems not reported before
async function runDomainChecks({ all = false } = {}) {
  if (running) return running;
  running = (async () => {
    discover();
    const due = db.prepare(`SELECT * FROM watched_domains WHERE enabled=1 ${all ? '' : "AND (checked_at='' OR checked_at < datetime('now','-20 hours'))"} ORDER BY checked_at LIMIT 200`).all();
    for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(r => checkOne(r).catch(e => console.error('domain check', r.domain, e.message))));
    alertNew();
    return due.length;
  })().finally(() => { running = null; });
  return running;
}
function alertNew() {
  const fresh = [];
  for (const r of db.prepare("SELECT w.*, COALESCE(o.name, c.name, '') AS client FROM watched_domains w LEFT JOIN organizations o ON o.id=w.organization_id LEFT JOIN contacts c ON c.id=w.contact_id WHERE w.enabled=1 AND w.result<>''").all()) {
    const res = rowOut(r).result; if (!res) continue;
    let was = []; try { was = JSON.parse(r.alerted || '[]'); } catch { /* start again */ }
    const serious = Object.entries(res.checks).filter(([, c]) => c.status === 'bad').map(([k, c]) => `${k}:${c.text}`);
    const neu = serious.filter(p => !was.includes(p));
    if (neu.length) fresh.push(`${r.domain}${r.client ? ' (' + r.client + ')' : ''}\n` + neu.map(p => { const [k] = p.split(':'); const c = res.checks[k]; return `  - ${LABEL[k]}: ${c.text}${c.detail ? '. ' + c.detail : ''}`; }).join('\n'));
    db.prepare('UPDATE watched_domains SET alerted=? WHERE id=?').run(JSON.stringify(serious), r.id);        // a fixed problem drops out, so it's reported again if it comes back
  }
  if (fresh.length && ctx.notifyOwner) ctx.notifyOwner(getCompany(), `Domain health: ${fresh.length === 1 ? 'a problem' : fresh.length + ' domains with problems'}`, `The daily domain check found:\n\n${fresh.join('\n\n')}\n\nSee them all in the CRM under Domain health.`);
}
const LABEL = { mx: 'Email provider', spf: 'SPF', dkim: 'DKIM', dmarc: 'DMARC', web: 'Website', ssl: 'HTTPS certificate', expiry: 'Domain registration' };

api.get('/domains', wrap((req, res) => { discover(); res.json({ running: !!running, labels: LABEL, domains: list() }); }));
api.post('/domains', wrap(async (req, res) => {
  const d = DC.cleanDomain(req.body?.domain); if (!d) throw bad('Enter a domain like example.com');
  const cid = +req.body?.contact_id || null, oid = +req.body?.organization_id || null;
  if (cid && !db.prepare('SELECT 1 FROM contacts WHERE id=?').get(cid)) throw bad('That person no longer exists');
  if (oid && !db.prepare('SELECT 1 FROM organizations WHERE id=?').get(oid)) throw bad('That organization no longer exists');
  const old = db.prepare('SELECT * FROM watched_domains WHERE domain=?').get(d);
  if (old && old.enabled) throw bad(`${d} is already being checked`);
  if (old) db.prepare("UPDATE watched_domains SET enabled=1, source='manual', contact_id=COALESCE(?, contact_id), organization_id=COALESCE(?, organization_id) WHERE id=?").run(cid, oid, old.id);
  const id = old ? old.id : db.prepare("INSERT INTO watched_domains (domain, contact_id, organization_id, source) VALUES (?,?,?, 'manual')").run(d, cid, oid).lastInsertRowid;
  await checkOne(db.prepare('SELECT * FROM watched_domains WHERE id=?').get(id)).catch(() => null);
  res.json(list().find(x => x.id === id));
}));
const one = id => { const r = db.prepare('SELECT * FROM watched_domains WHERE id=?').get(+id); if (!r) { const e = new Error('That domain is no longer being checked'); e.status = 404; throw e; } return r; };
api.post('/domains/:id/check', wrap(async (req, res) => { const r = one(req.params.id); await checkOne(r); alertNew(); res.json(list().find(x => x.id === r.id)); }));
api.post('/domains/check-all', wrap((req, res) => { runDomainChecks({ all: true }).catch(e => console.error('domain checks', e.message)); res.json({ running: true }); }));
api.delete('/domains/:id', wrap((req, res) => {           // stop checking it; a found domain stays switched off so it isn't found again
  const r = one(req.params.id);
  if (r.source === 'manual') db.prepare('DELETE FROM watched_domains WHERE id=?').run(r.id); else db.prepare('UPDATE watched_domains SET enabled=0 WHERE id=?').run(r.id);
  res.json({ ok: true });
}));

// for the dashboard and a client's page
ctx.domainProblems = () => list().filter(d => d.result && d.result.status === 'bad').length;
ctx.domainsFor = (contactId, orgId) => list().filter(d => (orgId && d.organization_id === orgId) || (contactId && d.contact_id === contactId));
Object.assign(ctx, { runDomainChecks, setDomainDeps: d => { deps = d; } });
};
