const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { boot, iso, daysAgo } = require('./helpers');

let T, api, US, GB;
before(async () => {
  T = await boot({ stripe: true }); api = T.api; await T.login();
  US = (await api.post('/contacts', { name: 'Ursula US', company: 'Acme Inc', country: 'US', email: 'ursula@example.com' })).data.id;
  GB = (await api.post('/contacts', { name: 'Gordon GB', company: 'Bristol Ltd', country: 'GB', email: 'gordon@example.co.uk' })).data.id;
});
after(() => T.close());

const mkInvoice = async (over = {}) => {
  const r = await api.post('/invoices', { contact_id: US, items: [{ description: 'Work', qty: 1, unit_price: 10000 }], ...over });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.id;
};
const inv = async id => (await api.get('/invoices/' + id)).data;

describe('csv import with several emails and phones', () => {
  test('extra emails and phones are saved on the person; bad or repeated extras are dropped', async () => {
    const rows = [{ first_name: 'Multi', last_name: 'Contact', email: 'multi@example.com', phone: '2125550100',
      points: [{ kind: 'email', label: 'Home', value: 'multi.home@example.com' }, { kind: 'email', label: '', value: 'not-an-email' }, { kind: 'email', label: '', value: 'MULTI@example.com' }, { kind: 'phone', label: 'Mobile', value: '2125550111' }] }];
    const dry = await api.post('/import/rows', { type: 'contacts', rows, dry_run: true });
    assert.equal(dry.data.created, 1); assert.equal(dry.data.errors.length, 0);
    const r = await api.post('/import/rows', { type: 'contacts', rows });
    assert.equal(r.data.created, 1);
    const list = (await api.get('/contacts')).data, c = list.find(x => x.email === 'multi@example.com');
    const full = (await api.get('/contacts/' + c.id)).data;
    assert.ok(full.points.some(p => p.kind === 'email' && p.value === 'multi.home@example.com' && p.label === 'Home'));
    assert.ok(full.points.some(p => p.kind === 'phone' && p.value.replace(/\D/g, '').endsWith('2125550111')));
    assert.equal(full.points.filter(p => p.kind === 'email').length, 1);
    assert.equal(full.points.filter(p => p.kind === 'phone').length, 1);
  });
});

describe('custom contact statuses', () => {
  test('your own statuses can be added; the three core ones stay; unknown values are refused', async () => {
    const r = await api.put('/lists/contact_statuses', { items: ['prospect', 'Past client'] });
    assert.deepEqual(r.data.items, ['lead', 'client', 'inactive', 'prospect', 'Past client']);
    const ok = await api.post('/contacts', { name: 'Status Test', status: 'past client', email: 'st@example.com' });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    assert.equal((await api.get('/contacts/' + ok.data.id)).data.status, 'Past client');
    const bad = await api.post('/contacts', { name: 'Status Bad', status: 'nonsense', email: 'sb@example.com' });
    assert.equal(bad.status, 400);
    const imp = await api.post('/import/rows', { type: 'contacts', rows: [{ name: 'Imp Prospect', status: 'PROSPECT', email: 'ip@example.com' }] });
    assert.equal(imp.data.created, 1);
    assert.equal((await api.get('/contacts')).data.find(c => c.email === 'ip@example.com').status, 'prospect');
  });
});

describe('auth & headers', () => {
  test('API requires login', async () => assert.equal((await api.get('/contacts', { auth: false })).status, 401));
  test('security headers on every response', async () => {
    const r = await api.get('/contacts');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  });
  test('index page has no inline script (CSP-safe)', async () => {
    const html = await (await fetch(T.base + '/')).text();
    assert.ok(!/<script>[^<]/.test(html), 'inline <script> would be blocked by the CSP');
  });
  test('non-JSON mutations are rejected (cross-site form posts)', async () => {
    const r = await T.raw('POST', '/api/contacts', 'name=x', { 'content-type': 'application/x-www-form-urlencoded' });
    assert.equal(r.status, 415);
  });
  test('sign-in tokens are stored hashed, so a copied database holds no usable session', async () => {
    const sid = T.getCookie().split('=')[1];
    const D = require('better-sqlite3'), fs = require('node:fs'), path = require('node:path');
    const f = fs.readdirSync(T.dir).find(n => /\.(db|sqlite)$/.test(n));
    const rows = new D(path.join(T.dir, f), { readonly: true }).prepare('SELECT token FROM sessions').all().map(r => r.token);
    assert.ok(rows.length && !rows.includes(sid) && rows.every(x => x.length === 64));
    assert.equal((await api.get('/contacts')).status, 200);
  });
  test('malformed cookie does not crash the server', async () => {
    const r = await fetch(T.base + '/api/contacts', { headers: { cookie: 'sid=%E0%A4%A' } });
    assert.equal(r.status, 401);
  });
});

describe('money & rounding', () => {
  test('half away from zero, identical in list, detail and totals', async () => {
    const id = await mkInvoice({ tax_rate: 0, items: [{ description: 'a', qty: 0.07, unit_price: 50 }, { description: 'b', qty: 0.5, unit_price: -1 }, { description: 'c', qty: 1.005, unit_price: 100 }] });
    const d = await inv(id);
    // 0.07*50 = 3.5 → 4 ; 0.5*-1 = -0.5 → -1 ; 1.005*100 = 100.5 → 101
    assert.equal(d.subtotal, 4 - 1 + 101);
    const list = (await api.get('/invoices')).data.find(i => i.id === id);
    assert.equal(list.total, d.total);
  });
  test('tax is rounded half away from zero', async () => {
    const id = await mkInvoice({ tax_rate: 7.5, items: [{ description: 'x', qty: 1, unit_price: 1 }] }); // 0.075 → 0
    assert.equal((await inv(id)).tax, 0);
    const id2 = await mkInvoice({ tax_rate: 50, items: [{ description: 'x', qty: 1, unit_price: 1 }] }); // 0.5 → 1
    assert.equal((await inv(id2)).tax, 1);
  });
  test('UK client gets VAT default, US gets sales-tax default', async () => {
    const g = await inv(await mkInvoice({ contact_id: GB }));
    assert.equal(g.tax_label, 'VAT'); assert.equal(g.tax_rate, 20); assert.equal(g.currency, 'GBP'); assert.equal(g.locale, 'en-GB');
  });
  test('client payment terms override company default', async () => {
    await api.put('/contacts/' + GB, { terms_days: 14 });
    const g = await inv(await mkInvoice({ contact_id: GB, issue_date: '2026-03-01' }));
    assert.equal(g.due_date, '2026-03-15');
    await api.put('/contacts/' + GB, { terms_days: '' });
  });
});

describe('dates & timezone', () => {
  test('"today" follows the business timezone, not UTC', async () => {
    for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/Los_Angeles']) {
      assert.equal((await api.put('/settings', { timezone: tz })).status, 200);
      const expect = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
      const d = await inv(await mkInvoice());
      assert.equal(d.issue_date, expect, tz);
    }
  });
  test('invalid timezone is rejected', async () => assert.equal((await api.put('/settings', { timezone: 'Mars/Olympus' })).status, 400));
  test('invalid / impossible dates are rejected, not 500', async () => {
    for (const bad of ['2026-13-45', '2026-02-30', 'tomorrow', '26-1-1']) {
      const r = await api.post('/invoices', { contact_id: US, issue_date: bad, items: [] });
      assert.equal(r.status, 400, bad);
    }
  });
  test('due date before issue date is rejected', async () => assert.equal((await api.post('/invoices', { contact_id: US, issue_date: '2026-05-10', due_date: '2026-05-01', items: [] })).status, 400));
  test('overdue is computed from the business date', async () => {
    const id = await mkInvoice({ issue_date: daysAgo(40), due_date: daysAgo(5), status: 'sent' });
    assert.equal((await inv(id)).display_status, 'overdue');
  });
  test('invoice page renders with UK/US date formats', async () => {
    const id = await mkInvoice({ contact_id: GB, issue_date: '2026-03-04', due_date: '2026-04-03', status: 'sent' });
    const html = await (await fetch(`${T.base}/pay/${(await inv(id)).token}`)).text();
    assert.match(html, /4 Mar 2026/); assert.match(html, /£/);
  });
});

describe('validation', () => {
  const cases = [
    ['contact: bad currency', () => api.post('/contacts', { name: 'x', currency: 'XXX' })],
    ['contact: bad locale', () => api.post('/contacts', { name: 'x', locale: 'xx-YY' })],
    ['contact: bad email', () => api.post('/contacts', { name: 'x', email: 'nope' })],
    ['contact: empty name', () => api.post('/contacts', { name: '  ' })],
    ['contact: negative terms', () => api.post('/contacts', { name: 'x', terms_days: -3 })],
    ['contact: NaN rate', () => api.post('/contacts', { name: 'x', rate: 'abc' })],
    ['project: missing client', () => api.post('/projects', { name: 'p', contact_id: 9999 })],
    ['project: bad status', () => api.post('/projects', { name: 'p', contact_id: US, status: 'wat' })],
    ['time: negative hours', () => api.post('/time_entries', { project_id: 1, hours: -2 })],
    ['invoice: tax 101%', () => api.post('/invoices', { contact_id: US, tax_rate: 101, items: [] })],
    ['invoice: unknown currency', () => api.post('/invoices', { contact_id: US, currency: 'JPY', items: [] })],
    ['invoice: status paid on create', () => api.post('/invoices', { contact_id: US, status: 'paid', items: [] })],
    ['invoice: items not a list', () => api.post('/invoices', { contact_id: US, items: 'x' })],
    ['invoice: qty not a number', () => api.post('/invoices', { contact_id: US, items: [{ description: 'a', qty: 'lots', unit_price: 1 }] })],
    ['invoice: unknown client', () => api.post('/invoices', { contact_id: 99999, items: [] })],
    ['expense: bad currency', () => api.post('/expenses', { vendor: 'v', amount: 100, currency: 'ZZZ' })],
    ['recurring: bad date', () => api.post('/recurring', { contact_id: US, description: 'd', amount: 100, next_date: 'soon' })],
    ['recurring: missing description', () => api.post('/recurring', { contact_id: US, amount: 100, next_date: '2026-01-01' })],
    ['settings: bad fx', () => api.put('/settings', { fx: { USD: 1, GBP: -1, EUR: 1 } })],
    ['settings: bad currency', () => api.put('/settings', { base_currency: 'BTC' })],
    ['settings: backup_keep 0', () => api.put('/settings', { backup_keep: 0 })],
    ['company: bad colour', () => api.put('/companies/1', { accent: 'red' })],
    ['company: tax 500%', () => api.put('/companies/1', { gb_tax_rate: 500 })],
    ['company: bad reminder days', () => api.put('/companies/1', { reminder_days: 'a,b' })],
    ['reports: junk year does not crash', async () => { const r = await api.get('/reports?year=%27%3B--'); assert.equal(r.status, 200); return { status: 400 }; }],
  ];
  for (const [name, fn] of cases) test(name, async () => assert.equal((await fn()).status, 400));
  test('missing records give 404 not silent ok', async () => {
    for (const [m, u] of [['put', '/contacts/99999'], ['del', '/contacts/99999'], ['del', '/projects/99999'], ['put', '/invoices/99999'], ['del', '/payments/99999'], ['post', '/invoices/99999/status']])
      assert.equal((await api[m](u, m === 'post' ? { status: 'sent' } : {})).status, 404, m + u);
  });
  test('text fields are length-limited', async () => assert.equal((await api.post('/contacts', { name: 'x'.repeat(5000) })).status, 400));
});

describe('payments & status logic', () => {
  test('partial → full payment marks paid; removing a payment reopens', async () => {
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: 4000 })).status, 200);
    assert.equal((await inv(id)).balance, 6000);
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: 6000 })).status, 200);
    let d = await inv(id); assert.equal(d.status, 'paid'); assert.equal(d.balance, 0);
    await api.del('/payments/' + d.payments[0].id);
    d = await inv(id); assert.equal(d.status, 'sent'); assert.equal(d.balance, 4000);
    assert.ok(d.events.some(e => e.type === 'payment_removed'));
  });
  test('overpayment is refused, even if the client claims method "stripe"', async () => {
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: 10001 })).status, 400);
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: 10001, method: 'stripe' })).status, 400);
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: -5 })).status, 400);
    assert.equal((await api.post(`/invoices/${id}/payments`, { amount: 100, date: '2026-99-99' })).status, 400);
  });
  test('editing a paid invoice upward reopens it; downward below paid keeps it paid', async () => {
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    await api.post(`/invoices/${id}/payments`, { amount: 10000 });
    assert.equal((await inv(id)).status, 'paid');
    await api.put('/invoices/' + id, { items: [{ description: 'Work', qty: 1, unit_price: 15000 }] });
    assert.equal((await inv(id)).status, 'sent');
    await api.put('/invoices/' + id, { items: [{ description: 'Work', qty: 1, unit_price: 10000 }] });
    assert.equal((await inv(id)).status, 'paid');
  });
  test('a payment on a draft is refused; editing after payment is logged', async () => {
    const d = await mkInvoice({ status: 'draft' });
    assert.equal((await api.post(`/invoices/${d}/payments`, { amount: 100 })).status, 400);
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    await api.post(`/invoices/${id}/payments`, { amount: 4000 });
    await api.put('/invoices/' + id, { items: [{ description: 'Work', qty: 1, unit_price: 12000 }] });
    assert.ok((await inv(id)).events.some(e => e.type === 'edited_after_payment'));
  });
  test('currency cannot change once paid against', async () => {
    const id = await mkInvoice({ status: 'sent' });
    await api.post(`/invoices/${id}/payments`, { amount: 100 });
    assert.equal((await api.put('/invoices/' + id, { currency: 'GBP' })).status, 400);
  });
  test('cannot record payments on void; cannot go back to draft with payments', async () => {
    const id = await mkInvoice({ status: 'sent' });
    await api.post(`/invoices/${id}/payments`, { amount: 100 });
    assert.equal((await api.post(`/invoices/${id}/status`, { status: 'draft' })).status, 400);
    const v = await mkInvoice({ status: 'sent' });
    await api.post(`/invoices/${v}/status`, { status: 'void' });
    assert.equal((await api.post(`/invoices/${v}/payments`, { amount: 100 })).status, 400);
  });
  test('duplicate invoice numbers give a friendly 400', async () => {
    const a = await mkInvoice(), b = await mkInvoice();
    const r = await api.put('/invoices/' + b, { number: (await inv(a)).number });
    assert.equal(r.status, 400); assert.match(r.data.error, /already used/);
  });
  test('only drafts can be deleted', async () => {
    const id = await mkInvoice({ status: 'sent' });
    assert.equal((await api.del('/invoices/' + id)).status, 400);
  });
  test('invoice numbers are sequential per company', async () => {
    const co2 = (await api.post('/companies', { name: 'Second Co', invoice_prefix: 'SC-', next_invoice_number: 50 })).data.id;
    const c = (await api.post('/contacts', { name: 'Other', company_id: co2, email: 'o@example.com' })).data.id;
    const a = await inv((await api.post('/invoices', { contact_id: c, items: [] })).data.id), b = await inv((await api.post('/invoices', { contact_id: c, items: [] })).data.id);
    assert.deepEqual([a.number, b.number], ['SC-000050', 'SC-000051']);   // padded to 6 digits by default
    assert.equal(a.company_id, co2);
  });
});

describe('time → invoice', () => {
  test('rate falls back project → client → system default; billed time is locked', async () => {
    await api.put('/settings', { default_rate: 12000 });
    const c = (await api.post('/contacts', { name: 'Rate Test', rate: 0 })).data.id;
    await api.put('/contacts/' + c, { rate: 0 });
    const p = (await api.post('/projects', { contact_id: c, name: 'P', rate: 0 })).data.id;
    const t = (await api.post('/time_entries', { project_id: p, hours: 2, description: 'x' })).data.id;
    const bill = await api.post(`/projects/${p}/bill-time`);
    assert.equal(bill.status, 200);
    const d = await inv(bill.data.id);
    assert.equal(d.items[0].unit_price, 12000);
    assert.equal((await api.put('/time_entries/' + t, { hours: 9 })).status, 400);
    assert.equal((await api.del('/time_entries/' + t)).status, 400);
    await api.post(`/invoices/${bill.data.id}/status`, { status: 'void' });     // voiding frees the time
    assert.equal((await api.put('/time_entries/' + t, { hours: 3 })).status, 200);
  });
  test('editing a draft built from time does not unbill the time', async () => {
    const c = (await api.post('/contacts', { name: 'Edit Draft' })).data.id;
    const p = (await api.post('/projects', { contact_id: c, name: 'P', rate: 10000 })).data.id;
    await api.post('/time_entries', { project_id: p, hours: 1 });
    const id = (await api.post(`/projects/${p}/bill-time`)).data.id;
    await api.put('/invoices/' + id, { notes: 'edited' });
    assert.equal((await api.post(`/projects/${p}/bill-time`)).status, 400, 'time must still be marked billed');
  });
});

describe('Stripe webhook', () => {
  const stripe = require('stripe')('sk_test_123');
  const send = (event, secret = 'whsec_test') => {
    const payload = JSON.stringify(event);
    const sig = stripe.webhooks.generateTestHeaderString({ payload, secret });
    return fetch(T.base + '/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, body: payload });
  };
  const ev = (id, amount, currency = 'usd', pi = 'pi_' + Math.random().toString(36).slice(2)) => ({ id: 'evt_' + pi, type: 'checkout.session.completed', data: { object: { id: 'cs_' + pi, payment_status: 'paid', amount_total: amount, currency, payment_intent: pi, metadata: { invoice_id: String(id) } } } });
  test('forged signature is rejected', async () => assert.equal((await send(ev(1, 100), 'whsec_wrong')).status, 400));
  test('valid event records payment once (idempotent on replay)', async () => {
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    const e = ev(id, 10000, 'usd', 'pi_replay');
    assert.equal((await send(e)).status, 200); assert.equal((await send(e)).status, 200);
    const d = await inv(id);
    assert.equal(d.payments.length, 1); assert.equal(d.status, 'paid');
  });
  test('wrong-currency payment is flagged, not applied', async () => {
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 });
    await send(ev(id, 10000, 'gbp'));
    const d = await inv(id);
    assert.equal(d.payments.length, 0); assert.ok(d.events.some(x => x.type === 'warning'));
  });
  test('unknown invoice id does not crash the webhook', async () => assert.equal((await send(ev(987654, 100))).status, 200));
  test('pay page: draft invoices are hidden from the public', async () => {
    const id = await mkInvoice(); const t = (await inv(id)).token;
    assert.equal((await fetch(`${T.base}/pay/${t}`)).status, 404);
    assert.equal((await fetch(`${T.base}/pay/${t}/pdf`)).status, 404);
    assert.equal((await fetch(`${T.base}/pay/not-a-token`)).status, 404);
  });
});

describe('quotes', () => {
  test('create → send → client accepts on public page → convert to invoice', async () => {
    const q = (await api.post('/quotes', { contact_id: GB, items: [{ description: 'Audit', qty: 2, unit_price: 50000 }] })).data.id;
    let d = (await api.get('/quotes/' + q)).data;
    assert.equal(d.currency, 'GBP'); assert.equal(d.total, 120000); assert.equal(d.status, 'draft');
    assert.equal((await fetch(`${T.base}/quote/${d.token}`)).status, 404, 'drafts are not public');
    const mails = T.smtp.messages.length;
    assert.equal((await api.post(`/quotes/${q}/email`, { to: 'gordon@example.co.uk' })).status, 200);
    assert.equal(T.smtp.messages.length, mails + 1);
    assert.equal((await api.get('/quotes/' + q)).data.status, 'sent');
    const page = await (await fetch(`${T.base}/quote/${d.token}`)).text();
    assert.match(page, /Audit/); assert.match(page, /Accept quote/);
    assert.ok((await api.get('/quotes/' + q)).data.viewed_at, 'viewing is recorded');
    const r = await fetch(`${T.base}/quote/${d.token}/respond`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=accept&name=Gordon+GB&note=Go+ahead' });
    assert.equal(r.status, 303);
    d = (await api.get('/quotes/' + q)).data;
    assert.equal(d.status, 'accepted'); assert.equal(d.response_name, 'Gordon GB');
    const again = await fetch(`${T.base}/quote/${d.token}/respond`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=decline&name=X' });
    assert.equal((await api.get('/quotes/' + q)).data.status, 'accepted', 'a second response cannot flip it');
    const c = await api.post(`/quotes/${q}/convert`, { create_project: true });
    assert.equal(c.status, 200);
    const i = await inv(c.data.id);
    assert.equal(i.status, 'draft'); assert.equal(i.total, 120000); assert.equal(i.tax_rate, 20); assert.ok(i.project_id);
    const dup = await api.post(`/quotes/${q}/convert`);
    assert.equal(dup.status, 409);
    assert.equal((await api.del('/quotes/' + q)).status, 400);
    assert.equal((await api.put('/quotes/' + q, { notes: 'x' })).status, 400);
  });
  test('expired quotes cannot be accepted', async () => {
    const q = (await api.post('/quotes', { contact_id: US, issue_date: daysAgo(60), valid_until: daysAgo(30), items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
    await api.post(`/quotes/${q}/status`, { status: 'sent' });
    const d = (await api.get('/quotes/' + q)).data; assert.equal(d.display_status, 'expired');
    const r = await fetch(`${T.base}/quote/${d.token}/respond`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'action=accept&name=A' });
    assert.equal(r.status, 409);
    assert.equal((await api.get('/quotes/' + q)).data.status, 'sent');
  });
  test('quote PDF is a real PDF', async () => {
    const q = (await api.post('/quotes', { contact_id: US, items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
    const r = await T.raw('GET', `/api/quotes/${q}/pdf`); const b = Buffer.from(await r.arrayBuffer());
    assert.equal(b.slice(0, 4).toString(), '%PDF');
  });
  test('quote numbers are per company and sequential', async () => {
    const a = (await api.get('/quotes/' + (await api.post('/quotes', { contact_id: US, items: [] })).data.id)).data.number;
    const b = (await api.get('/quotes/' + (await api.post('/quotes', { contact_id: US, items: [] })).data.id)).data.number;
    assert.equal(+b.replace(/\D/g, ''), +a.replace(/\D/g, '') + 1);
  });
});

describe('automatic reminders', () => {
  const overdue = async (over = {}) => mkInvoice({ issue_date: daysAgo(40), due_date: daysAgo(5), status: 'sent', ...over });
  test('off by default; on → one email with PDF; not repeated within 3 days; pause respected', async () => {
    const id = await overdue();
    let before = T.smtp.messages.length;
    assert.equal((await api.post('/reminders/run')).data.sent, 0, 'reminders are off until enabled');
    await api.put('/companies/1', { reminders_on: 1, reminder_days: '3,10' });
    await api.post('/reminders/run');
    const msgs = T.smtp.messages.slice(before).filter(m => /Reminder/i.test(m.raw));
    assert.ok(msgs.length >= 1, 'a reminder email was sent');
    assert.ok(msgs.some(m => /application\/pdf/.test(m.raw)), 'with the PDF attached');
    const d = await inv(id); assert.equal(d.events.filter(e => e.type === 'auto_reminder').length, 1);
    before = T.smtp.messages.length;
    assert.equal((await api.post('/reminders/run')).data.sent, 0, 'no second reminder within 3 days');
    assert.equal(T.smtp.messages.length, before);
    const paused = await overdue(); await api.put('/invoices/' + paused, { reminders_paused: 1 });
    await api.post('/reminders/run');
    assert.equal((await inv(paused)).events.filter(e => e.type === 'auto_reminder').length, 0);
    await api.put('/companies/1', { reminders_on: 0 });
  });
  test('not sent for paid, draft, not-yet-due, or clients without an email', async () => {
    await api.put('/companies/1', { reminders_on: 1, reminder_days: '1' });
    const noEmail = (await api.post('/contacts', { name: 'No Email' })).data.id;
    const ids = [await overdue({ status: 'draft' }), await mkInvoice({ issue_date: daysAgo(2), due_date: daysAgo(-10), status: 'sent' }), await overdue({ contact_id: noEmail })];
    const paid = await overdue(); await api.post(`/invoices/${paid}/payments`, { amount: 10000 }); ids.push(paid);
    await api.post('/reminders/run');
    for (const id of ids) assert.equal((await inv(id)).events.filter(e => e.type === 'auto_reminder').length, 0, 'invoice ' + id);
    await api.put('/companies/1', { reminders_on: 0 });
  });
});

describe('reminder before the due date', () => {
  test('off by default; goes once, in its own words, and does not use up a late reminder', async () => {
    const D = new (require('better-sqlite3'))(require('node:path').join(T.dir, 'crm.db'));
    const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), ev = async (id, t) => (await inv(id)).events.filter(e => e.type === t).length;
    const old = async over => { const id = await mkInvoice({ issue_date: day(-20), due_date: day(2), status: 'sent', ...over }); D.prepare("UPDATE invoice_events SET at=datetime('now','-10 days') WHERE invoice_id=?").run(id); return id; };
    const soon = await old(), later = await old({ due_date: day(9) }), draft = await old({ status: 'draft' }), paid = await old(), paused = await old(), fresh = await mkInvoice({ issue_date: day(-1), due_date: day(2), status: 'sent' });
    await api.post(`/invoices/${paid}/payments`, { amount: (await inv(paid)).total }); await api.put('/invoices/' + paused, { reminders_paused: 1 });
    await api.post('/reminders/run'); assert.equal(await ev(soon, 'early_reminder'), 0, 'off until chosen');
    assert.equal((await api.put('/companies/1', { remind_before: 99 })).status, 400); await api.put('/companies/1', { remind_before: 3 });
    const before = T.smtp.messages.length; await api.post('/reminders/run');
    assert.equal(await ev(soon, 'early_reminder'), 1); assert.equal(await ev(soon, 'auto_reminder'), 0);
    for (const id of [later, draft, paid, paused, fresh]) assert.equal(await ev(id, 'early_reminder'), 0, 'invoice ' + id);
    const m = T.smtp.messages.slice(before); assert.ok(m.some(x => /is due on/.test(x.raw)) && !m.some(x => /was due on/.test(x.raw)));
    D.prepare("UPDATE invoice_events SET at=datetime('now','-5 days') WHERE invoice_id=?").run(soon);
    await api.post('/reminders/run'); assert.equal(await ev(soon, 'early_reminder'), 1, 'once per invoice');
    assert.match((await api.get(`/invoices/${later}/email-draft?kind=reminder`)).data.body, /is due on/, 'a reminder you send early does not say it was due');
    await api.put('/companies/1', { remind_before: 0 }); D.close();
  });
});

describe('found while running a first month', () => {
  const line = [{ description: 'w', qty: 1, unit_price: 5000 }];
  test('the invoice email uses your own wording, and offers online payment only when there is some', async () => {
    const id = await mkInvoice({ tax_rate: 0 }), draft = async () => (await api.get(`/invoices/${id}/email-draft`)).data;
    assert.match((await draft()).body, /or pay online at the link/, 'cards are taken here');
    await api.put('/companies/1', { payment_url: '', email_subject: 'Bill {number}', email_body: 'Dear {first_name}, {amount}' }); const d = await draft(); assert.match(d.subject, /^Bill \S/); assert.match(d.body, /^Dear \S+, \$/);
    await api.put('/companies/1', { email_subject: '', email_body: '' }); assert.match((await api.get('/companies/email-wording')).data.email_subject, /\{number\}/);
  });
  test('a lead\'s next step is a follow-up, until it is done', async () => {
    const day = new Date().toISOString().slice(0, 10), before = (await api.get('/nav/badges')).data.tasks, id = (await api.post('/deals', { title: 'Fm lead', lead_first_name: 'Fm', next_step: 'Ring Fm', next_step_date: day })).data.id;
    const row = async () => (await api.get('/tasks')).data.rows.find(r => r.id === 'L' + id); assert.equal((await row()).bucket, 'today'); assert.equal((await api.get('/nav/badges')).data.tasks, before + 1); assert.ok((await api.get('/dashboard')).data.followups_due >= 1);
    await api.put('/deals/' + id, { next_step: '', next_step_date: '' }); assert.equal(await row(), undefined);
  });
  test('an accepted quote shows on the dashboard, and its project is named after the lead', async () => {
    const deal = (await api.post('/deals', { title: 'Fm cabling', contact_id: US })).data.id, q = (await api.post('/quotes', { contact_id: US, deal_id: deal, items: line })).data.id, n = (await api.get('/dashboard')).data.quotes_to_invoice;
    await api.post(`/quotes/${q}/status`, { status: 'sent' }); await api.post(`/quotes/${q}/status`, { status: 'accepted' }); assert.equal((await api.get('/dashboard')).data.quotes_to_invoice, n + 1);
    await api.post(`/quotes/${q}/convert`, { create_project: true }); assert.equal((await api.get('/dashboard')).data.quotes_to_invoice, n); assert.ok((await api.get('/projects')).data.some(p => p.name === 'Fm cabling'));
  });
  test('a client is not told their invoice is "sent"', async () => {
    const d = await inv(await mkInvoice({ status: 'sent', issue_date: '2031-01-01', due_date: '2031-02-01' })); assert.ok(!/>SENT</.test(await (await fetch(`${T.base}/pay/${d.token}`)).text()));
  });
});

describe('drafts that save themselves', () => {
  const line = [{ description: 'w', qty: 1, unit_price: 5000 }];
  for (const kind of ['invoice', 'quote']) test(`${kind}: an out-of-date or too-late save is refused, and the activity log stays short`, async () => {
    const id = (await api.post(`/${kind}s`, { contact_id: US, items: line, tax_rate: 0 })).data.id, one = async () => (await api.get(`/${kind}s/${id}`)).data, rev = (await one()).rev;
    assert.ok(rev); const a = await api.put(`/${kind}s/${id}`, { notes: 'one', items: line, autosave: 1, rev }); assert.equal(a.status, 200); assert.notEqual(a.data.rev, rev); assert.equal((await one()).rev, a.data.rev);
    for (const autosave of [0, 1]) { const r = await api.put(`/${kind}s/${id}`, { notes: 'stale', autosave, rev }); assert.equal(r.status, 409); assert.match(r.data.error, /another window/); }
    assert.equal((await one()).notes, 'one'); assert.equal((await api.put(`/${kind}s/${id}`, { notes: 'plain' })).status, 200, 'a save that names no version works as before');
    let now = (await one()).rev; for (const n of ['a', 'b', 'c']) now = (await api.put(`/${kind}s/${id}`, { notes: n, autosave: 1, rev: now })).data.rev;
    const log = (await api.get('/audit')).data.filter(x => x.action === 'PUT' && x.detail === `/${kind}s/${id}` && x.status === 200); assert.ok(log.length <= 2, String(log.length));
    await api.post(`/${kind}s/${id}/status`, { status: 'sent' }); const late = await api.put(`/${kind}s/${id}`, { notes: 'late', autosave: 1, rev: now }); assert.equal(late.status, 409); assert.match(late.data.error, /draft/); assert.equal((await one()).notes, 'c');
    assert.equal((await api.put(`/${kind}s/${id}`, { notes: 'on purpose', rev: now })).status, 200);
  });
});

describe('line dates, headings and PO number', () => {
  const items = [{ kind: 'section', description: 'Support', qty: 9, unit_price: 99999 }, { description: 'Reset MFA', qty: 1, unit_price: 15000, line_date: '2026-12-02' }, { kind: 'head', description: 'Projects' }, { description: 'Move', qty: 2, unit_price: 20000 }];
  test('headings are worth nothing, survive saving and copying, and stay out of exports and reports', async () => {
    const id = await mkInvoice({ items, po_number: 'PO-77', tax_rate: 0, status: 'sent', issue_date: '2031-02-03', due_date: '2031-03-03' }); let d = await inv(id);
    assert.equal(d.total, 55000); assert.equal(d.po_number, 'PO-77'); assert.deepEqual(d.items.map(i => i.kind), ['section', '', 'head', '']); assert.equal(d.items[1].line_date, '2026-12-02');
    const html = await (await fetch(`${T.base}/pay/${d.token}`)).text(); assert.match(html, /Support subtotal/); assert.ok(!/Projects subtotal/.test(html)); assert.match(html, /PO-77/); assert.match(html, /<th>Date<\/th>/);
    const csv = await (await T.raw('GET', '/api/accounting/export?format=xero&from=2031-02-01&to=2031-02-28')).text(); assert.match(csv, /Reset MFA/); assert.ok(!/Support|Projects/.test(csv), csv);
    assert.ok(!(await api.get('/reports?year=2031')).data.items.some(i => /Support|Projects/.test(i.name)));
    const copy = await inv((await api.post(`/invoices/${id}/duplicate`)).data.id); assert.equal(copy.total, 55000); assert.equal(copy.items[0].kind, 'section'); assert.equal(copy.items[1].line_date, '', 'old dates are not copied'); assert.equal(copy.po_number, '');
    assert.equal((await api.put('/invoices/' + id, { items })).data.revised, false, 'the same lines are not a change');
    assert.ok((await api.put('/invoices/' + id, { po_number: 'PO-78' })).data.revised, 'a new PO number on a sent invoice is recorded');
    assert.equal((await api.post('/invoices', { contact_id: US, items: [{ description: 'x', line_date: 'soon' }] })).status, 400);
  });
  test('a quote keeps them, and passes them to its invoice', async () => {
    const q = (await api.post('/quotes', { contact_id: US, items, tax_rate: 0 })).data.id, r = (await api.post(`/quotes/${q}/convert`, {})).data, d = await inv(r.id || r.invoice_id || r.ids[0]);
    assert.equal(d.total, 55000); assert.deepEqual(d.items.map(i => i.kind), ['section', '', 'head', '']); assert.equal(d.items[1].line_date, '2026-12-02');
  });
});

describe('recurring invoices', () => {
  const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  test('anchored to the start day (no month-end drift), capped catch-up, emails when auto-send', async () => {
    const r = await api.post('/recurring', { contact_id: US, description: 'Retainer', amount: 100000, interval: 'monthly', next_date: '2024-01-31', terms_days: 14, auto_send: 1 });
    assert.equal(r.status, 200);
    const before = T.smtp.messages.length;
    const run = await api.post('/recurring/run');
    assert.equal(run.data.created, 3, 'only the 3 most recent are created after a long gap');
    const mine = (await api.get('/invoices')).data.filter(i => i.contact_id === US && i.recurring_id === r.data.id).sort((a, b) => a.issue_date.localeCompare(b.issue_date));
    assert.equal(mine.length, 3);
    for (const i of mine) {
      const [y, m, d] = i.issue_date.split('-').map(Number);
      assert.equal(d, Math.min(31, lastDay(y, m - 1)), `${i.issue_date} must be the 31st or the month's last day`);
      assert.equal(i.status, 'sent');
    }
    assert.equal(T.smtp.messages.length, before + 3, 'auto-send really emails');
    assert.equal((await api.post('/recurring/run')).data.created, 0, 'second run creates nothing');
  });
  test('stray values cannot produce NaN dates', async () => {
    assert.equal((await api.post('/recurring', { contact_id: US, description: 'x', amount: 1, next_date: '2030-01-01', terms_days: 'abc' })).status, 400);
  });
});

describe('exports, backups, PDFs', () => {
  test('CSV neutralises spreadsheet formulas', async () => {
    await api.post('/contacts', { name: '=HYPERLINK("http://evil","x")', notes: '+1+1', company: '@SUM(A1)' });
    const csv = await (await T.raw('GET', '/api/export/contacts.csv')).text();
    assert.ok(!/(^|,|\n)=HYPERLINK/.test(csv)); assert.match(csv, /'=HYPERLINK/); assert.match(csv, /'@SUM/);
  });
  test('every export responds', async () => {
    for (const t of ['contacts', 'projects', 'time', 'invoices', 'invoice_lines', 'payments', 'expenses', 'activities']) assert.equal((await T.raw('GET', `/api/export/${t}.csv`)).status, 200, t);
    assert.equal((await T.raw('GET', '/api/export/nope.csv')).status, 404);
  });
  test('backup can be made, listed, downloaded; path traversal is refused', async () => {
    const b = (await api.post('/backups')).data.file;
    const dl = await T.raw('GET', '/api/backups/' + b); const buf = Buffer.from(await dl.arrayBuffer());
    assert.equal(buf.slice(0, 15).toString(), 'SQLite format 3');
    for (const evil of ['..%2Fserver.js', '..%2F..%2Fetc%2Fpasswd', 'crm-1.db']) assert.equal((await T.raw('GET', '/api/backups/' + evil)).status, 404, evil);
  });
  test('Unicode text switches the PDF to an embedded font; plain text keeps Helvetica', async () => {
    const c = (await api.post('/contacts', { name: 'Zażółć Gęślą', company: 'Łódź Sp. z o.o.', email: 'z@example.pl' })).data.id;
    const id = await mkInvoice({ contact_id: c, items: [{ description: 'Konsultacja — ₹ ελληνικά', qty: 1, unit_price: 100 }] });
    const uni = Buffer.from(await (await T.raw('GET', `/api/invoices/${id}/pdf`)).arrayBuffer());
    assert.equal(uni.slice(0, 4).toString(), '%PDF'); assert.ok(uni.includes('DejaVu'), 'embedded Unicode font');
    const plain = Buffer.from(await (await T.raw('GET', `/api/invoices/${await mkInvoice()}/pdf`)).arrayBuffer());
    assert.ok(!plain.includes('DejaVu'));
  });
  test('report builder: columns, filters, grouping, per-currency totals, saved reports, CSV', async () => {
    await mkInvoice({ contact_id: US }); await mkInvoice({ contact_id: GB, items: [{ description: 'UK', qty: 2, unit_price: 5000 }] });
    const d = enc => encodeURIComponent(JSON.stringify(enc));
    const flat = (await api.get('/reports/builder/run?d=' + d({ columns: ['number', 'total', 'bogus'] }))).data;
    assert.deepEqual(flat.def.columns, ['number', 'total']); assert.ok(flat.rows.length >= 2); assert.ok(flat.totals.length >= 1);
    const grouped = (await api.get('/reports/builder/run?d=' + d({ group_by: 'client' }))).data;
    assert.ok(grouped.groups.some(g => g.name === 'Gordon GB') && grouped.groups.every(g => g.currency && g.count >= 1));
    const gb = (await api.get('/reports/builder/run?d=' + d({ filters: { contact_id: String(GB) } }))).data;
    assert.ok(gb.rows.length >= 1 && gb.totals.length === 1, 'one currency, never mixed');
    assert.equal((await api.get('/reports/builder/run?d=' + d({ columns: [] }))).status, 400, 'needs at least one column');
    assert.equal((await api.get('/reports/builder/run?d=%7Bnope')).status, 400);
    const csv = await T.raw('GET', '/api/reports/builder/run.csv?d=' + d({ columns: ['number', 'total'] })); assert.equal(csv.status, 200); assert.match(await csv.text(), /Invoice,Total/);
    const sv = (await api.post('/reports/saved', { name: 'By client', def: { group_by: 'client' } })).data;
    assert.equal(sv.def.group_by, 'client');
    assert.equal((await api.put('/reports/saved/' + sv.id, { name: 'Renamed', def: { group_by: 'month' } })).data.name, 'Renamed');
    assert.ok((await api.get('/reports/saved')).data.some(r => r.id === sv.id && r.def.group_by === 'month'));
    assert.equal((await api.post('/reports/saved', { name: ' ', def: {} })).status, 400);
    await api.del('/reports/saved/' + sv.id); assert.ok(!(await api.get('/reports/saved')).data.some(r => r.id === sv.id));
  });
  test('vCard export: one, many, escaping, extra labelled points', async () => {
    const c = (await api.post('/contacts', { name: 'Ann; Lee, Jr', email: 'ann@example.com', phone: '+1 555 0100', notes: 'Line1\nLine2', points: [{ kind: 'email', label: 'Accounts', value: 'ap@example.com' }, { kind: 'phone', label: 'Mobile', value: '+1 555 0111' }] })).data.id;
    const one = await T.raw('GET', `/api/contacts/${c}/vcard.vcf`); assert.equal(one.status, 200);
    assert.match(one.headers.get('content-type'), /text\/vcard/);
    const txt = (await one.text()).replace(/\r\n /g, '');
    assert.match(txt, /^BEGIN:VCARD\r\nVERSION:3\.0/); assert.match(txt, /FN:Ann\\; Lee\\, Jr/); assert.match(txt, /NOTE:Line1\\nLine2/);
    assert.match(txt, /EMAIL[^:]*:ap@example\.com/); assert.match(txt, /TEL;TYPE=CELL[^:]*:\+1 555 0111/); assert.match(txt, /X-LABEL=Accounts/);
    const all = await (await T.raw('GET', '/api/contacts/vcards.vcf')).text(); assert.ok((all.match(/BEGIN:VCARD/g) || []).length > 1);
    assert.equal((await api.get('/contacts/999999/vcard.vcf')).status, 404);
    const oid = (await api.post('/organizations', { name: 'Acme, Inc', phone: '+1 555 0199' })).data.id;
    const ot = await (await T.raw('GET', `/api/organizations/${oid}/vcard.vcf`)).text(); assert.match(ot, /X-ABShowAs:COMPANY/); assert.match(ot, /FN:Acme\\, Inc/); assert.match(ot, /TEL;TYPE=WORK:\+1 555 0199/);
    await api.put(`/organizations/${oid}`, { points: [{ kind: 'phone', label: 'Mobile', value: '+1 555 0177' }, { kind: 'email', label: 'Home', value: 'h@acme.example' }] });
    const ot2 = await (await T.raw('GET', `/api/organizations/${oid}/vcard.vcf`)).text(); assert.match(ot2, /TEL;TYPE=CELL:\+1 555 0177/); assert.match(ot2, /EMAIL;TYPE=INTERNET,HOME:h@acme\.example/);
    assert.equal((await api.post(`/contacts/${c}/vcard/email`, { to: '' })).status, 400);
  });
  test('invoice layout: saved per company, validated, drawn in the PDF, preview works', async () => {
    const co = (await api.get('/companies')).data[0];
    const prev = async l => { const r = await T.raw('GET', `/api/companies/${co.id}/layout-preview.pdf` + (l ? '?l=' + encodeURIComponent(JSON.stringify(l)) : '')); assert.equal(r.status, 200); return Buffer.from(await r.arrayBuffer()); };
    const std = await prev(); assert.equal(std.slice(0, 4).toString(), '%PDF');
    const letter = await prev({ paper: 'LETTER', style: 'minimal', density: 'compact', show_qty: false, show_rate: false, show_bank: false, titles: { invoice: 'Tax invoice' }, labels: { amount: 'Total price' } });
    assert.equal(letter.slice(0, 4).toString(), '%PDF'); assert.notDeepEqual(std, letter);
    assert.equal((await T.raw('GET', `/api/companies/${co.id}/layout-preview.pdf?l=%7Bnope`)).status, 400);
    const saved = await api.put('/companies/' + co.id, { invoice_layout: JSON.stringify({ paper: 'bogus', titles: { invoice: 'Tax invoice\nX'.repeat(20) }, show_logo: 'yes' }) }); assert.equal(saved.status, 200);
    const back = (await api.get('/companies')).data.find(c => c.id === co.id), l = JSON.parse(back.invoice_layout);
    assert.equal(l.paper, 'A4', 'unknown paper falls back'); assert.equal(l.show_logo, true, 'non-boolean ignored'); assert.ok(l.titles.invoice.length <= 30 && !/\n/.test(l.titles.invoice));
    const id = await mkInvoice(); const pdf = await T.raw('GET', `/api/invoices/${id}/pdf`); assert.equal(pdf.status, 200);
    assert.equal((await api.put('/companies/' + co.id, { invoice_layout: 'not json' })).status, 400);
    await api.put('/companies/' + co.id, { invoice_layout: '' });
  });
  test('invoice layout also shapes the client web page', async () => {
    const co = (await api.get('/companies')).data[0], id = await mkInvoice(); await api.post(`/invoices/${id}/status`, { status: 'sent' });
    const tok = (await api.get('/invoices/' + id)).data.token;
    const page = async () => await (await T.raw('GET', '/pay/' + tok)).text();
    let h = await page(); assert.match(h, /INVOICE/); assert.match(h, />Qty</);
    await api.put('/companies/' + co.id, { invoice_layout: JSON.stringify({ show_qty: false, show_rate: false, titles: { invoice: 'Tax invoice' }, labels: { balance_due: 'Please pay', amount: 'Price' } }) });
    h = await page(); assert.match(h, /TAX INVOICE/); assert.doesNotMatch(h, />Qty</); assert.doesNotMatch(h, />Rate</); assert.match(h, /Please pay/); assert.match(h, />Price</);
    await api.put('/companies/' + co.id, { invoice_layout: '' });
  });
  test('a person carries a money timeline: invoice events, payments, quotes and credit notes, newest first', async () => {
    const c = (await api.post('/contacts', { name: 'Tim Line', country: 'US', email: 'tim@line.example' })).data.id;
    const id = await mkInvoice({ contact_id: c }); await api.post(`/invoices/${id}/status`, { status: 'sent' });
    await api.post(`/invoices/${id}/payments`, { amount: 4000, method: 'bank', reference: 'tl-1' });
    const q = (await api.post('/quotes', { contact_id: c, items: [{ description: 'Plan', qty: 1, unit_price: 50000 }] })).data.id;
    const m = (await api.get('/contacts/' + c)).data.money;
    assert.ok(m.some(x => x.kind === 'invoice' && /payment received/.test(x.text) && x.good), 'payment');
    assert.ok(m.some(x => x.kind === 'invoice' && /marked as sent/.test(x.text)), 'sent');
    assert.ok(m.some(x => x.kind === 'quote' && x.href === '#/quote/' + q), 'quote');
    assert.ok(m.every((x, i) => !i || String(m[i - 1].at) >= String(x.at)), 'newest first');
  });
  test('statement PDF and search work', async () => {
    const r = await T.raw('GET', `/api/contacts/${US}/statement.pdf`); assert.equal(r.status, 200);
    const s = await api.get('/search?q=' + encodeURIComponent("%'; DROP TABLE contacts;--")); assert.equal(s.status, 200);
    assert.ok((await api.get('/contacts')).data.length > 0, 'contacts table survived');
  });
});

describe('scoping & deletes', () => {
  test('company switcher scopes lists; company delete is blocked while in use', async () => {
    const co = (await api.post('/companies', { name: 'Scoped Co' })).data.id;
    const c = (await api.post('/contacts', { name: 'Scoped Client', company_id: co })).data.id;
    assert.ok((await api.get('/contacts?company=' + co)).data.every(x => x.company_id === co));
    assert.ok(!(await api.get('/contacts?company=1')).data.some(x => x.id === c));
    assert.equal((await api.del('/companies/' + co)).status, 400);
    await api.post('/expenses', { company_id: co, vendor: 'v', amount: 100, currency: 'USD' });
    await api.del('/contacts/' + c);
    assert.equal((await api.del('/companies/' + co)).status, 400, 'expenses also block deletion');
  });
  test('client with invoices cannot be deleted; empty client can (with its notes)', async () => {
    assert.equal((await api.del('/contacts/' + US)).status, 400);
    const c = (await api.post('/contacts', { name: 'Disposable' })).data.id;
    await api.post('/activities', { contact_id: c, text: 'n' });
    assert.equal((await api.del('/contacts/' + c)).status, 200);
  });
  test('reports and dashboard respond and are consistent', async () => {
    assert.equal((await api.get('/dashboard')).status, 200);
    const r = await api.get('/reports'); assert.equal(r.status, 200); assert.equal(r.data.months.length, 12);
  });
});

describe('smart line-item suggestions', () => {
  test('saved items first, then this client, then everything else; prices come along', async () => {
    const a = (await api.post('/contacts', { name: 'Sugg A' })).data.id, b = (await api.post('/contacts', { name: 'Sugg B' })).data.id;
    await api.post('/invoices', { contact_id: a, items: [{ description: 'Zeta onsite visit', qty: 1, unit_price: 25000 }] });
    await api.post('/invoices', { contact_id: b, items: [{ description: 'Alpha M365 admin', qty: 1, unit_price: 15000 }] });
    await api.post('/catalog', { description: 'Saved retainer', unit_price: 90000 });
    await api.post('/catalog', { description: 'saved RETAINER', unit_price: 95000 });      // same item (case-insensitive) just updates the price
    const list = (await api.get('/item-suggestions?contact_id=' + a)).data;
    const names = list.map(x => x.description);
    assert.equal(names.filter(n => /saved retainer/i.test(n)).length, 1);
    assert.equal(list.find(x => /saved retainer/i.test(x.description)).unit_price, 95000);
    assert.ok(names.indexOf('Saved retainer') < names.indexOf('Zeta onsite visit'));
    assert.ok(names.indexOf('Zeta onsite visit') < names.indexOf('Alpha M365 admin'), "this client's items rank above other clients'");
    assert.equal(list.find(x => x.description === 'Alpha M365 admin').unit_price, 15000);
    const id = (await api.get('/catalog')).data.find(x => /saved retainer/i.test(x.description)).id;
    assert.equal((await api.del('/catalog/' + id)).status, 200);
  });
});

describe('HTML emails', () => {
  const qp = raw => raw.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  test('invoice email is multipart with text and styled HTML, escaped, with a pay button; company can opt out', async () => {
    const co = (await api.get('/companies')).data[0].id;
    const id = await mkInvoice({ status: 'sent', tax_rate: 0 }); const n0 = (T.smtp || { messages: [] }).messages.length;
    const send = body => api.post(`/invoices/${id}/email`, { to: 'client@example.com', subject: 'Hi', body });
    assert.equal((await send('Hello <script>alert(1)</script> & thanks\n\nSecond paragraph')).status, 200);
    const m = T.smtp.messages.at(-1), raw = qp(m.raw);
    assert.match(raw, /multipart\/alternative/); assert.match(raw, /text\/plain/); assert.match(raw, /text\/html/);
    const html = raw.slice(raw.indexOf('<!doctype html>'), raw.indexOf('</html>'));
    assert.ok(html.includes('&lt;script&gt;') && !html.includes('<script>'), 'user text is escaped');
    assert.ok(html.includes('View and pay invoice') && html.includes('/pay/'), 'has the button'); assert.equal((html.match(/<div style="margin:0 0 16px">/g) || []).length, 2, 'blank line = new paragraph');
    await api.put('/companies/' + co, { email_html: 0 });
    assert.equal((await send('Plain only')).status, 200);
    const raw2 = qp(T.smtp.messages.at(-1).raw); assert.doesNotMatch(raw2, /text\/html/); assert.match(raw2, /Plain only/);
    await api.put('/companies/' + co, { email_html: 1 });
  });
});
