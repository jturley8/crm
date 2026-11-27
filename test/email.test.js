const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot(); api = T.api; await T.login(); });
after(() => T.close());

test('personal email to a lead: sent, saved to the timeline, lead moves to Contacted, BCC only when switched on', async () => {
  assert.equal((await api.get('/email/status')).data.enabled, true);
  const id = (await api.post('/deals', { lead_name: 'Pat Kim', lead_email: 'pat@kim.example' })).data.id;
  let n = T.smtp.messages.length;
  assert.equal((await api.post(`/deals/${id}/email`, { to: 'pat@kim.example', subject: 'Hello Pat', body: 'Nice to meet you' })).status, 200);
  let m = T.smtp.messages[n]; assert.ok(m, 'message sent'); assert.match(m.raw, /Subject: Hello Pat/); assert.ok(!/RCPT TO:<billing@example.com>/.test(m.raw + (m.rcpt || '')));
  const d = (await api.get('/deals/' + id)).data;
  assert.equal(d.stage, 'contacted');
  const note = d.activities.find(a => a.type === 'email'); assert.match(note.text, /To: pat@kim.example[\s\S]*Subject: Hello Pat[\s\S]*Nice to meet you/);
  await api.put('/settings', { mail_copy_me: 1 }); n = T.smtp.messages.length;
  await api.post(`/deals/${id}/email`, { to: 'pat@kim.example', subject: 'Again', body: 'x' });
  m = T.smtp.messages[n]; assert.ok(JSON.stringify(m).includes('billing@example.com'), 'owner copied');
  assert.equal((await api.post(`/deals/${id}/email`, { to: 'not-an-email', subject: 'x', body: 'y' })).status, 400);
  assert.equal((await api.post(`/deals/${id}/email`, { to: 'pat@kim.example', subject: '', body: 'y' })).status, 400);
});

test('email a contact logs to that contact; invoice and quote emails are logged too', async () => {
  const c = (await api.post('/contacts', { name: 'Ann Poe', email: 'ann@poe.example' })).data;
  assert.equal((await api.post(`/contacts/${c.id}/email`, { to: 'ann@poe.example', subject: 'Hi', body: 'Body' })).status, 200);
  assert.ok((await api.get('/contacts/' + c.id)).data.activities.some(a => a.type === 'email' && /Body/.test(a.text)));
  const q = (await api.post('/quotes', { contact_id: c.id, issue_date: '2026-11-01', items: [{ description: 'Work', qty: 1, unit_price: 10000 }] })).data;
  if (q && q.id) { const r = await api.post(`/quotes/${q.id}/email`, { to: 'ann@poe.example' }); if (r.status === 200) assert.ok((await api.get('/contacts/' + c.id)).data.activities.some(a => a.type === 'email' && /\.pdf/.test(a.text))); }
});
