const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot(); api = T.api; await T.login(); await api.put('/companies/1', { address: '1 Main St\nLos Angeles, CA' }).catch(() => { }); });
after(() => T.close());
const add = async b => (await api.post('/prospects', b)).data;

test('a prospect needs a company or name; duplicates by email or website are refused', async () => {
  assert.equal((await api.post('/prospects', {})).status, 400);
  assert.equal((await api.post('/prospects', { org_name: 'Acme', email: 'nope' })).status, 400);
  const a = await add({ org_name: 'Fox Architects', first_name: 'Ann', last_name: 'Fox', email: 'ann@fox.example', sector: 'Architecture', city: 'Los Angeles' });
  assert.ok(a.id);
  assert.equal((await api.post('/prospects', { org_name: 'Other', email: 'ANN@fox.example' })).status, 409);
  const p = (await api.get('/prospects/' + a.id)).data; assert.equal(p.status, 'new'); assert.equal(p.who, 'Ann Fox');
});

test('the spreadsheet import takes prospects: skips duplicates, reports bad rows, and a dry run saves nothing', async () => {
  const rows = [{ org_name: 'Law One', email: 'hi@lawone.example' }, { org_name: 'Law One again', email: 'HI@lawone.example' }, { org_name: 'Site Only', website: 'https://www.siteonly.example/about' }, { email: 'bad' }, { org_name: 'Ann dup', email: 'ann@fox.example' }, { org_name: 'Two Emails', email: 'a@two.example', points: [{ kind: 'email', label: 'Office', value: 'b@two.example' }] }];
  const dry = (await api.post('/import/rows', { type: 'prospects', rows, dry_run: true })).data; assert.equal(dry.created, 3); assert.equal(dry.skipped.length, 2); assert.equal(dry.errors.length, 1);
  const before = (await api.get('/prospects')).data.length;
  const r = (await api.post('/import/rows', { type: 'prospects', rows })).data; assert.equal(r.created, 3);
  const all = (await api.get('/prospects')).data; assert.equal(all.length, before + 3);
  assert.match(all.find(x => x.org_name === 'Two Emails').notes, /Office: b@two\.example/);
  assert.equal((await api.post('/import/rows', { type: 'prospects', rows: [{ org_name: 'X', website: 'siteonly.example' }] })).data.skipped.length, 1);
});

test('sending needs a booking link, adds an opt-out footer, and schedules a follow-up', async () => {
  const { id } = await add({ org_name: 'Send Co', first_name: 'Sam', email: 'sam@sendco.example' });
  assert.equal((await api.post(`/prospects/${id}/send`, { body: 'Hi {first_name} {booking_link}' })).status, 400);
  assert.equal((await api.put('/prospects/settings', { booking_url: 'http://nope' })).status, 400);
  await api.put('/prospects/settings', { booking_url: 'https://cal.example/jason', follow_up_days: 3 });
  const n = T.smtp.messages.length, r = await api.post(`/prospects/${id}/send`, {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const m = T.smtp.messages[n]; assert.ok(m); assert.match(m.raw, /cal\.example\/jason/); assert.match(m.raw, /\/unsubscribe\//); assert.match(m.raw, /List-Unsubscribe:/i); assert.match(m.raw, /Hi Sam/);
  const p = (await api.get('/prospects/' + id)).data; assert.equal(p.status, 'contacted'); assert.equal(p.emails_sent, 1); assert.ok(p.next_follow_up);
});

test('unsubscribing blocks further mail, survives re-adding, and needs a real token', async () => {
  const { id } = await add({ org_name: 'Nope Ltd', email: 'x@nope.example' });
  const tok = (await api.get('/prospects/' + id)).data.unsub_token;
  assert.equal((await fetch(T.base + '/unsubscribe/short')).status, 404);
  assert.equal((await fetch(T.base + '/unsubscribe/' + tok)).status, 200);
  const post = await fetch(T.base + '/unsubscribe/' + tok, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' }); assert.equal(post.status, 200);
  assert.equal((await api.get('/prospects/' + id)).data.status, 'do_not_contact');
  assert.equal((await api.post(`/prospects/${id}/send`, {})).status, 400);
  assert.equal((await api.put('/prospects/' + id, { status: 'new' })).status, 400);
  await api.del('/prospects/' + id);
  assert.equal((await add({ org_name: 'Nope Ltd', email: 'X@nope.example' })).id && (await api.get('/prospects?status=do_not_contact')).data.some(x => x.email === 'X@nope.example'), true);
});

test('promoting makes a lead once and links it', async () => {
  const { id } = await add({ org_name: 'Lead Me', first_name: 'Lee', email: 'lee@leadme.example', fit_reason: 'No IT provider mentioned' });
  const r = (await api.post(`/prospects/${id}/promote`)).data; assert.ok(r.id);
  assert.equal((await api.post(`/prospects/${id}/promote`)).data.existing, true);
  const d = (await api.get('/deals/' + r.id)).data; assert.equal(d.lead_company, 'Lead Me'); assert.equal(d.source, 'Outreach');
  assert.equal((await api.get('/prospects/' + id)).data.status, 'replied');
});

test('notes and sent emails appear on the prospect timeline and go with it when deleted', async () => {
  const { id } = await add({ org_name: 'Timeline Co', email: 'hi@timeline.example' });
  assert.equal((await api.post(`/prospects/${id}/notes`, { text: '' })).status, 400);
  assert.equal((await api.post(`/prospects/${id}/notes`, { text: 'Called, left a message' })).status, 200);
  const tl = (await api.get(`/prospects/${id}/timeline`)).data;
  assert.equal(tl.length, 1); assert.equal(tl[0].type, 'note');
  assert.equal((await api.get('/prospects/99999/timeline')).status, 404);
  await api.del('/prospects/' + id);
  assert.equal((await api.get(`/prospects/${id}/timeline`)).status, 404);
});

test('the follow-up date after sending is counted from today in the business timezone, and a bad date is refused', async () => {
  await api.put('/prospects/settings', { booking_url: 'https://cal.example/jason', follow_up_days: 3 });
  const plus = (iso, n) => { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  for (const tz of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {          // between them, one is always on a different date from UTC
    assert.equal((await api.put('/settings', { timezone: tz })).status, 200);
    const { id } = await add({ org_name: 'Tz ' + tz, email: `tz${tz.length}@tz.example` });
    const r = await api.post(`/prospects/${id}/send`, {}); assert.equal(r.status, 200, JSON.stringify(r.data));
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    assert.equal(r.data.next_follow_up, plus(local, 3), tz);
    assert.equal((await api.get('/prospects/' + id)).data.last_contacted, local, tz);
  }
  await api.put('/settings', { timezone: 'UTC' });
  const { id } = await add({ org_name: 'Bad Date Co', email: 'bd@baddate.example' });
  assert.equal((await api.post(`/prospects/${id}/send`, { next_follow_up: 'next tuesday' })).status, 400);
  assert.equal((await api.get('/prospects/' + id)).data.emails_sent, 0, 'nothing is sent when the date is refused');
  assert.equal((await api.post(`/prospects/${id}/send`, { next_follow_up: '2030-01-15' })).data.next_follow_up, '2030-01-15');
});

test('a website only counts as a duplicate when it is the same site, not one that merely contains it', async () => {
  assert.ok((await add({ org_name: 'Grab Co', website: 'https://www.grab.example' })).id);
  assert.ok((await add({ org_name: 'Rab Co', website: 'rab.example' })).id, 'rab.example is not grab.example');
  assert.ok((await add({ org_name: 'Wild Co', website: 'g_ab.example' })).id, 'an underscore is not a wildcard');
  assert.equal((await api.post('/prospects', { org_name: 'Grab again', website: 'http://grab.example/contact' })).status, 409, 'same site, different page');
  const r = (await api.post('/import/rows', { type: 'prospects', rows: [{ org_name: 'Ab', website: 'ab.example' }, { org_name: 'Grab dup', website: 'GRAB.example' }] })).data;
  assert.equal(r.created, 1); assert.equal(r.skipped.length, 1);
});

test('anyone with contacts can read the outreach settings, but only settings access changes them', async () => {
  const admin = T.getCookie();
  assert.equal((await api.post('/groups', { name: 'Outreach staff', perms: { contacts: 'edit' } })).status, 200);
  const grp = (await api.get('/groups')).data.groups.find(x => x.name === 'Outreach staff');
  await api.post('/users', { email: 'outreach@example.com', name: 'O', password: 'a-long-test-password', group_id: grp.id });
  const before = (await api.get('/prospects/settings')).data;
  const lg = await T.call('POST', '/api/login', { email: 'outreach@example.com', password: 'a-long-test-password' }, { auth: false }); T.setCookie(lg.headers.get('set-cookie').split(';')[0]);
  try {
    assert.equal((await api.get('/prospects/settings')).status, 200);
    assert.equal((await api.put('/prospects/settings', { booking_url: 'https://evil.example', outreach_body: 'changed' })).status, 403);
    assert.ok((await add({ org_name: 'Staff Added Co' })).id, 'they can still work with prospects');
  } finally { T.setCookie(admin); }
  assert.deepEqual((await api.get('/prospects/settings')).data, before, 'nothing changed');
  assert.equal((await api.put('/prospects/settings', { booking_url: before.booking_url, follow_up_days: before.follow_up_days })).status, 200, 'an administrator still can');
});
