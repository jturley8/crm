const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { boot } = require('./helpers');
// A stand-in Claude API: each test queues the replies it wants and can inspect what the CRM sent.
let T, api, mock, seen = [], queue = [];
const reply = (content, stop = 'end_turn') => ({ id: 'm', type: 'message', role: 'assistant', content, stop_reason: stop, usage: { input_tokens: 1000, output_tokens: 100 } });
const tool = (name, input) => reply([{ type: 'tool_use', id: 't' + Math.random().toString(36).slice(2, 7), name, input }], 'tool_use');
const text = t => reply([{ type: 'text', text: t }]);
const ask = q => api.post('/assistant/ask', { messages: [{ role: 'user', content: q }] });
const lastToolResult = () => { const m = seen[seen.length - 1].messages; return JSON.parse(m[m.length - 1].content[0].content); };
before(async () => {
  mock = http.createServer((req, res) => {
    let b = ''; req.on('data', d => b += d); req.on('end', () => {
      seen.push({ ...JSON.parse(b), key: req.headers['x-api-key'] }); res.setHeader('content-type', 'application/json');
      if (req.headers['x-api-key'] !== 'test-key') { res.statusCode = 401; return res.end(JSON.stringify({ error: { message: 'bad key' } })); }
      res.end(JSON.stringify(queue.shift() || text('ok')));
    });
  });
  await new Promise(r => mock.listen(0, '127.0.0.1', r));
  T = await boot({ env: { ANTHROPIC_API_KEY: undefined, ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock.address().port}` } }); api = T.api; await T.login();
});
after(() => { T.close(); mock.close(); });

test('without an API key the assistant is switched off', async () => {
  const s = (await api.get('/assistant/status')).data; assert.equal(s.configured, false);
  assert.equal((await ask('hello')).status, 404); assert.equal(seen.length, 0);
});

test('answers by reading the CRM through its own API, and never passes on secret links', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const c = (await api.post('/contacts', { name: 'Ann Client', country: 'US', email: 'ann@client.test' })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, items: [{ description: 'Work', qty: 1, unit_price: 25000 }] })).data.id;
  await api.post(`/invoices/${inv}/status`, { status: 'sent' });
  await api.post(`/contacts/${c}/portal`, {});
  queue.push(tool('list_invoices', { status: 'all' }), text('You have [one invoice](#/invoice/' + inv + ').'));
  const r = await ask('Who owes me money?'); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.text, /one invoice/); assert.deepEqual(r.data.tools, ['list_invoices']);
  const sent = JSON.stringify(seen.slice(-2)), full = (await api.get('/invoices/' + inv)).data;
  assert.ok(full.token && !sent.includes(full.token), 'payment link token is not sent to the model');
  assert.equal(lastToolResult().invoices[0].total, 'USD 250.00');
  queue.push(tool('get_contact', { id: c }), text('done')); await ask('Tell me about Ann');
  const ct = (await api.get('/contacts/' + c)).data; assert.ok(!ct.portal_token || !JSON.stringify(seen[seen.length - 2]).includes(ct.portal_token), 'portal token is not sent');
  assert.equal(seen[seen.length - 1].model, 'claude-sonnet-5-5'); assert.ok(seen[seen.length - 1].tools.length >= 10);
});

test('drafts come back to the person; nothing is sent', async () => {
  queue.push(tool('draft_email', { to_email: 'ann@client.test', subject: 'Reminder', body: 'Hi Ann' }), text('Here is a draft.'));
  const before = (await api.get('/emails')).data, r = await ask('Draft a reminder to Ann');
  assert.equal(r.data.drafts.length, 1); assert.equal(r.data.drafts[0].subject, 'Reminder');
  assert.deepEqual((await api.get('/emails')).data, before);
});

test('tools only see what the person asking may see', async () => {
  const admin = T.getCookie(), g = (await api.get('/groups')).data.groups;
  await api.put('/assistant/settings', { access: 'everyone' });
  const P = x => typeof x.perms === 'string' ? JSON.parse(x.perms || '{}') : (x.perms || {});
  const made = await api.post('/groups', { name: 'Contacts only', perms: { contacts: 'view' } }); assert.equal(made.status, 200, JSON.stringify(made.data));
  const grp = (await api.get('/groups')).data.groups.find(x => x.name === 'Contacts only'); void g;
  await api.post('/users', { email: 'ai-staff@example.com', name: 'S', password: 'a-long-test-password', group_id: grp.id });
  const lg = await T.call('POST', '/api/login', { email: 'ai-staff@example.com', password: 'a-long-test-password' }, { auth: false }); T.setCookie(lg.headers.get('set-cookie').split(';')[0]);
  const perms = P(grp);
  queue.push(tool('list_invoices', {}), text('ok')); assert.equal((await ask('invoices?')).status, 200);
  assert.equal(perms.invoices || 'none', 'none'); assert.ok(lastToolResult().error, 'invoice tool is refused for someone without invoice access');
  assert.equal((await api.put('/assistant/settings', { model: 'claude-opus-5-5' })).status, 403, 'only admins change settings');
  T.setCookie(admin); await api.put('/assistant/settings', { access: 'admins' });
  T.setCookie(lg.headers.get('set-cookie').split(';')[0]);
  assert.equal((await ask('hi')).status, 403, 'admins-only by default');
  T.setCookie(admin);
});

test('a monthly token limit stops it, and usage is counted', async () => {
  const s = (await api.get('/assistant/status')).data; assert.ok(s.used > 0 && s.questions >= 3);
  assert.equal((await api.put('/assistant/settings', { limit: 10 })).status, 400);
  await api.put('/assistant/settings', { limit: 10000 });
  let st = 200; for (let i = 0; i < 12 && st === 200; i++) st = (await ask('one more')).status;
  assert.equal(st, 429, 'stops once the month\'s tokens are used');
  assert.match((await ask('again')).data.error, /limit/);
  await api.put('/assistant/settings', { limit: 2000000 });
});

test('a rejected API key gives a clear message', async () => {
  process.env.ANTHROPIC_API_KEY = 'wrong';
  const r = await ask('hi'); assert.equal(r.status, 502); assert.match(r.data.error, /API key was not accepted/);
  process.env.ANTHROPIC_API_KEY = 'test-key';
});

test('unbilled time is valued in each client\'s own currency, never as a bare number', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const us = (await api.post('/contacts', { name: 'Uma Dollar', company: 'Dollar Co', country: 'US', currency: 'USD', rate: 10000 })).data.id;
  const gb = (await api.post('/contacts', { name: 'Gil Pound', company: 'Pound Ltd', country: 'GB', currency: 'GBP', rate: 8000 })).data.id;
  const pu = (await api.post('/projects', { contact_id: us, name: 'US build' })).data.id, pg = (await api.post('/projects', { contact_id: gb, name: 'UK build' })).data.id;
  await api.post('/time_entries', { project_id: pu, hours: 2, rate: 10000 }); await api.post('/time_entries', { project_id: pg, hours: 3, rate: 8000 });
  queue.push(tool('unbilled_time', {}), text('ok')); assert.equal((await ask('unbilled?')).status, 200);
  const r = lastToolResult(), by = n => r.projects.find(p => p.project === n);
  assert.equal(by('US build').value, 'USD 200.00'); assert.equal(by('UK build').value, 'GBP 240.00');
});

test('if the Claude API cannot be reached, the answer is a clear 502, not a 500', async () => {
  process.env.ANTHROPIC_API_KEY = 'test-key';
  const was = process.env.ANTHROPIC_BASE_URL, dead = http.createServer(); await new Promise(r => dead.listen(0, '127.0.0.1', r));
  const port = dead.address().port; await new Promise(r => dead.close(r));            // a port with nothing listening
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${port}`;
  try { const r = await ask('hi'); assert.equal(r.status, 502); assert.match(r.data.error, /could not reach/i); assert.doesNotMatch(r.data.error, /fetch failed/); }
  finally { process.env.ANTHROPIC_BASE_URL = was; }
});
