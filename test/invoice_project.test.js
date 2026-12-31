// The project's name on invoices and quotes: off to start with, on per company, on the PDF and the client's page.
const { test } = require('node:test'); const assert = require('node:assert/strict'); const zlib = require('node:zlib');
const { boot } = require('./helpers');
const words = buf => { let out = '', at = 0; for (;;) { const s = buf.indexOf('stream\n', at); if (s < 0) break; const e = buf.indexOf('endstream', s); try { const t = zlib.inflateSync(buf.subarray(s + 7, e)).toString('latin1'); out += [...t.matchAll(/\[(.*?)\] TJ/g)].map(m => [...m[1].matchAll(/<([0-9a-f]+)>/g)].map(h => Buffer.from(h[1], 'hex').toString('latin1')).join('')).join('|') + '|'; } catch { /* not text */ } at = e + 9; } return out; };
test('project name', async t => {
  const T = await boot({ smtp: false }); t.after(() => T.close()); const { api } = T; await T.login();
  const co = (await api.get('/companies')).data[0].id, c = (await api.post('/contacts', { name: 'Ip', country: 'US' })).data.id, other = (await api.post('/contacts', { name: 'Io', country: 'US' })).data.id;
  const p = (await api.post('/projects', { contact_id: c, name: 'Office <move>' })).data.id, px = (await api.post('/projects', { contact_id: other, name: 'Secret job' })).data.id, items = [{ description: 'w', qty: 1, unit_price: 100 }];
  const inv = (await api.get('/invoices/' + (await api.post('/invoices', { contact_id: c, project_id: p, status: 'sent', items })).data.id)).data, none = (await api.get('/invoices/' + (await api.post('/invoices', { contact_id: c, status: 'sent', items })).data.id)).data, q = (await api.get('/quotes/' + (await api.post('/quotes', { contact_id: c, project_id: p, items })).data.id)).data;
  const page = async u => (await T.raw('GET', u)).text(), pdf = async u => words(Buffer.from(await (await T.raw('GET', u)).arrayBuffer()));
  const see = async () => [(await page('/pay/' + inv.token)).includes('Project: Office &lt;move&gt;'), (await page('/quote/' + q.token)).includes('Project: Office &lt;move&gt;'), (await pdf(`/api/invoices/${inv.id}/pdf`)).includes('Office <move>'), (await pdf(`/api/quotes/${q.id}/pdf`)).includes('Office <move>')];
  assert.deepEqual(await see(), [false, false, false, false], 'private unless you ask for it');
  const lay = o => api.put('/companies/' + co, { invoice_layout: JSON.stringify(o) }); let r = await lay({ show_project: true }); if (r.status !== 200) r = await api.put('/companies/' + co, { invoice_layout: { show_project: true } }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(await see(), [true, true, true, true]); assert.ok(!(await page('/pay/' + none.token)).includes('Project:')); assert.ok(!(await pdf(`/api/invoices/${none.id}/pdf`)).includes('PROJECT'));
  const pv = async b => words(Buffer.from(await (await T.raw('POST', '/api/invoices/preview.pdf', JSON.stringify({ contact_id: c, items, ...b }), { 'content-type': 'application/json' })).arrayBuffer()));
  assert.ok((await pv({ project_id: p })).includes('Office <move>')); assert.ok(!(await pv({ project_id: px })).includes('Secret'), "another client's project never shows"); assert.ok(!(await pv({ id: inv.id, project_id: null })).includes('Office'), 'the preview follows the form');
});
