const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C, I1, I2;
const parse = t => { const [h, ...r] = t.replace(/^﻿/, '').split('\r\n').map(l => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).slice(0, -1).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'))); return r.map(x => Object.fromEntries(h.map((k, i) => [k, x[i]]))); };
const get = async q => { const r = await T.raw('GET', '/api/accounting/export?' + new URLSearchParams(q)); return { status: r.status, text: await r.text(), name: r.headers.get('content-disposition') }; };
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login();
  C = (await api.post('/contacts', { name: 'Ann Acct', company: 'Ledger Ltd', email: 'ann@ledger.test', currency: 'GBP', country: 'GB', city: 'London' })).data.id;
  I1 = (await api.post('/invoices', { contact_id: C, issue_date: '2026-11-05', due_date: '2026-12-05', tax_rate: 20, tax_label: 'VAT', discount_pct: 5, status: 'sent',
    items: [{ description: 'Design', qty: 10, unit_price: 10000, disc_pct: 10 }, { description: 'Hosting', qty: 2, unit_price: 2500 }, { description: 'Postage', qty: 1, unit_price: 2000, notax: true }] })).data.id;
  I2 = (await api.post('/invoices', { contact_id: C, issue_date: '2026-11-20', status: 'sent', items: [{ description: 'Support', qty: 1.5, unit_price: 8000 }] })).data.id;
  await api.post('/invoices', { contact_id: C, issue_date: '2026-11-21', items: [{ description: 'Draft only', qty: 1, unit_price: 100 }] });
  await api.post(`/invoices/${I2}/payments`, { amount: 12000, date: '2026-11-25', method: 'bank', reference: 'BACS 991' });
  await api.post(`/invoices/${I2}/credit-notes`, { items: [{ description: 'Goodwill', qty: 1, unit_price: 1000 }], date: '2026-11-26' });
});
after(() => T.close());

test('Xero file: one row per line, exact net amounts, tax types, credit notes negative, drafts left out', async () => {
  const r = await get({ format: 'xero', from: '2026-11-01', to: '2026-11-30', datefmt: 'dmy', account: '200', tax_yes: '20% (VAT on Income)', tax_no: 'No VAT' });
  assert.equal(r.status, 200); assert.match(r.name, /xero-invoices-2026-11-01-to-2026-11-30\.csv/);
  const rows = parse(r.text), inv1 = (await api.get('/invoices/' + I1)).data;
  const mine = rows.filter(x => x['*InvoiceNumber'] === inv1.number);
  assert.equal(mine.length, 3); assert.equal(mine[0]['*ContactName'], 'Ledger Ltd'); assert.equal(mine[0]['*InvoiceDate'], '05/11/2026'); assert.equal(mine[0].POCity, 'London');
  const sum = mine.reduce((n, x) => n + Math.round(+x['*Quantity'] * +x['*UnitAmount'] * 100), 0); assert.equal(sum, inv1.net, 'adds up to the invoice after discounts');
  assert.equal(mine[2]['*TaxType'], 'No VAT'); assert.equal(mine[0]['*TaxType'], '20% (VAT on Income)'); assert.equal(mine[0]['*AccountCode'], '200');
  assert.match(mine[0]['*Description'], /after discount/);
  assert.ok(!rows.some(x => /Draft only/.test(x['*Description'])));
  const cn = rows.find(x => /^CN/.test(x['*InvoiceNumber']) || /Credit for/.test(x.Reference)); assert.ok(cn); assert.equal(+cn['*Quantity'], -1);
  assert.equal((await api.get('/accounting/prefs')).data.tax_yes, '20% (VAT on Income)', 'settings remembered');
});

test('QuickBooks file and payments list', async () => {
  const rows = parse((await get({ format: 'quickbooks', from: '2026-11-01', to: '2026-11-30', datefmt: 'mdy' })).text);
  const two = rows.filter(x => x.InvoiceNo === (rows.at(-1).InvoiceNo)); assert.equal(two[0].ItemQuantity, '1.5'); assert.equal(two[0].ItemRate, '80.00'); assert.equal(two[0].ItemAmount, '120.00');
  assert.equal(rows[0].InvoiceDate, '11/05/2026'); assert.ok(rows.every(x => +x.ItemAmount >= 0), 'no negative lines for QuickBooks');
  assert.equal(rows.find(x => /^Postage/.test(x.ItemDescription)).Taxable, 'N');
  const pays = parse((await get({ format: 'payments', from: '2026-11-01', to: '2026-11-30', datefmt: 'iso' })).text);
  assert.equal(pays.length, 1); assert.equal(pays[0].Amount, '120.00'); assert.equal(pays[0].Reference, 'BACS 991'); assert.equal(pays[0].Date, '2026-11-25');
  assert.equal((await get({ format: 'nope' })).status, 400);
  const pv = (await api.get('/accounting/export?format=xero&from=2026-11-01&to=2026-11-30&preview=1')).data; assert.equal(pv.documents, 3);
});
