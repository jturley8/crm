// Checks one domain the way an IT consultant would by hand: who handles its email, whether SPF, DKIM and DMARC are in place,
// whether the website answers, when its HTTPS certificate and its registration run out. Every lookup can be swapped out
// (tests pass their own); a lookup that fails gives "unknown" rather than a false alarm.
const dns = require('node:dns').promises, tls = require('node:tls');

const realDeps = {
  mx: d => dns.resolveMx(d),
  txt: d => dns.resolveTxt(d).then(rows => rows.map(r => r.join(''))),
  cname: d => dns.resolveCname(d),
  cert: host => new Promise((resolve, reject) => {
    const s = tls.connect({ host, port: 443, servername: host, timeout: 10000, rejectUnauthorized: false }, () => {
      const c = s.getPeerCertificate(); const ok = s.authorized, err = s.authorizationError; s.end();
      if (!c || !c.valid_to) return reject(new Error('no certificate'));
      resolve({ valid_to: new Date(c.valid_to).toISOString().slice(0, 10), issuer: (c.issuer && (c.issuer.O || c.issuer.CN)) || '', trusted: ok, error: err ? String(err) : '' });
    });
    s.on('timeout', () => { s.destroy(); reject(new Error('timed out')); }); s.on('error', reject);
  }),
  http: async url => { const r = await fetch(url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(12000), headers: { 'user-agent': 'BoxToBox-CRM-domain-check' } }); return { status: r.status, url: r.url }; },
  rdap: async d => { const r = await fetch('https://rdap.org/domain/' + encodeURIComponent(d), { redirect: 'follow', signal: AbortSignal.timeout(12000), headers: { accept: 'application/rdap+json' } }); if (!r.ok) throw new Error('RDAP ' + r.status); return r.json(); },
};

const days = (iso, today) => Math.round((Date.parse(iso) - Date.parse(today)) / 864e5);
const safe = async (p, fallback) => { try { return await p; } catch (e) { return fallback === undefined ? { error: e.code || e.message } : fallback; } };
const notFound = e => e && /ENOTFOUND|ENODATA|NXDOMAIN|queryTxt ENODATA|ESERVFAIL/.test(e.code || e.message || '');

// status: ok | warn | bad | unknown | none (not applicable)
async function checkDomain(domain, { deps = realDeps, today = new Date().toISOString().slice(0, 10) } = {}) {
  const r = { domain, checked: today, checks: {} }, C = r.checks;
  const mx = await deps.mx(domain).then(x => x, e => (notFound(e) ? [] : { error: e.code || e.message }));
  let provider = '';
  if (Array.isArray(mx)) {
    const hosts = mx.sort((a, b) => a.priority - b.priority).map(m => String(m.exchange).toLowerCase());
    provider = hosts.some(h => /google\.com$|googlemail\.com$/.test(h)) ? 'Google Workspace' : hosts.some(h => /mail\.protection\.outlook\.com$/.test(h)) ? 'Microsoft 365' : hosts.length ? 'Other' : '';
    C.mx = hosts.length ? { status: 'ok', text: provider === 'Other' ? hosts[0] : provider, detail: hosts.join(', ') } : { status: 'none', text: 'No email', detail: 'This domain has no MX records, so it receives no email.' };
  } else C.mx = { status: 'unknown', text: 'Could not look up', detail: mx.error };
  const mail = C.mx.status === 'ok';
  r.provider = provider;

  // SPF
  const txt = await deps.txt(domain).then(x => x, e => (notFound(e) ? [] : null));
  if (txt === null) C.spf = { status: 'unknown', text: 'Could not look up' };
  else {
    const spf = txt.filter(t => /^v=spf1(\s|$)/i.test(t.trim()));
    if (!spf.length) C.spf = mail ? { status: 'bad', text: 'Missing', detail: 'No SPF record: anyone can send email that claims to be from this domain, and real mail is more likely to land in spam.' } : { status: 'warn', text: 'Missing', detail: 'No email here, but a "v=spf1 -all" record stops others sending as this domain.' };
    else if (spf.length > 1) C.spf = { status: 'bad', text: 'Two records', detail: 'More than one SPF record makes SPF fail everywhere. Merge them into one.', value: spf.join('\n') };
    else {
      const v = spf[0], all = (v.match(/[~?+-]?all\b/i) || [''])[0];
      const lacks = provider === 'Microsoft 365' && !/spf\.protection\.outlook\.com/i.test(v) ? 'It does not include Microsoft 365 (include:spf.protection.outlook.com).' : provider === 'Google Workspace' && !/_spf\.google\.com/i.test(v) ? 'It does not include Google (include:_spf.google.com).' : '';
      C.spf = all === '+all' ? { status: 'bad', text: 'Allows anyone', detail: '"+all" lets every server on the internet send as this domain.', value: v }
        : lacks ? { status: 'warn', text: 'Incomplete', detail: lacks, value: v }
        : all === '?all' || !all ? { status: 'warn', text: 'Neutral', detail: 'Ends without ~all or -all, so receivers are told nothing useful.', value: v }
        : { status: 'ok', text: all === '-all' ? 'Strict' : 'In place', value: v };
    }
  }

  // DMARC
  const dm = await deps.txt('_dmarc.' + domain).then(x => x.filter(t => /^v=DMARC1/i.test(t.trim())), e => (notFound(e) ? [] : null));
  if (dm === null) C.dmarc = { status: 'unknown', text: 'Could not look up' };
  else if (!dm.length) C.dmarc = { status: mail ? 'bad' : 'warn', text: 'Missing', detail: 'No DMARC record. Start with p=none and a report address, then move to quarantine or reject.' };
  else {
    const v = dm[0], p = ((v.match(/(?:^|;)\s*p\s*=\s*(\w+)/i) || [])[1] || '').toLowerCase(), pct = +((v.match(/pct\s*=\s*(\d+)/i) || [])[1] || 100), rua = /rua\s*=/i.test(v);
    C.dmarc = p === 'reject' || p === 'quarantine' ? { status: pct < 100 ? 'warn' : 'ok', text: p === 'reject' ? 'Reject' : 'Quarantine', detail: (pct < 100 ? `Applies to only ${pct}% of mail. ` : '') + (rua ? '' : 'No report address (rua), so nobody sees the reports.'), value: v }
      : { status: 'warn', text: 'Monitoring only', detail: 'p=none: spoofed mail is still delivered. Once reports look clean, move to p=quarantine, then p=reject.' + (rua ? '' : ' Add a report address (rua) too.'), value: v };
  }

  // DKIM: look on the selectors each provider uses; not finding one is a hint, not proof
  if (mail) {
    const sels = provider === 'Microsoft 365' ? ['selector1', 'selector2'] : provider === 'Google Workspace' ? ['google'] : ['default', 'selector1', 'google', 'k1', 's1', 'dkim', 'mail'];
    let found = '';
    for (const s of sels) {
      const name = `${s}._domainkey.${domain}`;
      const t = await safe(deps.txt(name), []), c = Array.isArray(t) && t.some(x => /p=/.test(x)) ? true : (await safe(deps.cname(name), [])).length > 0;
      if (c) { found = s; break; }
    }
    C.dkim = found ? { status: 'ok', text: 'Signing', detail: `Key found on selector "${found}".` }
      : { status: 'warn', text: 'Not found', detail: provider === 'Microsoft 365' ? 'No selector1 / selector2 key. Turn on DKIM signing in the Microsoft Defender portal and publish its two CNAME records.' : provider === 'Google Workspace' ? 'No "google" key. Generate one in Google Admin › Gmail › Authenticate email and publish it.' : 'No key on the usual selectors. It may use a selector this check does not know.' };
  } else C.dkim = { status: 'none', text: '—' };

  // website and HTTPS certificate (the bare domain, then www)
  let site = null;
  for (const host of [domain, 'www.' + domain]) { const h = await safe(deps.http('https://' + host), null); if (h && h.status) { site = { ...h, host }; break; } }
  C.web = !site ? { status: 'bad', text: 'Not answering', detail: `Neither https://${domain} nor https://www.${domain} answered.` }
    : site.status >= 500 ? { status: 'bad', text: 'Error ' + site.status, detail: site.url } : site.status >= 400 ? { status: 'warn', text: 'Error ' + site.status, detail: site.url } : { status: 'ok', text: 'Up', detail: site.url };
  const cert = await safe(deps.cert(site ? site.host : domain), null);
  if (!cert || cert.error) C.ssl = { status: site ? 'unknown' : 'none', text: site ? 'Could not read' : '—' };
  else {
    const left = days(cert.valid_to, today);
    C.ssl = { status: left < 0 || !cert.trusted ? 'bad' : left < 14 ? 'bad' : left < 30 ? 'warn' : 'ok', text: left < 0 ? 'Expired' : !cert.trusted ? 'Not trusted' : `${left} days`, expires: cert.valid_to,
      detail: `${cert.issuer ? cert.issuer + ', ' : ''}expires ${cert.valid_to}${!cert.trusted && cert.error ? ` (${cert.error})` : ''}` };
  }

  // registration
  const rd = await safe(deps.rdap(domain), null);
  const exp = rd && Array.isArray(rd.events) ? (rd.events.find(e => /expiration/i.test(e.eventAction)) || {}).eventDate : '';
  if (!exp) C.expiry = { status: 'unknown', text: 'Unknown', detail: 'The registry did not say when this domain expires.' };
  else {
    const iso = String(exp).slice(0, 10), left = days(iso, today);
    const registrar = rd.entities ? ((rd.entities.find(e => (e.roles || []).includes('registrar')) || {}).vcardArray || [, []])[1].find(x => x[0] === 'fn') : null;
    C.expiry = { status: left < 30 ? 'bad' : left < 60 ? 'warn' : 'ok', text: left < 0 ? 'Expired' : `${left} days`, expires: iso, detail: `Registration expires ${iso}${registrar ? ' at ' + registrar[3] : ''}.` };
  }
  const rank = { bad: 3, warn: 2, unknown: 1, ok: 0, none: 0 };
  r.status = Object.values(C).reduce((w, c) => (rank[c.status] > rank[w] ? c.status : w), 'ok');
  r.problems = Object.entries(C).filter(([, c]) => c.status === 'bad' || c.status === 'warn').map(([k, c]) => `${k}:${c.text}`);
  return r;
}

const FREE = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'live.co.uk', 'msn.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'protonmail.com', 'proton.me', 'gmx.com', 'gmx.net', 'mail.com', 'comcast.net', 'att.net', 'verizon.net', 'sbcglobal.net', 'cox.net', 'btinternet.com', 'sky.com', 'virginmedia.com', 'talktalk.net', 'example.com', 'example.org']);
const cleanDomain = v => { let d = String(v || '').trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').split(/[/?#:]/)[0].replace(/^www\./, '').replace(/\.$/, ''); return /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d) ? d : ''; };
module.exports = { checkDomain, realDeps, cleanDomain, FREE };
