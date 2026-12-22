// Data safety: exports can't carry spreadsheet formulas, and after a burst of deletes, merges and archives the database
// still holds together (no broken links, nothing left pointing at a record that's gone).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const q = d => '?d=' + encodeURIComponent(JSON.stringify(d));

test('every CSV export keeps formula-looking text as text', async () => {
  const c = (await api.post('/contacts', { name: '=HYPERLINK("http://x.test","click")', company: '+cmd|calc', email: 'f@x.test', status: 'client' })).data.id;
  await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: '@SUM(A1)', qty: 1, unit_price: 1000 }] });
  const year = new Date().getFullYear();
  const files = [
    `/api/reports/sales-by-client?from=${year}-01-01&to=${year}-12-31&format=csv`,
    '/api/find/export' + q({ entity: 'people', search: { match: 'all', rules: [] }, columns: ['name', 'organization'] }) + '&format=csv',
    '/api/find/export' + q({ entity: 'invoices', search: { match: 'all', rules: [] }, columns: ['number', 'client', 'lines'] }) + '&format=csv',
    '/api/export/contacts.csv',
  ];
  for (const f of files) {
    const r = await T.raw('GET', f); assert.equal(r.status, 200, f);
    const text = await r.text();
    for (const cell of text.split(/\r?\n/).flatMap(l => l.split(','))) assert.doesNotMatch(cell.replace(/^"/, ''), /^[=+@]/, `${f}: ${cell}`);
  }
});

test('after deletes, merges and archives nothing points at a record that is gone', async () => {
  const mk = async n => (await api.post('/contacts', { name: 'Keep ' + n, email: `k${n}@x.test` })).data.id;
  const a = await mk(1), b = await mk(2), c = await mk(3), d = await mk(4);
  for (const who of [a, b, c, d]) {
    const p = (await api.post('/projects', { contact_id: who, name: 'P' + who, status: 'active' })).data.id;
    await api.post('/time_entries', { project_id: p, hours: 1 });
    await api.post('/activities', { contact_id: who, type: 'task', text: 'Call', due_date: '2030-01-01' });
    await api.post('/project-tasks', { project_id: p, title: 'Task' });
  }
  const inv = (await api.post('/invoices', { contact_id: b, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 500 }] })).data.id;
  await api.post('/payments/receive', { contact_id: b, currency: 'USD', amount: 900, keep_credit: true, allocations: [{ invoice_id: inv, amount: 500 }] });
  assert.equal((await api.post('/contacts/merge', { keep_id: a, merge_ids: [b] })).status, 200);
  assert.equal((await api.del('/contacts/' + c)).status, 200);
  await api.put('/contacts/' + d, { archived: 1 });
  const proj = (await api.get('/projects')).data.find(p => p.contact_id === d);
  assert.equal((await api.del('/projects/' + proj.id)).status, 200);
  assert.equal((await api.post(`/invoices/${inv}/status`, { status: 'void' })).status, 400, 'a paid invoice is not voided');
  for (const p of (await api.get('/invoices/' + inv)).data.payments) assert.equal((await api.del('/payments/' + p.id)).status, 200);
  assert.equal((await api.post(`/invoices/${inv}/status`, { status: 'void' })).status, 200);
  // now look inside the database
  const D = new (require('better-sqlite3'))(path.join(T.dir, fs.readdirSync(T.dir).find(n => /\.(db|sqlite)$/.test(n))), { readonly: true });
  try {
    assert.deepEqual(D.pragma('foreign_key_check'), [], 'no broken links');
    assert.equal(D.pragma('integrity_check', { simple: true }), 'ok');
    const orphans = {
      'time on a missing project': 'SELECT COUNT(*) n FROM time_entries t LEFT JOIN projects p ON p.id=t.project_id WHERE p.id IS NULL',
      'project of a missing client': 'SELECT COUNT(*) n FROM projects p LEFT JOIN contacts c ON c.id=p.contact_id WHERE c.id IS NULL',
      'note on a missing person': 'SELECT COUNT(*) n FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id WHERE a.contact_id IS NOT NULL AND c.id IS NULL',
      'invoice of a missing client': 'SELECT COUNT(*) n FROM invoices i LEFT JOIN contacts c ON c.id=i.contact_id WHERE c.id IS NULL',
      'payment on a missing invoice': 'SELECT COUNT(*) n FROM payments p LEFT JOIN invoices i ON i.id=p.invoice_id WHERE i.id IS NULL',
      'credit of a missing client': 'SELECT COUNT(*) n FROM client_credit k LEFT JOIN contacts c ON c.id=k.contact_id WHERE c.id IS NULL',
      'task on a missing project': 'SELECT COUNT(*) n FROM project_tasks k LEFT JOIN projects p ON p.id=k.project_id WHERE p.id IS NULL',
      'extra email of a missing person': 'SELECT COUNT(*) n FROM contact_points x LEFT JOIN contacts c ON c.id=x.contact_id WHERE x.contact_id IS NOT NULL AND c.id IS NULL',
      'domain of a missing person': "SELECT COUNT(*) n FROM watched_domains w LEFT JOIN contacts c ON c.id=w.contact_id WHERE w.contact_id IS NOT NULL AND c.id IS NULL",
    };
    const bad = Object.entries(orphans).map(([k, s]) => [k, D.prepare(s).get().n]).filter(([, n]) => n);
    assert.deepEqual(bad, []);
    // the merge moved the invoice and the credit to the person kept
    assert.equal(D.prepare('SELECT contact_id FROM invoices WHERE id=?').get(inv).contact_id, a);
    assert.equal(D.prepare('SELECT COUNT(*) n FROM client_credit WHERE contact_id=?').get(b).n, 0);
  } finally { D.close(); }
});
