// Start fresh: clears exactly what was ticked, leaves no loose ends, backs up first, resets numbers, and only for an administrator who typed the phrase.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { boot } = require('./helpers');
let T, api, db, co;
const ALL = ['money', 'time', 'projects', 'notes', 'people'], n = t => db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, go = (groups, more = {}) => api.post('/data/fresh', { groups, confirm: 'start fresh', ...more });
const MONEY = ['invoices', 'invoice_items', 'invoice_events', 'payments', 'credit_notes', 'credit_items', 'quotes', 'quote_items', 'recurring', 'client_credit', 'hour_blocks'], TIME = ['time_entries', 'expenses', 'time_capture'], PROJ = ['projects', 'project_tasks'], PEOPLE = ['contacts', 'organizations', 'deals', 'prospects', 'contact_points', 'cal_upcoming'];
before(async () => { T = await boot({ smtp: false }); api = T.api; db = require('../db').db; await T.login(); co = (await api.get('/companies')).data[0].id; });
after(() => T.close());
async function fill() {
  const ok = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; }, items = [{ description: 'x', qty: 1, unit_price: 5000 }], d = '2026-12-01';
  const c = (await ok(api.post('/contacts', { name: 'Ann', company: 'Ann Co', email: 'ann@x.test', phone: '310-555-0142', country: 'US' }))).id, p = (await ok(api.post('/projects', { contact_id: c, name: 'P', status: 'active' }))).id; await ok(api.post(`/projects/${p}/tasks`, { title: 'T' }));
  await ok(api.post('/time_entries', { project_id: p, date: d, hours: 1, description: 'x' })); await ok(api.post('/expenses', { date: d, vendor: 'V', amount: 100, currency: 'USD', contact_id: c }));
  const i = (await ok(api.post('/invoices', { contact_id: c, project_id: p, status: 'sent', items }))).id; await ok(api.post(`/invoices/${i}/payments`, { amount: 1000, date: d })); await ok(api.post('/quotes', { contact_id: c, project_id: p, items }));
  await ok(api.post('/activities', { contact_id: c, type: 'note', text: 'n', date: d })); await ok(api.post('/deals', { title: 'L', contact_id: c })); await ok(api.post('/prospects', { org_name: 'Pr' }));
  db.prepare('UPDATE time_entries SET billed_invoice_id=?, block_id=1').run(i); db.prepare("INSERT INTO hour_blocks (contact_id,project_id,hours,start_date,invoice_id) VALUES (?,?,5,'2026-12-01',?)").run(c, p, i); db.prepare("INSERT INTO client_credit (contact_id,currency,date,amount,kind) VALUES (?,'USD','2026-12-01',500,'deposit')").run(c);
  db.prepare("INSERT INTO recurring (contact_id,project_id,description,amount,interval,next_date) VALUES (?,?,'r',100,'month','2030-01-01')").run(c, p); db.prepare("INSERT INTO credit_notes (company_id,number,invoice_id,contact_id,date,currency,token) VALUES (?,?,?,?,'2026-12-01','USD',?)").run(co, 'CN-' + i, i, c, 'tok' + i); db.prepare('INSERT INTO credit_items (credit_id,description,qty,unit_price) SELECT id,?,1,1 FROM credit_notes').run('x');
  db.prepare("INSERT INTO time_capture (key,state) VALUES (?,'dismissed')").run('k' + i); db.prepare("INSERT INTO cal_upcoming (contact_id,start,title) VALUES (?,'2030-01-01T10:00Z','m')").run(c); for (const [t, id] of [['invoice', i], ['project', p], ['contact', c]]) db.prepare("INSERT INTO files (owner_type,owner_id,name,mime,size,data) VALUES (?,?,'f','text/plain',1,x'00')").run(t, id);
  require('../db').setSetting('mail_queue', JSON.stringify([{ id: i, at: '2099-01-01' }]));
}
beforeEach(async () => { await go(ALL); await fill(); });

test('everything goes, and what sets the CRM up stays', async () => {
  const keep = ['companies', 'users', 'user_groups', 'settings', 'catalog_items', 'project_templates'], had = Object.fromEntries(keep.map(t => [t, n(t)])); db.prepare("INSERT OR IGNORE INTO do_not_contact (email) VALUES ('no@x.test')").run();
  const r = await go(ALL, { numbers: { [co]: { invoice: 1, quote: 20, credit: 5 } } }); assert.equal(r.status, 200); assert.ok(r.data.cleared > 10);
  for (const t of [...MONEY, ...TIME, ...PROJ, ...PEOPLE, 'activities', 'files']) assert.equal(n(t), 0, t); for (const t of keep) assert.equal(n(t), had[t], t); assert.equal(n('do_not_contact'), 1); assert.equal((await api.get('/me')).data.authed, true, 'still signed in');
  const c = (await api.post('/contacts', { name: 'Real', country: 'US' })).data.id, items = [{ description: 'x', qty: 1, unit_price: 100 }]; const inv = (await api.get('/invoices/' + (await api.post('/invoices', { contact_id: c, items })).data.id)).data; assert.match(inv.number, /(^|\D)0*1$/); assert.match((await api.get('/quotes/' + (await api.post('/quotes', { contact_id: c, items })).data.id)).data.number, /(^|\D)0*20$/);
});
test('only invoices, quotes and payments: the time is kept and can be billed again', async () => {
  const c = n('contacts'), t = n('time_entries'); assert.equal((await go(['money'])).status, 200); for (const x of MONEY) assert.equal(n(x), 0, x); assert.equal(n('contacts'), c); assert.equal(n('time_entries'), t); assert.equal(n('projects'), 1); assert.equal(n('files'), 2);
  assert.deepEqual(db.prepare('SELECT billed_invoice_id b, block_id k FROM time_entries').get(), { b: null, k: null }); assert.equal(db.prepare("SELECT value FROM settings WHERE key='mail_queue'").get().value, '[]');
});
test('projects take their time with them; invoices stay readable', async () => {
  assert.equal((await go(['projects'])).status, 400, 'time has to be ticked too'); assert.equal((await go(['projects', 'time'])).status, 200); for (const x of [...PROJ, ...TIME]) assert.equal(n(x), 0, x); assert.equal(n('invoices'), 1);
  const i = db.prepare('SELECT id FROM invoices').get().id; assert.equal((await api.get('/invoices/' + i)).status, 200); assert.equal((await T.raw('GET', `/api/invoices/${i}/pdf`)).status, 200); assert.equal((await api.get('/contacts')).data.length, 1);
});
test('notes alone', async () => { assert.equal((await go(['notes'])).status, 200); assert.equal(n('activities'), 0); assert.equal(n('deals'), 1); });
test('a backup is made first, and it has everything', async () => {
  const r = await go(ALL), f = path.join(T.dir, 'backups', r.data.backup); assert.ok(fs.existsSync(f)); const h = new (require('better-sqlite3'))(f, { readonly: true }); assert.equal(h.prepare('SELECT COUNT(*) n FROM invoices').get().n, 1); h.close(); assert.match(db.prepare("SELECT detail FROM audit_log WHERE action='start_fresh' ORDER BY id DESC").get().detail, /people/);
});
test('refused without the phrase, with nothing or something unknown ticked, a bad number, or the wrong person; nothing changes', async () => {
  const had = n('invoices'); for (const b of [{ groups: ['money'] }, { groups: ['money'], confirm: 'yes' }, { groups: [], confirm: 'START FRESH' }, { groups: ['users'], confirm: 'START FRESH' }, { groups: ['constructor'], confirm: 'START FRESH' }, { groups: ['money'], confirm: 'START FRESH', numbers: { [co]: { invoice: 0 } } }, { groups: ['people'], confirm: 'START FRESH' }]) assert.equal((await api.post('/data/fresh', b)).status, 400, JSON.stringify(b));
  const admin = T.getCookie(), g = (await api.post('/groups', { name: 'Data' + Date.now(), perms: { data: 'edit', settings: 'edit', invoices: 'edit' } })).data.id, email = 'd@x.test'; await api.post('/users', { name: 'D', email, password: 'a-long-test-password', group_id: g });
  const r = await T.call('POST', '/api/login', { email, password: 'a-long-test-password' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]); assert.equal((await go(ALL)).status, 403); assert.equal((await api.get('/data/fresh')).status, 403); T.setCookie(admin); assert.equal(n('invoices'), had);
});
