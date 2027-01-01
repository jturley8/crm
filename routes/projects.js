// Project management: tasks and checklists inside a project, budget and progress, fixed-fee billing, and templates.
// Part of server.js; shared names come in through ctx.
module.exports = ctx => {
const { S, api, audit, authUser, bad, blank, clean, createInvoice, db, scope, today, wrap } = ctx;

const TASK = { title: S.str(300, true), done: S.bool, due_date: S.date(true), estimate_hours: S.num(0, 10000), notes: S.str(5000) };
const projectOf = id => { const p = db.prepare('SELECT p.*, c.company_id, c.currency, c.locale FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.id=?').get(id); if (!p) throw bad('Not found', 404); return p; };
const inScope = (req, p) => { const co = scope(req); if (co != null && p.company_id !== co) throw bad('Not found', 404); };
const taskOf = (pid, tid) => { const t = db.prepare('SELECT * FROM project_tasks WHERE id=? AND project_id=?').get(tid, pid); if (!t) throw bad('Not found', 404); return t; };
const tasksFor = pid => db.prepare(`SELECT t.*, COALESCE((SELECT SUM(hours) FROM time_entries WHERE task_id=t.id),0) AS hours
  FROM project_tasks t WHERE t.project_id=? ORDER BY t.done, t.position, t.id`).all(pid);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// Budget and progress for one project, from its time, tasks and invoices. Money stays in the client's currency.
function progressOf(p) {
  const t = db.prepare('SELECT COALESCE(SUM(hours),0) h, COALESCE(SUM(line_amt(hours,rate)),0) v, COALESCE(SUM(CASE WHEN billed_invoice_id IS NULL THEN hours END),0) uh FROM time_entries WHERE project_id=?').get(p.id);
  const k = db.prepare('SELECT COUNT(*) n, COALESCE(SUM(done),0) d, COALESCE(SUM(estimate_hours),0) e FROM project_tasks WHERE project_id=?').get(p.id);
  const inv = ctx.listInvoices('WHERE i.project_id=?', p.id).filter(i => i.status !== 'void').reduce((n, i) => n + (i.net || 0), 0);   // after discounts, before tax: the fee is what was agreed, tax goes on top
  const fixed = p.billing === 'fixed';
  const money = fixed ? 0 : t.v, budget = fixed ? 0 : (p.budget || 0);      // for a fixed fee the hours are what you watch, not the value
  const pctOf = (used, of) => of > 0 ? Math.round(used / of * 100) : null;
  const pcts = [pctOf(t.h, p.budget_hours), pctOf(money, budget)].filter(x => x != null);
  const used = pcts.length ? Math.max(...pcts) : null;
  return {
    hours: +t.h.toFixed(2), unbilled_hours: fixed ? 0 : +t.uh.toFixed(2), value: money, budget, budget_hours: p.budget_hours || 0,
    hours_pct: pctOf(t.h, p.budget_hours), money_pct: pctOf(money, budget), used_pct: used,
    budget_state: used == null ? 'none' : used >= 100 ? 'over' : used >= 80 ? 'warn' : 'ok',
    tasks_total: k.n, tasks_done: k.d, tasks_pct: k.n ? Math.round(k.d / k.n * 100) : null, estimate_hours: +k.e.toFixed(2),
    invoiced: inv, fixed_fee: fixed ? p.fixed_fee || 0 : 0, fixed_remaining: fixed ? Math.max(0, (p.fixed_fee || 0) - inv) : 0,
    effective_rate: fixed && t.h > 0 ? Math.round((p.fixed_fee || 0) / t.h) : null
  };
}

// ---------- tasks ----------
api.get('/projects/:id/tasks', wrap((req, res) => { const p = projectOf(req.params.id); inScope(req, p); res.json(tasksFor(p.id)); }));
api.post('/projects/:id/tasks', wrap((req, res) => {
  const p = projectOf(req.params.id); inScope(req, p);
  const b = req.body || {}, list = Array.isArray(b.tasks) ? b.tasks : [b];          // one task, or several pasted at once
  if (!list.length || list.length > 200) throw bad('Add between 1 and 200 tasks');
  let pos = db.prepare('SELECT COALESCE(MAX(position),0) m FROM project_tasks WHERE project_id=?').get(p.id).m;
  const ids = db.transaction(() => list.map(x => {
    if (blank(x && x.title)) throw bad('Each task needs a title');
    const d = clean(x, TASK);
    return db.prepare('INSERT INTO project_tasks (project_id,title,done,done_at,due_date,estimate_hours,notes,position) VALUES (?,?,?,?,?,?,?,?)')
      .run(p.id, d.title, d.done ? 1 : 0, d.done ? today() : '', d.due_date || '', d.estimate_hours || 0, d.notes || '', ++pos).lastInsertRowid;
  }))();
  res.json({ id: ids[0], ids });
}));
api.put('/projects/:id/tasks/:tid', wrap((req, res) => {
  const p = projectOf(req.params.id); inScope(req, p); const t = taskOf(p.id, req.params.tid);
  const d = clean(req.body || {}, TASK);
  if ('title' in d && blank(d.title)) throw bad('title is required');
  if ('done' in d) { d.done = d.done ? 1 : 0; d.done_at = d.done ? (t.done ? t.done_at : today()) : ''; }
  if ('due_date' in d) d.due_date = d.due_date || '';
  const keys = Object.keys(d);
  if (keys.length) db.prepare(`UPDATE project_tasks SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(d), t.id);
  res.json({ ok: true });
}));
api.delete('/projects/:id/tasks/:tid', wrap((req, res) => {
  const p = projectOf(req.params.id); inScope(req, p); const t = taskOf(p.id, req.params.tid);
  res.json({ ok: true, undo: ctx.trash('task', t.id, `${t.title}, ${p.name}`, () => { db.prepare('UPDATE time_entries SET task_id=NULL WHERE task_id=?').run(t.id); db.prepare('DELETE FROM project_tasks WHERE id=?').run(t.id); }) });
}));
api.post('/projects/:id/tasks/order', wrap((req, res) => {       // new order of the open tasks, top first
  const p = projectOf(req.params.id); inScope(req, p);
  const ids = (Array.isArray((req.body || {}).ids) ? req.body.ids : []).map(Number);
  const mine = new Set(db.prepare('SELECT id FROM project_tasks WHERE project_id=?').all(p.id).map(r => r.id));
  if (!ids.length || ids.some(i => !mine.has(i))) throw bad('Those tasks are not all in this project');
  db.transaction(() => ids.forEach((id, i) => db.prepare('UPDATE project_tasks SET position=? WHERE id=?').run(i + 1, id)))();
  res.json({ ok: true });
}));
// open project tasks due soon or late, for Follow-ups and the dashboard
const dueTasks = (co, days = 7) => {
  const t = today(), until = addDays(t, days);
  return db.prepare(`SELECT k.id, k.title, k.due_date, k.project_id, p.name AS project_name, c.name AS contact_name, c.company AS contact_company
    FROM project_tasks k JOIN projects p ON p.id=k.project_id JOIN contacts c ON c.id=p.contact_id
    WHERE k.done=0 AND k.due_date<>'' AND k.due_date<=? AND p.status NOT IN ('done') AND (? IS NULL OR c.company_id=?) ORDER BY k.due_date, k.id LIMIT 400`)
    .all(until, co, co).map(r => ({ ...r, bucket: r.due_date < t ? 'overdue' : r.due_date === t ? 'today' : r.due_date <= addDays(t, 7) ? 'week' : 'later', href: `#/project/${r.project_id}` }));
};
api.get('/project-tasks/due', wrap((req, res) => res.json({ today: today(), rows: dueTasks(scope(req)) })));

// ---------- budget & progress ----------
api.get('/projects/:id/progress', wrap((req, res) => { const p = projectOf(req.params.id); inScope(req, p); res.json(progressOf(p)); }));
// projects at 80% or more of their budget (hours or money), for the dashboard and the Projects list filter
const overBudget = co => db.prepare(`SELECT p.*, c.company_id, c.currency FROM projects p JOIN contacts c ON c.id=p.contact_id
  WHERE p.status IN ('active','on_hold') AND (p.budget>0 OR p.budget_hours>0) AND (? IS NULL OR c.company_id=?)`).all(co, co)
  .map(p => ({ id: p.id, name: p.name, ...progressOf(p) })).filter(x => x.used_pct >= 80);

// ---------- fixed-fee billing ----------
api.post('/projects/:id/bill-fixed', wrap((req, res) => {
  const p = projectOf(req.params.id); inScope(req, p);
  if (p.billing !== 'fixed' || !(p.fixed_fee > 0)) throw bad('Set this project to a fixed fee first (Edit → Billing)');
  const pr = progressOf(p), amt = req.body && req.body.amount != null ? Math.round(+req.body.amount) : pr.fixed_remaining;
  if (!(amt > 0)) throw bad('The fixed fee has already been invoiced in full');
  if (amt > pr.fixed_remaining) throw bad('That is more than the part of the fee not yet invoiced');
  const part = amt < pr.fixed_remaining || pr.invoiced > 0;
  const id = createInvoice({ contact_id: p.contact_id, project_id: p.id, notes: '',
    items: [{ description: `${p.name}${part ? ` (part of the fixed fee of ${(p.fixed_fee / 100).toFixed(2)} ${p.currency})` : ' (fixed fee)'}`, qty: 1, unit_price: amt }] });
  res.json({ id });
}));

// ---------- templates ----------
const TPL_TASK = t => { const d = clean(t || {}, { title: S.str(300, true), estimate_hours: S.num(0, 10000), due_in_days: S.int(0, 3650, true) }); if (blank(d.title)) throw bad('Each task needs a title'); return { title: d.title, estimate_hours: d.estimate_hours || 0, due_in_days: d.due_in_days ?? null }; };
const tplOut = t => ({ ...t, tasks: JSON.parse(t.tasks || '[]') });
const tplIn = b => {
  const d = clean(b, { name: S.str(120, true), description: S.str(2000), billing: S.enm('hourly', 'fixed'), budget_hours: S.num(0, 100000) });
  if ('name' in d && blank(d.name)) throw bad('Give the template a name');
  if (b.tasks !== undefined) { if (!Array.isArray(b.tasks) || b.tasks.length > 200) throw bad('A template holds up to 200 tasks'); d.tasks = JSON.stringify(b.tasks.map(TPL_TASK)); }
  return d;
};
api.get('/project-templates', wrap((req, res) => res.json(db.prepare('SELECT * FROM project_templates ORDER BY name COLLATE NOCASE').all().map(tplOut))));
api.post('/project-templates', wrap((req, res) => {
  const b = req.body || {};
  if (b.from_project_id) {                 // save an existing project's task list as a template
    const p = projectOf(b.from_project_id); inScope(req, p);
    const start = p.start_date || (p.created_at || '').slice(0, 10) || today();
    b.tasks = db.prepare('SELECT * FROM project_tasks WHERE project_id=? ORDER BY position, id').all(p.id)
      .map(t => ({ title: t.title, estimate_hours: t.estimate_hours, due_in_days: t.due_date ? Math.max(0, Math.round((Date.parse(t.due_date) - Date.parse(start)) / 864e5)) : null }));
    if (!b.tasks.length) throw bad('Add some tasks to the project first');
    b.billing ??= p.billing; b.budget_hours ??= p.budget_hours; b.name ??= p.name;
  }
  if (blank(b.name)) throw bad('Give the template a name');
  const d = tplIn(b); d.tasks ??= '[]';
  const keys = Object.keys(d);
  const id = db.prepare(`INSERT INTO project_templates (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(d)).lastInsertRowid;
  audit('project_template_saved', { user: authUser(req), ip: req.ip, status: 200, detail: d.name || '' });
  res.json({ id });
}));
api.put('/project-templates/:id', wrap((req, res) => {
  if (!db.prepare('SELECT 1 FROM project_templates WHERE id=?').get(req.params.id)) throw bad('Not found', 404);
  const d = tplIn(req.body || {}), keys = Object.keys(d);
  if (keys.length) db.prepare(`UPDATE project_templates SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(d), req.params.id);
  res.json({ ok: true });
}));
api.delete('/project-templates/:id', wrap((req, res) => { db.prepare('DELETE FROM project_templates WHERE id=?').run(req.params.id); res.json({ ok: true }); }));
// a new project starts with the template's tasks; due dates count from the project's start date
function applyTemplate(projectId, templateId) {
  const t = db.prepare('SELECT * FROM project_templates WHERE id=?').get(templateId); if (!t) throw bad('That template no longer exists');
  const p = db.prepare('SELECT * FROM projects WHERE id=?').get(projectId), start = p.start_date || today();
  const upd = {}; if (!p.budget_hours && t.budget_hours) upd.budget_hours = t.budget_hours; if (t.billing === 'fixed' && p.billing !== 'fixed') upd.billing = 'fixed';
  if (Object.keys(upd).length) db.prepare(`UPDATE projects SET ${Object.keys(upd).map(k => k + '=?').join(',')} WHERE id=?`).run(...Object.values(upd), p.id);
  JSON.parse(t.tasks || '[]').forEach((x, i) => db.prepare('INSERT INTO project_tasks (project_id,title,estimate_hours,due_date,position) VALUES (?,?,?,?,?)')
    .run(p.id, x.title, x.estimate_hours || 0, x.due_in_days != null ? addDays(start, x.due_in_days) : '', i + 1));
}

// what someone without project access gets in place of the progress figures: same shape, nothing in it
const NO_PROGRESS = Object.freeze({ hours: 0, unbilled_hours: 0, value: 0, budget: 0, budget_hours: 0, hours_pct: null, money_pct: null, used_pct: null, budget_state: 'none',
  tasks_total: 0, tasks_done: 0, tasks_pct: null, estimate_hours: 0, invoiced: 0, fixed_fee: 0, fixed_remaining: 0, effective_rate: null });

Object.assign(ctx, { applyTemplate, dueTasks, overBudget, progressOf, NO_PROGRESS });
};
