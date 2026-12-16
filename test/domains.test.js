const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
const { checkDomain, cleanDomain } = require('../lib/domaincheck');
const TODAY = '2026-12-16';
const nf = () => Object.assign(new Error('nf'), { code: 'ENOTFOUND' });

// a pretend internet: each domain's records
const NET = {
  'good.test': { mx: [{ exchange: 'good-test.mail.protection.outlook.com', priority: 0 }], txt: ['v=spf1 include:spf.protection.outlook.com -all'], dmarc: ['v=DMARC1; p=reject; rua=mailto:d@good.test'], cname: { 'selector1._domainkey.good.test': ['s1.x'] }, http: 200, cert: '2027-06-01', exp: '2028-01-01T00:00:00Z' },
  'weak.test': { mx: [{ exchange: 'aspmx.l.google.com', priority: 1 }], txt: ['v=spf1 include:mailgun.org ~all'], dmarc: ['v=DMARC1; p=none'], http: 503, cert: '2026-12-26', exp: '2027-01-05T00:00:00Z' },
  'bare.test': { mx: [], txt: [], dmarc: [], http: 0, cert: null, exp: null },
};
const deps = {
  mx: async d => { const n = NET[d]; if (!n) throw nf(); return n.mx; },
  txt: async name => { if (name.startsWith('_dmarc.')) { const n = NET[name.slice(7)]; if (!n || !n.dmarc.length) throw nf(); return n.dmarc; } const n = NET[name]; if (!n) throw nf(); return n.txt; },
  cname: async name => { for (const n of Object.values(NET)) if (n.cname && n.cname[name]) return n.cname[name]; throw nf(); },
  http: async url => { const h = url.replace('https://', '').replace(/^www\./, ''), n = NET[h]; if (!n || !n.http) throw new Error('refused'); return { status: n.http, url }; },
  cert: async host => { const n = NET[host.replace(/^www\./, '')]; if (!n || !n.cert) throw new Error('no tls'); return { valid_to: n.cert, issuer: 'Test CA', trusted: true }; },
  rdap: async d => { const n = NET[d]; if (!n || !n.exp) throw new Error('404'); return { events: [{ eventAction: 'expiration', eventDate: n.exp }], entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Good Registrar']]] }] }; },
};

test('a well set-up Microsoft 365 domain passes every check', async () => {
  const r = await checkDomain('good.test', { deps, today: TODAY });
  assert.equal(r.provider, 'Microsoft 365'); assert.equal(r.status, 'ok', JSON.stringify(r.checks));
  assert.deepEqual(Object.fromEntries(Object.entries(r.checks).map(([k, c]) => [k, c.status])), { mx: 'ok', spf: 'ok', dmarc: 'ok', dkim: 'ok', web: 'ok', ssl: 'ok', expiry: 'ok' });
  assert.match(r.checks.expiry.detail, /Good Registrar/);
});

test('common weaknesses are named, with how to fix them', async () => {
  const r = await checkDomain('weak.test', { deps, today: TODAY });
  const s = Object.fromEntries(Object.entries(r.checks).map(([k, c]) => [k, [c.status, c.text]]));
  assert.deepEqual(s.spf, ['warn', 'Incomplete']); assert.match(r.checks.spf.detail, /_spf\.google\.com/);
  assert.deepEqual(s.dmarc, ['warn', 'Monitoring only']);
  assert.deepEqual(s.dkim, ['warn', 'Not found']); assert.match(r.checks.dkim.detail, /Google Admin/);
  assert.deepEqual(s.web, ['bad', 'Error 503']);
  assert.deepEqual(s.ssl, ['bad', '10 days']);
  assert.deepEqual(s.expiry, ['bad', '20 days']);
  assert.equal(r.status, 'bad');
  const b = await checkDomain('bare.test', { deps, today: TODAY });
  assert.equal(b.checks.mx.status, 'none'); assert.equal(b.checks.dkim.status, 'none'); assert.equal(b.checks.dmarc.status, 'warn', 'no email: DMARC is advice, not a problem');
  assert.equal(b.checks.web.status, 'bad'); assert.equal(b.checks.expiry.status, 'unknown');
});

test('domains are tidied and free mail providers are not client domains', () => {
  assert.equal(cleanDomain('https://www.Studio-P.co.uk/about'), 'studio-p.co.uk');
  assert.equal(cleanDomain('kim@CountryThunder.com'), 'countrythunder.com');
  assert.equal(cleanDomain('not a domain'), '');
});

let T, api, sm, app;
before(async () => {
  T = await boot(); sm = T.smtp; api = T.api; await T.login(); app = require('../server.js'); app.setDomainDeps(deps);
  await api.put('/companies/1', { email: 'owner@example.com' });
});
after(() => T.close());

test('client domains are found, checked, shown and alerted once', async () => {
  const org = (await api.post('/contacts', { name: 'Wendy Weak', company: 'Weak Co', email: 'wendy@weak.test', status: 'client' })).data.id;
  await api.post('/contacts', { name: 'Gail Gmail', email: 'gail@gmail.com', status: 'client' });
  await api.post('/contacts', { name: 'Lee Lead', email: 'lee@good.test', status: 'lead' });
  let r = (await api.get('/domains')).data;
  assert.deepEqual(r.domains.map(d => d.domain), ['weak.test'], 'gmail and leads are left out');
  assert.equal(r.domains[0].client, 'Weak Co');
  const before = sm.messages.length;
  await app.runDomainChecks({ all: true });
  r = (await api.get('/domains')).data;
  assert.equal(r.domains[0].result.status, 'bad');
  assert.equal((await api.get('/dashboard')).data.domain_problems, 1);
  await new Promise(res => setTimeout(res, 300));
  const mails = sm.messages.slice(before); assert.equal(mails.length, 1); assert.match(mails[0].raw, /weak\.test/); assert.match(mails[0].raw, /HTTPS certificate/);
  await app.runDomainChecks({ all: true }); await new Promise(res => setTimeout(res, 300));
  assert.equal(sm.messages.length, before + 1, 'the same problems are not emailed twice');
  // add by hand, check now, stop checking
  const g = (await api.post('/domains', { domain: 'https://good.test/', contact_id: org })).data;
  assert.equal(g.domain, 'good.test'); assert.equal(g.result.status, 'ok');
  assert.equal((await api.post('/domains', { domain: 'good.test' })).status, 400);
  assert.equal((await api.post('/domains', { domain: 'nonsense' })).status, 400);
  assert.equal((await api.post(`/domains/${g.id}/check`)).status, 200);
  const w = r.domains[0];
  await api.del('/domains/' + w.id); await api.del('/domains/' + g.id);
  assert.deepEqual((await api.get('/domains')).data.domains, [], 'a found domain switched off is not found again');
});
