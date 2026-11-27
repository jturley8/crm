const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const feed = async url => T.raw('GET', new URL(url).pathname);

test('calendar feeds: off by default, one private link per company plus one for everything, scoped correctly', async () => {
  let l = (await api.get('/calendar/links')).data; assert.equal(l.all, ''); assert.ok(l.companies.every(c => c.url === ''));
  assert.equal((await T.raw('GET', '/calendar/anything.ics')).status, 404);
  const c1 = l.companies[0].id, c2 = (await api.post('/companies', { name: 'Second Co' })).data.id;
  const id1 = (await api.post('/deals', { company_id: c1, lead_name: 'Cal, Test; Co', lead_email: 'c@t.example', next_step: 'Call; back, soon', next_step_date: '2026-12-02' })).data.id;
  await api.post('/activities', { deal_id: id1, type: 'note', text: 'Send the proposal', date: '2026-11-26', due_date: '2026-12-01' });
  await api.post('/deals', { company_id: c2, lead_name: 'Other Person', next_step: 'Other thing', next_step_date: '2026-12-03' });
  const u1 = (await api.post('/calendar/set', { company_id: c1, on: 1 })).data.url, u2 = (await api.post('/calendar/set', { company_id: c2, on: 1 })).data.url, ua = (await api.post('/calendar/set', { company_id: 'all', on: 1 })).data.url;
  assert.match(u1, /\/calendar\/[\w-]{20,}\.ics$/); assert.notEqual(u1, u2);
  const b1 = await (await feed(u1)).text(), b2 = await (await feed(u2)).text(), ba = await (await feed(ua)).text();
  assert.match(b1, /^BEGIN:VCALENDAR\r\n/); assert.ok(b1.includes('SUMMARY:Follow up: Send the proposal')); assert.ok(b1.includes('SUMMARY:Lead: Call\\; back\\, soon')); assert.ok(!b1.includes('Other thing'));
  assert.ok(b2.includes('SUMMARY:Lead: Other thing') && !b2.includes('Send the proposal'));
  assert.ok(ba.includes('Other thing') && ba.includes('Send the proposal'));
  for (const l of b1.split('\r\n')) assert.ok(Buffer.byteLength(l) <= 75, 'folded');
  assert.ok(b2.includes('X-WR-CALNAME:Second Co follow-ups'));
  const secret = JSON.stringify((await api.get('/companies')).data) + JSON.stringify((await api.get('/settings')).data); assert.ok(!/cal_token/.test(secret));
  assert.equal((await feed(u1.slice(0, -5) + (u1.slice(-5, -4) === 'x' ? 'y' : 'x') + '.ics')).status, 404);
  const n = (await api.post('/calendar/set', { company_id: c1, renew: 1 })).data.url; assert.notEqual(n, u1); assert.equal((await feed(u1)).status, 404); assert.equal((await feed(n)).status, 200);
  await api.post('/calendar/set', { company_id: c2, on: 0 }); assert.equal((await feed(u2)).status, 404); assert.equal((await feed(n)).status, 200);
  await api.post('/calendar/set', { company_id: 'all', on: 0 }); assert.equal((await feed(ua)).status, 404);
});
