// Every route the server has, found from the router itself (so a new one can't be forgotten):
//   signed out            → nothing under /api answers with data (only the sign-in and public routes work)
//   a user with no access → every route is refused, except the few that are anyone's (their own account, the version…)
//   a view-only user      → no route that writes works
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, admin, routes;
const PW = 'a-long-test-password';
// open to anyone signed in, whatever their group: their own account and sign-in, the app's version and badges, files they
// were given a link to, companies (names and logos on every screen), and checks that only answer about the caller
const ANYONE = /^\/(account(\/|$)|me$|about$|nav\/badges$|files(\/|$)|import\/rows$|assistant(\/|$)|phone\/format$|companies$|companies\/\d+$|custom-fields$|lists$|lists\/|logout$|password$|settings$|search$)/;   // settings: the business defaults every screen needs (secrets stripped, checked below); search: results filtered by access (checked below)
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); admin = T.getCookie();
  await api.post('/contacts', { name: 'Matrix Person', email: 'matrix@x.test' });
  const fs = require('fs'), path = require('path');          // every route as written in the server files (the same way the fuzz test finds them)
  const src = ['server.js', ...['routes', 'lib'].flatMap(d => fs.readdirSync(path.join(__dirname, '..', d)).filter(f => f.endsWith('.js')).map(f => d + '/' + f))].map(f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  routes = [...new Set([...src.matchAll(/\bapi\.(get|post|put|delete)\('([^']+)'/g)].map(m => m[1] + ' ' + m[2]))].map(x => x.split(' '));
  for (const t of ['contacts', 'projects', 'time_entries', 'activities', 'expenses', 'recurring']) for (const m of ['post', 'put', 'delete', 'get']) routes.push([m, '/' + t + (m === 'post' ? '' : '/:id')]);   // made in a loop in records.js
  assert.ok(routes.length > 150, 'found the routes: ' + routes.length);
});
after(() => T.close());
const concrete = p => p.replace(/:(\w+)\??/g, (_, k) => (/name|kind|type|file|token|provider|area/.test(k) ? 'x' : '1'));
const call = (m, p) => api[m === 'delete' ? 'del' : m]('/' + concrete(p).replace(/^\//, ''), m === 'get' || m === 'delete' ? undefined : {});
const asUser = async (name, perms) => {
  T.setCookie(admin);
  const gid = (await api.post('/groups', { name, perms })).data.id;
  assert.equal((await api.post('/users', { email: name, name, password: PW, group_id: gid })).status, 200);
  T.setCookie(''); const r = await T.call('POST', '/api/login', { email: name, password: PW }, { auth: false });
  T.setCookie((r.headers.get('set-cookie') || '').split(';')[0]);
};

test('signed out: no route under /api gives anything away', async () => {
  T.setCookie('');
  const leaks = [];
  for (const [m, p] of routes) { const r = await call(m, p); if (r.status < 400) leaks.push(`${m.toUpperCase()} ${p} → ${r.status}`); }
  T.setCookie(admin);
  assert.deepEqual(leaks, []);
});

test('a user whose group has no access is refused everywhere but their own account', async () => {
  await asUser('nobody', {});
  const leaks = [];
  for (const [m, p] of routes) {
    if (ANYONE.test(p) || /^\/logout$/.test(p)) continue;
    const r = await call(m, p);
    if (r.status < 400 || (r.status !== 403 && r.status !== 401 && m === 'get' && r.status !== 404)) if (r.status < 400) leaks.push(`${m.toUpperCase()} ${p} → ${r.status}`);
  }
  const s = (await api.get('/settings')).data, secret = Object.keys(s).filter(k => /hash|token|secret|refresh|_pw|feeds|_key$|mailsync_state/.test(k));
  assert.deepEqual(secret, [], 'no secrets in settings');
  assert.deepEqual((await api.get('/search?q=Matrix')).data, [], 'search finds nothing this user may not see');
  T.setCookie(admin);
  assert.deepEqual(leaks, []);
});

test('a view-only user can write nothing', async () => {
  await asUser('looker', Object.fromEntries(['contacts', 'projects', 'time', 'quotes', 'invoices', 'expenses', 'recurring', 'reports', 'companies', 'settings', 'data', 'users'].map(a => [a, 'view'])));
  const leaks = [];
  for (const [m, p] of routes) {
    if (m === 'get' || ANYONE.test(p)) continue;
    // reading actions sent by POST: previews, counts, searches and checks that change nothing
    if (/(preview|\/check$|similar|\/count$|search|\/options$|render|validate|test$|format$)/.test(p)) continue;
    const r = await call(m, p);
    if (r.status < 400) leaks.push(`${m.toUpperCase()} ${p} → ${r.status}`);
  }
  T.setCookie(admin);
  assert.deepEqual(leaks, []);
});
