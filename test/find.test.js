const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const FIND = require('../lib/find');
let T, api, A, B, C, P;
const q = d => '?d=' + encodeURIComponent(JSON.stringify(d));
const run = async d => (await api.get('/find/run' + q(d))).data;
const names = r => r.rows.map(x => x.values.name || x.values.number).sort();

before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  A = (await api.post('/contacts', { name: 'Ann Able', company: 'Able Ltd', email: 'ann@able.com', city: 'London', currency: 'GBP', country: 'GB', tags: 'vip, retainer' })).data.id;
  B = (await api.post('/contacts', { name: 'Bo Brown', email: 'bo@brown.com', city: 'Los Angeles', currency: 'USD', country: 'US' })).data.id;
  C = (await api.post('/contacts', { name: 'Cy Cole', email: 'cy@cole.com', city: 'Nashville', currency: 'USD', country: 'US', status: 'lead' })).data.id;
  const inv = async (c, amt, d, line) => (await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: d, due_date: d, items: [{ description: line || 'Work', qty: 1, unit_price: amt }] })).data.id;
  await inv(A, 150000, '2026-01-10', 'SharePoint migration');
  await inv(B, 20000, '2026-02-01');
  P = (await api.post('/projects', { contact_id: B, name: 'Office move', status: 'active', rate: 15000, budget_hours: 10 })).data.id;
  await api.post('/time_entries', { project_id: P, date: '2026-02-02', hours: 6, description: 'Cabling' });
});
after(() => T.close());

test('the field list covers each kind of record this person can see', async () => {
  const r = (await api.get('/find/fields')).data;
  assert.deepEqual(r.entities.map(e => e.key), ['people', 'organizations', 'invoices', 'projects', 'time']);
  const ppl = r.entities.find(e => e.key === 'people');
  assert.ok(ppl.fields.find(f => f.key === 'owed' && f.type === 'money' && f.group === 'Linked records'));
  assert.deepEqual(ppl.fields.find(f => f.key === 'tags').options.map(o => o[0]), ['retainer', 'vip']);
});

test('conditions combine with all / any and nested groups', async () => {
  assert.deepEqual(names(await run({ entity: 'people', search: { match: 'all', rules: [{ field: 'city', op: 'starts', value: 'lo' }] } })), ['Ann Able', 'Bo Brown']);
  assert.deepEqual(names(await run({ entity: 'people', search: { match: 'all', rules: [{ field: 'city', op: 'starts', value: 'lo' }, { field: 'currency', op: 'in', value: ['USD'] }] } })), ['Bo Brown']);
  assert.deepEqual(names(await run({ entity: 'people', search: { match: 'any', rules: [{ field: 'city', op: 'is', value: 'nashville' }, { field: 'tags', op: 'in', value: ['vip'] }] } })), ['Ann Able', 'Cy Cole']);
  const nested = { match: 'all', rules: [{ field: 'country', op: 'is', value: 'US' }, { match: 'any', rules: [{ field: 'status', op: 'in', value: ['lead'] }, { field: 'email', op: 'ends', value: 'brown.com' }] }] };
  assert.deepEqual(names(await run({ entity: 'people', search: nested })), ['Bo Brown', 'Cy Cole']);
  assert.deepEqual(names(await run({ entity: 'people', search: { match: 'all', rules: [] } })), ['Ann Able', 'Bo Brown', 'Cy Cole'], 'no conditions finds everyone');
});

test('linked records: what people owe, invoice lines, project hours', async () => {
  const owes = await run({ entity: 'people', search: { match: 'all', rules: [{ field: 'owed', op: 'gt', value: '1,000' }] } });
  assert.deepEqual(names(owes), ['Ann Able']);
  assert.ok(owes.columns.some(c => c.key === 'owed'), 'a searched field is added to the columns');
  assert.equal(owes.rows[0].values.owed, 180000); assert.equal(owes.rows[0].cur, 'GBP');
  assert.deepEqual(names(await run({ entity: 'people', search: { match: 'all', rules: [{ field: 'last_invoice', op: 'empty' }] } })), ['Cy Cole']);
  const lines = await run({ entity: 'invoices', search: { match: 'all', rules: [{ field: 'lines', op: 'contains', value: 'sharepoint' }] } });
  assert.equal(lines.count, 1); assert.deepEqual(lines.totals, { GBP: { total: 180000, balance: 180000 } });
  const proj = await run({ entity: 'projects', search: { match: 'all', rules: [{ field: 'budget_used', op: 'gte', value: 50 }, { field: 'unbilled_value', op: 'between', value: 800, value2: 1000 }] } });
  assert.deepEqual(names(proj), ['Office move']);
  assert.equal((await run({ entity: 'time', search: { match: 'all', rules: [{ field: 'billed', op: 'no' }, { field: 'client', op: 'contains', value: 'bo' }] } })).count, 1);
});

test('relative dates and the live count', async () => {
  const t = new Date().toISOString().slice(0, 10), back = FIND.addDays(t, -10);
  const id = (await api.post('/contacts', { name: 'Di Dunn', email: 'di@dunn.com' })).data.id;
  await api.post('/invoices', { contact_id: id, status: 'sent', issue_date: back, due_date: back, items: [{ description: 'Fix', qty: 1, unit_price: 100 }] });
  assert.deepEqual(names(await run({ entity: 'invoices', search: { match: 'all', rules: [{ field: 'issue_date', op: 'last_days', value: 30 }] } })).length, 1);
  assert.equal((await api.get('/find/count' + q({ entity: 'invoices', search: { match: 'all', rules: [{ field: 'issue_date', op: 'more_than_days_ago', value: 30 }] } }))).data.count, 2);
  assert.equal((await api.get('/find/count' + q({ entity: 'invoices', search: { match: 'all', rules: [{ field: 'status', op: 'in', value: ['overdue'] }, { field: 'days_overdue', op: 'gt', value: 5 }] } }))).data.count, 3);
});

test('bad searches get a plain message', async () => {
  for (const [d, msg] of [[{ entity: 'nope' }, /Unknown kind/], [{ entity: 'people', search: { rules: [{ field: 'zzz', op: 'is', value: 'x' }] } }, /Unknown field/],
    [{ entity: 'people', search: { rules: [{ field: 'city', op: 'gt', value: 'x' }] } }, /can't be searched that way/], [{ entity: 'people', search: { rules: [{ field: 'owed', op: 'gt', value: 'lots' }] } }, /needs a number/]]) {
    const r = await api.get('/find/run' + q(d)); assert.equal(r.status, 400); assert.match(r.data.error, msg);
  }
  assert.equal((await run({ entity: 'people', search: { rules: [{ field: 'city', op: 'contains', value: '' }] } })).count, 4, 'an empty value leaves the condition out');
});

test('saved searches and export', async () => {
  const def = { entity: 'people', search: { match: 'all', rules: [{ field: 'currency', op: 'in', value: ['USD'] }] }, columns: ['name', 'email'] };
  const s0 = await api.post("/find/saved", { name: "US clients", def }); assert.equal(s0.status, 200, JSON.stringify(s0.data)); const s = s0.data;
  assert.equal(s.def.search.rules[0].field, 'currency');
  assert.equal((await api.post('/find/saved', { name: 'us clients', def })).status, 400, 'names are unique');
  assert.equal((await api.put('/find/saved/' + s.id, { name: 'US people', def })).data.name, 'US people');
  assert.deepEqual((await api.get('/find/saved')).data.map(x => x.name), ['US people']);
  const csv = await api.get('/find/export' + q({ ...def, search: { match: 'all', rules: [{ field: 'owed', op: 'gt', value: 0 }] } }) + '&format=csv');
  assert.equal(csv.status, 200); assert.match(String(csv.data), /Name,Email,Owes now,Currency/); assert.match(String(csv.data), /Bo Brown,bo@brown.com,200(\.00)?,USD/);
  const x = await api.get('/find/export' + q(def) + '&format=xlsx&name=US people');
  assert.equal(x.status, 200); assert.match(x.headers.get('content-disposition') || '', /US-people\.xlsx/);
  assert.equal((await api.del('/find/saved/' + s.id)).status, 200);
});

test('a list asks for the ids that match its filter', async () => {
  const r = (await api.get('/find/ids' + q({ entity: 'people', search: { match: 'all', rules: [{ field: 'city', op: 'is', value: 'nashville' }] } }))).data;
  assert.deepEqual(r.ids, [C]);
  assert.equal((await api.get('/find/ids' + q({ entity: 'people', search: { rules: [{ field: 'zzz', op: 'is', value: 1 }] } }))).status, 400);
});

test('searches saved on the old Find page become saved views of their list', async () => {
  const def = { entity: 'invoices', search: { match: 'all', rules: [{ field: 'status', op: 'in', value: ['overdue'] }] } };
  await api.post('/find/saved', { name: 'Overdue', def });
  await api.post('/find/saved', { name: 'Everyone', def: { entity: 'people', search: { match: 'all', rules: [] } } });
  require('../server.js').savedFindsToViews();
  const v = (await api.get('/account/views')).data;
  const inv = v.invoices.find(x => x.name === 'Overdue');
  const f = JSON.parse(new URLSearchParams(inv.hash.split('?')[1]).get('f'));
  assert.deepEqual(f, { e: 'invoices', match: 'all', rules: [{ field: 'status', op: 'in', value: ['overdue'] }] });
  assert.equal(v.contacts.find(x => x.name === 'Everyone').hash, '#/contacts?tab=people');
  assert.deepEqual((await api.get('/find/saved')).data, [], 'moved, not copied');
});
