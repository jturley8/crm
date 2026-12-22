// A card payment the CRM can't save must be answered with an error, so Stripe sends it again. It used to answer 200 and the payment was lost.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const Database = require('better-sqlite3');
const stripe = require('stripe')('sk_test_123');
const { boot } = require('./helpers');
let T, api, db, cid;
before(async () => { T = await boot({ smtp: false, stripe: true }); api = T.api; await T.login(); db = new Database(path.join(T.dir, 'crm.db')); cid = (await api.post('/contacts', { name: 'Card Client' })).data.id; });
after(() => { db.close(); T.close(); });
const invoice = async () => (await api.post('/invoices', { contact_id: cid, status: 'sent', tax_rate: 0, items: [{ description: 'Work', qty: 1, unit_price: 10000 }] })).data.id;
const pay = async (id, ref, amount = 10000) => {
  const cur = db.prepare('SELECT currency c FROM invoices WHERE id=?').get(id)?.c || 'USD';
  const payload = JSON.stringify({ id: 'evt_' + ref, object: 'event', type: 'checkout.session.completed', data: { object: { id: 'cs_' + ref, object: 'checkout.session', payment_status: 'paid', amount_total: amount, currency: cur.toLowerCase(), payment_intent: 'pi_' + ref, metadata: { invoice_id: String(id) } } } });
  return (await fetch(T.base + '/stripe/webhook', { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' }) }, body: payload })).status;
};
const get = async id => (await api.get('/invoices/' + id)).data;
const failOn = (table, fn) => { db.exec(`CREATE TRIGGER boom BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT,'simulated failure'); END`); return fn().finally(() => db.exec('DROP TRIGGER boom')); };

test('a payment that cannot be saved is refused, and the retry records it once', async () => {
  const id = await invoice();
  assert.equal(await failOn('payments', () => pay(id, 'a')), 500);
  assert.equal((await get(id)).balance, 10000);
  assert.equal(await pay(id, 'a'), 200); assert.equal(await pay(id, 'a'), 200);
  const i = await get(id); assert.equal(i.status, 'paid'); assert.equal(i.paid, 10000);
});

test('a failure halfway leaves nothing behind, so the retry also keeps the overpaid part as credit', async () => {
  const id = await invoice();
  assert.equal(await failOn('client_credit', () => pay(id, 'b', 12000)), 500);
  assert.equal((await get(id)).paid, 0);
  assert.equal(await pay(id, 'b', 12000), 200);
  assert.equal((await get(id)).status, 'paid');
  assert.equal(db.prepare('SELECT SUM(amount) n FROM client_credit WHERE invoice_id=?').get(id).n, 2000);
});

test('a payment for a void invoice is not retried, and the invoice shows a warning', async () => {
  const id = await invoice(); db.prepare("UPDATE invoices SET status='void' WHERE id=?").run(id);
  assert.equal(await pay(id, 'c'), 200);
  assert.match(db.prepare("SELECT detail d FROM invoice_events WHERE invoice_id=? AND type='warning'").get(id).d, /100\.00 .* NOT recorded/);
});

test('a payment for an invoice that no longer exists is not retried', async () => assert.equal(await pay(987654, 'd'), 200));
