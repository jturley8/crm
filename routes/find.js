// Find: search people, organizations, invoices, projects and time by any field, including figures from linked
// records (what a person owes, when they were last invoiced, hours logged on a project). Saved searches are shared
// with everyone who can see that kind of record. Results export to Excel or CSV.
module.exports = ctx => {
const { api, wrap, bad, db, authUser, can, scope, invScoped, customFieldDefs, today, actor } = ctx;
const FIND = require('../lib/find');
const { xlsx, csv } = require('../lib/xlsx');

db.exec(`CREATE TABLE IF NOT EXISTS saved_finds (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, entity TEXT NOT NULL, def TEXT NOT NULL,
  created_by TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP)`);

const day = v => (v ? String(v).slice(0, 10) : '');
const maxOf = list => list.reduce((m, x) => (x && x > m ? x : m), '');
const minOf = list => list.reduce((m, x) => (x && (!m || x < m) ? x : m), '');
const lines = list => [...new Set(list.filter(Boolean).map(s => String(s).trim()).filter(Boolean))].join('\n');
const groupBy = (rows, k) => { const m = new Map(); for (const r of rows) { const v = r[k]; if (!m.has(v)) m.set(v, []); m.get(v).push(r); } return m; };
const F = (label, type, get, more = {}) => ({ label, type, get, group: 'Details', ...more });
const L = (label, type, get, more = {}) => F(label, type, get, { group: 'Linked records', ...more });
const PROJECT_STATUS = [['proposed', 'Proposed'], ['active', 'Active'], ['on_hold', 'On hold'], ['done', 'Done']];
const INV_STATUS = [['draft', 'Draft'], ['sent', 'Sent'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['written_off', 'Written off'], ['void', 'Void']];
const distinct = (rows, get) => [...new Set(rows.map(get).filter(Boolean))].sort().map(v => [v, v]);

// what each person is owed, billed and so on, worked out once per request from the invoices they can see
function invoiceFacts(req) {
  const invs = invScoped(req), by = groupBy(invs, 'contact_id');
  const pays = db.prepare("SELECT p.invoice_id, p.date FROM payments p WHERE p.method NOT IN ('credit','writeoff')").all();
  const ids = new Set(invs.map(i => i.id)), lastPay = new Map(), invContact = new Map(invs.map(i => [i.id, i.contact_id]));
  for (const p of pays) if (ids.has(p.invoice_id)) { const c = invContact.get(p.invoice_id); if (!lastPay.has(c) || p.date > lastPay.get(c)) lastPay.set(c, p.date); }
  return { invs, by, lastPay };
}

const ENTITIES = {
  people: {
    label: 'People', area: 'contacts', columns: ['name', 'organization', 'email', 'phone', 'status'], sort: { by: 'name', dir: 'asc' },
    fields(req) {
      const custom = customFieldDefs();
      const f = {
        name: F('Name', 'text', r => r.name), first_name: F('First name', 'text', r => r.first_name), last_name: F('Last name', 'text', r => r.last_name),
        job_title: F('Job title', 'text', r => r.job_title), organization: F('Organization', 'text', r => r.company),
        email: F('Email', 'text', r => r._emails), phone: F('Phone', 'text', r => r._phones),
        street: F('Street', 'text', r => r.street), city: F('City', 'text', r => r.city), region: F('State / county', 'text', r => r.region),
        postcode: F('ZIP / postcode', 'text', r => r.postcode), country: F('Country', 'text', r => r.country),
        status: F('Status', 'enum', r => r.status, { options: null }), tags: F('Tags', 'enum', r => r._tags, { options: null }),
        currency: F('Currency', 'enum', r => r.currency, { options: null }), rate: F('Hourly rate', 'money', r => r.rate || null),
        terms_days: F('Payment terms (days)', 'num', r => r.terms_days), notes: F('Notes', 'text', r => r.notes),
        created: F('Added', 'date', r => day(r.created_at)), archived: F('Archived', 'bool', r => r.archived),
      };
      for (const c of custom) f['cf_' + c.key] = F(c.label, c.type === 'number' ? 'num' : c.type === 'date' ? 'date' : 'text', r => { const v = r._custom[c.key]; return v === undefined || v === '' ? null : c.type === 'number' ? +v : v; }, { group: 'Custom fields' });
      if (can(authUser(req), 'invoices')) Object.assign(f, {
        owed: L('Owes now', 'money', r => r._owed), overdue: L('Overdue amount', 'money', r => r._overdue),
        invoices: L('Number of invoices', 'num', r => r._invCount), billed_12m: L('Billed, last 12 months', 'money', r => r._billed12),
        last_invoice: L('Last invoice', 'date', r => r._lastInv), last_payment: L('Last payment', 'date', r => r._lastPay),
      });
      if (can(authUser(req), 'projects|time')) Object.assign(f, {
        open_projects: L('Open projects', 'num', r => r._openProj), hours_90: L('Hours logged, last 90 days', 'num', r => r._hours90),
        last_time: L('Last time logged', 'date', r => r._lastTime),
      });
      Object.assign(f, { last_activity: L('Last note or activity', 'date', r => r._lastAct), next_followup: L('Next follow-up due', 'date', r => r._nextFollow) });
      return f;
    },
    load(req) {
      const co = scope(req), t = today(), d90 = FIND.addDays(t, -90), y1 = FIND.addDays(t, -365);
      const rows = db.prepare('SELECT * FROM contacts WHERE (? IS NULL OR company_id=? OR company_id IS NULL)').all(co, co);
      const pts = groupBy(db.prepare('SELECT contact_id, kind, value FROM contact_points').all(), 'contact_id');
      const acts = groupBy(db.prepare('SELECT contact_id, date, due_date, done FROM activities').all(), 'contact_id');
      const projs = groupBy(db.prepare('SELECT id, contact_id, status FROM projects').all(), 'contact_id');
      const time = groupBy(db.prepare('SELECT p.contact_id, t.date, t.hours FROM time_entries t JOIN projects p ON p.id=t.project_id').all(), 'contact_id');
      const inv = can(authUser(req), 'invoices') ? invoiceFacts(req) : null;
      return rows.map(r => {
        const mine = (inv && inv.by.get(r.id)) || [], same = mine.filter(i => i.currency === r.currency), p = pts.get(r.id) || [], a = acts.get(r.id) || [], tm = time.get(r.id) || [];
        let custom = {}; try { custom = JSON.parse(r.custom || '{}') || {}; } catch { /* left empty */ }
        return { ...r, notes: can(authUser(req), 'contacts') ? r.notes : '', _link: '#/contact/' + r.id, _cur: r.currency, _custom: custom,
          _emails: lines([r.email, ...p.filter(x => x.kind === 'email').map(x => x.value)]), _phones: lines([r.phone, ...p.filter(x => x.kind === 'phone').map(x => x.value)]),
          _tags: String(r.tags || '').split(',').map(s => s.trim()).filter(Boolean),
          _owed: same.filter(i => i.status === 'sent').reduce((s, i) => s + Math.max(0, i.balance), 0),
          _overdue: same.filter(i => i.display_status === 'overdue').reduce((s, i) => s + Math.max(0, i.balance), 0),
          _invCount: mine.filter(i => i.status !== 'void' && i.status !== 'draft').length,
          _billed12: same.filter(i => ['sent', 'paid'].includes(i.status) && i.issue_date >= y1 && i.issue_date <= t).reduce((s, i) => s + i.total - (i.credited || 0), 0),
          _lastInv: maxOf(mine.filter(i => i.status !== 'void' && i.status !== 'draft').map(i => i.issue_date)), _lastPay: inv ? inv.lastPay.get(r.id) || '' : '',
          _openProj: (projs.get(r.id) || []).filter(x => ['active', 'proposed'].includes(x.status)).length,
          _hours90: Math.round(tm.filter(x => x.date >= d90 && x.date <= t).reduce((s, x) => s + x.hours, 0) * 100) / 100, _lastTime: maxOf(tm.map(x => x.date)),
          _lastAct: maxOf(a.map(x => day(x.date))), _nextFollow: minOf(a.filter(x => !x.done && x.due_date).map(x => day(x.due_date))) };
      });
    },
  },

  organizations: {
    label: 'Organizations', area: 'contacts', columns: ['name', 'city', 'people'], sort: { by: 'name', dir: 'asc' },
    fields(req) {
      const f = {
        name: F('Name', 'text', r => r.name), website: F('Website', 'text', r => r.website), phone: F('Phone', 'text', r => r.phone),
        street: F('Street', 'text', r => r.street), city: F('City', 'text', r => r.city), region: F('State / county', 'text', r => r.region),
        postcode: F('ZIP / postcode', 'text', r => r.postcode), country: F('Country', 'text', r => r.country), notes: F('Notes', 'text', r => r.notes),
        created: F('Added', 'date', r => day(r.created_at)),
        people: L('Number of people', 'num', r => r._people), people_names: L('People (names)', 'text', r => r._names),
        open_projects: L('Open projects', 'num', r => r._openProj), last_activity: L('Last note or activity', 'date', r => r._lastAct),
      };
      if (can(authUser(req), 'invoices')) Object.assign(f, {
        owed: L('Owes now', 'money', r => r._owed), invoices: L('Number of invoices', 'num', r => r._invCount),
        last_invoice: L('Last invoice', 'date', r => r._lastInv), last_payment: L('Last payment', 'date', r => r._lastPay),
      });
      return f;
    },
    load(req) {
      const co = scope(req);
      const people = groupBy(db.prepare('SELECT id, name, organization_id, company_id FROM contacts WHERE organization_id IS NOT NULL').all(), 'organization_id');
      const acts = groupBy(db.prepare('SELECT c.organization_id, a.date FROM activities a JOIN contacts c ON c.id=a.contact_id WHERE c.organization_id IS NOT NULL').all(), 'organization_id');
      const projs = groupBy(db.prepare("SELECT c.organization_id FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE c.organization_id IS NOT NULL AND p.status IN ('active','proposed')").all(), 'organization_id');
      const inv = can(authUser(req), 'invoices') ? invoiceFacts(req) : null;
      return db.prepare('SELECT * FROM organizations').all().filter(o => !co || !(people.get(o.id) || []).length || (people.get(o.id) || []).some(p => !p.company_id || p.company_id === co)).map(o => {
        const ppl = people.get(o.id) || [], invs = inv ? ppl.flatMap(p => inv.by.get(p.id) || []) : [];
        const owedBy = {}; for (const i of invs) if (i.status === 'sent' && i.balance > 0) owedBy[i.currency] = (owedBy[i.currency] || 0) + i.balance;
        const curCount = {}; for (const i of invs) curCount[i.currency] = (curCount[i.currency] || 0) + 1;
        const cur = Object.keys(curCount).sort((a, b) => curCount[b] - curCount[a])[0] || '';
        return { ...o, _link: '#/organization/' + o.id, _cur: cur, _people: ppl.length, _names: lines(ppl.map(p => p.name)), _openProj: (projs.get(o.id) || []).length,
          _lastAct: maxOf((acts.get(o.id) || []).map(a => day(a.date))), _owed: owedBy[cur] || 0, _invCount: invs.filter(i => i.status !== 'void' && i.status !== 'draft').length,
          _lastInv: maxOf(invs.filter(i => i.status !== 'void' && i.status !== 'draft').map(i => i.issue_date)), _lastPay: inv ? maxOf(ppl.map(p => inv.lastPay.get(p.id))) : '' };
      });
    },
  },

  invoices: {
    label: 'Invoices', area: 'invoices', columns: ['number', 'client', 'issue_date', 'status', 'total', 'balance'], sort: { by: 'issue_date', dir: 'desc' },
    fields() {
      return {
        number: F('Invoice number', 'text', r => r.number), client: F('Client', 'text', r => r.contact_name), organization: F('Organization', 'text', r => r.contact_company),
        issuer: F('Issued by', 'enum', r => r.issuer, { options: null }), status: F('Status', 'enum', r => r.display_status, { options: INV_STATUS }),
        currency: F('Currency', 'enum', r => r.currency, { options: null }), issue_date: F('Issue date', 'date', r => r.issue_date), due_date: F('Due date', 'date', r => r.due_date),
        days_overdue: F('Days overdue', 'num', r => (r.display_status === 'overdue' ? Math.round((Date.parse(today()) - Date.parse(r.due_date)) / 864e5) : null)),
        subtotal: F('Subtotal', 'money', r => r.subtotal), tax: F('Tax', 'money', r => r.tax), total: F('Total', 'money', r => r.total),
        paid: F('Paid', 'money', r => r.paid - (r.written_off || 0)), balance: F('Balance', 'money', r => r.balance), credited: F('Credited', 'money', r => r.credited || 0),
        written_off: F('Written off', 'money', r => r.written_off || 0), po_number: F('PO number', 'text', r => r.po_number),
        notes: F('Notes on the invoice', 'text', r => r.notes), internal_notes: F('Private notes', 'text', r => r.internal_notes),
        lines: L('Line descriptions', 'text', r => r._lines), project: L('Project', 'text', r => r._project),
        payment_refs: L('Payment references', 'text', r => r._refs), last_payment: L('Last payment', 'date', r => r._lastPay),
      };
    },
    load(req) {
      const items = groupBy(db.prepare('SELECT invoice_id, description, details FROM invoice_items').all(), 'invoice_id');
      const pays = groupBy(db.prepare("SELECT invoice_id, date, reference, method FROM payments WHERE method NOT IN ('credit','writeoff')").all(), 'invoice_id');
      const projects = new Map(db.prepare('SELECT id, name FROM projects').all().map(p => [p.id, p.name]));
      return invScoped(req).map(i => ({ ...i, _link: '#/invoice/' + i.id, _cur: i.currency,
        _lines: lines((items.get(i.id) || []).flatMap(x => [x.description, x.details])), _project: projects.get(i.project_id) || '',
        _refs: lines((pays.get(i.id) || []).map(p => (/^(manual|pay|credit|writeoff)-[\w]+$/.test(p.reference || '') ? '' : p.reference))), _lastPay: maxOf((pays.get(i.id) || []).map(p => p.date)) }));
    },
  },

  projects: {
    label: 'Projects', area: 'projects', columns: ['name', 'client', 'status', 'hours', 'unbilled_hours'], sort: { by: 'name', dir: 'asc' },
    fields() {
      return {
        name: F('Project name', 'text', r => r.name), client: F('Client', 'text', r => r.client), organization: F('Organization', 'text', r => r.company),
        status: F('Status', 'enum', r => r.status, { options: PROJECT_STATUS }), billing: F('Billing', 'enum', r => r.billing || 'hourly', { options: [['hourly', 'Hourly'], ['fixed', 'Fixed fee']] }),
        rate: F('Hourly rate', 'money', r => r.rate || null), fixed_fee: F('Fixed fee', 'money', r => r.fixed_fee || null), budget: F('Budget', 'money', r => r.budget || null),
        budget_hours: F('Budget hours', 'num', r => r.budget_hours || null), start_date: F('Start date', 'date', r => r.start_date), due_date: F('Due date', 'date', r => r.due_date),
        notes: F('Notes', 'text', r => r.notes), created: F('Added', 'date', r => day(r.created_at)),
        hours: L('Hours logged', 'num', r => r._hours), unbilled_hours: L('Unbilled hours', 'num', r => r._unbilled), unbilled_value: L('Unbilled time value', 'money', r => r._unbilledValue),
        budget_used: L('Budget hours used (%)', 'num', r => (r.budget_hours ? Math.round(r._hours / r.budget_hours * 100) : null)), last_time: L('Last time logged', 'date', r => r._lastTime),
        open_tasks: L('Open tasks', 'num', r => r._openTasks),
      };
    },
    load(req) {
      const co = scope(req);
      const time = groupBy(db.prepare('SELECT project_id, date, hours, rate, billed_invoice_id FROM time_entries').all(), 'project_id');
      const tasks = groupBy(db.prepare('SELECT project_id, done FROM project_tasks').all(), 'project_id');
      return db.prepare('SELECT p.*, c.name AS client, c.company, c.currency, c.company_id AS co FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE (? IS NULL OR c.company_id=? OR c.company_id IS NULL)').all(co, co).map(p => {
        const tm = time.get(p.id) || [], open = tm.filter(t => !t.billed_invoice_id), r2 = n => Math.round(n * 100) / 100;
        return { ...p, _link: '#/project/' + p.id, _cur: p.currency, _hours: r2(tm.reduce((s, t) => s + t.hours, 0)), _unbilled: r2(open.reduce((s, t) => s + t.hours, 0)),
          _unbilledValue: p.billing === 'fixed' ? 0 : Math.round(open.reduce((s, t) => s + t.hours * (t.rate || p.rate || 0), 0)), _lastTime: maxOf(tm.map(t => t.date)),
          _openTasks: (tasks.get(p.id) || []).filter(t => !t.done).length };
      });
    },
  },

  time: {
    label: 'Time', area: 'time', columns: ['date', 'client', 'project', 'description', 'hours', 'value'], sort: { by: 'date', dir: 'desc' },
    fields() {
      return {
        date: F('Date', 'date', r => r.date), hours: F('Hours', 'num', r => r.hours), description: F('Description', 'text', r => r.description),
        rate: F('Rate', 'money', r => r._rate || null), value: F('Value', 'money', r => Math.round(r.hours * (r._rate || 0))), billed: F('Billed', 'bool', r => !!r.billed_invoice_id),
        project: L('Project', 'text', r => r.project), project_status: L('Project status', 'enum', r => r.project_status, { options: PROJECT_STATUS }),
        client: L('Client', 'text', r => r.client), organization: L('Organization', 'text', r => r.company), task: L('Task', 'text', r => r.task),
      };
    },
    load(req) {
      const co = scope(req);
      return db.prepare(`SELECT t.*, p.name AS project, p.status AS project_status, p.rate AS prate, p.billing, c.name AS client, c.company, c.currency,
        (SELECT title FROM project_tasks WHERE id=t.task_id) AS task FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id
        WHERE (? IS NULL OR c.company_id=? OR c.company_id IS NULL)`).all(co, co)
        .map(t => ({ ...t, _link: '#/project/' + t.project_id, _cur: t.currency, _rate: t.billing === 'fixed' ? 0 : t.rate || t.prate || 0 }));
    },
  },
};

// field lists without a prototype, so a field named 'constructor' or 'toString' is unknown rather than a crash
const ownFields = f => Object.assign(Object.create(null), f);
const allowed = (req, e) => { const E = typeof e === 'string' && Object.hasOwn(ENTITIES, e) ? ENTITIES[e] : null; if (!E) throw bad('Unknown kind of record'); if (!can(authUser(req), E.area)) { const x = new Error('You don\'t have access to ' + E.label.toLowerCase()); x.status = 403; throw x; } return E; };

// a field list with the choices for pick-lists filled in from the data
function describe(req, key) {
  const E = ENTITIES[key], fields = E.fields(req), rows = E.load(req);
  return { key, label: E.label, columns: E.columns, sort: E.sort, count: rows.length,
    fields: Object.entries(fields).map(([k, f]) => ({ key: k, label: f.label, type: f.type, group: f.group,
      ...(f.type === 'enum' ? { options: f.options || distinct(rows, r => (Array.isArray(f.get(r)) ? null : f.get(r))).concat(k === 'tags' ? distinct(rows.flatMap(r => r._tags.map(t => ({ t }))), x => x.t) : []) } : {}) })) };
}

function parse(req) {
  let d; try { d = JSON.parse(String(req.query.d || '{}').slice(0, 20000)); } catch { throw bad('That search could not be read'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad('That search could not be read');
  const E = allowed(req, d.entity), fields = ownFields(E.fields(req)), search = FIND.clean(d.search, fields, bad);
  const cols = (Array.isArray(d.columns) && d.columns.length ? d.columns : E.columns).filter(k => fields[k]);
  for (const k of FIND.usedFields(search)) if (!cols.includes(k)) cols.push(k);    // a field you searched on is shown, so you can see why each row matched
  const sort = d.sort && fields[d.sort.by] ? { by: d.sort.by, dir: d.sort.dir === 'desc' ? 'desc' : 'asc' } : E.sort;
  return { E, entity: d.entity, fields, search, columns: cols.slice(0, 30), sort };
}
const go = (req, limit) => { const p = parse(req); return { ...p, out: FIND.run({ def: p.search, rows: p.E.load(req), fields: p.fields, today: today(), columns: p.columns, sort: p.sort, limit }) }; };

api.get('/find/fields', wrap((req, res) => res.json({ ops: FIND.OPS, entities: Object.keys(ENTITIES).filter(k => can(authUser(req), ENTITIES[k].area)).map(k => describe(req, k)) })));
api.get('/find/ids', wrap((req, res) => { const p = parse(req); res.json({ ids: p.E.load(req).filter(r => FIND.matches(p.search, p.fields, r, today())).map(r => r.id) }); }));   // a list page narrows its own rows to these
api.get('/find/count', wrap((req, res) => { const p = parse(req); res.json({ count: p.E.load(req).filter(r => FIND.matches(p.search, p.fields, r, today())).length }); }));
api.get('/find/run', wrap((req, res) => { const { out, columns, sort, search, fields } = go(req, 1000); res.json({ ...out, columns: columns.map(k => ({ key: k, label: fields[k].label, type: fields[k].type })), sort, search }); }));
api.get('/find/export', wrap((req, res) => {
  const { out, columns, fields, E } = go(req, 50000), money = (v, t) => (t === 'money' && v !== '' && v !== null ? { money: v / 100 } : t === 'date' && v ? { date: v } : v === true ? 'Yes' : v === false ? 'No' : v);
  const head = columns.map(k => ({ bold: true, text: fields[k].label })), anyMoney = columns.some(k => fields[k].type === 'money');
  const rows = [anyMoney ? [...head, { bold: true, text: 'Currency' }] : head, ...out.rows.map(r => [...columns.map(k => money(r.values[k], fields[k].type)), ...(anyMoney ? [r.cur] : [])])];
  const name = String(req.query.name || E.label).replace(/[^\w .-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'search';
  if (req.query.format === 'xlsx') { res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}.xlsx"` }); return res.send(xlsx([{ name: E.label, rows }])); }
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.csv"` }); res.send(csv(rows));
}));

// saved searches
const savedOut = r => { let def = {}; try { def = JSON.parse(r.def); } catch { /* shown empty */ } return { id: r.id, name: r.name, entity: r.entity, def, created_by: r.created_by, updated_at: r.updated_at }; };
api.get('/find/saved', wrap((req, res) => res.json(db.prepare('SELECT * FROM saved_finds ORDER BY name COLLATE NOCASE').all().filter(r => ENTITIES[r.entity] && can(authUser(req), ENTITIES[r.entity].area)).map(savedOut))));
const body = req => {
  const name = String(req.body?.name || '').trim().slice(0, 80); if (!name) throw bad('Give the search a name');
  const d = req.body?.def && typeof req.body.def === 'object' ? req.body.def : {}, E = allowed(req, d.entity), fields = ownFields(E.fields(req));
  const def = { entity: d.entity, search: FIND.clean(d.search, fields, bad), columns: (Array.isArray(d.columns) ? d.columns : []).filter(k => fields[k]).slice(0, 30), sort: d.sort && fields[d.sort.by] ? { by: d.sort.by, dir: d.sort.dir === 'desc' ? 'desc' : 'asc' } : E.sort };
  return { name, entity: d.entity, def: JSON.stringify(def) };
};
api.post('/find/saved', wrap((req, res) => {
  const b = body(req);
  if (db.prepare('SELECT 1 FROM saved_finds WHERE name=? COLLATE NOCASE AND entity=?').get(b.name, b.entity)) throw bad(`There's already a saved search called "${b.name}". Pick another name, or open it and save over it.`);
  const id = db.prepare('INSERT INTO saved_finds (name, entity, def, created_by) VALUES (?,?,?,?)').run(b.name, b.entity, b.def, actor.getStore()?.name || '').lastInsertRowid;
  res.json(savedOut(db.prepare('SELECT * FROM saved_finds WHERE id=?').get(id)));
}));
const mine = (req, id) => { const r = db.prepare('SELECT * FROM saved_finds WHERE id=?').get(+id); if (!r) { const e = new Error('That saved search no longer exists'); e.status = 404; throw e; } allowed(req, r.entity); return r; };
api.put('/find/saved/:id', wrap((req, res) => {
  const r = mine(req, req.params.id), b = body(req);
  if (db.prepare('SELECT 1 FROM saved_finds WHERE name=? COLLATE NOCASE AND entity=? AND id<>?').get(b.name, b.entity, r.id)) throw bad(`There's already a saved search called "${b.name}"`);
  db.prepare("UPDATE saved_finds SET name=?, entity=?, def=?, updated_at=datetime('now') WHERE id=?").run(b.name, b.entity, b.def, r.id);
  res.json(savedOut(db.prepare('SELECT * FROM saved_finds WHERE id=?').get(r.id)));
}));
api.delete('/find/saved/:id', wrap((req, res) => { const r = mine(req, req.params.id); db.prepare('DELETE FROM saved_finds WHERE id=?').run(r.id); res.json({ ok: true }); }));

// Find moved into each list: searches saved on the old Find page become saved views of their list for every user, once
function savedToViews() {
  const rows = db.prepare('SELECT * FROM saved_finds').all(); if (!rows.length) return;
  const PAGE = { people: ['contacts', '#/contacts', 'tab=people&'], organizations: ['contacts', '#/contacts', 'tab=organizations&'], invoices: ['invoices', '#/invoices', ''], projects: ['projects', '#/projects', ''], time: ['time', '#/time', ''] };
  db.transaction(() => {
    for (const u of db.prepare('SELECT id, saved_views FROM users').all()) {
      let v = {}; try { v = JSON.parse(u.saved_views || '{}') || {}; } catch { /* start again */ }
      for (const r of rows) {
        const P = PAGE[r.entity]; if (!P) continue; let d = {}; try { d = JSON.parse(r.def); } catch { continue; }
        const f = d.search && d.search.rules && d.search.rules.length ? 'f=' + encodeURIComponent(JSON.stringify({ e: r.entity, match: d.search.match, rules: d.search.rules })) : '';
        const hash = P[1] + (P[2] || f ? '?' + P[2] + f : '').replace(/&$/, '');
        v[P[0]] = [...(v[P[0]] || []).filter(x => String(x.name).toLowerCase() !== r.name.toLowerCase()), { name: r.name, hash, density: 'standard' }].slice(-30);
      }
      db.prepare('UPDATE users SET saved_views=? WHERE id=?').run(JSON.stringify(v), u.id);
    }
    db.prepare('DELETE FROM saved_finds').run();
  })();
}
savedToViews();
Object.assign(ctx, { FIND_ENTITIES: ENTITIES, savedFindsToViews: savedToViews });
};
