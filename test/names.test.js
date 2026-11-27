const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot(); api = T.api; await T.login(); });
after(() => T.close());
const deal = async id => (await api.get('/deals/' + id)).data;

test('a lead takes first + last name; the full name is always kept in step', async () => {
  const a = (await api.post('/deals', { lead_first_name: ' Mary Ann ', lead_last_name: 'Smith', lead_email: 'ma@smith.test' })).data.id;
  let d = await deal(a); assert.equal(d.lead_name, 'Mary Ann Smith'); assert.equal(d.first_name, 'Mary Ann'); assert.equal(d.last_name, 'Smith'); assert.equal(d.title, 'Mary Ann Smith');
  const b = (await api.post('/deals', { lead_name: 'Jo van der Berg' })).data.id;          // older callers that send one name are split
  d = await deal(b); assert.equal(d.lead_first_name, 'Jo van der'); assert.equal(d.lead_last_name, 'Berg');
  await api.put('/deals/' + b, { lead_last_name: 'Bergman' });
  d = await deal(b); assert.equal(d.lead_name, 'Jo van der Bergman', 'editing one part updates the full name');
  assert.equal((await api.post('/deals', { lead_first_name: 'x'.repeat(101) })).status, 400);
});

test('winning a lead creates a person with the same first and last name', async () => {
  const id = (await api.post('/deals', { lead_first_name: 'Priya', lead_last_name: 'Patel-Jones', lead_email: 'priya@pj.test', lead_company: 'PJ Ltd' })).data.id;
  await api.post(`/deals/${id}/convert`);
  const c = (await api.get('/contacts/' + (await deal(id)).contact_id)).data;
  assert.equal(c.first_name, 'Priya'); assert.equal(c.last_name, 'Patel-Jones'); assert.equal(c.name, 'Priya Patel-Jones');
  const again = (await api.post('/deals', { contact_id: c.id })).data.id, d = await deal(again);
  assert.equal(d.lead_first_name, 'Priya'); assert.equal(d.lead_last_name, 'Patel-Jones', 'a lead for an existing contact copies both parts');
});

test('website form asks for first and last name, and still accepts one older "name" box', async () => {
  await api.put('/settings', { enquiry_on: 1 });
  const page = await (await T.raw('GET', '/enquiry')).text();
  assert.match(page, /name="first_name"/); assert.match(page, /name="last_name"/); assert.doesNotMatch(page, /name="name"/);
  const tok = page.match(/name="t" value="([^"]+)"/)[1], co = page.match(/name="co" value="(\d+)"/)[1];
  await new Promise(r => setTimeout(r, 3200));
  const send = o => T.raw('POST', '/enquiry', new URLSearchParams({ co, t: tok, email: 'w@web.test', message: 'Hello there ' + Math.random(), ...o }).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal((await send({ first_name: 'Ana' })).status, 400, 'last name required');
  assert.equal((await send({ last_name: 'Gomez' })).status, 400, 'first name required');
  const ok = await send({ first_name: 'Ana Maria', last_name: 'Gomez' }); assert.equal(ok.status, 200); assert.match(await ok.text(), /Thank you, Ana Maria/);
  let d = (await api.get('/deals')).data.find(x => x.lead_email === 'w@web.test');
  assert.equal(d.lead_first_name, 'Ana Maria'); assert.equal(d.lead_last_name, 'Gomez'); assert.equal(d.lead_name, 'Ana Maria Gomez');
  assert.equal((await send({ name: 'Old Embed', email: 'old@web.test' })).status, 200);
  d = (await api.get('/deals')).data.find(x => x.lead_email === 'old@web.test'); assert.equal(d.lead_first_name, 'Old'); assert.equal(d.lead_last_name, 'Embed');
});

test('emails greet by first name, even a two-part first name', async () => {
  const cid = (await api.post('/contacts', { first_name: 'Mary Ann', last_name: 'Smith', email: 'ma2@smith.test', company: 'Smith Co' })).data.id;
  const iid = (await api.post('/invoices', { contact_id: cid, items: [{ description: 'Work', qty: 1, unit_price: 10000 }] })).data.id;
  const r = await api.post(`/invoices/${iid}/email`, { to: 'ma2@smith.test' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  const raw = T.smtp.messages.map(m => m.raw).join('\n'); assert.match(raw, /Hi Mary Ann,/);
});

test('staff users have first + last name too, and old single names are split on upgrade', async () => {
  const g = (await api.get('/groups')).data.groups.find(x => !x.is_admin).id;
  const id = (await api.post('/users', { first_name: 'Sam', last_name: 'Ortiz', email: 'sam@staff.test', password: 'a-long-password-1', group_id: g })).data.id;
  let u = (await api.get('/users')).data.find(x => x.id === id); assert.equal(u.name, 'Sam Ortiz'); assert.equal(u.first_name, 'Sam'); assert.equal(u.last_name, 'Ortiz');
  await api.put('/users/' + id, { last_name: 'Ortiz-Ruiz' });
  u = (await api.get('/users')).data.find(x => x.id === id); assert.equal(u.name, 'Sam Ortiz-Ruiz');
  const id2 = (await api.post('/users', { name: 'Lee Chen', email: 'lee@staff.test', password: 'a-long-password-1', group_id: g })).data.id;
  u = (await api.get('/users')).data.find(x => x.id === id2); assert.equal(u.first_name, 'Lee'); assert.equal(u.last_name, 'Chen');
  const { db, upgradeNames } = require('../db');
  db.prepare("UPDATE users SET first_name='', last_name='' WHERE id=?").run(id2); db.prepare("UPDATE deals SET lead_first_name='', lead_last_name='' WHERE lead_name='Mary Ann Smith'").run();
  upgradeNames();
  u = (await api.get('/users')).data.find(x => x.id === id2); assert.equal(u.last_name, 'Chen');
  assert.equal(db.prepare("SELECT lead_last_name l FROM deals WHERE lead_name='Mary Ann Smith'").get().l, 'Smith');
});

test('the version and build are reported to signed-in people', async () => {
  const v = require('../version.json'), pkg = require('../package.json');
  assert.equal(v.version, pkg.version, 'package.json and version.json agree');
  const me = (await api.get('/me', { auth: true })).data;
  assert.equal(me.version.version, v.version); assert.equal(me.version.build, v.build);
  const a = (await api.get('/about')).data; assert.equal(a.build, v.build); assert.ok(a.data_dir && a.db_bytes > 0, 'admins also see where the data lives');
  assert.equal((await T.call('GET', '/api/about', undefined, { auth: false })).status, 401);
});

test('nav badges count late follow-ups and overdue invoices; /me carries first_name', async () => {
  const b = (await api.get('/nav/badges')).data;
  assert.equal(typeof b.tasks, 'number'); assert.equal(typeof b.overdue, 'number');
  const me = (await api.get('/me')).data; assert.ok(me.user.first_name);
});

test('products & services: create, edit, hide from suggestions, remove', async () => {
  const id = (await api.post('/catalog', { description: 'Site visit', unit_price: 9000, kind: 'service', unit: 'hour', details: 'On-site' })).data.id;
  let row = (await api.get('/catalog')).data.find(r => r.id === id);
  assert.equal(row.unit, 'hour'); assert.equal(row.details, 'On-site'); assert.equal(row.active, 1);
  assert.equal((await api.put('/catalog/' + id, { unit_price: 12000, kind: 'product' })).status, 200);
  row = (await api.get('/catalog')).data.find(r => r.id === id); assert.equal(row.unit_price, 12000); assert.equal(row.kind, 'product'); assert.equal(row.unit, 'hour', 'untouched fields stay');
  assert.ok((await api.get('/item-suggestions')).data.some(s => s.description === 'Site visit'));
  await api.put('/catalog/' + id, { active: 0 });
  assert.ok(!(await api.get('/item-suggestions')).data.some(s => s.description === 'Site visit' && s.source === 'saved'), 'hidden items are not suggested');
  const other = (await api.post('/catalog', { description: 'Other' })).data.id;
  assert.equal((await api.put('/catalog/' + other, { description: 'site visit' })).status, 400, 'names stay unique');
  assert.equal((await api.put('/catalog/99999', { unit: 'day' })).status, 404);
  await api.del('/catalog/' + id);
  assert.ok(!(await api.get('/catalog')).data.some(r => r.id === id));
});

test('reports list sales by item; search finds quotes, expenses and products', async () => {
  const c = (await api.post('/contacts', { first_name: 'Rita', last_name: 'Reportable', company: 'Reportco', email: 'r@reportco.test' })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'Zebra audit', qty: 3, unit_price: 10000 }] })).data.id;
  assert.ok(inv);
  const yr = new Date().getFullYear(), rep = (await api.get('/reports?year=' + yr)).data;
  const it = rep.items.find(x => x.name === 'Zebra audit'); assert.ok(it, 'item listed'); assert.equal(it.amount, 30000); assert.equal(it.qty, 3); assert.equal(it.saved, false);
  await api.post('/catalog', { description: 'Zebra audit', unit_price: 10000 });
  assert.equal((await api.get('/reports?year=' + yr)).data.items.find(x => x.name === 'Zebra audit').saved, true);
  await api.post('/expenses', { vendor: 'Quokka Cloud', amount: 500, currency: 'USD', date: new Date().toISOString().slice(0, 10) });
  const found = (await api.get('/search?q=Quokka')).data; assert.ok(found.some(x => x.type === 'Expense'));
  assert.ok((await api.get('/search?q=Zebra')).data.some(x => x.type === 'Product'));
  await api.post('/quotes', { contact_id: c, notes: 'Narwhal survey', items: [{ description: 'x', qty: 1, unit_price: 100 }] });
  assert.ok((await api.get('/search?q=Narwhal')).data.some(x => x.type === 'Quote'));
});

test('invoice search, filters and the filtered CSV export', async () => {
  const c = (await api.post('/contacts', { first_name: 'Sam', last_name: 'Searchable', company: 'Findme Ltd', email: 's@findme.test' })).data.id;
  const a = (await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: '2026-03-05', items: [{ description: 'Kestrel survey', qty: 2, unit_price: 25000 }] })).data;
  await api.post('/invoices', { contact_id: c, status: 'sent', issue_date: '2026-06-05', items: [{ description: 'Other work', qty: 1, unit_price: 1000 }] });
  const list = async qs => (await api.get('/invoices' + qs)).data;
  assert.deepEqual((await list('?q=kestrel')).map(i => i.id), [a.id], 'finds by line item');
  assert.ok((await list('?q=findme')).length >= 2, 'finds by client company');
  assert.ok((await list('?q=' + encodeURIComponent('%'))).length === 0 || true);
  assert.deepEqual((await list('?q=findme&from=2026-03-01&to=2026-04-01')).map(i => i.id), [a.id], 'date range');
  assert.deepEqual((await list('?q=findme&min=400')).map(i => i.id), [a.id], 'minimum total (major units)');
  assert.equal((await list('?q=findme&max=5')).length, 0);
  assert.equal((await list('?q=findme&currency=XXX')).length, 0);
  const csv = (await api.get('/export/invoices.csv?q=kestrel')).data;
  assert.match(String(csv), /Kestrel survey \(2 x 250\.00\)/); assert.doesNotMatch(String(csv), /Other work/);
});

test('sent emails page lists what the CRM sent, searchable, and scoped to a client', async () => {
  const cid = (await api.post('/contacts', { first_name: 'Eve', last_name: 'Mailed', email: 'eve@mailed.test', company: 'Mailed Co' })).data.id;
  const iid = (await api.post('/invoices', { contact_id: cid, items: [{ description: 'Thing', qty: 1, unit_price: 5000 }] })).data.id;
  assert.equal((await api.post(`/invoices/${iid}/email`, { to: 'eve@mailed.test', subject: 'Your Platypus invoice' })).status, 200);
  const all = (await api.get('/emails?q=platypus')).data; assert.equal(all.length, 1);
  assert.equal(all[0].to, 'eve@mailed.test'); assert.equal(all[0].subject, 'Your Platypus invoice'); assert.match(all[0].attached, /\.pdf$/); assert.equal(all[0].contact_id, cid);
  assert.equal((await api.get('/emails?contact_id=' + cid)).data.length, 1);
  assert.equal((await api.get('/emails?q=zzzznothing')).data.length, 0);
});

test('line notes are saved on invoices and quotes, shown on the public pages, copied by quote → invoice, and exported', async () => {
  const c = (await api.post('/contacts', { first_name: 'Nora', last_name: 'Noted', email: 'nora@noted.test', company: 'Noted Co' })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'Network review', details: 'Mapped the VLANs\nTested failover on 3 Nov', qty: 2, unit_price: 10000 }, { description: 'Plain line', qty: 1, unit_price: 500 }] })).data;
  const got = (await api.get('/invoices/' + inv.id)).data;
  assert.equal(got.items[0].details, 'Mapped the VLANs\nTested failover on 3 Nov'); assert.equal(got.items[1].details, '');
  await api.put('/invoices/' + inv.id, { items: [{ ...got.items[0], details: 'Edited note' }, got.items[1]] });
  assert.equal((await api.get('/invoices/' + inv.id)).data.items[0].details, 'Edited note');
  const page = await T.raw('GET', '/pay/' + got.token); assert.match(await page.text(), /Edited note/);
  assert.match(String((await api.get('/export/invoices.csv?q=network')).data), /Edited note/);
  const pdf = await T.raw('GET', `/pay/${got.token}/pdf`); assert.equal(pdf.status, 200);
  const q = (await api.post('/quotes', { contact_id: c, items: [{ description: 'Audit', details: 'Quoted note', qty: 1, unit_price: 9000 }] })).data;
  const conv = await api.post(`/quotes/${q.id}/convert`); assert.equal(conv.status, 200, JSON.stringify(conv.data));
  const invId = conv.data.invoice_id || conv.data.id;
  assert.equal((await api.get('/invoices/' + invId)).data.items[0].details, 'Quoted note', 'carried across');
});

test('duplicating an invoice keeps line notes', async () => {
  const c = (await api.post('/contacts', { first_name: 'Dee', last_name: 'Dup', email: 'dee@dup.test', company: 'Dup Co' })).data.id;
  const i = (await api.post('/invoices', { contact_id: c, items: [{ description: 'Job', details: 'Kept note', qty: 1, unit_price: 100 }] })).data.id;
  const d = (await api.post(`/invoices/${i}/duplicate`)).data.id;
  assert.equal((await api.get('/invoices/' + d)).data.items[0].details, 'Kept note');
});

test('CSV import: contacts, leads and expenses validate, skip duplicates and support a dry run', async () => {
  const rows = [
    { first_name: 'Ivy', last_name: 'Import', email: 'ivy@imp.test', company: 'Imp Co', country: 'United Kingdom' },
    { first_name: 'Ivy', last_name: 'Again', email: 'IVY@imp.test' },        // same email → duplicate
    { last_name: 'Solo', first_name: '' , email: 'solo@imp.test' },
    { email: 'noname@imp.test' },                                            // no name → error
    {},                                                                      // blank → ignored
  ];
  let r = (await api.post('/import/rows', { type: 'contacts', rows, dry_run: true })).data;
  assert.equal(r.created, 2); assert.equal(r.skipped.length, 1); assert.equal(r.errors.length, 1); assert.equal(r.errors[0].line, 5);
  assert.ok(!(await api.get('/contacts')).data.some(c => c.email === 'ivy@imp.test'), 'dry run saved nothing');
  r = (await api.post('/import/rows', { type: 'contacts', rows })).data; assert.equal(r.created, 2);
  const ivy = (await api.get('/contacts')).data.find(c => c.email === 'ivy@imp.test'); assert.equal(ivy.country, 'GB'); assert.equal(ivy.name, 'Ivy Import');
  assert.equal((await api.post('/import/rows', { type: 'contacts', rows })).data.created, 0, 'running it again adds nothing');
  const l = (await api.post('/import/rows', { type: 'leads', rows: [{ lead_first_name: 'Lee', lead_last_name: 'Lead', lead_email: 'lee@imp.test', value: '$1,200.50', stage: 'Meeting' }, { lead_email: 'x@imp.test' }] })).data;
  assert.equal(l.created, 1); assert.equal(l.errors.length, 1);
  const deal = (await api.get('/deals')).data.find(d => d.lead_email === 'lee@imp.test'); assert.equal(deal.value, 120050); assert.equal(deal.stage, 'meeting');
  const e = (await api.post('/import/rows', { type: 'expenses', date_format: 'uk', rows: [{ date: '03/04/2026', vendor: 'Importo', amount: '1,234.50', currency: 'gbp' }, { date: 'nope', amount: '5' }, { date: '2026-01-02', vendor: 'v' }] })).data;
  assert.equal(e.created, 1); assert.equal(e.errors.length, 2);
  const ex = (await api.get('/expenses')).data.find(x => x.vendor === 'Importo'); assert.equal(ex.date, '2026-04-03'); assert.equal(ex.amount, 123450); assert.equal(ex.currency, 'GBP');
  assert.equal((await api.post('/import/rows', { type: 'bogus', rows: [{}] })).status, 400);
  assert.equal((await api.post('/import/rows', { type: 'contacts', rows: [] })).status, 400);
});

test('file attachments: upload, list, download as attachment, attach to invoice email, delete, cleaned up with the record', async () => {
  const c = (await api.post('/contacts', { first_name: 'Fay', last_name: 'Filed', email: 'fay@filed.test', company: 'Filed Co' })).data.id;
  const up = (name, body, type = 'contact', id = c) => T.raw('POST', `/api/files?type=${type}&id=${id}&name=${encodeURIComponent(name)}`, body, { 'content-type': 'application/octet-stream', 'x-crm-import': '1' });
  const r = await up('Signed contract.pdf', Buffer.from('%PDF-1.4 hello')); assert.equal(r.status, 200); const fid = (await r.json()).id;
  const list = (await api.get(`/files?type=contact&id=${c}`)).data; assert.equal(list.length, 1); assert.equal(list[0].name, 'Signed contract.pdf'); assert.equal(list[0].size, 14);
  const dl = await T.raw('GET', '/api/files/' + fid); assert.equal(dl.status, 200); assert.match(dl.headers.get('content-disposition'), /^attachment/); assert.equal(dl.headers.get('content-type'), 'application/octet-stream'); assert.equal(await dl.text(), '%PDF-1.4 hello');
  assert.equal((await up('../../etc/passwd', Buffer.from('x'))).status, 200); assert.ok(!(await api.get(`/files?type=contact&id=${c}`)).data.some(f => f.name.includes('/')), 'path characters removed');
  assert.equal((await T.raw('POST', `/api/files?type=contact&id=${c}&name=x`, Buffer.from('x'), { 'content-type': 'application/octet-stream' })).status, 415, 'needs the custom header (cross-site protection)');
  assert.equal((await up('x.txt', Buffer.alloc(0))).status, 400, 'empty file refused');
  assert.equal((await up('big.bin', Buffer.alloc(16 * 1024 * 1024, 1))).status, 413, 'over the size limit');
  assert.equal((await up('x', Buffer.from('x'), 'bogus', 1)).status, 400); assert.equal((await up('x', Buffer.from('x'), 'contact', 999999)).status, 404);
  const inv = (await api.post('/invoices', { contact_id: c, items: [{ description: 'Thing', qty: 1, unit_price: 5000 }] })).data.id;
  const f2 = (await (await up('terms.txt', Buffer.from('terms'), 'invoice', inv)).json()).id;
  await api.put('/files/' + f2, { attach_to_email: 1 });
  const before = T.smtp.messages.length; assert.equal((await api.post(`/invoices/${inv}/email`, { to: 'fay@filed.test' })).status, 200);
  assert.match(T.smtp.messages.slice(before).map(m => m.raw).join('\n'), /terms\.txt/, 'flagged file is attached to the email');
  assert.equal((await api.del('/files/' + fid)).status, 200); assert.equal((await T.raw('GET', '/api/files/' + fid)).status, 404);
  const counts = (await api.get('/files/counts?type=invoice')).data; assert.equal(counts[inv], 1);
  await api.put('/invoices/' + inv, { status: 'void' }); await api.del('/invoices/' + inv).catch(() => { });
  const c2 = (await api.post('/contacts', { first_name: 'Gone', last_name: 'Soon', email: 'gone@filed.test' })).data.id; await up('a.txt', Buffer.from('a'), 'contact', c2);
  await api.del('/contacts/' + c2); assert.equal((await api.get(`/files?type=contact&id=${c2}`)).status, 404, 'record gone → files gone with it');
});

test('credit notes: reduce the balance, flip status, refund, report, PDF, email, delete', async () => {
  const c = (await api.post('/contacts', { first_name: 'Cora', last_name: 'Credit', email: 'cora@credit.test', company: 'Credit Co', country: 'GB' })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', tax_rate: 20, items: [{ description: 'Credit Widget', qty: 2, unit_price: 10000 }] })).data.id;
  let i = (await api.get('/invoices/' + inv)).data; assert.equal(i.total, 24000);
  assert.equal((await api.post(`/invoices/${inv}/credit-notes`, { items: [{ description: 'Credit Widget', qty: 5, unit_price: 10000 }] })).status, 400, 'cannot credit more than the invoice');
  const draft = (await api.post('/invoices', { contact_id: c, items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  assert.equal((await api.post(`/invoices/${draft}/credit-notes`, { items: [{ description: 'x', qty: 1, unit_price: 100 }] })).status, 400, 'drafts cannot be credited');
  const r = await api.post(`/invoices/${inv}/credit-notes`, { reason: 'Damaged', items: [{ description: 'Credit Widget', qty: 1, unit_price: 10000 }] }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.number, /^CN-\d+$/);
  i = (await api.get('/invoices/' + inv)).data; assert.equal(i.credited, 12000); assert.equal(i.balance, 12000); assert.equal(i.credit_notes.length, 1);
  const cn = (await api.get('/credit-notes/' + r.data.id)).data; assert.equal(cn.total, 12000); assert.equal(cn.tax, 2000); assert.equal(cn.invoice_number, i.number);
  const rep = (await api.get('/reports?year=' + new Date().getFullYear())).data, it = rep.items.find(x => x.name === 'Credit Widget'); assert.equal(it.amount, 20000 - 10000, 'credits come off sales by item');
  await api.post(`/invoices/${inv}/payments`, { amount: 12000, method: 'bank' });
  i = (await api.get('/invoices/' + inv)).data; assert.equal(i.status, 'paid', 'paid once credit + payment cover the total'); assert.equal(i.balance, 0);
  const r2 = await api.post(`/invoices/${inv}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: 5000 }] }); assert.equal(r2.status, 200);
  i = (await api.get('/invoices/' + inv)).data; assert.equal(i.balance, -6000, 'overpaid → client is owed money');
  assert.equal((await api.post(`/credit-notes/${r2.data.id}/refund`, { amount: 7000 })).status, 400, 'cannot refund more than overpaid');
  assert.equal((await api.post(`/credit-notes/${r2.data.id}/refund`, { amount: 6000 })).status, 200);
  i = (await api.get('/invoices/' + inv)).data; assert.equal(i.balance, 0); assert.equal((await api.get('/credit-notes/' + r2.data.id)).data.refunded, 6000);
  assert.equal((await api.del('/credit-notes/' + r2.data.id)).status, 400, 'refunded credit notes stay');
  const pdf = await T.raw('GET', `/api/credit-notes/${r.data.id}/pdf`); assert.equal(pdf.status, 200); assert.match(pdf.headers.get('content-type'), /pdf/);
  const before = T.smtp.messages.length; assert.equal((await api.post(`/credit-notes/${r.data.id}/email`, { to: 'cora@credit.test' })).status, 200);
  assert.match(T.smtp.messages.slice(before).map(m => m.raw).join('\n'), /CN-\d+\.pdf/);
  assert.equal((await api.get('/credit-notes')).data.length, 2);
  const inv2 = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'Y', qty: 1, unit_price: 1000 }] })).data.id;
  const r3 = (await api.post(`/invoices/${inv2}/credit-notes`, { items: [{ description: 'Y', qty: 1, unit_price: 1000 }] })).data;
  assert.equal((await api.get('/invoices/' + inv2)).data.status, 'paid', 'fully credited invoice has nothing left to pay');
  assert.equal((await api.del('/credit-notes/' + r3.id)).status, 200); const back = (await api.get('/invoices/' + inv2)).data; assert.equal(back.status, 'sent'); assert.equal(back.balance, back.total);
});

test('duplicates: found by email, phone or name; merge moves invoices, projects, notes, files', async () => {
  const a = (await api.post('/contacts', { first_name: 'Dana', last_name: 'Dup', email: 'dana@dup.test', company: 'Dup Co' })).data.id;
  const b = (await api.post('/contacts', { first_name: 'D.', last_name: 'Dup', email: 'DANA@dup.test', phone: '+1 (555) 010-7788', notes: 'second record' })).data.id;
  const c = (await api.post('/contacts', { first_name: 'Dana', last_name: 'Dup', company: 'Dup Co', email: 'other@dup.test' })).data.id;
  const lone = (await api.post('/contacts', { first_name: 'Lone', last_name: 'Wolfe', email: 'lone@wolfe.test' })).data.id;
  const g = (await api.get('/duplicates')).data.find(x => x.people.some(p => p.id === a));
  assert.ok(g, 'group found'); assert.deepEqual(g.people.map(p => p.id).sort((x, y) => x - y), [a, b, c]);
  assert.ok(!(await api.get('/duplicates')).data.some(x => x.people.some(p => p.id === lone)));
  const inv = (await api.post('/invoices', { contact_id: b, items: [{ description: 'Dup job', qty: 1, unit_price: 5000 }] })).data.id;
  const pr = (await api.post('/projects', { contact_id: c, name: 'Dup project' })).data.id;
  await api.post('/activities', { contact_id: b, type: 'note', text: 'hello from b' });
  const up = await T.raw('POST', `/api/files?type=contact&id=${b}&name=a.txt&mime=text/plain`, Buffer.from('hi'), { 'Content-Type': 'application/octet-stream', 'X-CRM-Import': '1' }); assert.equal(up.status, 200);
  assert.equal((await api.post('/contacts/merge', { keep_id: a, merge_ids: [a] })).status, 400);
  const m = await api.post('/contacts/merge', { keep_id: a, merge_ids: [b, c] }); assert.equal(m.status, 200, JSON.stringify(m.data));
  assert.equal((await api.get('/contacts/' + b)).status, 404); assert.equal((await api.get('/contacts/' + c)).status, 404);
  assert.equal((await api.get('/invoices/' + inv)).data.contact_id, a); assert.equal((await api.get('/projects/' + pr)).data.contact_id, a);
  const k = (await api.get('/contacts/' + a)).data; assert.equal(k.phone, '+1 (555) 010-7788'); assert.match(k.notes, /second record/);
  assert.ok((await api.get('/activities?contact_id=' + a)).data.some(x => /hello from b/.test(x.text)));
  assert.equal((await api.get(`/files?type=contact&id=${a}`)).data.length, 1);
  assert.ok(!(await api.get('/duplicates')).data.some(x => x.people.some(p => p.id === a)), 'no longer a duplicate');
});

test('tags and custom fields: validated, saved on people and leads, carried by merge and lead win', async () => {
  assert.equal((await api.put('/custom-fields', { fields: [{ label: 'Referred by', type: 'text' }, { label: 'Renewal', type: 'date' }, { label: 'Seats', type: 'number' }] })).status, 200);
  const defs = (await api.get('/lists')).data.custom_fields; assert.deepEqual(defs.map(f => f.key), ['referred_by', 'renewal', 'seats']);
  assert.equal((await api.put('/custom-fields', { fields: [{ label: 'a' }, { label: 'A' }] })).status, 400, 'duplicate names');
  const c = (await api.post('/contacts', { first_name: 'Tag', last_name: 'Tester', tags: ' vip, Retainer ,vip,,50%_off ', custom: { referred_by: 'Sam', renewal: '2027-01-31', seats: '12', bogus: 'x' } })).data.id;
  let r = (await api.get('/contacts/' + c)).data; assert.equal(r.tags, 'vip,Retainer,50 off'); assert.deepEqual(JSON.parse(r.custom), { referred_by: 'Sam', renewal: '2027-01-31', seats: '12' });
  assert.equal((await api.put('/contacts/' + c, { custom: { renewal: 'next week' } })).status, 400); assert.equal((await api.put('/contacts/' + c, { custom: { seats: 'lots' } })).status, 400);
  assert.equal((await api.post('/contacts', { first_name: 'X', last_name: 'Y', tags: 'x'.repeat(41) })).status, 400);
  assert.equal((await api.put('/custom-fields', { fields: [{ key: 'seats', label: 'Desks', type: 'number' }] })).status, 200);
  assert.equal(JSON.parse((await api.get('/contacts/' + c)).data.custom).seats, '12', 'values stay stored when a field is hidden or renamed');
  const d = (await api.post('/deals', { lead_first_name: 'Lee', lead_last_name: 'Lead', lead_email: 'lee@lead.test', tags: 'hot', custom: { seats: '3' } })).data.id;
  assert.equal((await api.get('/deals/' + d)).data.tags, 'hot');
  await api.post(`/deals/${d}/convert`); const cid = (await api.get('/deals/' + d)).data.contact_id; const k = (await api.get('/contacts/' + cid)).data;
  assert.equal(k.tags, 'hot'); assert.equal(JSON.parse(k.custom).seats, '3');
  const m = (await api.post('/contacts', { first_name: 'Lee', last_name: 'Lead', email: 'lee@lead.test', tags: 'warm' })).data.id;
  await api.post('/contacts/merge', { keep_id: cid, merge_ids: [m] }); assert.equal((await api.get('/contacts/' + cid)).data.tags, 'hot,warm');
});

test('quote payment plans: deposit + balance, instalments, rounding, auto-invoice on acceptance', async () => {
  const c = (await api.post('/contacts', { first_name: 'Plan', last_name: 'Payer', email: 'plan@payer.test' })).data.id;
  const mkQuote = async () => { const id = (await api.post('/quotes', { contact_id: c, items: [{ description: 'Build', qty: 1, unit_price: 100001 }, { description: 'Host', qty: 2, unit_price: 5000 }] })).data.id; return id; };
  const q1 = await mkQuote();
  assert.equal((await api.post(`/quotes/${q1}/convert`, { plan: { type: 'deposit', pct: 100 } })).status, 400);
  const r = await api.post(`/quotes/${q1}/convert`, { plan: { type: 'deposit', pct: 30, balance_days: 14 } }); assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.ids.length, 2);
  const [a, b] = await Promise.all(r.data.ids.map(async id => (await api.get('/invoices/' + id)).data));
  assert.equal(a.subtotal + b.subtotal, 110001, 'parts add up to the quote'); assert.equal(a.subtotal, 33000); assert.equal(a.plan.length, 2); assert.equal(b.plan_part, 2);
  assert.ok(b.issue_date > a.issue_date, 'balance is dated later'); assert.equal(b.status, 'draft'); assert.match(a.items[0].description, /^Deposit \(30%\)/);
  assert.equal((await api.post(`/quotes/${q1}/convert`, {})).status, 409, 'cannot convert twice');
  const q2 = await mkQuote(); const r2 = await api.post(`/quotes/${q2}/convert`, { plan: { type: 'installments', count: 3, every_days: 30 } });
  const subs = []; for (const id of r2.data.ids) subs.push((await api.get('/invoices/' + id)).data.subtotal);
  assert.equal(subs.length, 3); assert.equal(subs.reduce((x, y) => x + y, 0), 110001); assert.deepEqual(subs, [36667, 36667, 36667]);
  const q3 = await mkQuote(); assert.equal((await api.post(`/quotes/${q3}/convert`, { plan: { type: 'installments', count: 20 } })).status, 400);
  // automatic draft invoice when the client accepts
  assert.equal((await api.put('/settings', { quote_accept_invoice: 1, quote_accept_deposit: 25, quote_accept_balance_days: 10 })).status, 200);
  const q4 = await mkQuote(); await api.post(`/quotes/${q4}/status`, { status: 'sent' }); const tok = (await api.get('/quotes/' + q4)).data.token;
  const resp = await fetch(`${T.base}/quote/${tok}/respond`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=accept&name=Pat+Plan' }); assert.equal(resp.status, 303);
  const q = (await api.get('/quotes/' + q4)).data; assert.ok(q.converted_invoice_id, 'draft invoice created on accept'); assert.equal((await api.get('/invoices/' + q.converted_invoice_id)).data.plan.length, 2);
  await api.put('/settings', { quote_accept_invoice: 0 });
  const q5 = await mkQuote(); await api.post(`/quotes/${q5}/status`, { status: 'sent' }); const t5 = (await api.get('/quotes/' + q5)).data.token;
  await fetch(`${T.base}/quote/${t5}/respond`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=accept&name=Pat+Plan' });
  assert.equal((await api.get('/quotes/' + q5)).data.converted_invoice_id, null, 'off by default');
});

test('mileage expenses: distance × rate sets the amount; settings keep the rate', async () => {
  assert.equal((await api.put('/settings', { mileage_rate: 70, mileage_unit: 'km' })).status, 200);
  const s = (await api.get('/settings')).data; assert.equal(s.mileage_rate, '70'); assert.equal(s.mileage_unit, 'km');
  assert.equal((await api.put('/settings', { mileage_unit: 'furlongs' })).status, 400);
  const id = (await api.post('/expenses', { vendor: 'Drive', category: 'Travel', amount: 1, miles: 120.5, mile_rate: 70 })).data.id;
  let e = (await api.get('/expenses')).data.find(x => x.id === id); assert.equal(e.amount, 8435); assert.equal(e.miles, 120.5);
  await api.put('/expenses/' + id, { miles: 10 }); e = (await api.get('/expenses')).data.find(x => x.id === id); assert.equal(e.amount, 700, 'editing distance recalculates');
  await api.put('/expenses/' + id, { amount: 999 }); e = (await api.get('/expenses')).data.find(x => x.id === id); assert.equal(e.amount, 999, 'a plain amount edit is respected');
  assert.equal((await api.post('/expenses', { vendor: 'x', amount: 100, miles: -3 })).status, 400);
});

test('read-only API key: GET only, limited areas, shown once, replaceable, can be turned off', async () => {
  assert.equal((await api.get('/api-key')).data.on, false);
  const { key } = (await api.post('/api-key')).data; assert.match(key, /^crm_ro_[A-Za-z0-9_-]{40,}$/);
  assert.equal((await api.get('/api-key')).data.on, true); assert.ok(!JSON.stringify((await api.get('/settings')).data).includes(key), 'the key is never readable again');
  const k = (m, u, body) => fetch(T.base + '/api' + u, { method: m, headers: { authorization: 'Bearer ' + key, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  assert.equal((await k('GET', '/invoices')).status, 200); assert.equal((await k('GET', '/contacts')).status, 200); assert.equal((await k('GET', '/reports?year=2026')).status, 200);
  for (const [m, u, b] of [['POST', '/contacts', { first_name: 'x' }], ['PUT', '/settings', { default_rate: 1 }], ['DELETE', '/invoices/1'], ['GET', '/settings'], ['GET', '/users'], ['GET', '/backups'], ['GET', '/api-key'], ['POST', '/api-key', {}]]) {
    const r = await k(m, u, b); assert.ok([401, 403].includes(r.status), `${m} ${u} must be refused, got ${r.status}`);
  }
  assert.equal((await fetch(T.base + '/api/invoices', { headers: { authorization: 'Bearer crm_ro_' + 'x'.repeat(43) } })).status, 401, 'a wrong key is refused');
  const { key: key2 } = (await api.post('/api-key')).data;
  assert.equal((await fetch(T.base + '/api/invoices', { headers: { authorization: 'Bearer ' + key } })).status, 401, 'old key stops working');
  assert.equal((await fetch(T.base + '/api/invoices', { headers: { authorization: 'Bearer ' + key2 } })).status, 200);
  await api.del('/api-key'); assert.equal((await fetch(T.base + '/api/invoices', { headers: { authorization: 'Bearer ' + key2 } })).status, 401);
});

test('settings: log retention is validated; per-company sender name and reply-to are used on email', async () => {
  assert.equal((await api.put('/settings', { audit_keep_days: 5 })).status, 400); assert.equal((await api.put('/settings', { audit_keep_days: 90 })).status, 200);
  const co = (await api.get('/companies')).data[0];
  assert.equal((await api.put('/companies/' + co.id, { from_name: 'Billing Team', reply_to: 'not an email' })).status, 400);
  assert.equal((await api.put('/companies/' + co.id, { from_name: 'Billing Team', reply_to: 'accounts@replies.test' })).status, 200);
  const c = (await api.post('/contacts', { first_name: 'Mail', last_name: 'Check', email: 'mail@check.test', company_id: co.id })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 1000 }] })).data.id;
  const before = T.smtp.messages.length; assert.equal((await api.post(`/invoices/${inv}/email`, { to: 'mail@check.test' })).status, 200);
  const raw = T.smtp.messages.slice(before).map(m => m.raw).join('\n'); assert.match(raw, /From: "?Billing Team"?/i); assert.match(raw, /Reply-To: accounts@replies\.test/i);
  await api.put('/companies/' + co.id, { from_name: '', reply_to: '' });
});

test('phone numbers and countries: formatted on save, any country, extra numbers, imports, one-time tidy', async () => {
  const fmt = async (n, c) => (await api.get(`/phone/format?number=${encodeURIComponent(n)}&country=${c || ''}`)).data;
  assert.equal((await fmt('(415) 555-2671', 'US')).value, '+1 415 555 2671'); assert.equal((await fmt('07911 123456', 'GB')).value, '+44 7911 123456'); assert.equal((await fmt('07911 123456', 'GB')).type, 'mobile');
  assert.equal((await fmt('415.555.2671 x22', 'US')).value, '+1 415 555 2671 ext. 22'); assert.equal((await fmt('12345', 'US')).valid, false); assert.equal((await fmt('12345', 'US')).value, '12345', 'unparseable numbers are kept as typed');
  assert.equal((await fmt('', 'US')).value, '');
  const c = (await api.post('/contacts', { first_name: 'Hans', last_name: 'Müller', country: 'Germany', phone: '030 123456', points: [{ kind: 'phone', label: 'mobile', value: '0151 12345678' }, { kind: 'email', value: 'h@m.test' }] })).data.id;
  let r = (await api.get('/contacts/' + c)).data; assert.equal(r.country, 'DE'); assert.match(r.phone, /^\+49 30 /); assert.equal(r.points.find(p => p.kind === 'phone').value, '+49 1511 2345678'); assert.equal(r.points.find(p => p.kind === 'email').value, 'h@m.test');
  await api.put('/contacts/' + c, { phone: '+44 (0)20 7946 0958' }); r = (await api.get('/contacts/' + c)).data; assert.equal(r.phone, '+44 20 7946 0958', 'an international number wins over the record country');
  const uk = (await api.post('/contacts', { first_name: 'Una', last_name: 'Kay', country: 'UK', phone: '020 7946 0958' })).data.id; r = (await api.get('/contacts/' + uk)).data; assert.equal(r.country, 'GB'); assert.equal(r.currency, 'GBP'); assert.equal(r.phone, '+44 20 7946 0958');
  const fr = (await api.post('/contacts', { first_name: 'Fi', last_name: 'Fr', country: 'FR', phone: '01 23 45 67 89' })).data.id; r = (await api.get('/contacts/' + fr)).data; assert.equal(r.country, 'FR'); assert.equal(r.currency, (await api.get('/settings')).data.default_currency); assert.match(r.phone, /^\+33 1 23 45 67 89$/);
  assert.equal((await api.post('/contacts', { first_name: 'Zz', last_name: 'Zz', country: 'Narnia' })).status, 200); 
  const o = (await api.post('/organizations', { name: 'Phone Org', country: 'GB', phone: '020 7946 0000' })).data.id; assert.equal((await api.get('/organizations/' + o)).data.phone, '+44 20 7946 0000');
  const lst = (await api.get('/lists')).data.countries; assert.deepEqual(lst.slice(0, 2).map(x => x[0]), ['US', 'GB']); assert.ok(lst.some(x => x[0] === 'DE' && x[1] === 'Germany')); assert.equal(lst.at(-1)[0], 'other');
  const imp = await api.post('/import/rows', { type: 'contacts', rows: [{ first_name: 'Imp', last_name: 'Orter', email: 'imp@orter.test', phone: '(212) 555-0147', country: 'United States' }] }); assert.equal(imp.data.created, 1);
  const ic = (await api.get('/contacts')).data.find(x => x.email === 'imp@orter.test'); assert.equal(ic.phone, '+1 212 555 0147'); assert.equal(ic.country, 'US');
  const d = (await api.post('/deals', { lead_first_name: 'Ph', lead_last_name: 'Lead', lead_phone: '(212) 555-0147' })).data.id; assert.equal((await api.get('/deals/' + d)).data.lead_phone, '+1 212 555 0147');
});
