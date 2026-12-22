// Smaller leaks found by the weekly check: prices on hour blocks, project notes and budgets, and who may change the dropdown lists.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, admin, p, n = 0;
const as = async (perms, fn) => {
  const g = (await api.post('/groups', { name: 'G' + ++n, perms })).data.id, email = `u${n}@x.test`, password = 'a-long-test-password';
  await api.post('/users', { name: 'U' + n, email, password, group_id: g });
  const r = await T.call('POST', '/api/login', { email, password }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
  try { return await fn(); } finally { T.setCookie(admin); }
};
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); admin = T.getCookie();
  const c = (await api.post('/contacts', { name: 'Client' })).data.id;
  p = (await api.post('/projects', { contact_id: c, name: 'P', rate: 9000, budget: 700000, budget_hours: 40, notes: 'They are on their last warning', billing: 'hourly' })).data.id;
  await api.post('/hour-blocks', { contact_id: c, hours: 10, rate: 8800 });
});
after(() => T.close());

test('hour blocks: hours for everyone who logs time, prices and the invoice only for those who see them', async () => {
  const t = await as({ time: 'edit' }, async () => (await api.get('/hour-blocks')).data[0]);
  assert.equal(t.remaining, 10); for (const k of ['rate', 'invoice_id', 'invoice_number', 'invoice_status']) assert.equal(k in t, false, k);
  const pr = await as({ projects: 'view' }, async () => (await api.get('/hour-blocks')).data[0]); assert.equal(pr.rate, 8800); assert.equal('invoice_number' in pr, false);
  const i = await as({ invoices: 'view' }, async () => (await api.get('/hour-blocks')).data[0]); assert.equal(i.rate, 8800); assert.ok(i.invoice_number);
});

test('project notes and budgets are only for people with project access; the rest can still pick a project', async () => {
  for (const perms of [{ invoices: 'edit' }, { time: 'edit' }, { quotes: 'view' }]) await as(perms, async () => {
    for (const x of [(await api.get('/projects')).data[0], (await api.get('/projects/' + p)).data]) { assert.equal(x.name, 'P'); for (const k of ['notes', 'budget', 'budget_hours']) assert.equal(k in x, false, k); }
  });
  const v = await as({ projects: 'view' }, async () => (await api.get('/projects/' + p)).data); assert.equal(v.notes, 'They are on their last warning'); assert.equal(v.budget, 700000);
});

test('each dropdown list is changed only by people whose screens use it', async () => {
  const add = name => api.post(`/lists/${name}/add`, { value: 'New ' + n }).then(r => r.status), put = name => api.put('/lists/' + name, { items: ['Only'] }).then(r => r.status);
  await as({ projects: 'edit' }, async () => { for (const l of ['tax_labels', 'payment_methods', 'expense_categories', 'lead_sources']) { assert.equal(await add(l), 403, l); assert.equal(await put(l), 403, l); } });
  await as({ invoices: 'edit' }, async () => { assert.equal(await add('tax_labels'), 200); assert.equal(await add('payment_methods'), 200); assert.equal(await add('job_titles'), 403); });
  await as({ quotes: 'edit' }, async () => { assert.equal(await add('tax_labels'), 200); assert.equal(await add('payment_methods'), 403); });
  await as({ expenses: 'edit' }, async () => { assert.equal(await add('expense_categories'), 200); assert.equal(await add('tax_labels'), 403); });
  await as({ contacts: 'edit' }, async () => { assert.equal(await add('job_titles'), 200); assert.equal(await add('phone_labels'), 200); assert.equal(await add('expense_categories'), 403); });
  await as({ settings: 'edit' }, async () => { for (const l of ['tax_labels', 'payment_methods', 'expense_categories', 'lead_sources']) assert.equal(await add(l), 200, l); });
});
