const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const { boot } = require('./helpers');
let T;
before(async () => { T = await boot({ smtp: false }); await T.login(); await T.api.post('/contacts', { name: 'A', email: 'a@b.co' }); });
after(() => T.close());
const src = fs.readFileSync(__dirname + '/../server.js', 'utf8');
const routes = [...src.matchAll(/api\.(get|post|put|delete)\('([^']+)'/g)].map(m => [m[1], m[2]]).filter(([m, p]) => !/logout|login|backups|export|reminders|integrations\/(stripe|test)|setup-status\/dismiss|2fa|revoke|users\/:id$|^\/password$|^\/account\/sessions/.test(p) || m === 'get');
const bodies = [undefined, {}, [], 'x', null, { id: 'x', name: 5, amount: 'abc', items: 'no', status: {}, contact_id: 'zzz', company_id: -1 }, { items: [null, 1, { qty: 'a' }], currency: 'XXX', date: 'nope' }, { name: 'x'.repeat(100000) }, JSON.parse('{"__proto__":{"admin":1},"constructor":{"prototype":{"x":1}}}')];
test('no route returns 5xx for malformed input (' + routes.length + ' routes)', async () => {
  const bad = [];
  for (const [m, p] of routes) for (const id of ['1', 'abc', '-5', '99999999999999999999']) for (const b of (m === 'get' || m === 'delete') ? [undefined] : bodies) {
    const url = '/api' + p.replace(/:\w+/g, id) + (m === 'get' ? '?limit=zz&before=%00&q=%25&company=x&year=abc&status=%27' : '');
    let r; try { r = await fetch(T.base + url, { method: m.toUpperCase(), headers: { 'content-type': 'application/json', cookie: T.getCookie() }, body: b === undefined ? undefined : (typeof b === 'string' ? b : JSON.stringify(b)) }); } catch (e) { bad.push(`${m} ${url} threw ${e.message}`); continue; }
    if (r.status >= 500) bad.push(`${m} ${url} ${JSON.stringify(b)?.slice(0, 60)} -> ${r.status}`);
  }
  assert.deepEqual(bad.slice(0, 15), []);
});
