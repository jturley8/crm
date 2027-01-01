// Recurring billing, notes, follow-ups, extra emails and phones
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  S, addDays, addMonths, api, authUser, bad, can, clampStr, createInvoice, db, fmtPhone, getInvoiceBy, invScoped, logEvent, mailOk, scope, today, wrap
} = ctx;
// ---------- recurring ----------
let recurringBusy = false;
const STEP = { monthly: 1, quarterly: 3, yearly: 12 };
function nextOccurrence(r) {                // anchored to the original start date so Jan 31 → Feb 28 → Mar 31 (no drift)
  const step = STEP[r.interval] || 1, start = r.start_date || r.next_date;
  const [y1, m1] = start.split('-').map(Number), [y2, m2] = r.cur.split('-').map(Number);
  let k = Math.max(0, Math.floor(((y2 - y1) * 12 + (m2 - m1)) / step));
  while (addMonths(start, k * step) <= r.cur) k++;
  return addMonths(start, k * step);
}
// {month}, {last month} and {year} in a line become the date the invoice is for, so "Support, {month}" reads "Support, January 2027"
const monthOf = d => new Date(d + 'T12:00:00Z').toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const fill = (t, d) => String(t || '').replace(/\{month\}/gi, () => monthOf(d)).replace(/\{last month\}/gi, () => monthOf(addDays(d.slice(0, 8) + '01', -1))).replace(/\{year\}/gi, d.slice(0, 4));
// Invoices waiting for their automatic email. They join this list in the same step that creates them, so a restart before the email goes out can't lose it.
const setMailQueue = q => ctx.setSetting('mail_queue', JSON.stringify(q));
async function drainMailQueue() {
  for (const { id, at } of ctx.readList('mail_queue')) {
    if (ctx.stopping) return;                          // the next start carries on from here
    const inv = getInvoiceBy('id', id), done = () => setMailQueue(ctx.readList('mail_queue').filter(q => q.id !== id));
    if (!inv || !['sent', 'paid'].includes(inv.status) || db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='emailed'").get(id)) { done(); continue; }
    if (!(at >= addDays(today(), -3))) { logEvent(id, 'warning', 'Marked as sent but not emailed (the server was down for several days). Send it from here if it is still needed.'); done(); continue; }
    const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
    if (mailOk(inv.company_id) && to && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { try { await ctx.sendInvoiceEmail(inv, { to: [to] }); } catch (e) { logEvent(id, 'warning', 'Auto-send email failed: ' + e.message); } }
    else logEvent(id, 'warning', 'Marked as sent but not emailed (email is not configured, or the client has no email address)');
    done();
  }
}
async function runRecurring() {
  if (recurringBusy) return 0;
  recurringBusy = true;
  let made = 0; const failed = [];
  try {
    const todayStr = today();
    for (const r of db.prepare('SELECT * FROM recurring WHERE active=1 AND next_date<=?').all(todayStr)) {
      if (ctx.stopping) break;
      try {
      const dates = []; let cur = r.next_date;
      while (cur <= todayStr && dates.length < 600) { dates.push(cur); cur = nextOccurrence({ ...r, cur }); }
      const create = dates.slice(-3);                 // after a long outage only the most recent invoices are created
      const ids = db.transaction(() => {
        const out = create.map(d => createInvoice({ contact_id: r.contact_id, project_id: r.project_id, issue_date: d, due_date: addDays(d, r.terms_days ?? 30),
          status: r.auto_send ? 'sent' : 'draft', recurring_id: r.id, po_number: r.po_number || '', notes: fill(r.notes, d),
          items: r.items ? JSON.parse(r.items).map(i => ({ ...i, description: fill(i.description, d), details: fill(i.details, d) })) : [{ description: fill(r.description, d), qty: 1, unit_price: r.amount }] }));
        db.prepare('UPDATE recurring SET next_date=? WHERE id=?').run(cur, r.id);
        if (r.auto_send) setMailQueue([...ctx.readList('mail_queue'), ...out.map(id => ({ id, at: todayStr }))]);       // "send automatically" really emails the invoice
        return out;
      })();
      made += ids.length;
      if (dates.length > create.length) console.warn(`recurring #${r.id}: skipped ${dates.length - create.length} old invoices after downtime`);
      } catch (e) { failed.push(`${r.description}: ${e.message}`); }      // one that cannot be made must not hold up the others
    }
    await drainMailQueue();
  } finally { recurringBusy = false; }
  if (failed.length) throw bad('Could not create: ' + failed.join('; '));
  return made;
}
api.post('/recurring/run', wrap(async (req, res) => res.json({ created: await runRecurring() })));

// ---------- notes, follow-ups, extra emails/phones ----------
const POINT_KINDS = ['email', 'phone', 'address'];
const ADDR_PARTS = { street: 300, address2: 300, city: 100, region: 100, postcode: 20, country: 60 };
const addrOf = v => { let a = v; if (typeof v === 'string') { try { a = JSON.parse(v); } catch { a = { street: v }; } } return Object.fromEntries(Object.keys(ADDR_PARTS).map(k => [k, String((a && a[k]) || '')])); };   // an extra address is kept as JSON in value
function cleanPoints(list, country) {                       // validate first, save after: a bad entry must not leave a half-saved record
  if (!Array.isArray(list)) throw bad('Extra emails and phone numbers must be a list');
  if (list.length > 30) throw bad('Too many extra emails, phone numbers and addresses (max 30)');
  return list.map(p => {
    const kind = POINT_KINDS.includes(p?.kind) ? p.kind : null;
    if (!kind) throw bad('Each extra entry must be an email or a phone number');
    const label = S.str(30)(p.label);
    if (kind === 'address') {
      const a = addrOf(p.value), out = {};
      for (const [k, max] of Object.entries(ADDR_PARTS)) { const v = a[k].replace(/\s+/g, ' ').trim(); if (v.length > max) throw bad(`That address's ${k === 'address2' ? 'second line' : k} is too long`); if (v) out[k] = v; }
      if (out.country) out.country = ctx.countryCode ? ctx.countryCode(out.country) || out.country : out.country;
      return Object.keys(out).some(k => k !== 'country') ? { kind, label, value: JSON.stringify(out) } : null;
    }
    const value = S.str(200)(p.value);
    if (!value) return null;
    if (kind === 'email') S.email(value);
    return { kind, label, value: kind === 'phone' ? fmtPhone(value, country) : value };
  }).filter(Boolean);
}
function savePoints(owner, id, rows) {            // owner is 'contact' or 'organization' (never user input)
  db.prepare(`DELETE FROM contact_points WHERE ${owner}_id=?`).run(id);
  rows.forEach((r, i) => db.prepare(`INSERT INTO contact_points (${owner}_id,kind,label,value,sort) VALUES (?,?,?,?,?)`).run(id, r.kind, r.label, r.value, i));
}
const pointsOf = (owner, id) => db.prepare(`SELECT kind,label,value FROM contact_points WHERE ${owner}_id=? ORDER BY sort,id`).all(id);

const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const NOTE_SQL = `SELECT a.*, c.name AS contact_name, c.company AS contact_company, p.name AS project_name, o.name AS org_name, d.title AS deal_title
  FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN projects p ON p.id=a.project_id LEFT JOIN organizations o ON o.id=a.organization_id LEFT JOIN deals d ON d.id=a.deal_id`;
const noteHref = a => a.deal_id ? `#/deal/${a.deal_id}` : a.project_id ? `#/project/${a.project_id}` : a.contact_id ? `#/contact/${a.contact_id}` : a.organization_id ? `#/organization/${a.organization_id}` : '';
const noteAbout = a => a.deal_id ? (a.deal_title || 'Lead') : a.project_id ? (a.project_name || 'Project') : a.contact_id ? (a.contact_company ? `${a.contact_name} (${a.contact_company})` : a.contact_name) : (a.org_name || '');
const noteOut = a => ({ ...a, href: noteHref(a), about: noteAbout(a) });
const notesFor = (where, ...args) => db.prepare(`${NOTE_SQL} WHERE ${where} ORDER BY a.pinned DESC, a.date DESC, a.id DESC LIMIT 500`).all(...args).map(noteOut);
api.get('/activities', wrap((req, res) => {
  const q = req.query, id = +(q.contact_id || q.organization_id || q.project_id || q.deal_id);
  if (q.recent === '1') {           // the dashboard's "Recent activity": the latest notes, calls, emails and meetings across everyone
    const co = scope(req);
    return res.json(db.prepare(`${NOTE_SQL} WHERE a.type NOT IN ('task','system') AND (? IS NULL OR c.company_id=? OR c.company_id IS NULL) ORDER BY a.date DESC, a.id DESC LIMIT 10`).all(co, co).map(noteOut));
  }
  if (!id) throw bad('Say which person, organization, project or lead the notes are for');
  if (q.contact_id) return res.json(notesFor('a.contact_id=? OR a.deal_id IN (SELECT id FROM deals WHERE contact_id=?)', id, id));
  if (q.organization_id) return res.json(notesFor('a.organization_id=? OR a.contact_id IN (SELECT id FROM contacts WHERE organization_id=?) OR a.deal_id IN (SELECT id FROM deals WHERE organization_id=?)', id, id, id));
  if (q.project_id) return res.json(notesFor('a.project_id=?', id));
  res.json(notesFor('a.deal_id=?', id));
}));
// every email the CRM has sent, newest first, across all people and leads
api.get('/emails', wrap((req, res) => {
  const co = scope(req), q = clampStr(req.query.q).toLowerCase(), cid = +req.query.contact_id || 0, did = +req.query.deal_id || 0;
  let rows = db.prepare(`SELECT a.id, a.date, a.text, a.by, a.contact_id, a.deal_id, c.name AS contact_name, c.company AS contact_company, c.company_id AS cco,
      d.lead_name, d.lead_company, d.contact_id AS deal_contact
    FROM activities a LEFT JOIN contacts c ON c.id=a.contact_id LEFT JOIN deals d ON d.id=a.deal_id
    WHERE a.type='email' AND COALESCE(a.ext_id,'')='' AND (?=0 OR a.contact_id=? OR d.contact_id=?) AND (?=0 OR a.deal_id=?) ORDER BY a.date DESC, a.id DESC LIMIT 2000`).all(cid, cid, cid, did, did);   // synced mailbox emails stay on the person's page only
  if (co) rows = rows.filter(r => !r.cco || r.cco === co);
  const out = rows.map(r => {
    const m = String(r.text).match(/^To: (.*)\nSubject: (.*?)(?:\nAttached: (.*?))?\n\n([\s\S]*)$/);
    return { id: r.id, date: r.date, by: r.by, to: m ? m[1] : '', subject: m ? m[2] : '(email)', attached: m && m[3] || '', body: m ? m[4] : r.text,
      contact_id: r.contact_id, deal_id: r.deal_id, who: r.contact_name || r.lead_name || '', org: r.contact_company || r.lead_company || '' };
  }).filter(r => !q || [r.to, r.subject, r.body, r.who, r.org, r.attached].some(v => String(v || '').toLowerCase().includes(q)));
  res.json(out.slice(0, 300));
}));
function taskRows(co, f, limit = 300) {
  const t = today();
  const where = f === 'done' ? "a.done=1 AND a.type<>'system'" : "a.done=0 AND a.type<>'system' AND (a.due_date<>'' OR a.type='task')";
  // who to call or email about it: the person, else the project's client, else the lead
  const who = `SELECT a.*, COALESCE(a.contact_id, p.contact_id) AS client_id, COALESCE(NULLIF(c.email,''), NULLIF(pc.email,''), d.lead_email, '') AS email, COALESCE(NULLIF(c.phone,''), NULLIF(pc.phone,''), NULLIF(o.phone,''), d.lead_phone, '') AS phone`;
  const rows = db.prepare(`${NOTE_SQL.replace('SELECT a.*', who)} LEFT JOIN contacts pc ON pc.id=p.contact_id WHERE ${where} AND (? IS NULL OR COALESCE(c.company_id, pc.company_id, d.company_id) IS NULL OR COALESCE(c.company_id, pc.company_id, d.company_id)=?)
    ORDER BY ${f === 'done' ? 'a.done_at DESC, a.id DESC' : "(a.due_date='') , a.due_date, a.id"} LIMIT ?`).all(co, co, limit).map(noteOut);
  for (const r of rows) r.bucket = !r.due_date ? 'nodate' : r.due_date < t ? 'overdue' : r.due_date === t ? 'today' : r.due_date <= addDays(t, 7) ? 'week' : 'later';
  return f === 'soon' ? rows.filter(r => ['overdue', 'today', 'week'].includes(r.bucket)) : rows;
}
// open leads' next steps, as follow-ups: the same work, so the same list. Week and the calendar feed add these themselves
const leadSteps = co => { const t = today(); return db.prepare(`SELECT d.id, d.title, d.next_step, d.next_step_date, COALESCE(NULLIF(c.email,''), d.lead_email, '') AS email, COALESCE(NULLIF(c.phone,''), d.lead_phone, '') AS phone, COALESCE(c.name, d.lead_name, '') AS contact_name, COALESCE(NULLIF(c.company,''), d.lead_company, '') AS contact_company
  FROM deals d LEFT JOIN contacts c ON c.id=d.contact_id WHERE d.stage IN ('new','contacted','meeting','proposal') AND (d.next_step<>'' OR d.next_step_date<>'') AND (? IS NULL OR d.company_id IS NULL OR d.company_id=?)`).all(co, co)
  .map(({ id, title, next_step, next_step_date: due, ...x }) => ({ ...x, id: 'L' + id, lead: true, deal_id: id, text: next_step || 'Follow up', about: 'Lead: ' + title, href: '#/deal/' + id, due_date: due || '', done: 0, bucket: !due ? 'nodate' : due < t ? 'overdue' : due === t ? 'today' : due <= addDays(t, 7) ? 'week' : 'later' })); };
// a project's tasks are follow-ups too: the same list and the same count
const projectSteps = co => ctx.dueTasks(co, 3650).map(r => ({ id: `T${r.project_id}:${r.id}`, task: true, project_id: r.project_id, text: r.title, about: `${r.project_name}, ${r.contact_company || r.contact_name}`, href: r.href, contact_name: r.contact_name, contact_company: r.contact_company, due_date: r.due_date, done: 0, bucket: r.bucket }));
const doneTasks = co => db.prepare(`SELECT k.id, k.title, k.due_date, k.done_at, k.project_id, p.name AS project_name, c.name AS contact_name, c.company AS contact_company FROM project_tasks k JOIN projects p ON p.id=k.project_id JOIN contacts c ON c.id=p.contact_id
  WHERE k.done=1 AND (? IS NULL OR c.company_id=?) ORDER BY k.done_at DESC, k.id DESC LIMIT 100`).all(co, co).map(r => ({ id: `T${r.project_id}:${r.id}`, task: true, project_id: r.project_id, text: r.title, about: `${r.project_name}, ${r.contact_company || r.contact_name}`, href: '#/project/' + r.project_id, contact_name: r.contact_name, contact_company: r.contact_company, due_date: r.due_date, done_at: r.done_at, done: 1, bucket: 'done' }));
const byDue = (a, b) => !a.due_date - !b.due_date || String(a.due_date).localeCompare(String(b.due_date));
const followRows = (co, soon) => [...taskRows(co, soon ? 'soon' : 'open', 400), ...leadSteps(co).filter(r => !soon || ['overdue', 'today', 'week'].includes(r.bucket))].sort(byDue);
// follow-ups due today or late: the one count the sidebar badge and the dashboard both use
const followupsDue = co => [...taskRows(co, 'open', 100000), ...leadSteps(co)].filter(r => r.bucket === 'overdue' || r.bucket === 'today').length;
api.get('/tasks', wrap((req, res) => res.json({ today: today(), rows: req.query.f === 'done' ? [...taskRows(scope(req), 'done'), ...(can(authUser(req), 'projects') ? doneTasks(scope(req)) : [])].sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')))
  : [...followRows(scope(req)), ...(can(authUser(req), 'projects') ? projectSteps(scope(req)) : [])].sort(byDue) })));
// small counts for the sidebar badges: follow-ups due or late, and overdue invoices (only for areas this person can see)
api.get('/nav/badges', wrap((req, res) => {
  const u = authUser(req), out = {};
  if (can(u, 'contacts')) out.tasks = followupsDue(scope(req));
  if (can(u, 'projects') && ctx.dueTasks) out.tasks = (out.tasks || 0) + ctx.dueTasks(scope(req), 0).length;   // project tasks due today or late count too
  if (can(u, 'invoices')) out.overdue = invScoped(req).filter(i => i.display_status === 'overdue').length;
  if (ctx.getSettings().simple_mode === '1') { const any = t => !!db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get(); out.used = { '#/quotes': any('quotes'), '#/expenses': any('expenses'), '#/recurring': any('recurring') }; }
  res.json(out);
}));

Object.assign(ctx, {
  followupsDue, followRows,
  addrOf, cleanPoints, notesFor, nowSql, pointsOf, runRecurring, savePoints, setMailQueue, taskRows
});
};
