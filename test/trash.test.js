// Recently deleted: everything that goes with a record comes back with it; recurring invoices with several lines; one list of follow-ups; rolling reports.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, db, co;
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
const ok = async p => { const r = await p; assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data; };
before(async () => { T = await boot({ smtp: false }); api = T.api; db = require('../db').db; await T.login(); co = (await api.get('/companies')).data[0].id; });
after(() => T.close());
const SKIP = ['trash', 'trash_rows', 'audit_log', 'sqlite_sequence', 'sessions', 'settings'];
const snap = () => Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name).filter(n => !SKIP.includes(n)).map(n => [n, db.prepare(`SELECT * FROM "${n}" ORDER BY rowid`).all().map(r => JSON.stringify(r))]));
const back = async (path, kind) => {
  const was = snap(), d = await ok(api.del(path)); assert.ok(d.undo, path); assert.notDeepEqual(snap(), was);
  const list = (await ok(api.get('/deleted'))).rows; assert.equal(list[0].id, d.undo); assert.equal(list[0].kind, kind);
  const r = await ok(api.post(`/deleted/${d.undo}/restore`)); assert.deepEqual(snap(), was, path + ' comes back exactly'); return r;
};
test('each kind of record comes back exactly as it was, with everything that went with it', async () => {
  const c = (await ok(api.post('/contacts', { name: 'Ann Trash', company: 'Trash Co', country: 'US', email: 'ann@t.test', points: [{ kind: 'phone', label: 'Work', value: '310-555-0199' }] }))).id, items = [{ description: 'x', qty: 1, unit_price: 5000 }, { description: 'y', qty: 2, unit_price: 100 }];
  const p = (await ok(api.post('/projects', { contact_id: c, name: 'Move' }))).id, t = (await ok(api.post(`/projects/${p}/tasks`, { title: 'Pack', due_date: day(-1) }))).id;
  const te = (await ok(api.post('/time_entries', { project_id: p, date: day(0), hours: 2, description: 'Packing', task_id: t }))).id, e = (await ok(api.post('/expenses', { vendor: 'Box shop', amount: 1200, currency: 'USD', date: day(0), contact_id: c }))).id;
  const n = (await ok(api.post('/activities', { contact_id: c, text: 'Called', due_date: day(1) }))).id, rc = (await ok(api.post('/recurring', { contact_id: c, project_id: p, next_date: '2031-01-01', items }))).id;
  db.prepare("INSERT INTO files (owner_type,owner_id,name,mime,size,by,data) VALUES ('expense',?,'r.pdf','application/pdf',4,'',?)").run(e, Buffer.from([0, 255, 1, 2])); db.prepare("INSERT INTO files (owner_type,owner_id,name,mime,size,by,data) VALUES ('contact',?,'id.pdf','',3,'',?)").run(c, Buffer.from('abc'));
  const q = (await ok(api.post('/quotes', { contact_id: c, items }))).id, d = (await ok(api.post('/deals', { title: 'Big job', lead_first_name: 'Lee', lead_company: 'L' }))).id; await ok(api.post('/activities', { deal_id: d, text: 'Lead note' }));
  const o = (await ok(api.post('/organizations', { name: 'Empty Org' }))).id, f = db.prepare("SELECT id FROM files WHERE owner_type='expense'").get().id;
  await back(`/projects/${p}/tasks/${t}`, 'Task'); await back('/time_entries/' + te, 'Time entry'); await back('/files/' + f, 'File'); await back('/expenses/' + e, 'Expense'); await back('/activities/' + n, 'Note'); await back('/recurring/' + rc, 'Recurring invoice');
  await back('/quotes/' + q, 'Quote'); await back('/deals/' + d, 'Lead'); await back('/organizations/' + o, 'Organization'); await back('/projects/' + p, 'Project');
  assert.equal((await back('/contacts/' + c, 'Person')).href, '#/contact/' + c);
  const i = (await ok(api.post('/invoices', { contact_id: c, project_id: p, items: [{ description: 'Time', qty: 2, unit_price: 100, time_entry_ids: [te] }] }))).id; assert.equal(db.prepare('SELECT billed_invoice_id b FROM time_entries WHERE id=?').get(te).b, i);
  await back('/invoices/' + i, 'Draft invoice');
  // part of something also deleted: say so, and it works in the right order
  await ok(api.del('/invoices/' + i)); const a = (await ok(api.del('/time_entries/' + te))).undo, b = (await ok(api.del('/projects/' + p))).undo;
  const no = await api.post(`/deleted/${a}/restore`); assert.equal(no.status, 400); assert.match(no.data.error, /Restore that first/); await ok(api.post(`/deleted/${b}/restore`)); await ok(api.post(`/deleted/${a}/restore`)); assert.ok(db.prepare('SELECT 1 FROM time_entries WHERE id=?').get(te));
  assert.equal((await api.post(`/deleted/${a}/restore`)).status, 404);
});
test('nothing is noted when a delete is refused, and old ones go after 30 days', async () => {
  const c = (await ok(api.post('/contacts', { name: 'Kept', country: 'US' }))).id; await ok(api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 1 }] }));
  const n = () => db.prepare('SELECT COUNT(*) n FROM trash').get().n, was = n(); assert.equal((await api.del('/contacts/' + c)).status, 400); assert.equal(n(), was);
  const id = (await ok(api.del('/contacts/' + (await ok(api.post('/contacts', { name: 'Old', country: 'US' }))).id))).undo; db.prepare('UPDATE trash SET on_date=? WHERE id=?').run(day(-32), id);
  assert.ok(!(await ok(api.get('/deleted'))).rows.some(r => r.id === id)); assert.equal(db.prepare('SELECT COUNT(*) n FROM trash_rows WHERE trash_id=?').get(id).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM temp.sqlite_master WHERE name LIKE 'trash%'").get().n, 0);
});
test('recurring invoices carry several lines, a PO number and notes, and fill in the month', async () => {
  const c = (await ok(api.post('/contacts', { name: 'Rec', country: 'US' }))).id;
  const items = [{ kind: 'section', description: 'Support' }, { description: 'Managed support, {month}', details: 'Work in {last month}', qty: 3, unit_price: 5000, disc_pct: 10 }, { description: 'Backup {year}', qty: 1, unit_price: 2500 }];
  const id = (await ok(api.post('/recurring', { contact_id: c, next_date: day(0), interval: 'monthly', items, notes: 'Thank you', po_number: 'PO 7' }))).id, r = (await ok(api.get('/recurring'))).find(x => x.id === id);
  assert.equal(r.amount, 16000); assert.equal(r.description, 'Managed support, {month}'); assert.equal(r.items.length, 3);
  await ok(api.post('/recurring/run')); const inv = await ok(api.get('/invoices/' + db.prepare('SELECT id FROM invoices WHERE recurring_id=?').get(id).id)), m = new Date(day(0) + 'T12:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  assert.deepEqual(inv.items.map(i => i.description), ['Support', 'Managed support, ' + m, 'Backup ' + day(0).slice(0, 4)]); assert.equal(inv.subtotal, 16000); assert.equal(inv.po_number, 'PO 7'); assert.equal(inv.notes, 'Thank you'); assert.doesNotMatch(inv.items[1].details, /\{/); assert.equal(inv.status, 'draft');
  assert.equal((await api.post('/recurring', { contact_id: c, next_date: day(0), items: [{ description: ' ', qty: 1, unit_price: 5 }] })).status, 400);
  await ok(api.put('/recurring/' + id, { active: 0 })); assert.equal((await ok(api.get('/recurring'))).find(x => x.id === id).items.length, 3, 'pausing keeps the lines');
});
test('follow-ups and project tasks are one list, and the badge counts the same', async () => {
  const c = (await ok(api.post('/contacts', { name: 'Fu', country: 'US' }))).id, p = (await ok(api.post('/projects', { contact_id: c, name: 'Fu job' }))).id;
  for (const [t, d] of [['late', -2], ['now', 0], ['far', 60]]) await ok(api.post(`/projects/${p}/tasks`, { title: t, due_date: day(d) })); await ok(api.post('/activities', { contact_id: c, text: 'Ring', due_date: day(-1) }));
  const rows = (await ok(api.get('/tasks'))).rows, due = rows.filter(r => ['overdue', 'today'].includes(r.bucket)).length; assert.equal((await ok(api.get('/nav/badges'))).tasks, due);
  assert.equal(rows.find(r => r.text === 'far').bucket, 'later'); const t = rows.find(r => r.text === 'late'); assert.equal(t.id, `T${p}:${t.id.split(':')[1]}`);
  await ok(api.put(`/projects/${p}/tasks/${t.id.split(':')[1]}`, { done: 1 })); assert.ok((await ok(api.get('/tasks?f=done'))).rows.some(r => r.text === 'late'));
});
test('reports can cover the last 12 months across the new year', async () => {
  const c = (await ok(api.post('/contacts', { name: 'Rep', country: 'US' }))).id, old = day(-200), gone = day(-500);
  for (const d of [old, gone]) { const i = (await ok(api.post('/invoices', { contact_id: c, status: 'sent', issue_date: d, items: [{ description: 'Rolling', qty: 1, unit_price: 7700 }] }))).id; await ok(api.post(`/invoices/${i}/payments`, { amount: 7700, date: d })); }
  const r = await ok(api.get('/reports?period=12m')); assert.equal(r.months.length, 12); assert.equal(r.months.at(-1).month, day(0).slice(0, 7)); assert.equal(r.months.find(m => m.month === old.slice(0, 7)).by_currency.USD, 7700); assert.equal(r.clients.find(x => x.name === 'Rep').amount, 7700); assert.equal(r.items.find(x => x.name === 'Rolling').invoices, 1);
  const y = await ok(api.get('/reports?year=' + gone.slice(0, 4))); assert.equal(y.year, gone.slice(0, 4)); assert.equal(y.months[0].month, gone.slice(0, 4) + '-01');
});
