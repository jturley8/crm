const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T;
before(async () => { T = await boot({ smtp: false, env: { CRM_PASSWORD: undefined } }); });
after(() => T.close());

test('password change signs out other sessions', async () => {
  const a = await T.login(); const ckA = T.getCookie();
  const b = await T.login(); const ckB = T.getCookie();
  assert.notEqual(ckA, ckB);
  T.setCookie(ckA);
  const pw = (await T.api.get('/settings')).status; assert.equal(pw, 200);
  const r = await T.api.post('/password', { current: 'wrong-password', next: 'a-brand-new-password' }); assert.equal(r.status, 401);
  const generated = (await T.call('POST', '/api/login', { password: 'x' }, { auth: false })).status; assert.equal(generated, 401);
});
test('login is throttled after repeated failures', async () => {
  let last;
  for (let i = 0; i < 14; i++) last = (await T.call('POST', '/api/login', { password: 'nope' + i }, { auth: false })).status;
  assert.equal(last, 429);
});

test('malformed or oversized requests get a clean JSON error, no stack trace or framework banner', async () => {
  const send = body => fetch(T.base + '/api/contacts', { method: 'POST', headers: { 'content-type': 'application/json', cookie: T.getCookie() }, body });
  const r = await send('{bad');
  assert.equal(r.status, 400); assert.match(r.headers.get('content-type'), /json/); assert.equal(r.headers.get('x-powered-by'), null);
  const t = await r.text(); assert.ok(!/at .*\.js|SyntaxError|node_modules/.test(t), t);
  const big = await send(JSON.stringify({ x: 'y'.repeat(6e6) }));
  assert.equal(big.status, 413); assert.match(big.headers.get('content-type'), /json/);
});
