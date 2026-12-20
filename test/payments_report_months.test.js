// The payments report lists every month in the period. A period ending in December 9999 used to loop forever
// (the next month printed as '+010000') and take the server down; years under 100 were read as 19xx.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T;
before(async () => { T = await boot({ smtp: false }); await T.login(); });
after(() => T.close());

test('a period ending in December 9999 answers, with one row per month', async () => {
  const r = await T.api.get('/reports/payments?from=9999-11-01&to=9999-12-31');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.by_month.map(m => m.month), ['9999-11', '9999-12']);
});

test('early years keep their own months', async () => {
  const r = await T.api.get('/reports/payments?from=0050-12-01&to=0051-01-31');
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.by_month.map(m => m.month), ['0050-12', '0051-01']);
});

test('an ordinary year still lists 12 months', async () => {
  const r = await T.api.get('/reports/payments?from=2026-01-01&to=2026-12-31');
  assert.equal(r.data.by_month.length, 12);
  assert.equal(r.data.by_month[11].month, '2026-12');
});
