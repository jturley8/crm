// People, organizations, projects, time, expenses: create/edit/delete, duplicates, vCards
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, LOCALES, S, actor, api, audit, authUser, bad, blank, can, clean, createInvoice, db, explainMailError, getCompany, getSettings,
  listInvoices, mailOk, money, parseAddress, scope, sendMail, today, wrap
} = ctx;
// ---------- generic CRUD ----------
const SCHEMAS = {
  contacts: { company_id: S.fk('companies'), name: S.str(200, true), company: S.str(200), email: S.email, phone: S.str(60), email_label: S.str(30), phone_label: S.str(30), address: S.str(1000), country: v => countryCode(v), currency: S.enm(...CURRENCIES), locale: S.enm(...LOCALES),
    tax_id: S.str(60), rate: S.int(0, 1e9), terms_days: S.int(0, 365, true), status: v => { if (blank(v)) return undefined; const ok = ctx.contactStatuses().find(x => x.toLowerCase() === String(v).trim().toLowerCase()); if (!ok) throw bad(`"${v}" is not one of your contact statuses`); return ok; }, notes: S.str(10000),
    organization_id: S.fk('organizations', true), archived: S.bool, job_title: S.str(120), first_name: S.str(100), last_name: S.str(100), street: S.str(300), address2: S.str(300), city: S.str(100), region: S.str(100), postcode: S.str(20), tags: S.tags, custom: S.custom },
  projects: { contact_id: S.fk('contacts'), name: S.str(200, true), status: S.enm('proposed', 'active', 'on_hold', 'done'), rate: S.int(0, 1e9), budget: S.int(0, 1e12), start_date: S.date(true), due_date: S.date(true), notes: S.str(10000),
    billing: S.enm('hourly', 'fixed'), fixed_fee: S.int(0, 1e12), budget_hours: S.num(0, 100000) },
  time_entries: { project_id: S.fk('projects'), date: S.date(), hours: S.num(0, 1000), description: S.str(1000), rate: S.int(0, 1e9), task_id: S.fk('project_tasks', true) },
  activities: { contact_id: S.fk('contacts', true), organization_id: S.fk('organizations', true), project_id: S.fk('projects', true), deal_id: S.fk('deals', true), type: S.enm('note', 'call', 'email', 'meeting', 'task'), text: S.str(10000), date: S.date(), due_date: S.date(true), done: S.bool, pinned: S.bool },
  expenses: { company_id: S.fk('companies'), contact_id: S.fk('contacts', true), billable: S.bool, date: S.date(), vendor: S.str(200), category: S.str(60), amount: S.int(0, 1e12), currency: S.enm(...CURRENCIES), notes: S.str(5000), miles: S.num(0, 100000), mile_rate: S.int(0, 1e7) },
  recurring: { contact_id: S.fk('contacts'), project_id: S.fk('projects', true), description: S.str(1000, true), amount: S.int(0, 1e12), interval: S.enm('monthly', 'quarterly', 'yearly'), next_date: S.date(), terms_days: S.int(0, 365, true), auto_send: S.bool, active: S.bool, items: v => String(v || ''), notes: S.str(5000), po_number: S.str(60) },
};
const REQUIRED = { contacts: ['name'], projects: ['contact_id', 'name'], time_entries: ['project_id'], activities: ['text'], expenses: [], recurring: ['contact_id', 'description', 'amount', 'next_date'] };
const rateFor = projectId => {          // hourly rate fallback: project → client → system default
  const r = db.prepare('SELECT p.rate pr, c.rate cr FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?').get(projectId);
  return (r && (r.pr || r.cr)) || Math.round(+getSettings().default_rate || 0);
};
const taskInProject = (taskId, projectId) => { if (taskId && !db.prepare('SELECT 1 FROM project_tasks WHERE id=? AND project_id=?').get(taskId, projectId)) throw bad('That task belongs to a different project'); };
const mileageAmount = (d, row = {}) => { if (!('miles' in d) && !('mile_rate' in d)) return; const m = d.miles ?? row.miles, r = d.mile_rate ?? row.mile_rate; if (m > 0 && r > 0) d.amount = Math.round(m * r); };      // distance × rate sets the amount
// a recurring invoice's lines: checked like an invoice's, kept together, with the first line and the total before tax beside them for lists
function recurringLines(body) {
  if (body.items === undefined) { if ('description' in body || 'amount' in body) body.items = ''; return; }       // the one-line form
  const L = ctx.lineItems(body.items).map(({ kind, description, details, qty, unit_price, disc_pct, disc_amt, notax }) => ({ kind, description, details, qty, unit_price, disc_pct, disc_amt, notax })), first = L.find(i => !i.kind && i.description.trim());
  if (!first) throw bad('Describe at least one line');
  body.description = first.description; body.amount = L.reduce((n, i) => n + (i.kind ? 0 : ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt)), 0); body.items = JSON.stringify(L);
  if (body.amount < 0) throw bad('The lines come to less than nothing');
}
const recurringOut = r => r && { ...r, items: r.items ? JSON.parse(r.items) : [{ kind: '', description: r.description, details: '', qty: 1, unit_price: r.amount, disc_pct: 0, disc_amt: 0, notax: false }] };
function createRow(t, body) {
  const schema = SCHEMAS[t];
    if (t === 'recurring') recurringLines(body);
    if (t === 'contacts' && blank(body.name) && (body.first_name || body.last_name)) body.name = [body.first_name, body.last_name].filter(Boolean).join(' ').trim();
    for (const k of REQUIRED[t]) if (blank(body[k]) || (typeof body[k] === 'string' && !body[k].trim())) throw bad(`${k.replace(/_/g, ' ')} is required`);
    const d = clean(body, schema), pts = t === 'contacts' && body.points !== undefined ? ctx.cleanPoints(body.points, d.country) : null;
    if (t === 'contacts') { contactParts(d); applyCountryDefaults(d, body.country); linkOrganization(d); }
    if (t === 'expenses') { mileageAmount(d); d.company_id ??= getCompany().id; d.date ??= today(); d.currency ??= getSettings().base_currency; }
    if (t === 'projects' && !d.rate) d.rate = db.prepare('SELECT rate FROM contacts WHERE id=?').get(d.contact_id)?.rate || 0;
    if (t === 'time_entries') { d.date ??= today(); d.hours ??= 0; if (!d.rate) d.rate = rateFor(d.project_id); taskInProject(d.task_id, d.project_id); }
    if (t === 'activities') { d.date ??= today(); d.by = actor.getStore()?.name || ''; if (!['contact_id', 'organization_id', 'project_id', 'deal_id'].some(k => d[k])) throw bad('A note has to belong to a person, organization, project or lead'); if (d.done) d.done_at = ctx.nowSql(); }
    if (t === 'recurring') { d.start_date = d.next_date; d.terms_days ??= 30; }
    if (t === 'recurring' && d.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(d.project_id).contact_id !== d.contact_id) throw bad('That project belongs to a different client');
    if (t === 'projects' && body.template_id && !db.prepare('SELECT 1 FROM project_templates WHERE id=?').get(+body.template_id)) throw bad('That template no longer exists');
    const keys = Object.keys(d);
    const r = db.prepare(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(d));
    if (pts) ctx.savePoints('contact', r.lastInsertRowid, pts);
    if (t === 'projects' && body.template_id) ctx.applyTemplate(r.lastInsertRowid, +body.template_id);   // start with a template's tasks
    if (t === 'time_entries') ctx.applyBlocks(ctx.contactOfProject(d.project_id));                         // counts down any prepaid hours
    return r.lastInsertRowid;
}
const TRASH = { contacts: ['person', r => r.company && r.company !== r.name ? `${r.name}, ${r.company}` : r.name], projects: ['project', r => r.name], time_entries: ['time', r => `${r.hours} h: ${r.description || 'no description'}`], activities: ['note', r => r.text],
  expenses: ['expense', r => [r.vendor || r.category, ctx.money(r.amount, r.currency)].filter(Boolean).join(', ')], recurring: ['recurring', r => r.description] };
for (const [t, schema] of Object.entries(SCHEMAS)) {
  api.post('/' + t, wrap((req, res) => res.json({ id: createRow(t, req.body) })));
  api.put('/' + t + '/:id', wrap((req, res) => {
    const row = db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(req.params.id);
    if (!row) throw bad('Not found', 404);
    if (t === 'time_entries' && row.billed_invoice_id && !row.block_id) throw bad('This time has been billed — void the invoice to edit it');
    if (t === 'recurring' && req.body) recurringLines(req.body);
    // a value sent back unchanged is left alone, so an older record whose data predates today's rules (a status no longer in the list, an imported note) can still be edited
    for (const k of Object.keys(req.body || {})) if (k in row && k !== 'id' && req.body[k] !== null && typeof req.body[k] !== 'object' && String(req.body[k]) === String(row[k] ?? '')) delete req.body[k];
    const d = clean(req.body, schema), pts = t === 'contacts' && req.body.points !== undefined ? ctx.cleanPoints(req.body.points, d.country ?? row.country) : null;
    if (t === 'contacts') { contactParts(d, row); linkOrganization(d, true); }
    if (t === 'expenses') mileageAmount(d, row);
    if (t === 'activities' && 'done' in d) d.done_at = d.done ? ctx.nowSql() : '';
    for (const k of REQUIRED[t]) if (k in d && !d[k] && d[k] !== 0) throw bad(`${k.replace(/_/g, ' ')} is required`);
    if (t === 'time_entries' && 'rate' in d && !d.rate) d.rate = rateFor(row.project_id);
    if (t === 'time_entries' && d.task_id) taskInProject(d.task_id, d.project_id || row.project_id);
    if (t === 'time_entries' && !('task_id' in d) && row.task_id && d.project_id && d.project_id !== row.project_id) d.task_id = null;   // moved to another project: the old project's task no longer applies
    if (t === 'recurring' && d.project_id && db.prepare('SELECT contact_id FROM projects WHERE id=?').get(d.project_id).contact_id !== (d.contact_id || row.contact_id)) throw bad('That project belongs to a different client');
    if (t === 'recurring' && d.next_date && d.next_date !== row.next_date) d.start_date = d.next_date;
    if (t === 'recurring' && 'terms_days' in d && d.terms_days === null) d.terms_days = 30;
    const keys = Object.keys(d);
    if (t === 'time_entries') ctx.releaseEntry(row);       // prepaid time comes off its block and goes back on after the edit
    if (keys.length) db.prepare(`UPDATE ${t} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(d), row.id);
    if (t === 'time_entries') { ctx.applyBlocks(ctx.contactOfProject(row.project_id)); if (d.project_id && d.project_id !== row.project_id) ctx.applyBlocks(ctx.contactOfProject(d.project_id)); }
    if (pts) ctx.savePoints('contact', row.id, pts);
    res.json({ ok: true });
  }));
  api.delete('/' + t + '/:id', wrap((req, res) => {
    const row = db.prepare(`SELECT * FROM ${t} WHERE id=?`).get(req.params.id);
    if (!row) throw bad('Not found', 404);
    if (t === 'contacts' && db.prepare('SELECT 1 FROM invoices WHERE contact_id=?').get(row.id)) throw bad("This person has invoices, so they can't be deleted (the invoices must keep their client). Archive them instead: More, then Archive.");
    if (t === 'time_entries' && row.billed_invoice_id && !row.block_id) throw bad('This time has been billed — void the invoice first');
    if (t === 'projects' && db.prepare('SELECT 1 FROM invoices WHERE project_id=?').get(row.id)) throw bad('This project has invoices — mark it done instead of deleting');
    const undo = ctx.trash(TRASH[t][0], row.id, TRASH[t][1](row), () => {
      if (t === 'contacts') { db.prepare('DELETE FROM activities WHERE contact_id=?').run(row.id); db.prepare('DELETE FROM recurring WHERE contact_id=?').run(row.id); for (const p of db.prepare('SELECT id FROM projects WHERE contact_id=?').all(row.id)) { db.prepare('DELETE FROM time_entries WHERE project_id=?').run(p.id); db.prepare('DELETE FROM recurring WHERE project_id=?').run(p.id); db.prepare('DELETE FROM projects WHERE id=?').run(p.id); } }
      if (t === 'projects') { db.prepare('DELETE FROM time_entries WHERE project_id=?').run(row.id); db.prepare('DELETE FROM project_tasks WHERE project_id=?').run(row.id); db.prepare('UPDATE recurring SET project_id=NULL WHERE project_id=?').run(row.id); }
      db.prepare(`DELETE FROM ${t} WHERE id=?`).run(row.id);
    });
    res.json({ ok: true, undo });
  }));
}
function applyCountryDefaults(d) {
  const s = getSettings();
  d.company_id ??= getCompany().id;
  d.country = d.country ? (ISO_COUNTRIES.has(String(d.country).toUpperCase()) ? String(d.country).toUpperCase() : 'other') : '';
  if (d.country === 'GB') { d.currency ??= 'GBP'; d.locale ??= 'en-GB'; }
  else if (d.country === 'US') { d.currency ??= 'USD'; d.locale ??= 'en-US'; }
  else { d.currency ??= s.default_currency; d.locale ??= s.default_locale; }
  d.rate ??= Math.round(+s.default_rate || 0);
}

// name and address are stored in parts AND as one combined text (name, address) that invoices, PDFs and emails keep using
const ADDR_PARTS = ['street', 'address2', 'city', 'region', 'postcode'];
const splitName = n => { n = String(n || '').trim().replace(/\s+/g, ' '); const i = n.lastIndexOf(' '); return i < 0 ? { first_name: n, last_name: '' } : { first_name: n.slice(0, i), last_name: n.slice(i + 1) }; };
// first + last name for any person (a lead, a staff user): send first_name/last_name, or just a full name to be split; the full name is always kept in step
function namePartsOf(d, row = {}, f = 'first_name', l = 'last_name', full = 'name') {
  if (f in d || l in d) {
    d[f] = String(f in d ? d[f] : row[f] || '').trim(); d[l] = String(l in d ? d[l] : row[l] || '').trim();
    d[full] = [d[f], d[l]].filter(Boolean).join(' ');
  } else if (typeof d[full] === 'string' && d[full].trim() && (!row.id || d[full].trim() !== row[full])) { const p = splitName(d[full]); d[f] = p.first_name; d[l] = p.last_name; }
}
const firstOf = o => (o && (o.first_name || String(o.name || '').trim().split(/\s+/)[0])) || 'there';
function composeAddress(d, row = {}) {
  if (!ADDR_PARTS.some(k => k in d)) {                          // old-style callers that only send one address text
    if (typeof d.address === 'string') Object.assign(d, parseAddress(d.address));
    return;
  }
  const g = k => String((k in d ? d[k] : row[k]) || '').trim();
  d.address = [g('street'), g('address2'), [[g('city'), g('region')].filter(Boolean).join(', '), g('postcode')].filter(Boolean).join(' ')].filter(Boolean).join('\n');
}
const { parsePhoneNumberFromString, getCountries } = require('libphonenumber-js/max');
const ISO_COUNTRIES = new Set(getCountries());
const phoneCountry = c => { c = String(c || '').toUpperCase(); if (ISO_COUNTRIES.has(c)) return c; const dc = String(getSettings().default_country || '').toUpperCase(); return ISO_COUNTRIES.has(dc) ? dc : 'US'; };
let COUNTRY_NAMES = null;
function countryCode(text) {                      // "United Kingdom", "UK", "de", "Germany" → GB / GB / DE / DE; anything unrecognised → 'other'
  const t = String(text || '').trim(); if (!t) return '';
  const up = t.toUpperCase(); if (up === 'UK') return 'GB'; if (up === 'USA') return 'US';
  if (/^[A-Z]{2}$/.test(up) && ISO_COUNTRIES.has(up)) return up;
  if (!COUNTRY_NAMES) { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); COUNTRY_NAMES = new Map([...ISO_COUNTRIES].map(c => [String(dn.of(c)).toLowerCase(), c])); [['england', 'GB'], ['scotland', 'GB'], ['wales', 'GB'], ['northern ireland', 'GB'], ['great britain', 'GB'], ['united states of america', 'US'], ['america', 'US'], ['holland', 'NL'], ['uae', 'AE']].forEach(([k, v]) => COUNTRY_NAMES.set(k, v)); }
  return COUNTRY_NAMES.get(t.toLowerCase()) || 'other';
}
let COUNTRY_LIST = null;
function countryList() {                          // United States and United Kingdom first, then A to Z
  if (!COUNTRY_LIST) { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); const rest = [...ISO_COUNTRIES].filter(c => c !== 'US' && c !== 'GB').map(c => [c, String(dn.of(c))]).sort((x, y) => x[1].localeCompare(y[1])); COUNTRY_LIST = [['US', 'United States'], ['GB', 'United Kingdom'], ...rest, ['other', 'Other']]; }
  return COUNTRY_LIST;
}
function fmtPhone(raw, country) {                 // "(415) 555-2671" or "07911 123456" → "+1 415 555 2671" / "+44 7911 123456". Numbers that don't parse are kept as typed.
  raw = String(raw || '').trim(); if (!raw) return '';
  const p = parsePhoneNumberFromString(raw, phoneCountry(country));
  return p && p.isValid() ? p.formatInternational() : raw.replace(/\s+/g, ' ');
}
function contactParts(d, row = {}) {
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country ?? row.country);
  if ('first_name' in d || 'last_name' in d) {
    d.first_name = String('first_name' in d ? d.first_name : row.first_name || '').trim(); d.last_name = String('last_name' in d ? d.last_name : row.last_name || '').trim();
    d.name = [d.first_name, d.last_name].filter(Boolean).join(' ');
  } else if (typeof d.name === 'string' && d.name.trim() && (!row.id || d.name.trim() !== row.name)) Object.assign(d, splitName(d.name));
  composeAddress(d, row);
}
// a person's organization: pick one, or type a name (an existing organization with that name is reused, else one is created)
function linkOrganization(d, isUpdate) {
  if ('organization_id' in d && d.organization_id) { const o = db.prepare('SELECT name FROM organizations WHERE id=?').get(d.organization_id); if (!o) throw bad('That organization no longer exists'); d.company = o.name; return; }
  if ('organization_id' in d && !d.organization_id) { d.organization_id = null; if (!('company' in d) || isUpdate) d.company = ''; return; }
  if (typeof d.company === 'string' && d.company.trim()) {
    const name = d.company.trim(), o = db.prepare('SELECT id,name FROM organizations WHERE LOWER(name)=LOWER(?)').get(name);
    d.organization_id = o ? o.id : db.prepare('INSERT INTO organizations (name,phone,address,street,address2,city,region,postcode,country,tax_id) VALUES (?,?,?,?,?,?,?,?,?,?)').run(name, d.phone || '', d.address || '', d.street || '', d.address2 || '', d.city || '', d.region || '', d.postcode || '', d.country || '', d.tax_id || '').lastInsertRowid;
    d.company = o ? o.name : name;
  }
}
// other areas read these lists to pick a client; private notes stay with people who have contacts access (as on the single-record pages)
// the portal link opens the client's invoices and statement, so it goes only to people who may see both contacts and invoices
const hideNotes = req => { const u = authUser(req), show = can(u, 'contacts'), portal = show && can(u, 'invoices'); return r => { const o = show ? { ...r } : { ...r, notes: '' }; if (!portal) delete o.portal_token; return o; }; };
api.get('/organizations', wrap((req, res) => {
  res.json(db.prepare(`SELECT o.*, (SELECT COUNT(*) FROM contacts WHERE organization_id=o.id) AS people, (SELECT COUNT(*) FROM contacts WHERE organization_id=o.id AND status='client') AS clients,
    (SELECT COUNT(*) FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE c.organization_id=o.id AND p.status IN ('active','proposed')) AS open_projects,
    (SELECT GROUP_CONCAT(name, ', ') FROM (SELECT name FROM contacts WHERE organization_id=o.id ORDER BY id LIMIT 3)) AS people_names
    FROM organizations o ORDER BY LOWER(o.name)`).all().map(hideNotes(req)));
}));
api.get('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id);
  if (!o) throw bad('Not found', 404);
  const u = authUser(req);
  o.people = db.prepare('SELECT id,name,job_title,email,phone,status,currency,locale FROM contacts WHERE organization_id=? ORDER BY name').all(o.id);
  const ids = o.people.map(p => p.id), ph = ids.map(() => '?').join(',');
  o.projects = ids.length && can(u, 'projects') ? db.prepare(`SELECT p.*, c.name AS contact_name FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.contact_id IN (${ph}) ORDER BY p.id DESC`).all(...ids) : [];
  o.invoices = ids.length && can(u, 'invoices') ? listInvoices(`WHERE i.contact_id IN (${ph})`, ...ids) : [];
  o.points = can(u, 'contacts') ? ctx.pointsOf('organization', o.id) : [];
  o.deals = can(u, 'contacts') ? db.prepare(`${ctx.DEAL_SQL} WHERE d.organization_id=? ORDER BY d.id DESC`).all(o.id).map(ctx.dealOut) : [];
  if (!can(u, 'contacts')) o.notes = '';
  res.json(o);
}));
const ORG_SCHEMA = { name: S.str(200, true), website: S.str(200), phone: S.str(60), phone_label: S.str(30), address: S.str(1000), street: S.str(300), address2: S.str(300), city: S.str(100), region: S.str(100), postcode: S.str(20), country: v => countryCode(v), tax_id: S.str(60), notes: S.str(10000) };
api.post('/organizations', wrap((req, res) => {
  const d = clean(req.body, ORG_SCHEMA), pts = req.body.points !== undefined ? ctx.cleanPoints(req.body.points, d.country) : null; if (!d.name || !d.name.trim()) throw bad('name is required');
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country);
  composeAddress(d); d.name = d.name.trim(); if (db.prepare('SELECT 1 FROM organizations WHERE LOWER(name)=LOWER(?)').get(d.name)) throw bad('An organization with that name already exists');
  const k = Object.keys(d), id = db.prepare(`INSERT INTO organizations (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid;
  if (pts) ctx.savePoints('organization', id, pts);
  res.json({ id });
}));
api.put('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  const d = clean(req.body, ORG_SCHEMA), pts = req.body.points !== undefined ? ctx.cleanPoints(req.body.points, d.country ?? o.country) : null; composeAddress(d, o);
  if ('phone' in d) d.phone = fmtPhone(d.phone, d.country ?? o.country);
  if ('name' in d) { d.name = (d.name || '').trim(); if (!d.name) throw bad('name is required'); if (db.prepare('SELECT 1 FROM organizations WHERE LOWER(name)=LOWER(?) AND id<>?').get(d.name, o.id)) throw bad('An organization with that name already exists'); }
  db.transaction(() => {
    const k = Object.keys(d); if (k.length) db.prepare(`UPDATE organizations SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), o.id);
    if (pts) ctx.savePoints('organization', o.id, pts);
    if (d.name) db.prepare('UPDATE contacts SET company=? WHERE organization_id=?').run(d.name, o.id);        // everywhere a person shows their company, it follows the rename
  })();
  res.json({ ok: true });
}));
api.delete('/organizations/:id', wrap((req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  if (db.prepare('SELECT 1 FROM contacts WHERE organization_id=?').get(o.id)) throw bad('This organization still has people. Move or delete them first.');
  res.json({ ok: true, undo: ctx.trash('organization', o.id, o.name, () => db.prepare('DELETE FROM organizations WHERE id=?').run(o.id)) });
}));
api.get('/contacts', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT c.*,
  (SELECT COUNT(*) FROM projects WHERE contact_id=c.id AND status IN ('active','proposed')) AS open_projects
  FROM contacts c WHERE (? IS NULL OR c.company_id=?) ORDER BY LOWER(COALESCE(NULLIF(c.company,''),c.name))`).all(co, co).map(hideNotes(req))); }));
// what the Contacts lists show beside each person and organization: owed, not billed yet, last contact and next step (the same rules as clientSummary, for everyone at once)
const lead1 = t => ctx.RT.first(t).slice(0, 120), subj = a => a.type === 'email' ? (/^Subject: (.*)$/m.exec(a.text) || [])[1] || '' : lead1(a.text);
api.get('/contacts/glance', wrap((req, res) => {
  const u = authUser(req), co = scope(req), who = new Map(db.prepare('SELECT id, organization_id, currency FROM contacts WHERE (? IS NULL OR company_id=?)').all(co, co).map(c => [c.id, c])), people = {}, orgs = {};
  const at = (box, id) => box[id] ??= { owes: {}, overdue: {}, hours: 0, unbilled: {}, last: null, next: null };
  const both = (id, fn) => { const c = who.get(id); if (!c) return; fn(at(people, id), c); if (c.organization_id) fn(at(orgs, c.organization_id), c); };
  const add = (o, k, v) => { o[k] = (o[k] || 0) + v; };
  if (can(u, 'invoices')) for (const i of listInvoices("WHERE i.status='sent'")) both(i.contact_id, g => { if (i.balance) add(g.owes, i.currency, i.balance); if (i.display_status === 'overdue') add(g.overdue, i.currency, i.balance); });
  if (can(u, 'time') && can(u, 'projects|invoices')) for (const r of db.prepare(`SELECT p.contact_id, t.hours, COALESCE(NULLIF(t.rate,0), p.rate, 0) rate FROM time_entries t JOIN projects p ON p.id=t.project_id WHERE p.billing<>'fixed' AND t.billed_invoice_id IS NULL AND t.hours>0`).all())
    both(r.contact_id, (g, c) => { g.hours = +(g.hours + r.hours).toFixed(2); add(g.unbilled, c.currency, ctx.lineAmt(r.hours, r.rate)); });
  const newer = a => g => { if (!g.last || a.date > g.last.date) g.last = { date: a.date, type: a.type, text: subj(a) }; }, sooner = a => g => { if (!g.next || a.due_date < g.next.date) g.next = { id: a.id, date: a.due_date, text: lead1(a.text) }; };
  const each = (rows, fn) => { for (const a of rows) { if (a.contact_id) both(a.contact_id, fn(a)); else if (a.organization_id) fn(a)(at(orgs, a.organization_id)); } };
  each(db.prepare("SELECT contact_id, organization_id, date, type, text FROM activities WHERE (contact_id IS NOT NULL OR organization_id IS NOT NULL) AND type IN ('call','email','meeting') AND date<=date('now','+1 day') ORDER BY date DESC, id DESC").all(), newer);
  each(db.prepare("SELECT id, contact_id, organization_id, due_date, text FROM activities WHERE (contact_id IS NOT NULL OR organization_id IS NOT NULL) AND done=0 AND due_date<>'' ORDER BY due_date, id").all(), sooner);
  res.json({ people, orgs });
}));
// ---- duplicates and merging people ----
const digits = v => String(v || '').replace(/\D/g, '');
const normName = v => String(v || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
api.get('/phone/format', wrap((req, res) => {     // used by the forms to tidy a number as soon as it is typed
  const raw = String(req.query.number || '').slice(0, 60), p = raw.trim() ? parsePhoneNumberFromString(raw, phoneCountry(req.query.country)) : null;
  res.json({ value: fmtPhone(raw, req.query.country), valid: !!(p && p.isValid()), type: p && p.isValid() ? (p.getType() || '').toLowerCase() : '', country: p && p.country || '' });
}));
// before adding someone: anyone already here with the same email, phone, or name (and company)?
api.get('/contacts/similar', wrap((req, res) => {
  const em = String(req.query.email || '').trim().toLowerCase(), ph = digits(req.query.phone), nm = normName(req.query.name), co = normName(req.query.company);
  if (!em && ph.length < 7 && !nm) return res.json([]);
  const found = new Map(), add = (r, why) => { const x = found.get(r.id) || { id: r.id, name: r.name, company: r.company || '', email: r.email || '', archived: !!r.archived, why: [] }; if (!x.why.includes(why)) x.why.push(why); found.set(r.id, x); };
  if (em) for (const r of db.prepare(`SELECT c.* FROM contacts c WHERE lower(trim(c.email))=? OR c.id IN (SELECT contact_id FROM contact_points WHERE kind='email' AND lower(trim(value))=?)`).all(em, em)) add(r, 'same email');
  if (ph.length >= 7) for (const r of db.prepare(`SELECT c.*, c.phone AS p1, (SELECT GROUP_CONCAT(value,'|') FROM contact_points WHERE contact_id=c.id AND kind='phone') AS p2 FROM contacts c`).all())
    if ([r.p1, ...String(r.p2 || '').split('|')].some(v => digits(v).length >= 7 && digits(v).slice(-9) === ph.slice(-9))) add(r, 'same phone');
  if (nm) for (const r of db.prepare('SELECT * FROM contacts').all()) if (normName(r.name) === nm && (!co || !normName(r.company) || normName(r.company) === co)) add(r, 'same name');
  res.json([...found.values()].slice(0, 5));
}));
api.get('/duplicates', wrap((req, res) => {
  const co = scope(req);
  const rows = db.prepare(`SELECT c.id,c.name,c.company,c.email,c.phone,c.status,c.company_id,
    (SELECT COUNT(*) FROM invoices WHERE contact_id=c.id) invoices, (SELECT COUNT(*) FROM projects WHERE contact_id=c.id) projects
    FROM contacts c WHERE (? IS NULL OR c.company_id=? OR c.company_id IS NULL) ORDER BY c.id`).all(co, co);
  const keys = new Map();               // union-find so a person matched twice lands in one group
  const parent = new Map(rows.map(r => [r.id, r.id]));
  const find = x => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const why = new Map();
  const link = (k, r, reason) => { if (!k) return; const o = keys.get(k); if (o === undefined) { keys.set(k, r.id); return; } const a = find(o), b = find(r.id); if (a !== b) parent.set(b, a); (why.get(a) || why.set(a, new Set()).get(a)).add(reason); };
  for (const r of rows) {
    link(r.email.trim() && 'e:' + r.email.trim().toLowerCase(), r, 'same email');
    link(digits(r.phone).length >= 7 && 'p:' + digits(r.phone).slice(-9), r, 'same phone');
    link(normName(r.name).includes(' ') && 'n:' + normName(r.name) + '|' + normName(r.company), r, 'same name');
  }
  const groups = new Map();
  for (const r of rows) { const g = find(r.id); (groups.get(g) || groups.set(g, []).get(g)).push(r); }
  const out = [];
  for (const [g, list] of groups) if (list.length > 1) {
    const reasons = new Set(); for (const [k, v] of why) if (find(k) === g) v.forEach(x => reasons.add(x));
    out.push({ reasons: [...reasons], people: list });
  }
  res.json(out);
}));
api.post('/contacts/merge', wrap((req, res) => {
  const keep = Number(req.body.keep_id), ids = [...new Set((req.body.merge_ids || []).map(Number))].filter(x => x && x !== keep);
  if (!keep || !ids.length) throw bad('Pick who to keep and who to merge into them');
  const k = db.prepare('SELECT * FROM contacts WHERE id=?').get(keep); if (!k) throw bad('Not found', 404);
  const tables = db.prepare("SELECT m.name t FROM sqlite_master m WHERE m.type='table' AND m.name<>'contacts' AND EXISTS (SELECT 1 FROM pragma_table_info(m.name) WHERE name='contact_id')").all().map(r => r.t);
  db.transaction(() => {
    for (const id of ids) {
      const m = db.prepare('SELECT * FROM contacts WHERE id=?').get(id); if (!m) throw bad('Person ' + id + ' not found', 404);
      for (const t of tables) db.prepare(`UPDATE ${t} SET contact_id=? WHERE contact_id=?`).run(keep, id);
      db.prepare("UPDATE files SET owner_id=? WHERE owner_type='contact' AND owner_id=?").run(keep, id);
      const fill = {};                                                                  // anything the kept record lacks comes from the merged one
      for (const f of ['company', 'email', 'phone', 'address', 'street', 'address2', 'city', 'region', 'postcode', 'tax_id', 'job_title']) if (!String(k[f] || '').trim() && String(m[f] || '').trim()) fill[f] = m[f];
      if (!k.organization_id && m.organization_id) fill.organization_id = m.organization_id;
      if (!k.rate && m.rate) fill.rate = m.rate;
      const tg = S.tags([k.tags, m.tags].filter(Boolean).join(',')); if (tg !== (k.tags || '')) fill.tags = tg;
      try { const kc = JSON.parse(k.custom || '{}'), mc = JSON.parse(m.custom || '{}'), merged = { ...mc, ...kc }; if (JSON.stringify(merged) !== JSON.stringify(kc)) fill.custom = JSON.stringify(merged); } catch { }
      if (m.notes && m.notes.trim()) fill.notes = [k.notes, m.notes].filter(x => x && x.trim()).join('\n\n');
      const cols = Object.keys(fill);
      if (cols.length) { db.prepare(`UPDATE contacts SET ${cols.map(c => c + '=?').join(',')} WHERE id=?`).run(...cols.map(c => fill[c]), keep); Object.assign(k, fill); }
      // keep the other address as an extra point so nothing is lost
      for (const [kind, v] of [['email', m.email], ['phone', m.phone]]) if (v && v.trim() && v.trim().toLowerCase() !== String(k[kind] || '').trim().toLowerCase() && !db.prepare('SELECT 1 FROM contact_points WHERE contact_id=? AND kind=? AND lower(value)=lower(?)').get(keep, kind, v.trim())) db.prepare('INSERT INTO contact_points (contact_id,kind,label,value) VALUES (?,?,?,?)').run(keep, kind, 'merged', v.trim());
      db.prepare('DELETE FROM contacts WHERE id=?').run(id);
      audit('contact.merge', { user: req.user, detail: `kept #${keep}, merged ${m.name} (#${id})`, ip: req.ip });
    }
  })();
  res.json({ ok: true, id: keep });
}));
// ---------- vCard (.vcf): send a contact to someone, or import into Apple / Google / Outlook contacts ----------
const vEsc = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const vFold = line => { const out = []; let cur = ''; for (const ch of line) { if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ' ' + ch; } else cur += ch; } out.push(cur); return out.join('\r\n'); };
const extraAdr = (L, pts) => { for (const x of pts) if (x.kind === 'address') { const a = ctx.addrOf(x.value), l = String(x.label || '').toLowerCase(), t = /home/.test(l) ? 'HOME' : 'WORK'; L.push(`ADR;TYPE=${t}${x.label && !/^(work|home)$/i.test(x.label) ? `;X-LABEL=${vEsc(x.label)}` : ''}:;;${vEsc([a.street, a.address2].filter(Boolean).join(', '))};${vEsc(a.city)};${vEsc(a.region)};${vEsc(a.postcode)};${vEsc(a.country && a.country !== 'other' ? a.country : '')}`); } };
function vcardOf(c, pts = ctx.pointsOf('contact', c.id), uid = 'crm-contact-') {
  const org = c.organization_id ? db.prepare('SELECT name FROM organizations WHERE id=?').get(c.organization_id) : null;
  const first = c.first_name || '', last = c.last_name || (first ? '' : c.name || '');
  const L = ['BEGIN:VCARD', 'VERSION:3.0', `UID:${uid}${c.id}`, `FN:${vEsc(c.name)}`, `N:${vEsc(last)};${vEsc(first)};;;`];
  const orgName = (org && org.name) || c.company; if (orgName) L.push(`ORG:${vEsc(orgName)}`);
  if (c.job_title) L.push(`TITLE:${vEsc(c.job_title)}`);
  const type = (kind, label) => { const l = String(label || '').toLowerCase(), t = [kind === 'email' ? 'INTERNET' : null, /home/.test(l) ? 'HOME' : /work|office|accounts|assistant/.test(l) || !l ? 'WORK' : null, kind === 'phone' && /mobile|cell/.test(l) ? 'CELL' : null].filter(Boolean); return t.length ? ';TYPE=' + t.join(',') : ''; };
  const seen = new Set();
  const add = (kind, value, label) => { const v = String(value || '').trim(); if (!v || seen.has(kind + v.toLowerCase())) return; seen.add(kind + v.toLowerCase()); L.push(`${kind === 'email' ? 'EMAIL' : 'TEL'}${type(kind, label)}${label && !/^(work|home|mobile|cell)$/i.test(label) ? `;X-LABEL=${vEsc(label)}` : ''}:${kind === 'email' ? v : vEsc(v)}`); };
  add('email', c.email, c.email_label || 'Work'); add('phone', c.phone, c.phone_label || 'Work'); for (const x of pts) if (x.kind !== 'address') add(x.kind, x.value, x.label);
  const street = [c.street, c.address2].filter(Boolean).join(', ');
  if (street || c.city || c.region || c.postcode) L.push(`ADR;TYPE=WORK:;;${vEsc(street)};${vEsc(c.city)};${vEsc(c.region)};${vEsc(c.postcode)};${vEsc(c.country && c.country !== 'other' ? c.country : '')}`);
  else if (c.address) L.push(`ADR;TYPE=WORK:;;${vEsc(String(c.address).replace(/\r?\n/g, ', '))};;;;`);
  extraAdr(L, pts);
  if (c.notes) L.push(`NOTE:${vEsc(ctx.RT.plain(c.notes))}`);
  L.push('END:VCARD'); return L.map(vFold).join('\r\n');
}
const vcardFile = (res, name, cards) => { res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(cards.map(c => vcardOf(c)).join('\r\n') + '\r\n'); };
function vcardOfOrg(o) {          // an organization as a company card (shows as a company in Apple / Google contacts)
  const L = ['BEGIN:VCARD', 'VERSION:3.0', `UID:crm-organization-${o.id}`, `FN:${vEsc(o.name)}`, `N:;;;;`, `ORG:${vEsc(o.name)}`, 'X-ABShowAs:COMPANY'];
  const seen = new Set(), add = (kind, value, label) => { const v = String(value || '').trim(); if (!v || seen.has(kind + v.toLowerCase())) return; seen.add(kind + v.toLowerCase()); const l = String(label || '').toLowerCase(), t = /home/.test(l) ? 'HOME' : kind === 'phone' && /mobile|cell/.test(l) ? 'CELL' : 'WORK'; L.push(`${kind === 'email' ? 'EMAIL;TYPE=INTERNET,' + t : 'TEL;TYPE=' + t}${label && !/^(work|home|mobile|cell)$/i.test(label) ? `;X-LABEL=${vEsc(label)}` : ''}:${kind === 'email' ? v : vEsc(v)}`); };
  const opts = ctx.pointsOf('organization', o.id);
  add('phone', o.phone, o.phone_label || 'Work'); for (const x of opts) if (x.kind !== 'address') add(x.kind, x.value, x.label);
  const street = [o.street, o.address2].filter(Boolean).join(', ');
  if (street || o.city || o.region || o.postcode) L.push(`ADR;TYPE=WORK:;;${vEsc(street)};${vEsc(o.city)};${vEsc(o.region)};${vEsc(o.postcode)};${vEsc(o.country && o.country !== 'other' ? o.country : '')}`);
  else if (o.address) L.push(`ADR;TYPE=WORK:;;${vEsc(String(o.address).replace(/\r?\n/g, ', '))};;;;`);
  extraAdr(L, opts);
  if (o.website) L.push(`URL:${vEsc(o.website)}`);
  if (o.notes) L.push(`NOTE:${vEsc(ctx.RT.plain(o.notes))}`);
  L.push('END:VCARD'); return L.map(vFold).join('\r\n');
}
api.get('/organizations/:id/vcard.vcf', wrap((req, res) => { const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404); res.set({ 'Content-Type': 'text/vcard; charset=utf-8', 'Content-Disposition': `attachment; filename="${o.name.replace(/[^\w.-]+/g, '_')}.vcf"` }); res.send(vcardOfOrg(o) + '\r\n'); }));
api.post('/organizations/:id/vcard/email', wrap(async (req, res) => {
  const o = db.prepare('SELECT * FROM organizations WHERE id=?').get(req.params.id); if (!o) throw bad('Not found', 404);
  const co = getCompany(db.prepare('SELECT company_id FROM contacts WHERE organization_id=? AND company_id IS NOT NULL LIMIT 1').get(o.id)?.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = ctx.parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${o.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${o.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${o.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: vcardOfOrg(o), contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  ctx.logSentEmail({ to, subject, text, attach: `${o.name}.vcf` }); res.json({ ok: true });
}));
api.get('/contacts/vcards.vcf', wrap((req, res) => {          // everything in the list the person is looking at (same status filter as the list)
  const co = scope(req), st = String(req.query.status || '');
  const rows = db.prepare(`SELECT * FROM contacts WHERE (? IS NULL OR company_id=?) AND (?='' OR status=?) ORDER BY name`).all(co, co, st, st);
  vcardFile(res, 'contacts', rows);
}));
api.get('/contacts/:id/vcard.vcf', wrap((req, res) => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404); vcardFile(res, c.name, [c]); }));
api.post('/contacts/:id/vcard/email', wrap(async (req, res) => {
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404);
  const co = getCompany(c.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it under Settings → Email & payments.');
  const to = ctx.parseRecipients(req.body.to), note = String(req.body.message || '').slice(0, 2000).trim(), subject = `Contact details: ${c.name}`;
  const text = `${note ? note + '\n\n' : ''}The contact card for ${c.name} is attached. Open it to add them to your address book.\n\n${co.name}`;
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text, attachments: [{ filename: `${c.name.replace(/[^\w.-]+/g, '_')}.vcf`, content: vcardOf(c), contentType: 'text/vcard; charset=utf-8' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  ctx.logSentEmail({ contact_id: c.id, to, subject, text, attach: `${c.name}.vcf` }); res.json({ ok: true });
}));
// the money side of a client's history, for the timeline beside their notes: invoice events, payments, quotes and credit notes
const INV_EVENT = { created: 'created', sent: 'marked as sent', emailed: 'emailed', viewed: 'opened by the client', payment: 'payment received', paid: 'paid in full', void: 'voided', payment_removed: 'payment removed', reopened: 'reopened (balance due again)', auto_reminder: 'overdue reminder sent', edited_after_payment: 'edited after a payment', late_fee: 'late fee added', terms: 'terms agreed', refund: 'refund recorded', warning: 'needs attention' };
function moneyTimeline(contactId, u) {
  const out = [];
  if (can(u, 'invoices')) {
    for (const e of db.prepare(`SELECT e.at, e.type, e.detail, e.by, i.id, i.number FROM invoice_events e JOIN invoices i ON i.id=e.invoice_id WHERE i.contact_id=? AND e.type IN (${Object.keys(INV_EVENT).map(() => '?').join(',')}) ORDER BY e.id DESC LIMIT 300`).all(contactId, ...Object.keys(INV_EVENT)))
      out.push({ at: e.at, kind: 'invoice', label: 'Invoice', text: `${e.number} ${INV_EVENT[e.type]}${e.detail && !['created'].includes(e.type) ? ': ' + e.detail : ''}`, by: e.by || '', href: `#/invoice/${e.id}`, good: ['payment', 'paid'].includes(e.type) });
    for (const c of db.prepare('SELECT id, number, date, currency, reason, created_at FROM credit_notes WHERE contact_id=? ORDER BY id DESC LIMIT 50').all(contactId))
      out.push({ at: c.created_at || c.date, kind: 'credit', label: 'Credit note', text: `${c.number} for ${money(ctx.creditTotals(c.id).total, c.currency)}${c.reason ? ': ' + c.reason : ''}`, href: `#/credit/${c.id}` });
  }
  if (can(u, 'quotes')) for (const q of db.prepare(`${ctx.QUOTE_SQL} WHERE q.contact_id=? ORDER BY q.id DESC LIMIT 50`).all(contactId).map(ctx.decorateQuote)) {
    const amt = money(q.total, q.currency), add = (at, what, good) => at && out.push({ at, kind: 'quote', label: 'Quote', text: `${q.number} (${amt}) ${what}`, href: `#/quote/${q.id}`, good });
    add(q.created_at || q.issue_date, 'created'); add(q.sent_at, 'sent'); add(q.viewed_at, 'opened by the client');
    if (q.responded_at) add(q.responded_at, q.status === 'accepted' ? `accepted by ${q.response_name || 'the client'}` : `declined by ${q.response_name || 'the client'}`, q.status === 'accepted');
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 300);
}
// the client at a glance: what they've been billed and paid, how quickly they pay, when you last spoke, what's next
function clientSummary(c, u) {
  const out = { money: [], credit: [], unbilled: null, avg_days_to_pay: null, paid_invoices: 0, last_contact: null, next_follow_up: null };
  if (can(u, 'invoices')) {
    const invs = listInvoices('WHERE i.contact_id=?', c.id).filter(i => i.status === 'sent' || i.status === 'paid'), cur = {};
    for (const i of invs) { const m = cur[i.currency] ??= { currency: i.currency, billed: 0, received: 0, outstanding: 0, overdue: 0, written_off: 0 };
      m.billed += i.total - i.credited; m.written_off += i.written_off || 0; m.received += i.paid - (i.written_off || 0); if (i.status === 'sent') { m.outstanding += i.balance; if (i.display_status === 'overdue') m.overdue += i.balance; } }
    out.money = Object.values(cur).sort((a, b) => b.billed - a.billed);
    out.credit = ctx.creditBalances ? ctx.creditBalances(c.id) : [];
    // days from issue to the payment that cleared it, for invoices paid in full by real payments (not credit or write-off), last 2 years
    const days = db.prepare(`SELECT julianday(MAX(p.date)) - julianday(i.issue_date) d FROM invoices i JOIN payments p ON p.invoice_id=i.id
      WHERE i.contact_id=? AND i.status='paid' AND i.issue_date>=date('now','-2 years') AND NOT EXISTS (SELECT 1 FROM payments w WHERE w.invoice_id=i.id AND w.method IN ('writeoff','credit')) GROUP BY i.id`).all(c.id).map(r => Math.max(0, r.d));
    if (days.length) { out.avg_days_to_pay = Math.round(days.reduce((a, b) => a + b, 0) / days.length); out.paid_invoices = days.length; }
  }
  if (can(u, 'time') && can(u, 'projects|invoices')) {        // hourly time not on an invoice yet, valued the way billing it would (project_id only when it is all on one project)
    const rows = db.prepare(`SELECT p.id, p.name, t.hours, COALESCE(NULLIF(t.rate,0), p.rate, 0) rate FROM time_entries t JOIN projects p ON p.id=t.project_id WHERE p.contact_id=? AND p.billing<>'fixed' AND t.billed_invoice_id IS NULL AND t.hours>0`).all(c.id);
    const names = [...new Map(rows.map(r => [r.id, r.name]))];
    if (rows.length) out.unbilled = { hours: +rows.reduce((n, r) => n + r.hours, 0).toFixed(2), value: rows.reduce((n, r) => n + ctx.lineAmt(r.hours, r.rate), 0), currency: c.currency, projects: names.length, project_id: names.length === 1 ? names[0][0] : null, project_name: names.length === 1 ? names[0][1] : '' };
  }
  if (can(u, 'contacts')) {
    const last = db.prepare(`SELECT date, type, text FROM activities WHERE contact_id=? AND type IN ('call','email','meeting') AND date<=date('now','+1 day') ORDER BY date DESC, id DESC LIMIT 1`).get(c.id);
    if (last) out.last_contact = { ...last, text: last.type === 'email' ? (/^Subject: (.*)$/m.exec(last.text) || [])[1] || '' : ctx.RT.first(last.text).slice(0, 120) };
    const next = db.prepare("SELECT id, due_date, text FROM activities WHERE contact_id=? AND done=0 AND due_date<>'' ORDER BY due_date LIMIT 1").get(c.id);
    if (next) out.next_follow_up = { ...next, text: ctx.RT.first(next.text).slice(0, 120) };
  }
  return out;
}
api.get('/contacts/:id', wrap((req, res) => {
  const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id);
  if (!c) throw bad('Not found', 404);
  const u = authUser(req);                    // this endpoint bundles several areas: include only what the viewer is allowed to see
  c.projects = can(u, 'projects') ? db.prepare('SELECT p.*, (SELECT COUNT(*) FROM project_tasks k WHERE k.project_id=p.id) AS tasks_total, (SELECT COALESCE(SUM(done),0) FROM project_tasks k WHERE k.project_id=p.id) AS tasks_done FROM projects p WHERE p.contact_id=? ORDER BY p.id DESC').all(c.id) : [];
  c.activities = can(u, 'contacts') ? ctx.notesFor('a.contact_id=? OR a.deal_id IN (SELECT id FROM deals WHERE contact_id=?)', c.id, c.id) : [];
  c.points = can(u, 'contacts') ? ctx.pointsOf('contact', c.id) : [];
  c.deals = can(u, 'contacts') ? db.prepare(`${ctx.DEAL_SQL} WHERE d.contact_id=? ORDER BY d.id DESC`).all(c.id).map(ctx.dealOut) : [];
  c.invoices = can(u, 'invoices') ? listInvoices('WHERE i.contact_id=?', c.id) : [];
  c.recurring = can(u, 'recurring') ? db.prepare('SELECT * FROM recurring WHERE contact_id=?').all(c.id) : [];
  c.meetings = can(u, 'contacts') && ctx.calUpcoming ? ctx.calUpcoming(c.id) : [];
  c.money = moneyTimeline(c.id, u);
  c.summary = clientSummary(c, u);
  if (!can(u, 'contacts')) { c.notes = ''; }
  if (!(can(u, 'contacts') && can(u, 'invoices'))) delete c.portal_token;
  res.json(c);
}));
// people who only pick a project (to log time or raise an invoice) get what that needs, not its notes, budget or, without invoices, its fee
const lessProject = (u, p) => { if (can(u, 'projects')) return p; const { notes, budget, budget_hours, unbilled_amount, last_worked, ...o } = p; void notes; void budget; void budget_hours; void unbilled_amount; void last_worked; if (!can(u, 'invoices')) delete o.fixed_fee; return o; };
api.get('/projects', wrap((req, res) => { const co = scope(req), pm = can(authUser(req), 'projects'); res.json(db.prepare(`SELECT p.*, c.name AS contact_name, c.company AS contact_company, c.currency AS currency, c.locale AS locale,
  COALESCE((SELECT SUM(hours) FROM time_entries WHERE project_id=p.id),0) AS hours,
  CASE WHEN p.billing='fixed' THEN 0 ELSE COALESCE((SELECT SUM(hours) FROM time_entries WHERE project_id=p.id AND billed_invoice_id IS NULL),0) END AS unbilled_hours,
  CASE WHEN p.billing='fixed' THEN 0 ELSE COALESCE((SELECT SUM(line_amt(hours,COALESCE(NULLIF(rate,0),p.rate,0))) FROM time_entries WHERE project_id=p.id AND billed_invoice_id IS NULL),0) END AS unbilled_amount,
  COALESCE((SELECT MAX(date) FROM time_entries WHERE project_id=p.id),'') AS last_worked
  FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY p.id DESC`).all(co, co)
  .map(p => { if (!pm) return lessProject(authUser(req), p); const g = ctx.progressOf(p); return { ...p, tasks_total: g.tasks_total, tasks_done: g.tasks_done, used_pct: g.used_pct, budget_state: g.budget_state, fixed_remaining: g.fixed_remaining }; })); }));
api.get('/projects/:id', wrap((req, res) => {
  const p = db.prepare(`SELECT p.*, c.name AS contact_name, c.company AS contact_company, c.currency AS currency, c.locale AS locale FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?`).get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const u = authUser(req);
  p.time = can(u, 'time') ? db.prepare('SELECT * FROM time_entries WHERE project_id=? ORDER BY date DESC, id DESC').all(p.id) : [];
  p.invoices = can(u, 'invoices') ? listInvoices('WHERE i.project_id=?', p.id) : [];
  const pm = can(u, 'projects');          // tasks and progress (hours, value, invoiced) are for people with project access, like time and invoices above
  p.tasks = pm ? db.prepare('SELECT t.*, COALESCE((SELECT SUM(hours) FROM time_entries WHERE task_id=t.id),0) AS hours FROM project_tasks t WHERE t.project_id=? ORDER BY t.done, t.position, t.id').all(p.id) : [];
  p.progress = pm ? ctx.progressOf(p) : ctx.NO_PROGRESS;
  res.json(lessProject(u, p));
}));
api.get('/time', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT t.*, p.name AS project_name, c.name AS contact_name, c.company AS contact_company, c.currency AS currency, p.billing AS billing
  FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY t.date DESC, t.id DESC LIMIT 500`).all(co, co)); }));

api.get('/recurring', wrap((req, res) => { const co = scope(req); res.json(db.prepare(`SELECT r.*, c.name AS contact_name, c.company AS contact_company, c.currency, c.locale FROM recurring r JOIN contacts c ON c.id=r.contact_id WHERE (? IS NULL OR c.company_id=?) ORDER BY r.next_date`).all(co, co).map(recurringOut)); }));

// bill unbilled time on a project
api.post('/projects/:id/bill-time', wrap((req, res) => {
  const p = db.prepare('SELECT p.*, c.currency FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?').get(req.params.id);
  if (!p) throw bad('Not found', 404);
  const entries = db.prepare('SELECT * FROM time_entries WHERE project_id=? AND billed_invoice_id IS NULL ORDER BY date').all(p.id);
  if (p.billing === 'fixed') throw bad('This project has a fixed fee. Use "Invoice the fixed fee" instead of billing hours.');
  if (!entries.length) throw bad('No unbilled time');
  const items = entries.map(e => ({ line_date: e.date, description: e.description || p.name, qty: e.hours, unit_price: e.rate || rateFor(p.id), time_entry_ids: [e.id] }));
  res.json({ id: createInvoice({ contact_id: p.contact_id, project_id: p.id, items, notes: '' }) });
}));

// month-end billing: every client's unbilled hourly time (and billable expenses) up to a date, turned into drafts in one go
const monthEnd = (req, through) => {
  const co = scope(req), u = authUser(req), withExp = can(u, 'expenses', 'view');
  const time = db.prepare(`SELECT t.*, p.name AS project_name, p.contact_id FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id
    WHERE t.billed_invoice_id IS NULL AND p.billing<>'fixed' AND t.date<=? AND t.hours>0 AND (? IS NULL OR c.company_id=?) ORDER BY t.date, t.id`).all(through, co, co);
  const exps = withExp ? db.prepare(`SELECT e.* FROM expenses e JOIN contacts c ON c.id=e.contact_id
    WHERE e.billable=1 AND e.invoice_id IS NULL AND e.date<=? AND e.currency=c.currency AND (? IS NULL OR c.company_id=?) ORDER BY e.date, e.id`).all(through, co, co) : [];
  const by = new Map(), get = id => {
    if (!by.has(id)) { const c = db.prepare('SELECT id,name,company,currency FROM contacts WHERE id=?').get(id); by.set(id, { contact_id: id, name: c.name, company: c.company, currency: c.currency, hours: 0, time_total: 0, expense_total: 0, projects: new Map(), entries: [], expenses: [] }); }
    return by.get(id);
  };
  for (const t of time) {
    const g = get(t.contact_id), rate = t.rate || rateFor(t.project_id), amt = ctx.lineAmt(t.hours, rate);   // rounded as the invoice line will be
    g.entries.push({ ...t, rate }); g.hours += t.hours; g.time_total += amt;
    const p = g.projects.get(t.project_id) || { id: t.project_id, name: t.project_name, hours: 0, total: 0 }; p.hours += t.hours; p.total += amt; g.projects.set(t.project_id, p);
  }
  for (const e of exps) { const g = get(e.contact_id); g.expenses.push(e); g.expense_total += e.amount; }
  return [...by.values()].map(g => ({ ...g, hours: +g.hours.toFixed(2), projects: [...g.projects.values()].map(p => ({ ...p, hours: +p.hours.toFixed(2) })), total: g.time_total + g.expense_total }))
    .sort((a, b) => (a.company || a.name).localeCompare(b.company || b.name));
};
const throughOf = v => { const d = blank(v) ? today() : String(v); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('Choose a valid date'); return d; };
api.get('/billing/month-end', wrap((req, res) => {
  const through = throughOf(req.query.through);
  res.json({ through, clients: monthEnd(req, through).map(g => ({ ...g, entries: g.entries.length, expenses: g.expenses.length })) });
}));
api.post('/billing/month-end', wrap((req, res) => {
  const through = throughOf(req.body.through), want = new Set((Array.isArray(req.body.contact_ids) ? req.body.contact_ids : []).map(Number));
  if (!want.size) throw bad('Choose at least one client');
  const made = [];
  db.transaction(() => {
    for (const g of monthEnd(req, through).filter(g => want.has(g.contact_id))) {
      const multi = g.projects.length > 1;
      const items = g.entries.map(e => ({ line_date: e.date, description: `${multi && e.description ? e.project_name + ': ' : ''}${e.description || e.project_name}`, qty: e.hours, unit_price: e.rate, time_entry_ids: [e.id] }))
        .concat(g.expenses.map(e => ({ description: [e.vendor || e.category, e.notes].filter(Boolean).join(' — '), line_date: e.date, qty: 1, unit_price: e.amount, expense_id: e.id })));
      if (!items.length) continue;
      made.push(createInvoice({ contact_id: g.contact_id, project_id: multi || !g.projects.length ? null : g.projects[0].id, items, notes: '' }));
    }
  })();
  if (!made.length) throw bad('Nothing left to bill for those clients');
  audit('invoice.month_end', { user: req.user, detail: `${made.length} draft invoice${made.length === 1 ? '' : 's'} through ${through}`, ip: req.ip });
  res.json({ ids: made });
}));

Object.assign(ctx, {
  applyCountryDefaults, contactParts, countryCode, countryList, createRow, firstOf, fmtPhone, linkOrganization, namePartsOf, splitName, vcardOf,
  vcardOfOrg
});
};
