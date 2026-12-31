// Editable dropdown lists, and emailing people and leads
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  S, actor, api, app, audit, authUser, bad, cfg, countryList, crypto, customFieldDefs, db, dealById, explainMailError, express, getCompany, getSettings,
  mailFor, mailOk, moveDeal, sendMail, setSetting, sha256, today, vcardOf, vcardOfOrg, wrap
} = ctx;
// ---------- editable dropdown lists ----------
const LIST_DEFAULTS = {
  lead_sources: ['Website', 'Referral', 'LinkedIn', 'Email', 'Phone call', 'Event', 'Existing client', 'Other'],
  lost_reasons: ['Price too high', 'Chose a competitor', 'No budget', 'No response', 'Timing not right', 'Project cancelled', 'Not a good fit'],
  job_titles: ['Owner', 'Director', 'Office manager', 'Operations manager', 'IT manager', 'Finance manager', 'Partner', 'Assistant'],
  expense_categories: ['Software & subscriptions', 'Hardware & equipment', 'Contractors', 'Travel', 'Office', 'Insurance & fees', 'Professional services', 'Other'],
  payment_methods: ['bank', 'check', 'cash', 'card', 'other'],
  tax_labels: ['Tax', 'VAT', 'Sales tax', 'GST'],
  point_labels: ['Work', 'Mobile', 'Home', 'Assistant', 'Accounts', 'Other'],
  phone_labels: ['Mobile', 'Work', 'Main', 'Home', 'Direct', 'Other'],
  email_labels: ['Work', 'Personal', 'Accounts', 'Other'],
  address_labels: ['Billing', 'Office', 'Home', 'Shipping', 'Other'],
  contact_statuses: ['lead', 'client', 'inactive'],
};
const LIST_NAMES = Object.keys(LIST_DEFAULTS);
const CORE_STATUSES = ['lead', 'client', 'inactive'];                // these three keep their meaning (a won lead becomes a client; the import defaults to client), so they can't be removed
const contactStatuses = () => getLists().contact_statuses;
const getLists = () => { let saved = {}; try { saved = JSON.parse(getSettings().lists || '{}'); } catch { } return Object.fromEntries(LIST_NAMES.map(n => [n, Array.isArray(saved[n]) ? saved[n] : LIST_DEFAULTS[n]])); };
const cleanListItems = items => {
  if (!Array.isArray(items)) throw bad('A list must be a list of words');
  const seen = new Set(), out = [];
  for (const raw of items) { const v = String(raw ?? '').replace(/\s+/g, ' ').trim(); if (!v) continue; if (v.length > 60) throw bad(`"${v.slice(0, 20)}…" is too long (max 60 characters)`); if (!seen.has(v.toLowerCase())) { seen.add(v.toLowerCase()); out.push(v); } }
  if (out.length > 200) throw bad('A list can have at most 200 items');
  return out;
};
api.get('/lists', wrap((req, res) => res.json({ lists: getLists(), defaults: LIST_DEFAULTS, custom_fields: customFieldDefs(), countries: countryList() })));
api.get('/api-key', wrap((req, res) => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403); res.json({ on: !!getSettings().api_key_hash, created: getSettings().api_key_at || '' }); }));
api.post('/api-key', wrap((req, res) => {         // makes (or replaces) the key; it is shown once and only a hash is kept
  if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403);
  const key = 'crm_ro_' + crypto.randomBytes(32).toString('base64url'); setSetting('api_key_hash', sha256(key)); setSetting('api_key_at', new Date().toISOString());
  audit('api_key_created', { user: authUser(req), ip: req.ip }); res.json({ key });
}));
api.delete('/api-key', wrap((req, res) => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage the API key', 403); setSetting('api_key_hash', ''); setSetting('api_key_at', ''); audit('api_key_removed', { user: authUser(req), ip: req.ip }); res.json({ on: false }); }));
const adminOnly = req => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage phone sync', 403); };
api.get('/phone-sync', wrap((req, res) => { adminOnly(req); res.json({ on: !!getSettings().sync_key_hash, created: getSettings().sync_key_at || '', server: cfg.BASE_URL }); }));
api.post('/phone-sync', wrap((req, res) => {       // makes (or replaces) the phone-sync key; shown once, only a hash is kept
  adminOnly(req); const key = 'crm_ps_' + crypto.randomBytes(32).toString('base64url');
  setSetting('sync_key_hash', sha256(key)); setSetting('sync_key_at', new Date().toISOString()); audit('phone_sync_key_created', { user: authUser(req), ip: req.ip }); res.json({ key, server: cfg.BASE_URL });
}));
api.delete('/phone-sync', wrap((req, res) => { adminOnly(req); setSetting('sync_key_hash', ''); setSetting('sync_key_at', ''); audit('phone_sync_key_removed', { user: authUser(req), ip: req.ip }); res.json({ on: false }); }));
require('../lib/carddav')({ app, express, db, getSettings, sha256, crypto, vcardOf: c => vcardOf(c), vcardOfOrg: o => vcardOfOrg(o) });
api.put('/custom-fields', wrap((req, res) => {          // the extra fields shown on people and leads: [{label, type: text|number|date}]
  const list = req.body.fields; if (!Array.isArray(list)) throw bad('Fields must be a list'); if (list.length > 20) throw bad('At most 20 custom fields');
  const old = customFieldDefs(), out = [], seen = new Set();
  for (const f of list) {
    if (!f || typeof f !== 'object') continue;
    const label = S.str(60)(f.label); if (!label) continue;
    if (seen.has(label.toLowerCase())) throw bad(`"${label}" is listed twice`); seen.add(label.toLowerCase());
    const type = ['text', 'number', 'date'].includes(f.type) ? f.type : 'text';
    const keep = old.find(o => o.key === f.key);                                     // renaming keeps the key, so saved values stay attached
    let key = keep ? keep.key : label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'field';
    while (!keep && (old.some(o => o.key === key) || out.some(o => o.key === key))) key += '_';
    out.push({ key, label, type });
  }
  setSetting('custom_fields', JSON.stringify(out)); res.json({ custom_fields: out });
}));
api.put('/lists/:name', wrap((req, res) => {
  if (!LIST_NAMES.includes(req.params.name)) throw bad('Unknown list', 404);
  const all = getLists(); all[req.params.name] = req.body.reset ? LIST_DEFAULTS[req.params.name] : cleanListItems(req.body.items);
  if (req.params.name === 'contact_statuses') all.contact_statuses = [...CORE_STATUSES.filter(c => !all.contact_statuses.some(x => x.toLowerCase() === c)), ...all.contact_statuses];
  setSetting('lists', JSON.stringify(all)); res.json({ items: all[req.params.name] });
}));
api.post('/lists/:name/add', wrap((req, res) => {   // "Add new…" from inside a dropdown
  if (!LIST_NAMES.includes(req.params.name)) throw bad('Unknown list', 404);
  const all = getLists(), v = cleanListItems([req.body.value])[0]; if (!v) throw bad('Type something to add');
  const have = all[req.params.name].find(x => x.toLowerCase() === v.toLowerCase());
  if (!have) { all[req.params.name] = cleanListItems([...all[req.params.name], v]); setSetting('lists', JSON.stringify(all)); }
  res.json({ value: have || v, items: all[req.params.name] });
}));

// ---------- email people and leads; every email the CRM sends is kept in the notes timeline ----------
function logSentEmail({ contact_id = null, deal_id = null, prospect_id = null, to, subject, text, attach = '' }) {
  try {
    const body = `To: ${[].concat(to).join(', ')}\nSubject: ${subject}${attach ? `\nAttached: ${attach}` : ''}\n\n${ctx.RT.plain(text)}`.slice(0, 10000);
    db.prepare("INSERT INTO activities (contact_id,deal_id,prospect_id,type,text,date,by) VALUES (?,?,?,'email',?,?,?)").run(contact_id, deal_id, prospect_id, body, today(), actor.getStore()?.name || '');
  } catch (e) { console.error('log email', e.message); }
}
const TEMPLATE_DEFAULTS = [
  { name: 'Thanks for your enquiry', subject: 'Thanks for getting in touch', body: "Hi {first_name},\n\nThanks for getting in touch. I'd be glad to help. Would you be free for a short call this week to talk through what you need?\n\nBest,\n{my_company}" },
  { name: 'Follow up', subject: 'Following up', body: "Hi {first_name},\n\nJust following up on my last message. Let me know if you have any questions, or if now isn't the right time.\n\nBest,\n{my_company}" },
  { name: 'Proposal check-in', subject: 'Checking in on the proposal', body: "Hi {first_name},\n\nI wanted to check whether you've had a chance to look over the proposal. Happy to go through it together or adjust anything.\n\nBest,\n{my_company}" },
];
const getTemplates = () => { try { const t = JSON.parse(getSettings().email_templates || 'null'); return Array.isArray(t) ? t : TEMPLATE_DEFAULTS; } catch { return TEMPLATE_DEFAULTS; } };
api.get('/email/status', wrap((req, res) => { const m = mailFor(+req.query.company_id || null); res.json({ enabled: !!m.mailer && !!m.from, from: m.from || '', copy_me: getSettings().mail_copy_me === '1' }); }));
api.get('/email-templates', wrap((req, res) => res.json({ templates: getTemplates(), defaults: TEMPLATE_DEFAULTS })));
api.put('/email-templates', wrap((req, res) => {
  if (req.body.reset) { setSetting('email_templates', 'null'); return res.json({ templates: TEMPLATE_DEFAULTS }); }
  if (!Array.isArray(req.body.templates) || req.body.templates.length > 20) throw bad('Up to 20 templates');
  const t = req.body.templates.filter(x => x && typeof x === 'object').map(x => ({ name: S.str(60)(x.name), subject: S.str(200)(x.subject), body: S.str(5000)(x.body) })).filter(x => x.name);
  setSetting('email_templates', JSON.stringify(t)); res.json({ templates: t });
}));
async function sendPersonalEmail(req, { contact, deal }) {
  const co = getCompany((contact || deal)?.company_id);
  if (!mailOk(co.id)) throw bad('Email is not connected yet for this company. Connect it on the Companies page, or under Settings → Email & payments.');
  const to = ctx.parseRecipients(req.body.to), subject = S.str(300)(req.body.subject).trim(), text = String(req.body.body || '').slice(0, 10000).trim();
  if (!subject) throw bad('Add a subject'); if (!text) throw bad('Write a message');
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, text }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: deal ? null : contact.id, deal_id: deal ? deal.id : null, to, subject, text });
  if (deal && deal.stage === 'new') moveDeal(deal, 'contacted');          // replying to a new lead means you have made contact
}
api.post('/contacts/:id/email', wrap(async (req, res) => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(req.params.id); if (!c) throw bad('Not found', 404); await sendPersonalEmail(req, { contact: c }); res.json({ ok: true }); }));
api.post('/deals/:id/email', wrap(async (req, res) => { await sendPersonalEmail(req, { deal: dealById(req.params.id) }); res.json({ ok: true }); }));

Object.assign(ctx, {
  contactStatuses, logSentEmail
});
};
