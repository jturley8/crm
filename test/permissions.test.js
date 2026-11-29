// Every area × every level × representative endpoints: access must match the group exactly (no leaks, no false denials).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, adminCk, ids;
const PW = 'a-long-test-password';
const AREAS = ['contacts', 'projects', 'time', 'quotes', 'invoices', 'expenses', 'recurring', 'reports', 'companies', 'settings', 'data', 'users'];
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); adminCk = T.getCookie();
  const c = (await api.post('/contacts', { name: 'Matrix Client', email: 'm@example.com', notes: 'secret note' })).data.id;
  const p = (await api.post('/projects', { contact_id: c, name: 'Matrix Project', rate: 100 })).data.id;
  await api.post('/activities', { contact_id: c, text: 'private call notes' });
  await api.post('/time_entries', { project_id: p, hours: 1 });
  const i = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  const q = (await api.post('/quotes', { contact_id: c, items: [] })).data.id;
  const rc = (await api.post('/recurring', { contact_id: c, description: 'r', amount: 1, next_date: '2031-01-01' })).data.id;
  const o = (await api.post('/organizations', { name: 'Matrix Org', notes: 'org secret' })).data.id;
  ids = { c, p, i, q, rc, o };
});
after(() => T.close());

// [area needed, method, path, body]  — read endpoints need view, write endpoints need edit
const E = () => [
  ['contacts', 'get', '/contacts'], ['contacts', 'get', `/contacts/${ids.c}`], ['contacts', 'post', '/contacts', { name: 'x' }],
  ['contacts', 'get', '/organizations'], ['contacts', 'get', `/organizations/${ids.o}`], ['contacts', 'post', '/organizations', { name: 'Org X' }], ['contacts', 'put', `/organizations/${ids.o}`, { phone: '1' }], ['contacts', 'del', '/organizations/999999'],
  ['projects', 'get', '/projects'], ['projects', 'get', `/projects/${ids.p}`], ['projects', 'post', '/projects', { name: 'x', contact_id: ids.c }],
  ['time', 'get', '/time'], ['time', 'post', '/time_entries', { project_id: ids.p, hours: 1 }],
  ['quotes', 'get', '/quotes'], ['quotes', 'get', `/quotes/${ids.q}`], ['quotes', 'post', '/quotes', { contact_id: ids.c, items: [] }],
  ['invoices', 'get', '/invoices'], ['invoices', 'get', `/invoices/${ids.i}`], ['invoices', 'post', '/invoices', { contact_id: ids.c, items: [] }], ['invoices', 'post', `/invoices/${ids.i}/payments`, { amount: 1 }],
  ['expenses', 'get', '/expenses'], ['expenses', 'post', '/expenses', { vendor: 'v', amount: 1 }],
  ['contacts', 'get', '/duplicates'], ['contacts', 'post', '/contacts/merge', { keep_id: ids.c, merge_ids: [99999] }],
  ['invoices', 'get', '/credit-notes'], ['invoices', 'post', `/invoices/${ids.i}/credit-notes`, { items: [] }],
  ['settings', 'put', '/custom-fields', { fields: [] }],
  ['recurring', 'get', '/recurring'], ['recurring', 'post', '/recurring', { contact_id: ids.c, description: 'd', amount: 1, next_date: '2031-01-01' }],
  ['reports', 'get', '/reports'],
  ['companies', 'put', '/companies/1', { tax_id: 'T1' }],
  ['settings', 'put', '/settings', { default_rate: 5000 }],
  ['data', 'get', '/export/contacts.csv'], ['data', 'get', '/backups'], ['data', 'post', '/backups'],
  ['users', 'get', '/users'],
];
const login = async email => { const r = await T.call('POST', '/api/login', { email, password: PW }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]); };

test('each area at none/view/edit allows exactly what it should', async () => {
  const bad = [];
  for (const area of AREAS) {
    for (const level of ['none', 'view', 'edit']) {
      T.setCookie(adminCk);
      const name = `m-${area}-${level}`;
      const gid = (await api.post('/groups', { name, perms: { [area]: level } })).data.id;
      await api.post('/users', { email: name, name, password: PW, group_id: gid }); await login(name);
      for (const [need, m, path, body] of E()) {
        const write = m !== 'get', r = await api[m](path, body);
        const allowed = need === area && (write ? level === 'edit' : level !== 'none');
        // reference reads: other screens may read the client/project lists, so GET /contacts & /projects are allowed for related areas
        const ref = !write && ((path === '/contacts' || path.startsWith('/contacts/') || path === '/organizations' || path.startsWith('/organizations/')) && ['contacts', 'invoices', 'quotes', 'projects', 'time', 'recurring', 'expenses'].includes(area) && level !== 'none'
          || (path === '/projects' || path.startsWith('/projects/')) && ['projects', 'invoices', 'quotes', 'time', 'recurring'].includes(area) && level !== 'none');
        const expectOk = allowed || ref;
        const gotOk = r.status !== 403;
        if (expectOk !== gotOk) bad.push(`${area}:${level} ${m.toUpperCase()} ${path} → ${r.status} (expected ${expectOk ? 'allowed' : '403'})`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('bundled endpoints never leak data from areas the viewer cannot see', async () => {
  T.setCookie(adminCk);
  const gid = (await api.post('/groups', { name: 'contacts-only', perms: { contacts: 'view' } })).data.id;
  await api.post('/users', { email: 'co', name: 'co', password: PW, group_id: gid }); await login('co');
  const c = (await api.get(`/contacts/${ids.c}`)).data;
  assert.deepEqual([c.projects, c.invoices, c.recurring, c.money], [[], [], [], []]); assert.ok(c.activities.length > 0);
  T.setCookie(adminCk);
  const g2 = (await api.post('/groups', { name: 'invoices-only', perms: { invoices: 'view' } })).data;   // reaches contacts only as reference data
  T.setCookie(adminCk); await api.post('/users', { email: 'io', name: 'io', password: PW, group_id: g2.id }); await login('io');
  const c2 = (await api.get(`/contacts/${ids.c}`)).data;
  assert.deepEqual(c2.activities, []); assert.equal(c2.notes, '', 'private notes hidden from people without contacts access');
  assert.equal((await api.get('/contacts')).data.find(x => x.id === ids.c).notes, '', 'private notes hidden in the people list too');
  assert.equal((await api.get('/organizations')).data.find(x => x.id === ids.o).notes, '', 'and in the organizations list');
  assert.ok(c2.money.length > 0 && c2.money.every(x => x.kind !== 'quote'), 'money timeline shows invoices but not quotes to an invoices-only group');
  const dash = (await api.get('/dashboard')).data; assert.ok(dash.recent.length > 0); assert.deepEqual(dash.tasks, []);
  T.setCookie(adminCk); const g3 = (await api.post('/groups', { name: 'expenses-only', perms: { expenses: 'view' } }));
  await api.post('/users', { email: 'eo', name: 'eo', password: PW, group_id: g3.data.id }); await login('eo');
  const d3 = (await api.get('/dashboard')).data;
  assert.deepEqual([d3.recent, d3.outstanding, d3.overdue_invoices, d3.tasks], [[], {}, [], []]);
});

test('public endpoints stay reachable without a login, and nothing else is', async () => {
  T.setCookie('');
  for (const u of ['/api/contacts', '/api/invoices', '/api/users', '/api/groups', '/api/export/invoices.csv', '/api/backups', '/api/settings', '/api/companies', '/api/dashboard', '/api/search?q=abc'])
    assert.equal((await T.raw('GET', u)).status, 401, u);
  assert.equal((await T.raw('GET', '/healthz')).status, 200);
  assert.equal((await T.raw('GET', '/logo/1')).status < 500, true);
});
