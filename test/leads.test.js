const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const deal = async b => (await api.post('/deals', b)).data.id;
const get = async id => (await api.get('/deals/' + id)).data;

test('a lead can be added with just a name; title is derived and the first note is saved', async () => {
  const id = await deal({ lead_name: 'Dana Lee', lead_company: 'Lee & Co', lead_email: 'dana@lee.example', source: 'Referral', value: 500000, note: 'Wants a Microsoft 365 migration' });
  const d = await get(id);
  assert.equal(d.title, 'Lee & Co'); assert.equal(d.stage, 'new'); assert.equal(d.value, 500000);
  assert.ok(d.activities.some(a => a.type === 'note' && /migration/.test(a.text)));
  assert.ok(d.activities.some(a => a.type === 'system'));
  assert.equal((await api.post('/deals', {})).status, 400);
  assert.equal((await api.post('/deals', { title: 'x', lead_email: 'nope' })).status, 400);
});

test('moving stages logs history, tracks closing, and Won creates the client', async () => {
  const id = await deal({ title: 'Network refresh', lead_name: 'Sam Roe', lead_company: 'Roe Studio', lead_email: 'sam@roe.example', value: 120000 });
  assert.equal((await api.post(`/deals/${id}/stage`, { stage: 'meeting' })).status, 200);
  assert.equal((await api.post(`/deals/${id}/stage`, { stage: 'bogus' })).status, 400);
  let d = await get(id); assert.equal(d.stage, 'meeting'); assert.equal(d.contact_id, null);
  await api.post(`/deals/${id}/stage`, { stage: 'won' });
  d = await get(id); assert.equal(d.stage, 'won'); assert.ok(d.closed_at); assert.ok(d.contact_id && d.organization_id);
  const c = (await api.get('/contacts/' + d.contact_id)).data;
  assert.equal(c.status, 'client'); assert.equal(c.company, 'Roe Studio'); assert.equal(c.email, 'sam@roe.example'); assert.equal(c.first_name, 'Sam');
  assert.ok(c.deals.some(x => x.id === id)); assert.ok(c.activities.some(a => /Moved from Meeting to Won/.test(a.text)));
  await api.post(`/deals/${id}/stage`, { stage: 'proposal' });                    // reopening clears the close date
  assert.equal((await get(id)).closed_at, '');
});

test('lost keeps a reason; converting reuses an existing person with the same email', async () => {
  const c = (await api.post('/contacts', { name: 'Pat Old', email: 'pat@old.example', company: 'Old Co' })).data.id;
  const id = await deal({ title: 'Support plan', lead_name: 'Pat', lead_email: 'PAT@old.example' });
  const r = (await api.post(`/deals/${id}/convert`)).data; assert.equal(r.contact_id, c);
  await api.post(`/deals/${id}/stage`, { stage: 'lost', lost_reason: 'No budget' });
  const d = await get(id); assert.equal(d.stage, 'lost'); assert.equal(d.lost_reason, 'No budget');
  assert.equal((await api.get('/contacts')).data.filter(x => x.email.toLowerCase() === 'pat@old.example').length, 1);
});

test('ordering inside a column follows before_id', async () => {
  const a = await deal({ title: 'A1', lead_name: 'x' }), b = await deal({ title: 'B1', lead_name: 'x' }), c = await deal({ title: 'C1', lead_name: 'x' });
  await api.post(`/deals/${c}/stage`, { stage: 'new', before_id: a });
  const order = (await api.get('/deals?stage=new')).data.map(d => d.id).filter(i => [a, b, c].includes(i));
  assert.deepEqual(order, [c, a, b]);
});

test('quote made from a lead attaches to it and moves it to Proposal; accepting wins it', async () => {
  const id = await deal({ title: 'Cloud move', lead_name: 'Kim Vu', lead_company: 'Vu Ltd', lead_email: 'kim@vu.example', value: 90000 });
  const { contact_id } = (await api.post(`/deals/${id}/convert`)).data;
  const q = (await api.post('/quotes', { contact_id, deal_id: id, items: [{ description: 'Migration', qty: 1, unit_price: 90000 }] })).data.id;
  let d = await get(id); assert.equal(d.quote_id, q); assert.equal(d.stage, 'proposal'); assert.ok(d.quote_number);
  await api.post(`/quotes/${q}/status`, { status: 'sent' });
  await api.post(`/quotes/${q}/status`, { status: 'accepted' });
  d = await get(id); assert.equal(d.stage, 'won'); assert.ok(d.activities.some(a => /accepted the quote/.test(a.text)));
});

test('starting a project from a lead links it, wins the lead and copies the budget', async () => {
  const id = await deal({ title: 'Office move', lead_name: 'Ned', lead_company: 'Ned Inc', value: 250000 });
  const pid = (await api.post(`/deals/${id}/project`)).data.id;
  const p = (await api.get('/projects/' + pid)).data; assert.equal(p.name, 'Office move'); assert.equal(p.budget, 250000);
  const d = await get(id); assert.equal(d.stage, 'won'); assert.equal(d.project_id, pid);
  assert.equal((await api.post(`/deals/${id}/project`)).data.id, pid);        // idempotent
});

test('notes: belong to a person, organization, project or lead; pinned first; follow-ups complete', async () => {
  const c = (await api.post('/contacts', { name: 'Nora N', company: 'NoteCo' })).data.id;
  const p = (await api.post('/projects', { contact_id: c, name: 'NP' })).data.id;
  assert.equal((await api.post('/activities', { text: 'orphan' })).status, 400);
  assert.equal((await api.post('/activities', { contact_id: c })).status, 400);
  const n1 = (await api.post('/activities', { contact_id: c, text: 'first', type: 'call' })).data.id;
  const n2 = (await api.post('/activities', { contact_id: c, text: 'second pinned', pinned: 1 })).data.id;
  const pn = (await api.post('/activities', { project_id: p, text: 'scope agreed', type: 'meeting' })).data.id;
  const fu = (await api.post('/activities', { contact_id: c, text: 'Send quote', type: 'task', due_date: '2000-01-01' })).data.id;
  const list = (await api.get('/activities?contact_id=' + c)).data;
  assert.equal(list[0].id, n2); assert.ok(list.find(x => x.id === n1).by !== undefined);
  assert.equal((await api.get('/activities?project_id=' + p)).data[0].id, pn);
  const org = (await api.get('/contacts/' + c)).data.organization_id;
  assert.ok((await api.get('/activities?organization_id=' + org)).data.some(x => x.id === n1), 'org timeline includes its people');
  const t = (await api.get('/tasks')).data.rows.find(x => x.id === fu); assert.equal(t.bucket, 'overdue'); assert.match(t.href, /#\/contact\//);
  assert.ok((await api.get('/dashboard')).data.tasks.some(x => x.id === fu));
  await api.put('/activities/' + fu, { done: 1 });
  assert.ok(!(await api.get('/tasks')).data.rows.some(x => x.id === fu)); assert.ok((await api.get('/tasks?f=done')).data.rows.some(x => x.id === fu));
  await api.put('/activities/' + fu, { due_date: '2031-05-05' }); await api.put('/activities/' + fu, { done: 0 });
  assert.equal((await api.get('/tasks')).data.rows.find(x => x.id === fu).bucket, 'later');
  await api.del('/projects/' + p); assert.equal((await api.get('/activities?project_id=' + p)).data.length, 0, 'project notes go with the project');
});

test('extra emails and phones are saved with the person and organization, validated, and searchable', async () => {
  const c = (await api.post('/contacts', { name: 'Multi M', email: 'main@m.example', points: [{ kind: 'email', label: 'Accounts', value: 'ap@m.example' }, { kind: 'phone', label: 'Mobile', value: '+1 555 0100' }, { kind: 'phone', value: '' }] })).data.id;
  let d = (await api.get('/contacts/' + c)).data; assert.equal(d.points.length, 2); assert.equal(d.points[0].label, 'Accounts');
  assert.equal((await api.put('/contacts/' + c, { points: [{ kind: 'email', value: 'not-an-email' }] })).status, 400);
  assert.equal((await api.get('/contacts/' + c)).data.points.length, 2, 'a rejected save changes nothing');
  assert.equal((await api.put('/contacts/' + c, { points: [{ kind: 'phone', label: 'Home', value: '020 7946 0000' }] })).status, 200);
  d = (await api.get('/contacts/' + c)).data; assert.deepEqual(d.points.map(p => p.value), ['020 7946 0000']);
  const o = (await api.post('/organizations', { name: 'PointsOrg', points: [{ kind: 'phone', label: 'Reception', value: '555 9999' }] })).data.id;
  assert.equal((await api.get('/organizations/' + o)).data.points[0].label, 'Reception');
  assert.ok((await api.get('/search?q=020 7946')).data.some(r => r.href === '#/contact/' + c));
  assert.equal((await api.put('/contacts/' + c, { points: [] })).status, 200); assert.equal((await api.get('/contacts/' + c)).data.points.length, 0);
});

test('editable lists: defaults, add from a dropdown, edit, reset', async () => {
  const l = (await api.get('/lists')).data; assert.ok(l.lists.lead_sources.includes('Referral'));
  assert.equal((await api.post('/lists/lead_sources/add', { value: 'Conference' })).data.value, 'Conference');
  assert.equal((await api.post('/lists/lead_sources/add', { value: 'conference' })).data.value, 'Conference', 'no duplicates, any capitalisation');
  assert.ok((await api.get('/lists')).data.lists.lead_sources.includes('Conference'));
  assert.deepEqual((await api.put('/lists/lost_reasons', { items: ['A', ' B ', 'a', ''] })).data.items, ['A', 'B']);
  assert.equal((await api.put('/lists/nope', { items: [] })).status, 404);
  assert.equal((await api.put('/lists/lost_reasons', { items: ['x'.repeat(61)] })).status, 400);
  assert.ok((await api.put('/lists/lost_reasons', { reset: 1 })).data.items.includes('No budget'));
});

test('pipeline report and dashboard summary add up', async () => {
  const r = (await api.get('/reports/pipeline')).data;
  assert.ok(r.open_count >= 1); assert.ok(r.won >= 1); assert.equal(r.funnel.length, 4);
  assert.ok(r.win_rate >= 0 && r.win_rate <= 1); assert.ok(r.by_source.some(s => s.source === 'Referral'));
  assert.ok(r.lost_reasons.some(x => x.reason === 'No budget'));
  const p = (await api.get('/dashboard')).data.pipeline; assert.equal(p.open, r.open_count);
});

test('deleting a lead removes its notes; deleting its contact keeps the lead', async () => {
  const c = (await api.post('/contacts', { name: 'Temp T', company: '' })).data.id;
  const id = await deal({ title: 'Temp deal', contact_id: c, note: 'hello' });
  assert.equal((await get(id)).lead_name, 'Temp T');
  await api.del('/contacts/' + c); assert.equal((await get(id)).contact_id, null);
  await api.del('/deals/' + id); assert.equal((await api.get('/deals/' + id)).status, 404);
  assert.equal((await api.get('/activities?deal_id=' + id)).data.length, 0);
});

test('invoice and quote internal notes are saved, and never shown on the client page', async () => {
  const c = (await api.post('/contacts', { name: 'Int I', company: 'IntCo' })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, internal_notes: 'disputes line 3', notes: 'Thanks!', items: [{ description: 'a', qty: 1, unit_price: 100 }] })).data.id;
  const i = (await api.get('/invoices/' + inv)).data; assert.equal(i.internal_notes, 'disputes line 3');
  await api.put('/invoices/' + inv, { internal_notes: 'changed' }); assert.equal((await api.get('/invoices/' + inv)).data.internal_notes, 'changed');
  const page = await T.raw('GET', '/pay/' + i.token); assert.ok(!(await page.text()).includes('changed'));
});

test('public enquiry form: off by default, creates a lead, blocks bots, rate limits', async () => {
  assert.equal((await T.raw('GET', '/enquiry')).status, 404);
  await api.put('/settings', { enquiry_on: 1, enquiry_title: 'Talk to us' });
  const page = await (await T.raw('GET', '/enquiry')).text(); assert.match(page, /Talk to us/);
  assert.equal((await T.raw('GET', '/enquiry')).headers.get('x-frame-options'), null); assert.match((await T.raw('GET', '/enquiry')).headers.get('content-security-policy'), /frame-ancestors \*/);
  assert.equal((await T.raw('GET', '/')).headers.get('x-frame-options'), 'DENY');
  for (const u of ['/pay/abc', '/quote/abc', '/api/invoices/1/pdf', '/api/quotes/1/pdf']) { const h = (await T.raw('GET', u)).headers; assert.equal(h.get('x-frame-options'), 'SAMEORIGIN', u); assert.match(h.get('content-security-policy'), /frame-ancestors 'self'/, u); }
  for (const u of ['/pay/abc/x', '/api/invoices/1', '/api/invoices/1/pdfx']) assert.equal((await T.raw('GET', u)).headers.get('x-frame-options'), 'DENY', u);
  const tok = page.match(/name="t" value="([^"]+)"/)[1], co = page.match(/name="co" value="(\d+)"/)[1];
  const send = (o = {}) => T.raw('POST', '/enquiry', new URLSearchParams({ co, t: tok, name: 'Web Visitor', email: 'visitor@web.example', company: 'Webco', message: 'Need help with Google Workspace', ...o }).toString(), { 'content-type': 'application/x-www-form-urlencoded' });
  assert.equal((await send()).status, 400, 'too fast');
  await new Promise(r => setTimeout(r, 3200));
  assert.equal((await send({ website: 'http://spam' })).status, 200); assert.ok(!(await api.get('/deals')).data.some(d => d.lead_email === 'visitor@web.example'), 'honeypot saves nothing');
  assert.equal((await send({ t: 'x.y' })).status, 400); assert.equal((await send({ email: 'bad' })).status, 400); assert.equal((await send({ name: '' })).status, 400);
  const ok = await send(); assert.equal(ok.status, 200); assert.match(await ok.text(), /Thank you/);
  const d = (await api.get('/deals')).data.find(x => x.lead_email === 'visitor@web.example');
  assert.equal(d.stage, 'new'); assert.equal(d.source, 'Website'); assert.equal(d.seen, 0);
  assert.equal((await api.get('/deals/badge')).data.new, 1);
  assert.match((await get(d.id)).activities.find(a => a.type === 'note').text, /Google Workspace/);
  assert.equal((await api.get('/deals/badge')).data.new, 0, 'opening it marks it seen');
  await send(); assert.equal((await api.get('/deals')).data.filter(x => x.lead_email === 'visitor@web.example').length, 1, 'a repeat of the same message is ignored');
  for (let i = 0; i < 6; i++) await send({ message: 'm' + i });
  assert.equal((await send({ message: 'again' })).status, 429);
  const esc = await send({ message: '<script>alert(1)</script>' }); assert.ok(![200].includes(esc.status) || !(await esc.text()).includes('<script>alert'));
  await api.put('/settings', { enquiry_on: 0 }); assert.equal((await T.raw('GET', '/enquiry')).status, 404);
});

test('permissions: leads, notes and lists need contacts access', async () => {
  const g = (await api.post('/groups', { name: 'Billing only', perms: { invoices: 'edit' } })).data.id;
  await api.post('/users', { email: 'bill@x.example', name: 'Bill', password: 'longpassword123', group_id: g });
  const login = await fetch(T.base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'bill@x.example', password: 'longpassword123' }) });
  const ck = login.headers.get('set-cookie').split(';')[0], as = (m, u, b) => fetch(T.base + '/api' + u, { method: m, headers: { 'content-type': 'application/json', cookie: ck }, body: b ? JSON.stringify(b) : undefined });
  assert.equal((await as('GET', '/deals')).status, 403); assert.equal((await as('POST', '/deals', { title: 'x', lead_name: 'y' })).status, 403);
  assert.equal((await as('GET', '/tasks')).status, 403); assert.equal((await as('GET', '/activities?deal_id=1')).status, 403);
  assert.equal((await as('GET', '/lists')).status, 200);
});

test('email: templates round-trip, status reports not connected, sending fails cleanly and logs nothing', async () => {
  assert.equal((await api.get('/email/status')).data.enabled, false);
  const t = (await api.get('/email-templates')).data; assert.ok(t.templates.length >= 3);
  const r = await api.put('/email-templates', { templates: [{ name: 'Hi', subject: 'S', body: 'B' }, { name: '', subject: 'x', body: 'y' }] });
  assert.deepEqual(r.data.templates, [{ name: 'Hi', subject: 'S', body: 'B' }]);
  assert.equal((await api.put('/email-templates', { reset: 1 })).data.templates.length, 3);
  const id = await deal({ lead_name: 'Mail Test', lead_email: 'mt@example.com' });
  const x = await api.post(`/deals/${id}/email`, { to: 'mt@example.com', subject: 'Hello', body: 'Hi' });
  assert.equal(x.status, 400); assert.match(x.data.error || '', /not connected/i);
  assert.ok(!(await get(id)).activities.some(a => a.type === 'email'));
  assert.equal((await api.put('/settings', { mail_copy_me: 1 })).status, 200);
  assert.equal((await api.get('/settings')).data.mail_copy_me, '1');
});

test('a lead keeps extra labelled emails and phones, shares as vCard, and passes them to the new person', async () => {
  const id = await deal({ lead_name: 'Pia Points', lead_email: 'pia@pts.example', points: [{ kind: 'phone', label: 'Mobile', value: '+1 555 0142' }, { kind: 'email', label: 'Assistant', value: 'asst@pts.example' }] });
  assert.equal((await get(id)).points.length, 2);
  await api.put('/deals/' + id, { title: 'Pia', points: [{ kind: 'phone', label: 'Mobile', value: '+1 555 0142' }] }); assert.equal((await get(id)).points.length, 1);
  const v = await (await T.raw('GET', `/api/deals/${id}/vcard.vcf`)).text(); assert.match(v, /FN:Pia Points/); assert.match(v, /TEL;TYPE=CELL/); assert.match(v, /UID:crm-lead-/);
  assert.equal((await api.post(`/deals/${id}/vcard/email`, { to: '' })).status, 400);
  const r = (await api.post(`/deals/${id}/convert`)).data;
  assert.equal((await api.get('/contacts/' + r.contact_id)).data.points.length, 1, 'extra phone moved to the new person');
  assert.equal((await get(id)).points.length, 1, 'lead now shows the person\'s points');
});

test('pipeline report: forecast by expected close month (weighted) and leads going quiet', async () => {
  const iso = d => d.toISOString().slice(0, 10), now = new Date(), next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 15));
  const a = await deal({ lead_name: 'Fc One', value: 100000, currency: 'USD', stage: 'proposal', expected_close: iso(next) });
  await deal({ lead_name: 'Fc Late', value: 50000, currency: 'USD', stage: 'new', expected_close: '2020-01-01' });
  const r = (await api.get('/reports/pipeline')).data;
  const m = r.forecast.find(f => f.key === iso(next).slice(0, 7)); assert.ok(m && m.count >= 1 && m.weighted.USD >= 60000, 'next month, weighted at 60% for proposal');
  assert.ok(r.forecast.find(f => f.key === 'overdue').count >= 1);
  assert.ok(Array.isArray(r.stalled) && !r.stalled.some(x => x.id === a), 'a lead created today is not quiet');
});
