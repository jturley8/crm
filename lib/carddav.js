// Read-only CardDAV: lets an iPhone, Android (DAVx5) or desktop address book subscribe to your people and organizations.
// Sign in with any user name and the phone-sync key as the password. Nothing can be changed from the phone.
const xml = s => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const NS = 'xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"';

module.exports = ({ app, express, db, getSettings, sha256, crypto, vcardOf, vcardOfOrg }) => {
  const ROOT = '/dav/', PRINCIPAL = '/dav/principals/me/', HOME = '/dav/addressbooks/', BOOK = '/dav/addressbooks/contacts/';
  const fails = new Map();                                              // ip → [count, since]: a wrong key is refused, and too many wrong keys are refused for a while
  const authed = (req, res) => {
    if (fails.size > 5000) for (const [k, v] of fails) if (Date.now() - v[1] > 15 * 6e4) fails.delete(k);     // old entries never pile up
    const f = fails.get(req.ip); if (f && Date.now() - f[1] > 15 * 6e4) fails.delete(req.ip);
    if ((fails.get(req.ip) || [0])[0] >= 20) { res.status(429).set('Retry-After', '900').end(); return false; }
    const m = /^Basic (.+)$/.exec(req.headers.authorization || ''); let ok = false;
    if (m) {
      const pw = Buffer.from(m[1], 'base64').toString('utf8').split(':').slice(1).join(':'), want = getSettings().sync_key_hash;
      if (want && /^crm_ps_[A-Za-z0-9_-]{20,80}$/.test(pw)) { const a = Buffer.from(sha256(pw)), b = Buffer.from(want); ok = a.length === b.length && crypto.timingSafeEqual(a, b); }
    }
    if (!ok) { const c = fails.get(req.ip) || [0, Date.now()]; fails.set(req.ip, [c[0] + 1, c[1]]); res.set('WWW-Authenticate', 'Basic realm="CRM contacts", charset="UTF-8"').status(401).end(); return false; }
    fails.delete(req.ip); return true;
  };
  const cards = () => [
    ...db.prepare('SELECT * FROM contacts ORDER BY id').all().map(c => ({ name: `contact-${c.id}.vcf`, text: vcardOf(c) + '\r\n' })),
    ...db.prepare('SELECT * FROM organizations ORDER BY id').all().map(o => ({ name: `org-${o.id}.vcf`, text: vcardOfOrg(o) + '\r\n' })),
  ].map(x => ({ ...x, href: BOOK + x.name, etag: '"' + sha256(x.text).slice(0, 32) + '"' }));
  const ctagOf = list => sha256(list.map(x => x.href + x.etag).join('|')).slice(0, 32);
  const resp = (href, props, status = '200 OK') => `<d:response><d:href>${xml(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 ${status}</d:status></d:propstat></d:response>`;
  const multi = (inner, extra = '') => `<?xml version="1.0" encoding="utf-8"?><d:multistatus ${NS}>${inner}${extra}</d:multistatus>`;
  const send = (res, body) => res.status(207).set('Content-Type', 'application/xml; charset=utf-8').send(body);
  const me = `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`;
  const owner = `<d:owner><d:href>${PRINCIPAL}</d:href></d:owner>`;
  const readOnly = '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>';

  const fullPath = req => req.baseUrl + req.path;   // under app.use('/dav') req.path has the mount point removed
  const propfind = (req, res) => {
    const path = fullPath(req).replace(/\/+$/, '/') || '/', depth = req.headers.depth === '0' ? 0 : 1, out = [];
    if (path === ROOT) { out.push(resp(ROOT, `<d:resourcetype><d:collection/></d:resourcetype><d:displayname>CRM</d:displayname>${me}${readOnly}`)); if (depth) out.push(resp(PRINCIPAL, '<d:resourcetype><d:collection/><d:principal/></d:resourcetype>')); }
    else if (path === PRINCIPAL) out.push(resp(PRINCIPAL, `<d:resourcetype><d:collection/><d:principal/></d:resourcetype><d:displayname>CRM</d:displayname>${me}<card:addressbook-home-set><d:href>${HOME}</d:href></card:addressbook-home-set><d:principal-URL><d:href>${PRINCIPAL}</d:href></d:principal-URL>${readOnly}`));
    else if (path === HOME) { out.push(resp(HOME, `<d:resourcetype><d:collection/></d:resourcetype><d:displayname>CRM</d:displayname>${me}${owner}${readOnly}`)); if (depth) out.push(resp(BOOK, '<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>CRM contacts</d:displayname>')); }
    else if (path === BOOK) {
      const list = cards();
      out.push(resp(BOOK, `<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>CRM contacts</d:displayname>${me}${owner}${readOnly}<cs:getctag>${ctagOf(list)}</cs:getctag><d:sync-token>data:,${ctagOf(list)}</d:sync-token><card:supported-address-data><card:address-data-type content-type="text/vcard" version="3.0"/></card:supported-address-data><d:supported-report-set><d:supported-report><d:report><card:addressbook-multiget/></d:report></d:supported-report><d:supported-report><d:report><card:addressbook-query/></d:report></d:supported-report></d:supported-report-set>`));
      if (depth) for (const c of list) out.push(resp(c.href, `<d:resourcetype/><d:getetag>${c.etag}</d:getetag><d:getcontenttype>text/vcard; charset=utf-8</d:getcontenttype>`));
    } else if (path.startsWith(BOOK)) { const one = cards().find(c => c.href === fullPath(req)); if (!one) return res.status(404).end(); out.push(resp(one.href, `<d:resourcetype/><d:getetag>${one.etag}</d:getetag><d:getcontenttype>text/vcard; charset=utf-8</d:getcontenttype>`)); }
    else return res.status(404).end();
    send(res, multi(out.join('')));
  };
  const report = (req, res) => {
    if (!fullPath(req).startsWith(BOOK)) return res.status(404).end();
    const body = typeof req.body === 'string' ? req.body : '', list = cards(), out = [];
    const data = c => `<d:getetag>${c.etag}</d:getetag><card:address-data>${xml(c.text)}</card:address-data>`;
    if (/addressbook-multiget/i.test(body)) {
      const wanted = [...body.matchAll(/<(?:[\w-]+:)?href[^>]*>\s*([^<\s]+)\s*<\//gi)].map(m => { try { return decodeURI(m[1]); } catch { return m[1]; } });
      for (const h of wanted.slice(0, 5000)) { const c = list.find(x => x.href === h); out.push(c ? resp(c.href, data(c)) : `<d:response><d:href>${xml(h)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`); }
    } else for (const c of list) out.push(resp(c.href, data(c)));
    send(res, multi(out.join(''), /sync-collection/i.test(body) ? `<d:sync-token>data:,${ctagOf(list)}</d:sync-token>` : ''));
  };
  app.use('/.well-known/carddav', (req, res) => res.redirect(301, ROOT));
  app.use('/dav', express.text({ type: () => true, limit: '1mb' }), (req, res) => {
    if (!authed(req, res)) return;
    res.set('DAV', '1, 3, addressbook'); res.set('Cache-Control', 'no-store');
    switch (req.method) {
      case 'OPTIONS': return res.set('Allow', 'OPTIONS, GET, HEAD, PROPFIND, REPORT').status(204).end();
      case 'PROPFIND': return propfind(req, res);
      case 'REPORT': return report(req, res);
      case 'GET': case 'HEAD': { const c = cards().find(x => x.href === fullPath(req)); if (!c) return res.status(404).end(); res.set({ 'Content-Type': 'text/vcard; charset=utf-8', ETag: c.etag }); return req.method === 'HEAD' ? res.end() : res.send(c.text); }
      default: return res.status(403).set('Allow', 'OPTIONS, GET, HEAD, PROPFIND, REPORT').type('text/plain').send('This address book is read-only.');
    }
  });
};
