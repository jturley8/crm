const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, app, A, B;
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); app = require('../server.js');
  A = (await api.post('/contacts', { name: 'Ann Inbox', email: 'ann@client.test', points: [{ kind: 'email', label: 'Personal', value: 'ann.home@mail.test' }] })).data.id;
  B = (await api.post('/contacts', { name: 'Ben Copy', email: 'ben@client.test' })).data.id;
});
after(() => T.close());

test('emails to and from contacts are logged once on each person', async () => {
  const msg = { messageId: '<m1@client.test>', subject: 'Printer offline again', date: '2026-12-10T09:00:00Z', from: ['ann.home@mail.test'], to: ['me@mine.test'], snippet: 'Hi, the printer is offline.' };
  assert.equal(app.mailSyncLog(msg, 'in', 'me@mine.test'), 1, 'matched by an extra email address');
  assert.equal(app.mailSyncLog(msg, 'in', 'me@mine.test'), 0, 'not logged twice');
  assert.equal(app.mailSyncLog({ messageId: '<m2@x>', subject: 'Quote', date: '2026-12-11T10:00:00Z', from: ['me@mine.test'], to: ['ann@client.test'], cc: ['ben@client.test', 'stranger@else.test'] }, 'out', 'me@mine.test'), 2);
  assert.equal(app.mailSyncLog({ messageId: '<m3@x>', subject: 'Newsletter', from: ['news@else.test'], to: ['me@mine.test'] }, 'in', 'me@mine.test'), 0, 'unknown senders are ignored');
  const notes = (await api.get('/activities?contact_id=' + A)).data.filter(n => n.type === 'email');
  assert.equal(notes.length, 2); assert.match(notes.find(n => n.direction === 'in').text, /^Received: Printer offline again\n\nHi, the printer is offline\./);
  assert.equal(notes.find(n => n.direction === 'out').date, '2026-12-11');
  assert.equal((await api.get('/activities?contact_id=' + B)).data.filter(n => n.type === 'email').length, 1);
});

test('the snippet drops quoted replies, and the settings switch works', async () => {
  assert.equal(app.mailSnippet('Thanks, done.\n\nOn Tue, 9 Dec 2026, Ann wrote:\n> old text'), 'Thanks, done.');
  assert.equal(app.mailSnippet('Hello\n> quoted\nBye'), 'Hello\nBye');
  let s = (await api.get('/mail-sync')).data; assert.equal(s.on, false); assert.deepEqual(s.accounts, []);
  s = (await api.put('/mail-sync', { on: true })).data; assert.equal(s.on, true);
  s = (await api.post('/mail-sync/run')).data; assert.match(s.last.note, /No Google or Microsoft 365 sign-in/);
});
