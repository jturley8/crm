const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { boot } = require('./helpers');
let T, api, D, A, B, C, P, TODAY;
const daysAgo = n => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };   // from the server's today (business time zone), not UTC's
const act = (cid, type, text, date, ext, dir = '') => D.prepare("INSERT INTO activities (contact_id,type,text,date,by,ext_id,direction) VALUES (?,?,?,?,'sync',?,?)").run(cid, type, text, date, ext, dir);

before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); TODAY = (await api.get('/tasks')).data.today;
  const f = fs.readdirSync(T.dir).find(n => /\.(db|sqlite)$/.test(n)); D = new (require('better-sqlite3'))(path.join(T.dir, f));
  A = (await api.post('/contacts', { name: 'Ann Able', company: 'Able Ltd', email: 'ann@able.test' })).data.id;
  B = (await api.post('/contacts', { name: 'Bob Able', company: 'Able Ltd', email: 'bob@able.test' })).data.id;
  C = (await api.post('/contacts', { name: 'Cy New', email: 'cy@new.test' })).data.id;
  P = (await api.post('/projects', { contact_id: A, name: 'M365 tenant', status: 'active', rate: 15000 })).data.id;
  act(A, 'meeting', 'Weekly review (45 min)\nZoom', daysAgo(1), 'cal:u1|2026');
  act(B, 'meeting', 'Weekly review (45 min)\nZoom', daysAgo(1), 'cal:u1|2026');                        // same meeting, two people: one suggestion
  act(A, 'email', 'Sent: Licence renewal\n\nHi Ann', daysAgo(2), 'msg1', 'out');
  act(A, 'email', 'Sent: Re: Licence renewal\n\nDone', daysAgo(2), 'msg2', 'out');
  act(A, 'email', 'Received: Thanks', daysAgo(2), 'msg3', 'in');                                       // received mail isn't work you did
  act(C, 'meeting', 'Discovery call (2 h)', daysAgo(3), 'cal:u2|2026');
  act(A, 'meeting', 'Old meeting (1 h)', daysAgo(40), 'cal:u3|2026');                                   // too long ago
  act(A, 'note', 'Typed by hand', daysAgo(1), '');
});
after(() => { D.close(); T.close(); });

test('meetings and sent emails become suggestions', async () => {
  const r = (await api.get('/time/suggestions')).data;
  assert.equal(r.items.length, 3);
  const m = r.items.find(s => s.key === 'm:cal:u1|2026');
  assert.equal(m.title, 'Weekly review'); assert.equal(m.hours, 0.75); assert.equal(m.project_id, P); assert.equal(m.contact_id, A); assert.deepEqual(m.others, ['Bob Able']);
  const e = r.items.find(s => s.kind === 'email');
  assert.equal(e.count, 2); assert.equal(e.hours, 0.5, '2 × 10 min, rounded up to the quarter hour'); assert.match(e.title, /2 emails: Licence renewal; Re: Licence renewal/);
  const c = r.items.find(s => s.contact_id === C);
  assert.equal(c.hours, 2); assert.equal(c.project_id, null); assert.deepEqual(c.projects, []);
  assert.equal((await api.get('/dashboard')).data.time_to_log, 3);
});

test('logging creates time entries (and a project when the client has none); logged and dismissed are not offered again', async () => {
  const r = (await api.get('/time/suggestions')).data, m = r.items.find(s => s.kind === 'meeting' && s.contact_id === A), c = r.items.find(s => s.contact_id === C);
  const out = (await api.post('/time/suggestions/log', { items: [
    { key: m.key, project_id: P, date: m.date, hours: 1, description: 'Weekly review' },
    { key: c.key, contact_id: C, project_id: 'new', date: c.date, hours: 2, description: 'Discovery call' }] })).data;
  assert.deepEqual(out, { logged: 2, hours: 3 });
  const proj = (await api.get('/projects')).data.find(p => p.contact_id === C);
  assert.equal(proj.name, 'General support');
  const time = (await api.get('/time')).data;
  assert.ok(time.find(t => t.project_id === P && t.hours === 1 && t.description === 'Weekly review' && t.rate === 15000));
  assert.equal((await api.post('/time/suggestions/log', { items: [{ key: m.key, project_id: P, date: m.date, hours: 1 }] })).data.logged, 0, 'a second click logs nothing');
  const e = (await api.get('/time/suggestions')).data.items;
  assert.equal(e.length, 1);
  assert.equal(e[0].already, 0);
  assert.equal((await api.post('/time/suggestions/dismiss', { keys: [e[0].key, 'bogus key'] })).data.dismissed, 1);
  assert.equal((await api.get('/time/suggestions')).data.items.length, 0);
});

test('bad input is refused plainly', async () => {
  act(A, 'meeting', 'Another (30 min)', daysAgo(0), 'cal:u9|2026');
  const s = (await api.get('/time/suggestions')).data.items[0];
  for (const [it, msg] of [[{ key: s.key, project_id: P, date: s.date, hours: 0 }, /Hours/], [{ key: s.key, project_id: '', date: s.date, hours: 1 }, /Choose a project/], [{ key: 'x', project_id: P, hours: 1 }, /could not be read/]]) {
    const r = await api.post('/time/suggestions/log', { items: [it] }); assert.equal(r.status, 400); assert.match(r.data.error, msg);
  }
  assert.equal((await api.get('/time/suggestions')).data.items.length, 1, 'nothing half-logged');
});
