// Time to log reads meeting titles and sent-email subjects from contact pages, and can start a "General support"
// project. A group with time access but no contacts access must not see those titles, and starting a project
// needs edit access to projects.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Database = require('better-sqlite3');
const { boot } = require('./helpers');
let T, api, adminCk, cid;
const PW = 'a-long-test-password';
const asGroup = async (name, perms) => {
  T.setCookie(adminCk);
  const gid = (await api.post('/groups', { name, perms })).data.id;
  await api.post('/users', { email: name, name, password: PW, group_id: gid });
  const r = await T.call('POST', '/api/login', { email: name, password: PW }, { auth: false });
  T.setCookie(r.headers.get('set-cookie').split(';')[0]);
};
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  cid = (await api.post('/contacts', { name: 'Secret Client', email: 'boss@secret.test' })).data.id;
  const d = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
  const db = new Database(path.join(T.dir, 'crm.db'));
  db.prepare('INSERT INTO activities (contact_id,type,text,date,ext_id) VALUES (?,?,?,?,?)').run(cid, 'meeting', 'Confidential merger talk (45 min)', d, 'cal:abc1');
  db.close();
});
after(() => T.close());

test('an admin sees the meeting as a suggestion', async () => {
  T.setCookie(adminCk);
  assert.ok((await api.get('/time/suggestions')).data.items.some(x => /merger/.test(x.title)));
});

test('a time-only group sees no meeting titles', async () => {
  await asGroup('time-view', { time: 'view' });
  const r = await api.get('/time/suggestions');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.items, []);
});

test('time edit without projects edit cannot start a project from a suggestion', async () => {
  await asGroup('time-edit', { time: 'edit', contacts: 'view' });
  const r = await api.post('/time/suggestions/log', { items: [{ key: `e:${cid}:2026-12-01`, hours: 1, date: '2026-12-01', project_id: 'new', contact_id: cid }] });
  assert.equal(r.status, 403);
  T.setCookie(adminCk);
  assert.equal((await api.get('/projects')).data.filter(p => p.name === 'General support').length, 0);
});

test('with projects edit it still can', async () => {
  await asGroup('time-proj', { time: 'edit', contacts: 'view', projects: 'edit' });
  const r = await api.post('/time/suggestions/log', { items: [{ key: `e:${cid}:2026-12-02`, hours: 1, date: '2026-12-02', project_id: 'new', contact_id: cid }] });
  assert.equal(r.status, 200); assert.equal(r.data.logged, 1);
});
