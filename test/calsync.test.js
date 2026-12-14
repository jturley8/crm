const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
process.env.CALSYNC_ALLOW_HTTP = '1';
const { boot } = require('./helpers');
let T, api, app, A, srv, url, ics = '';
const stamp = t => new Date(t).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
before(async () => {
  T = await boot({ smtp: false }); api = T.api; await T.login(); app = require('../server.js');
  A = (await api.post('/contacts', { name: 'Cal Client', email: 'cal@client.test' })).data.id;
  srv = http.createServer((req, res) => { if (req.url === '/gone.ics') { res.statusCode = 404; return res.end(); } res.setHeader('content-type', 'text/calendar'); res.end(ics); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); url = `http://127.0.0.1:${srv.address().port}/cal.ics`;
});
after(() => { srv.close(); T.close(); });

const ev = (uid, start, mins, extra = '') => `BEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:${stamp(start)}\r\nDTEND:${stamp(start + mins * 60e3)}\r\nSUMMARY:${uid} review\r\nORGANIZER:mailto:me@mine.test\r\nATTENDEE;PARTSTAT=ACCEPTED:mailto:CAL@client.test\r\n${extra}END:VEVENT\r\n`;

test('past meetings are logged once, upcoming ones show on the person', async () => {
  const H = 36e5, now = Date.now();
  ics = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\n' + ev('past', now - 48 * H, 60) + ev('next', now + 24 * H, 30, 'LOCATION:Zoom\\, link to follow\r\n') + ev('gone', now - 30 * H, 30, 'STATUS:CANCELLED\r\n')
    + ev('weekly', now - 15 * 24 * H, 45, 'RRULE:FREQ=WEEKLY;COUNT=4\r\n')
    + 'BEGIN:VEVENT\r\nUID:other\r\nDTSTART:' + stamp(now - 5 * H) + '\r\nSUMMARY:Lunch\r\nATTENDEE:mailto:someone@else.test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';
  const bad = await api.post('/cal-sync', { url: url.replace('cal.ics', 'gone.ics') }); assert.equal(bad.status, 400); assert.match(bad.data.error, /no longer works/);
  const s = (await api.post('/cal-sync', { url, name: 'Work' })).data;
  assert.equal(s.feeds.length, 1); assert.equal(s.feeds[0].name, 'Work'); assert.equal(s.feeds[0].url, undefined, 'the secret address is never sent back');
  assert.match((await api.post('/cal-sync', { url })).data.error, /already added/);
  const f = s.last.feeds[0]; assert.ok(f.ok, f.error);
  const meets = (await api.get('/activities?contact_id=' + A)).data.filter(n => n.type === 'meeting');
  // past (1) + weekly: -15d, -8d, -1d happened, +6d is upcoming
  assert.deepEqual(meets.map(m => m.text.split('\n')[0]).sort(), ['past review (1 h)', 'weekly review (45 min)', 'weekly review (45 min)', 'weekly review (45 min)']);
  const c = (await api.get('/contacts/' + A)).data;
  assert.deepEqual(c.meetings.map(m => m.title), ['next review', 'weekly review']); assert.equal(c.meetings[0].location, 'Zoom, link to follow');
  await api.post('/cal-sync/run');
  assert.equal((await api.get('/activities?contact_id=' + A)).data.filter(n => n.type === 'meeting').length, 4, 'not logged twice');
  await api.del('/cal-sync/' + s.feeds[0].id);
  assert.equal((await api.get('/contacts/' + A)).data.meetings.length, 0);
});

test('reads folded lines, all-day events and weekly BYDAY rules', () => {
  const evs = app.parseIcs('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:a\nDTSTART;VALUE=DATE:20261215\nSUMMARY:Long\n  title\nEND:VEVENT\nBEGIN:VEVENT\nUID:b\nDTSTART;TZID=Europe/London:20261201T100000\nRRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261210T000000Z\nEXDATE;TZID=Europe/London:20261203T100000\nEND:VEVENT\nEND:VCALENDAR');
  assert.equal(evs[0].title, 'Long title'); assert.ok(evs[0].start.allDay);
  assert.equal(evs[1].start.s, '2026-12-01T10:00');
  assert.equal(new Date(app.calToUtc(Date.UTC(2026, 11, 1, 10, 0), 'America/Los_Angeles')).toISOString(), '2026-12-01T18:00:00.000Z');
  assert.equal(new Date(app.calToUtc(Date.UTC(2026, 6, 1, 10, 0), 'Europe/London')).toISOString(), '2026-07-01T09:00:00.000Z', 'summer time'); assert.ok(evs[1].exdates.has('2026-12-03T10:00'));
});
