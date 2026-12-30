// The week view's data: what lands on which day, what counts as late, who may see each part, and a meeting with several people once.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, c, today, mon, n = 0;
const D = k => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const from = (iso, k) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return d.toISOString().slice(0, 10); };
const week = async d => (await api.get('/week' + (d ? '?d=' + d : ''))).data;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); c = (await api.post('/contacts', { name: 'Dana', email: 'dana@x.test', currency: 'USD', country: 'DE' })).data.id; const w = await week(); today = w.today; mon = w.from; });
after(() => T.close());

test('the week runs Monday to Sunday, and a bad date is refused', async () => {
  const w = await week('2026-12-27'); assert.equal(w.from, '2026-12-21'); assert.equal(w.to, '2026-12-27'); assert.equal((await week('2026-12-28')).from, '2026-12-28'); assert.equal((await week('2027-01-01')).from, '2026-12-28');
  assert.equal((await api.get('/week?d=2026-13-40')).status, 400); assert.equal((await api.get('/week?d=soon')).status, 400);
  for (const d of ['2026-02-31', '9999-12-31', '0000-01-01']) assert.equal((await api.get('/week?d=' + d)).status, 400, d);   // no such day, or a week that would run past what a date can show
});

test('late items show in the current week only; done ones drop out; later weeks hold what is due then', async () => {
  const add = async (due_date, text) => (await api.post('/activities', { contact_id: c, type: 'task', text, due_date })).data.id;
  const old = await add(D(-30), 'Old one'), next = await add(from(mon, 9), 'Next week');
  const p = (await api.post('/projects', { contact_id: c, name: 'Move', status: 'active', due_date: from(mon, 10) })).data.id; await api.post(`/projects/${p}/tasks`, { title: 'Cables', due_date: D(-20) });
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', tax_rate: 0, issue_date: D(-60), due_date: D(-40), items: [{ description: 'x', qty: 1, unit_price: 5000 }] })).data.id;
  await api.post('/invoices', { contact_id: c, status: 'draft', tax_rate: 0, issue_date: D(-60), due_date: D(-40), items: [{ description: 'x', qty: 1, unit_price: 100 }] });
  const now = await week(); assert.deepEqual(now.items.map(i => [i.title || i.amount, i.late]), [[5000, true], ['Old one', true], ['Cables', true]]);
  const after = await week(from(mon, 7)); assert.equal(after.current, false); assert.deepEqual(after.items.map(i => i.title), ['Next week', 'Project due: Move']); assert.equal(after.items[0].id, next);
  await api.put('/activities/' + old, { done: 1 }); await api.put('/projects/' + p, { status: 'done' }); await api.post(`/invoices/${inv}/payments`, { amount: 5000, date: today });
  assert.deepEqual((await week()).items, []); const then = await week(D(-30)); assert.equal(then.items.find(i => i.id === old).done, true);
});

test('a lead\'s next step and a sent quote show on their day', async () => {
  await api.post('/deals', { title: 'New office', contact_id: c, next_step: 'Send floor plan', next_step_date: from(mon, 16) });
  const q = (await api.post('/quotes', { contact_id: c, issue_date: today, valid_until: from(mon, 17), items: [{ description: 'x', qty: 1, unit_price: 900 }] })).data.id;
  assert.equal((await week(from(mon, 14))).items.length, 1, 'a draft quote is not waiting on anyone');
  require('../db').db.prepare("UPDATE quotes SET status='sent' WHERE id=?").run(q);
  const w = await week(from(mon, 14)); assert.deepEqual(w.items.map(i => [i.kind, i.lead || i.quote]), [['follow', true], ['money', true]]);
});

test('one meeting with two contacts is one entry, on its day in the business time zone', async () => {
  const { db } = require('../db'), c2 = (await api.post('/contacts', { name: 'Marcus' })).data.id; await api.put('/settings', { timezone: 'America/Los_Angeles' });
  const w0 = from(mon, 21), at = from(w0, 2) + 'T03:30Z';                       // Tuesday evening in Los Angeles, already Wednesday in UTC
  for (const id of [c, c2]) db.prepare('INSERT INTO cal_upcoming (contact_id,start,end_at,title,location,uid) VALUES (?,?,?,?,?,?)').run(id, at, '', 'Review', 'Room 1', 'u1');
  const m = (await week(w0)).items.filter(i => i.kind === 'meet'); assert.equal(m.length, 1); assert.equal(m[0].date, from(w0, 1)); assert.equal(m[0].who, 'Dana, Marcus'); assert.equal(m[0].past, false);
  for (const id of [c, c2]) db.prepare("INSERT INTO activities (contact_id,type,text,date,by,ext_id) VALUES (?,'meeting',?,?,'Calendar sync',?)").run(id, 'Kick-off (45 min)\nRoom 2', '2026-11-10', 'cal:u2|2026-11-10T18:00Z');
  const past = (await week('2026-11-10')).items; assert.equal(past.length, 1); assert.equal(past[0].title, 'Kick-off'); assert.equal(past[0].at, '2026-11-10T18:00Z'); assert.equal(past[0].past, true);
});

test('each part needs its own permission', async () => {
  const admin = T.getCookie(), all = await week(from(mon, 14));
  const as = async perms => { T.setCookie(admin); const g = (await api.post('/groups', { name: 'G' + ++n, perms })).data.id, email = `w${n}@x.test`, password = 'a-long-test-password'; await api.post('/users', { name: 'U', email, password, group_id: g }); const r = await T.call('POST', '/api/login', { email, password }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]); };
  await as({ quotes: 'view' }); assert.deepEqual((await week(from(mon, 14))).items.map(i => i.kind), ['money']);
  await as({ contacts: 'view' }); assert.deepEqual((await week(from(mon, 14))).items.map(i => i.kind), ['follow']);
  await as({ time: 'edit' }); assert.equal((await api.get('/week')).status, 403); T.setCookie(admin); assert.equal(all.items.length, 2);
});
