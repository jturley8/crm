// Invoice report builder: pick columns, filters and grouping, run it, save it by name.
// Money is never added across currencies: grouped rows are split per currency.

const MONEY = ['subtotal', 'tax', 'total', 'paid', 'balance', 'credited'];
const FIELDS = {          // key: [label, how to read it from a decorated invoice]
  number: ['Invoice', i => i.number],
  client: ['Client', i => i.contact_name],
  organization: ['Organization', i => i.contact_company || ''],
  issuer: ['Issued by', i => i.issuer || ''],
  issue_date: ['Issued', i => i.issue_date],
  due_date: ['Due', i => i.due_date],
  month: ['Month', i => String(i.issue_date).slice(0, 7)],
  quarter: ['Quarter', i => `${String(i.issue_date).slice(0, 4)} Q${Math.ceil(+String(i.issue_date).slice(5, 7) / 3)}`],
  year: ['Year', i => String(i.issue_date).slice(0, 4)],
  status: ['Status', i => i.display_status],
  currency: ['Currency', i => i.currency],
  subtotal: ['Subtotal', i => i.subtotal],
  tax: ['Tax', i => i.tax],
  total: ['Total', i => i.total],
  paid: ['Paid', i => i.paid],
  balance: ['Balance', i => i.balance],
  credited: ['Credited', i => i.credited || 0],
  tax_label: ['Tax name', i => i.tax_label || ''],
  po_number: ['PO number', i => i.po_number || ''],
};
const GROUPS = ['', 'client', 'organization', 'issuer', 'status', 'currency', 'month', 'quarter', 'year'];
const DEFAULT_COLUMNS = ['number', 'client', 'issue_date', 'due_date', 'status', 'currency', 'total', 'balance'];
const STATUSES = ['draft', 'sent', 'overdue', 'paid', 'void'];

function clean(d, bad) {                       // anything from the browser is checked and trimmed here
  d = d && typeof d === 'object' ? d : {};
  const cols = (Array.isArray(d.columns) ? d.columns : DEFAULT_COLUMNS).filter(k => FIELDS[k]);
  if (!cols.length) throw bad('Pick at least one column');
  const f = d.filters && typeof d.filters === 'object' ? d.filters : {};
  const isoD = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '';
  const numS = v => { const n = String(v ?? '').trim(); return n !== '' && Number.isFinite(+n) ? String(+n) : ''; };
  return {
    columns: [...new Set(cols)].slice(0, 20),
    group_by: GROUPS.includes(d.group_by) ? d.group_by : '',
    sort: { by: FIELDS[d.sort?.by] ? d.sort.by : 'issue_date', dir: d.sort?.dir === 'asc' ? 'asc' : 'desc' },
    chart: ['bar', 'none'].includes(d.chart) ? d.chart : 'bar',
    filters: {
      status: (Array.isArray(f.status) ? f.status : []).filter(s => STATUSES.includes(s)),
      contact_id: /^\d+$/.test(String(f.contact_id || '')) ? String(f.contact_id) : '',
      company_id: /^\d+$/.test(String(f.company_id || '')) ? String(f.company_id) : '',
      currency: /^[A-Z]{3}$/.test(String(f.currency || '')) ? f.currency : '',
      from: isoD(f.from), to: isoD(f.to), min: numS(f.min), max: numS(f.max),
      q: String(f.q || '').slice(0, 100),
    },
  };
}

function run(def, rows, filterInvoices) {
  const f = def.filters;
  let r = filterInvoices(rows, { contact_id: f.contact_id, company_id: f.company_id, currency: f.currency, from: f.from, to: f.to, min: f.min, max: f.max, q: f.q });
  if (f.status.length) r = r.filter(i => f.status.includes(i.display_status));
  const flat = r.map(i => Object.fromEntries(Object.keys(FIELDS).map(k => [k, FIELDS[k][1](i)])));
  const sum = list => { const by = {}; for (const x of list) { const t = by[x.currency] ??= { currency: x.currency, count: 0, ...Object.fromEntries(MONEY.map(m => [m, 0])) }; t.count++; for (const m of MONEY) t[m] += x[m]; } return Object.values(by).sort((a, b) => a.currency.localeCompare(b.currency)); };
  const cmp = (a, b) => { const k = def.sort.by, x = a[k], y = b[k], v = typeof x === 'number' ? x - y : String(x).localeCompare(String(y)); return def.sort.dir === 'asc' ? v : -v; };
  const out = { def, count: flat.length, totals: sum(flat) };
  if (!def.group_by) { out.rows = flat.sort(cmp).slice(0, 5000).map(x => ({ ...Object.fromEntries(def.columns.map(c => [c, x[c]])), _cur: x.currency })); out.truncated = flat.length > 5000; return out; }
  const g = {}; for (const x of flat) (g[x[def.group_by]] ??= []).push(x);
  out.groups = Object.entries(g).flatMap(([name, list]) => sum(list).map(t => ({ name: name || '(none)', ...t })))
    .sort((a, b) => def.group_by === 'month' || def.group_by === 'quarter' || def.group_by === 'year' ? String(a.name).localeCompare(String(b.name)) || a.currency.localeCompare(b.currency) : b.total - a.total || a.name.localeCompare(b.name));
  return out;
}

module.exports = ({ api, wrap, bad, db, invScoped, filterInvoices, toCSV, today, actor }) => {
  const parse = req => { let d; try { d = req.query.d ? JSON.parse(String(req.query.d).slice(0, 5000)) : {}; } catch { throw bad('That report definition could not be read'); } return clean(d, bad); };
  const label = k => FIELDS[k][0];
  api.get('/reports/builder/fields', wrap((req, res) => res.json({ fields: Object.entries(FIELDS).map(([key, [l]]) => ({ key, label: l, money: MONEY.includes(key) })), groups: GROUPS.filter(Boolean).map(k => ({ key: k, label: label(k) })), defaults: clean({}, bad) })));
  api.get('/reports/builder/run', wrap((req, res) => res.json(run(parse(req), invScoped(req), filterInvoices))));
  const csvOf = out => {
    const m = k => MONEY.includes(k);
    const rows = out.groups
      ? out.groups.map(g => ({ [label(out.def.group_by)]: g.name, Currency: g.currency, Invoices: g.count, ...Object.fromEntries(MONEY.map(k => [label(k), g[k] / 100])) }))
      : out.rows.map(r => Object.fromEntries(out.def.columns.map(c => [label(c), m(c) ? r[c] / 100 : r[c]])));
    return '\ufeff' + toCSV(rows);
  };
  api.get('/reports/builder/run.csv', wrap((req, res) => {
    const csv = csvOf(run(parse(req), invScoped(req), filterInvoices));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="invoice-report-${today()}.csv"`);
    res.send(csv);
  }));
  const one = id => db.prepare('SELECT * FROM saved_reports WHERE id=?').get(id);
  const out = r => ({ id: r.id, name: r.name, def: JSON.parse(r.def), by: r.created_by, updated_at: r.updated_at });
  const name = v => { const n = String(v || '').trim().slice(0, 80); if (!n) throw bad('Give the report a name'); return n; };
  api.get('/reports/saved', wrap((req, res) => res.json(db.prepare('SELECT * FROM saved_reports ORDER BY name COLLATE NOCASE').all().map(out))));
  api.post('/reports/saved', wrap((req, res) => {
    const n = name(req.body.name), d = clean(req.body.def, bad);
    if (db.prepare('SELECT COUNT(*) c FROM saved_reports').get().c >= 200) throw bad('That is plenty of saved reports. Delete some first');
    const id = db.prepare('INSERT INTO saved_reports (name, def, created_by) VALUES (?,?,?)').run(n, JSON.stringify(d), actor.getStore()?.name || '').lastInsertRowid;
    res.json(out(one(id)));
  }));
  api.put('/reports/saved/:id', wrap((req, res) => {
    if (!one(req.params.id)) throw bad('Not found', 404);
    db.prepare("UPDATE saved_reports SET name=?, def=?, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(name(req.body.name), JSON.stringify(clean(req.body.def, bad)), req.params.id);
    res.json(out(one(req.params.id)));
  }));
  api.delete('/reports/saved/:id', wrap((req, res) => { db.prepare('DELETE FROM saved_reports WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
  return { csvOf, label, runFor: (def, companyId) => run(clean(def, bad), invScoped({ query: companyId ? { company: companyId } : {} }), filterInvoices) };
};
module.exports.clean = clean; module.exports.run = run; module.exports.FIELDS = FIELDS;
