// What the Projects, Expenses and Follow-ups lists show, and billing a client's expenses from the list
const { test } = require('node:test'); const assert = require('node:assert/strict');
const { boot } = require('./helpers');
test('lists', async t => {
  const T = await boot({ smtp: false }); t.after(() => T.close()); const { api } = T; await T.login();
  const mk = async (p, b) => { const r = await api.post(p, b); assert.equal(r.status, 200, p + JSON.stringify(r.data)); return r.data.id; }, list = async p => (await api.get(p)).data;
  const c = await mk('/contacts', { name: 'Li Client', email: 'li@x.test', phone: '212-555-0147', country: 'US', currency: 'USD' }), other = await mk('/contacts', { name: 'Li Other', country: 'US', currency: 'USD' });
  await t.test('projects: value to bill, last day worked, fee left', async () => {
    const p = await mk('/projects', { contact_id: c, name: 'Li P', rate: 10000 }), f = await mk('/projects', { contact_id: c, name: 'Li F', billing: 'fixed', fixed_fee: 90000 });
    await mk('/time_entries', { project_id: p, date: '2026-01-05', hours: 1.5, rate: 0 }); await mk('/time_entries', { project_id: p, date: '2026-01-09', hours: 1, rate: 20000 });
    const by = async id => (await list('/projects')).find(x => x.id === id);
    let x = await by(p); assert.equal(x.unbilled_amount, 35000); assert.equal(x.last_worked, '2026-01-09'); assert.equal(x.fixed_remaining, 0);
    x = await by(f); assert.equal(x.fixed_remaining, 90000); assert.equal(x.unbilled_amount, 0); assert.equal(x.last_worked, '');
    await mk(`/projects/${p}/bill-time`, {}); assert.equal((await by(p)).unbilled_amount, 0);
    await mk(`/projects/${f}/bill-fixed`, { amount: 40000 }); assert.equal((await by(f)).fixed_remaining, 50000);
  });
  await t.test('expenses: one draft with everything that client owes in that currency', async () => {
    const e = (vendor, amount, o = {}) => mk('/expenses', { vendor, amount, date: '2026-02-01', currency: 'USD', contact_id: c, billable: 1, ...o });
    const a = await e('A', 1000), b = await e('B', 2000), gbp = await e('G', 3000, { currency: 'GBP' }), them = await e('O', 4000, { contact_id: other }), mine = await e('M', 5000, { billable: 0 });
    assert.equal((await list('/expenses')).find(x => x.id === a).files, 0);
    const r = await api.post(`/expenses/${a}/invoice`); assert.equal(r.status, 200); assert.equal(r.data.count, 2);
    const inv = await list('/invoices/' + r.data.id); assert.equal(inv.status, 'draft'); assert.equal(inv.currency, 'USD'); assert.deepEqual(inv.items.map(i => i.unit_price), [1000, 2000]);
    const on = Object.fromEntries((await list('/expenses')).map(x => [x.id, x.invoice_id])); assert.equal(on[a], r.data.id); assert.equal(on[b], r.data.id); for (const id of [gbp, them, mine]) assert.equal(on[id], null);
    assert.equal((await api.post(`/expenses/${a}/invoice`)).status, 400, 'not twice'); assert.equal((await api.post(`/expenses/${mine}/invoice`)).status, 400, 'not billable'); assert.equal((await api.post('/expenses/99999/invoice')).status, 404);
    const g = await list('/invoices/' + (await api.post(`/expenses/${gbp}/invoice`)).data.id); assert.equal(g.currency, 'GBP');
  });
  await t.test('follow-ups: who to call or email', async () => {
    const p = await mk('/projects', { contact_id: c, name: 'Li Q' }), d = await mk('/deals', { title: 'Li lead', lead_name: 'Lee', lead_email: 'lee@x.test' });
    const a = async o => mk('/activities', { type: 'task', text: 'x', date: '2026-02-01', due_date: '2026-02-02', ...o }), onC = await a({ contact_id: c }), onP = await a({ project_id: p }), onD = await a({ deal_id: d });
    const rows = (await list('/tasks')).rows, of = id => rows.find(x => x.id === id);
    for (const id of [onC, onP]) { assert.equal(of(id).email, 'li@x.test'); assert.match(of(id).phone, /555 0147/); assert.equal(of(id).client_id, c); }
    assert.equal(of(onD).email, 'lee@x.test'); assert.equal(of(onD).client_id, null);
  });
  await t.test('someone who may not create invoices cannot bill an expense', async () => {
    const g = await mk('/groups', { name: 'Li exp', perms: { expenses: 'edit', time: 'edit', invoices: 'view' } }); await mk('/users', { name: 'Li', email: 'li-u@x.test', password: 'long-pass-12345', group_id: g });
    const e = await mk('/expenses', { vendor: 'Z', amount: 100, date: '2026-02-01', currency: 'USD', contact_id: c, billable: 1 }); const r = await T.call('POST', '/api/login', { email: 'li-u@x.test', password: 'long-pass-12345' }, { auth: false }); T.setCookie(r.headers.get('set-cookie').split(';')[0]);
    assert.equal((await api.post(`/expenses/${e}/invoice`)).status, 403);
    const p = (await api.get('/projects')).data[0]; assert.ok(p); assert.ok(!('unbilled_amount' in p) && !('last_worked' in p), 'no values for people without project access');
  });
});
