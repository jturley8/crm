// Dashboard, reports, saved invoice reports and their scheduled emails
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  S, actor, api, authUser, bad, can, cfg, clean, db, dealSummary, explainMailError, filterInvoices, getCompany, getSettings, hourNow, insertRow,
  invScoped, mailAvailable, mailOk, money, scope, sendMail, today, wrap
} = ctx;
// ---------- dashboard & reports ----------
api.get('/dashboard', wrap((req, res) => {
  const co = scope(req), u = authUser(req), money_ok = can(u, 'invoices'), inv = money_ok ? invScoped(req) : [];
  const open = inv.filter(i => ['sent'].includes(i.status) && i.balance > 0);
  const byCur = f => { const o = {}; for (const i of f) o[i.currency] = (o[i.currency] || 0) + i.balance; return o; };
  const month = today().slice(0, 7);
  const paidMonth = {};
  if (money_ok) for (const p of db.prepare(`SELECT p.amount, i.currency FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE substr(p.date,1,7)=? AND p.method NOT IN ('credit','writeoff') AND (? IS NULL OR i.company_id=?)
    UNION ALL SELECT k.amount, k.currency FROM client_credit k JOIN contacts c ON c.id=k.contact_id WHERE k.kind IN ('overpayment','refund') AND substr(k.date,1,7)=? AND (? IS NULL OR c.company_id=? OR c.company_id IS NULL)`).all(month, co, co, month, co, co))   // cash in: payments, plus money kept as credit; credit used or written off isn't new money
    paidMonth[p.currency] = (paidMonth[p.currency] || 0) + p.amount;
  res.json({
    outstanding: byCur(open), overdue: byCur(open.filter(i => i.display_status === 'overdue')), paid_this_month: paidMonth,
    aging: (() => { const t = today(), o = {}; for (const i of open) { const late = Math.round((Date.parse(t) - Date.parse(i.due_date)) / 864e5), a = o[i.currency] ??= { current: 0, d30: 0, d60: 0, d90: 0 };   // what's owed, by how late it is
      a[late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : 'd90'] += i.balance; } return o; })(),
    overdue_invoices: open.filter(i => i.display_status === 'overdue').sort((a, b) => a.due_date.localeCompare(b.due_date) || a.id - b.id).slice(0, 8),       // the latest payers first
    open_count: open.length, overdue_count: open.filter(i => i.display_status === 'overdue').length,   // the money tiles' second lines
    next_due: open.filter(i => i.display_status !== 'overdue').map(i => i.due_date).filter(Boolean).sort()[0] || null,
    oldest_late_days: Math.max(0, ...open.filter(i => i.display_status === 'overdue' && i.due_date).map(i => Math.round((Date.parse(today()) - Date.parse(i.due_date)) / 864e5))),
    drafts: inv.filter(i => i.status === 'draft').length,
    active_projects: !can(u, 'projects') ? 0 : db.prepare("SELECT COUNT(*) n FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.status='active' AND (? IS NULL OR c.company_id=?)").get(co, co).n,
    unbilled_hours: !can(u, 'time') ? 0 : db.prepare('SELECT COALESCE(SUM(t.hours),0) h FROM time_entries t JOIN projects p ON p.id=t.project_id JOIN contacts c ON c.id=p.contact_id WHERE t.billed_invoice_id IS NULL AND p.billing<>\'fixed\' AND (? IS NULL OR c.company_id=?)').get(co, co).h,
    tasks: !can(u, 'contacts') ? [] : ctx.followRows(co, true).slice(0, 8),                       // the panel: the next 7 days
    followups_due: !can(u, 'contacts') ? 0 : ctx.followupsDue(co),                                 // due today or late, as the sidebar badge counts
    ...(!can(u, 'quotes') ? {} : (() => { const w = db.prepare("SELECT q.id FROM quotes q JOIN contacts c ON c.id=q.contact_id WHERE q.status='accepted' AND q.converted_invoice_id IS NULL AND (? IS NULL OR q.company_id=?)").all(co, co); return { quotes_to_invoice: w.length, quote_to_invoice: w[0]?.id || 0 }; })()),
    over_budget: !can(u, 'projects') ? [] : ctx.overBudget(co),
    low_blocks: !(can(u, 'projects') || can(u, 'invoices')) ? [] : ctx.lowBlocks(co),
    project_tasks_due: !can(u, 'projects') ? 0 : ctx.dueTasks(co, 0).length,
    domain_problems: can(u, 'contacts') && ctx.domainProblems ? ctx.domainProblems() : 0,
    backup_problems: can(u, 'data') && ctx.backupProblems ? ctx.backupProblems() : [],
    time_to_log: can(u, 'time') && ctx.timeToLog ? ctx.timeToLog(req) : 0,
    pipeline: can(u, 'contacts') ? dealSummary(co) : null,
    secure_signin: !!db.prepare('SELECT totp_enabled FROM users WHERE id=?').get(u.id)?.totp_enabled || (ctx.passkeyCount ? ctx.passkeyCount(u.id) > 0 : false),
    recent: inv.slice(0, 6),
  });
}));
const RB = require('../lib/reportbuilder')({ api, wrap, bad, db, invScoped, filterInvoices, toCSV: r => ctx.toCSV(r), today, actor });
// ---------- invoice reports by email, on a schedule ----------
const SCHED = { frequency: S.enm('daily', 'weekly', 'monthly'), weekday: S.int(0, 6), day: S.int(1, 28), hour: S.int(0, 23), company_id: S.fk('companies', true), active: S.bool };
const schedOut = r => ({ ...r, active: !!r.active, report_name: db.prepare('SELECT name FROM saved_reports WHERE id=?').get(r.report_id)?.name || '' });
function schedDue(r, now = new Date()) {                 // is this schedule due right now (business timezone), and not already sent today?
  const t = today(); if (r.last_sent === t || hourNow() < r.hour) return false;
  const dow = new Date(t + 'T00:00:00Z').getUTCDay(), dom = +t.slice(8, 10);
  return r.frequency === 'daily' || (r.frequency === 'weekly' && dow === r.weekday) || (r.frequency === 'monthly' && dom === r.day);
}
async function sendReportEmail(r) {
  const rep = db.prepare('SELECT * FROM saved_reports WHERE id=?').get(r.report_id); if (!rep) throw bad('That report no longer exists');
  const co = getCompany(r.company_id), to = ctx.parseRecipients(r.recipients);
  if (!mailOk(co.id)) throw bad('Email is not connected for this company. Connect it under Settings → Email & payments.');
  const out = RB.runFor(JSON.parse(rep.def), r.company_id), lines = out.totals.map(t => `${t.currency}: ${t.count} invoice${t.count === 1 ? '' : 's'}, total ${money(t.total, t.currency)}, paid ${money(t.paid, t.currency)}, balance ${money(t.balance, t.currency)}`);
  const subject = `${rep.name}: invoice report for ${today()}`;
  const body = `Here is your report "${rep.name}" as of ${today()}.\n\n${out.count ? lines.join('\n') : 'No invoices match this report right now.'}\n\nThe full report is attached as a spreadsheet (CSV).`;
  await sendMail({ co, to, subject, ...ctx.mailParts(co, body, `${cfg.BASE_URL}/#/reports/builder?id=${rep.id}`, 'Open the report'), attachments: [{ filename: `${rep.name.replace(/[^\w.-]+/g, '_')}-${today()}.csv`, content: RB.csvOf(out), contentType: 'text/csv; charset=utf-8' }] });
}
let schedBusy = false;
async function runReportSchedules() {
  if (!mailAvailable() || schedBusy) return 0;
  schedBusy = true; let sent = 0;
  try {
    for (const r of db.prepare('SELECT * FROM report_schedules WHERE active=1').all()) {
      if (ctx.stopping) break;
      if (!schedDue(r)) continue;
      try { await sendReportEmail(r); db.prepare("UPDATE report_schedules SET last_sent=?, last_error='' WHERE id=?").run(today(), r.id); sent++; }
      catch (e) { db.prepare('UPDATE report_schedules SET last_sent=?, last_error=? WHERE id=?').run(today(), String(e.message).slice(0, 300), r.id); }   // one try a day: no retry storm
    }
  } finally { schedBusy = false; }
  return sent;
}
api.get('/reports/schedules', wrap((req, res) => res.json(db.prepare('SELECT * FROM report_schedules ORDER BY id').all().map(schedOut))));
const schedBody = (b, forNew) => {
  const d = clean(b, SCHED); if (!ctx.parseRecipients(b.recipients).length) throw bad('Add an email address to send it to');
  d.recipients = ctx.parseRecipients(b.recipients).join(', ').slice(0, 500);
  if (forNew) { d.frequency ??= 'weekly'; d.weekday ??= 1; d.day ??= 1; d.hour ??= 8; d.active = d.active === undefined ? 1 : +d.active; } else if (d.active !== undefined) d.active = +d.active;
  return d;
};
api.post('/reports/schedules', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM saved_reports WHERE id=?').get(+req.body.report_id)) throw bad('Save the report first, then schedule it');
  if (db.prepare('SELECT COUNT(*) c FROM report_schedules').get().c >= 50) throw bad('That is plenty of schedules. Remove some first');
  const d = schedBody(req.body, true); d.report_id = +req.body.report_id; d.created_by = actor.getStore()?.name || '';
  const id = insertRow('report_schedules', d); res.json(schedOut(db.prepare('SELECT * FROM report_schedules WHERE id=?').get(id)));
}));
api.put('/reports/schedules/:id', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM report_schedules WHERE id=?').get(req.params.id)) throw bad('Not found', 404);
  const d = schedBody(req.body, false), k = Object.keys(d); db.prepare(`UPDATE report_schedules SET ${k.map(x => x + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.params.id);
  res.json(schedOut(db.prepare('SELECT * FROM report_schedules WHERE id=?').get(req.params.id)));
}));
api.post('/reports/schedules/:id/send', wrap(async (req, res) => {      // "send it now" to check it arrives
  const r = db.prepare('SELECT * FROM report_schedules WHERE id=?').get(req.params.id); if (!r) throw bad('Not found', 404);
  try { await sendReportEmail(r); } catch (e) { throw bad(e.status ? e.message : 'Email could not be sent. ' + explainMailError(e), e.status || 502); }
  res.json({ ok: true });
}));
api.delete('/reports/schedules/:id', wrap((req, res) => { db.prepare('DELETE FROM report_schedules WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
api.get('/reports', wrap((req, res) => {
  const s = getSettings(), base = s.base_currency, co = scope(req);
  const rolling = req.query.period === '12m', year = rolling ? 'the last 12 months' : /^\d{4}$/.test(req.query.year || '') ? req.query.year : today().slice(0, 4);
  const from = rolling ? ctx.addMonths(today().slice(0, 8) + '01', -11) : year + '-01-01', to = rolling ? today() : year + '-12-31';        // either way, twelve months
  const payRows = db.prepare(`SELECT p.date, p.amount, i.currency, i.fx_rate, c.id cid, COALESCE(NULLIF(c.company,''),c.name) cname, 0 AS ledger
    FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN contacts c ON c.id=i.contact_id WHERE p.date BETWEEN ? AND ? AND p.method NOT IN ('credit','writeoff') AND (? IS NULL OR i.company_id=?)
    UNION ALL SELECT k.date, k.amount, k.currency, 1.0, c.id, COALESCE(NULLIF(c.company,''),c.name), 1 FROM client_credit k JOIN contacts c ON c.id=k.contact_id WHERE k.kind IN ('overpayment','refund') AND k.date BETWEEN ? AND ? AND (? IS NULL OR c.company_id=? OR c.company_id IS NULL)`).all(from, to, co, co, from, to, co, co)
    .map(r => r.ledger && r.currency !== base ? { ...r, fx_rate: +JSON.parse(s.fx || '{}')[r.currency] || 1 } : r);   // credit has no invoice rate: use today's rate from Settings
  const months = Array.from({ length: 12 }, (_, i) => ({ month: ctx.addMonths(from, i).slice(0, 7), base: 0, by_currency: {} }));
  const clients = {};
  for (const p of payRows) {
    const m = months.find(x => x.month === p.date.slice(0, 7)); if (!m) continue;
    m.base += p.amount * p.fx_rate; m.by_currency[p.currency] = (m.by_currency[p.currency] || 0) + p.amount;
    clients[p.cname] = (clients[p.cname] || 0) + p.amount * p.fx_rate;
  }
  const all = invScoped(req), aging = {};
  for (const i of all.filter(i => i.status === 'sent' && i.balance > 0)) {
    const days = Math.floor((Date.parse(today()) - Date.parse(i.due_date)) / 864e5);
    const b = days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : '60+';
    aging[i.currency] ??= { current: 0, '1-30': 0, '31-60': 0, '60+': 0 };
    aging[i.currency][b] += i.balance;
  }
  const tax = {};   // tax on invoices issued this year, for VAT / sales-tax returns
  for (const i of all.filter(i => i.issue_date >= from && i.issue_date <= to && ['sent', 'paid'].includes(i.status) && i.tax_rate > 0)) {
    const k = `${i.currency}|${i.tax_label}`; tax[k] = (tax[k] || 0) + i.tax;
  }
  for (const c of db.prepare('SELECT id, currency, tax_label, tax_rate FROM credit_notes WHERE date BETWEEN ? AND ? AND tax_rate>0 AND (? IS NULL OR company_id=?)').all(from, to, co, co)) { const k = `${c.currency}|${c.tax_label}`; tax[k] = (tax[k] || 0) - ctx.creditTotals(c.id).tax; }
  const pnl = {};
  for (const p of payRows) (pnl[p.currency] ??= { income: 0, expenses: 0 }).income += p.amount;
  for (const e of db.prepare(`SELECT currency, SUM(amount) a FROM expenses WHERE date BETWEEN ? AND ? AND (? IS NULL OR company_id=?) GROUP BY currency`).all(from, to, co, co)) (pnl[e.currency] ??= { income: 0, expenses: 0 }).expenses += e.a;
  const itemRows = db.prepare(`SELECT ii.description d, i.currency c, SUM(ii.qty) q, SUM(line_net(ii.qty,ii.unit_price,ii.disc_pct,ii.disc_amt)) a, COUNT(DISTINCT i.id) n
    FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE ii.kind='' AND i.status IN ('sent','paid') AND i.issue_date BETWEEN ? AND ? AND (? IS NULL OR i.company_id=?)
    GROUP BY lower(ii.description), i.currency ORDER BY a DESC LIMIT 40`).all(from, to, co, co);
  const kinds = Object.fromEntries(db.prepare('SELECT description, kind FROM catalog_items').all().map(r => [r.description.toLowerCase(), r.kind]));
  const byKey = new Map(itemRows.map(r => [r.d.toLowerCase() + '|' + r.c, { name: r.d, currency: r.c, qty: r.q, amount: r.a, invoices: r.n }]));
  for (const r of db.prepare(`SELECT ci.description d, cn.currency c, SUM(ci.qty) q, SUM(line_amt(ci.qty,ci.unit_price)) a FROM credit_items ci JOIN credit_notes cn ON cn.id=ci.credit_id
      WHERE cn.date BETWEEN ? AND ? AND (? IS NULL OR cn.company_id=?) GROUP BY lower(ci.description), cn.currency`).all(from, to, co, co)) {       // credit notes come off the items they credited
    const k = r.d.toLowerCase() + '|' + r.c, it = byKey.get(k) || (byKey.set(k, { name: r.d, currency: r.c, qty: 0, amount: 0, invoices: 0 }), byKey.get(k)); it.qty -= r.q; it.amount -= r.a;
  }
  const items = [...byKey.values()].sort((a, b) => b.amount - a.amount).slice(0, 40).map(r => ({ ...r, saved: r.name.toLowerCase() in kinds, kind: kinds[r.name.toLowerCase()] || '' }));
  res.json({ year, from, to, base, pnl, months, items, clients: Object.entries(clients).sort((a, b) => b[1] - a[1]).map(([name, amount]) => ({ name, amount })), aging, tax });
}));

Object.assign(ctx, {
  runReportSchedules
});
};
