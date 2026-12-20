// Odd input to recent routes must come back as a plain 400 (or be ignored), never a 500.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, cid;
before(async () => { T = await boot({ smtp: false }); await T.login(); cid = (await T.api.post('/contacts', { name: 'Odd Input', email: 'odd@x.test' })).data.id; });
after(() => T.close());

test('Find: null, built-in names and huge day counts', async () => {
  for (const d of ['null', '[]', { entity: 'toString' }, { entity: 'people', columns: ['constructor'] },
    { entity: 'people', search: { rules: [{ field: 'constructor', op: 'eq' }] } },
    { entity: 'people', search: { rules: [{ field: 'created', op: 'last_days', value: '1e20' }] } }]) {
    const q = encodeURIComponent(typeof d === 'string' ? d : JSON.stringify(d));
    for (const p of ['run', 'count', 'ids']) { const r = await T.api.get(`/find/${p}?d=${q}`); assert.ok(r.status < 500, `${p} ${JSON.stringify(d)} → ${r.status} ${JSON.stringify(r.data)}`); }
  }
  assert.ok((await T.api.post('/find/saved', { name: 'x', def: null })).status < 500);
});

test('Find still works for a normal search', async () => {
  const d = encodeURIComponent(JSON.stringify({ entity: 'people', search: { rules: [{ field: 'name', op: 'contains', value: 'odd' }] } }));
  const r = await T.api.get('/find/run?d=' + d);
  assert.equal(r.status, 200); assert.equal(r.data.count, 1);
});

test('receive a payment with a null allocation', async () => {
  const r = await T.api.post('/payments/receive', { contact_id: cid, amount: 100, allocations: [null] });
  assert.ok(r.status < 500, JSON.stringify(r.data));
});

test('a body with its own toString key', async () => {
  for (const [u, b, auth] of [['/time/suggestions/dismiss', { keys: [{ toString: 1 }] }, true], ['/hour-blocks', { contact_id: { toString: 1 } }, true],
    ['/password/forgot', { email: { toString: 1 } }, false], ['/login/passkey', { id: { toString: 1 } }, false]]) {
    const r = await T.api.post(u, b, { auth }); assert.ok(r.status < 500, `${u} → ${r.status} ${JSON.stringify(r.data)}`);
  }
});

test('null entries in custom fields and email templates', async () => {
  assert.ok((await T.api.put('/custom-fields', { fields: [null] })).status < 500);
  assert.ok((await T.api.put('/email-templates', { templates: [null] })).status < 500);
});
