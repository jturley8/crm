// Billable expenses on invoices, bulk invoice actions, automatic late fees
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  AREAS, LEVEL, S, adminCount, api, authUser, bad, can, db, getInvoiceBy, groupJson, listInvoices, logEvent, mailAvailable, mailOk, money, resync,
  today, userRow, wrap
} = ctx;
// ---------- billable expenses → invoice lines ----------
const expenseLine = e => [e.vendor || e.category, e.notes].filter(Boolean).join(' — ');
const needExpenses = req => { if (!can(authUser(req), 'expenses', 'view')) throw bad('You do not have access to expenses', 403); };
api.get('/invoices/:id/billable-expenses', wrap((req, res) => {
  needExpenses(req); const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  res.json(db.prepare('SELECT id,date,vendor,category,amount,currency,notes FROM expenses WHERE contact_id=? AND billable=1 AND invoice_id IS NULL AND currency=? ORDER BY date,id').all(inv.contact_id, inv.currency));
}));
api.post('/invoices/:id/expenses', wrap((req, res) => {
  needExpenses(req); const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (inv.status !== 'draft') throw bad('Expenses can only be added to a draft invoice');
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
  if (!ids.length || ids.length > 50) throw bad('Choose between 1 and 50 expenses');
  db.transaction(() => {
    let sort = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=?').get(inv.id).n;
    for (const id of ids) {
      const e = db.prepare('SELECT * FROM expenses WHERE id=? AND contact_id=? AND billable=1 AND invoice_id IS NULL AND currency=?').get(id, inv.contact_id, inv.currency);
      if (!e) throw bad('One of those expenses is no longer available to bill');
      db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort,expense_id,line_date) VALUES (?,?,?,?,?,?,?)').run(inv.id, expenseLine(e), 1, e.amount, sort++, e.id, e.date);
      db.prepare('UPDATE expenses SET invoice_id=? WHERE id=?').run(inv.id, e.id);
    }
    logEvent(inv.id, 'expenses', `${ids.length} billable expense${ids.length === 1 ? '' : 's'} added`);
  })();
  res.json({ ok: true });
}));

// from the Expenses list: one draft invoice with everything this client still owes for, in that currency and from that company
api.post('/expenses/:id/invoice', wrap((req, res) => {
  if (!can(authUser(req), 'invoices', 'edit')) throw bad('You do not have access to create invoices', 403);
  const e = db.prepare('SELECT * FROM expenses WHERE id=?').get(req.params.id); if (!e) throw bad('Not found', 404);
  if (!e.contact_id || !+e.billable) throw bad('Choose a client and tick "Bill this to the client" first');
  if (e.invoice_id) throw bad('This expense is already on an invoice');
  const rows = db.prepare('SELECT * FROM expenses WHERE contact_id=? AND company_id=? AND currency=? AND billable=1 AND invoice_id IS NULL ORDER BY date,id LIMIT 200').all(e.contact_id, e.company_id, e.currency);
  const id = ctx.createInvoice({ contact_id: e.contact_id, company_id: e.company_id, currency: e.currency, items: rows.map(x => ({ description: expenseLine(x), qty: 1, unit_price: x.amount, expense_id: x.id, line_date: x.date })) });
  res.json({ id, count: rows.length });
}));

// ---------- bulk actions on invoices ----------
api.post('/invoices/bulk', wrap(async (req, res) => {
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))], action = req.body.action;
  if (!ids.length) throw bad('Select at least one invoice');
  if (ids.length > 50) throw bad('Select up to 50 invoices at a time');
  if (!['email', 'mark_sent'].includes(action)) throw bad('Unknown action');
  if (action === 'email' && !mailAvailable()) throw bad('Email is not set up yet — add your SMTP details under Settings → Email');
  let sent = 0; const skipped = [];
  for (const id of ids) {
    const inv = getInvoiceBy('id', id); if (!inv) { skipped.push({ id, number: '#' + id, reason: 'Not found' }); continue; }
    const tag = { id, number: inv.number }, skip = reason => skipped.push({ ...tag, reason });
    if (inv.status === 'void') { skip('Void'); continue; }
    if (action === 'email' && !mailOk(inv.company_id)) { skip('Email is not set up for this company'); continue; }
    if (action === 'mark_sent') {
      if (inv.status !== 'draft') { skip('Not a draft'); continue; }
      db.prepare("UPDATE invoices SET status='sent' WHERE id=? AND status='draft'").run(id); logEvent(id, 'sent'); resync(id); sent++; continue;
    }
    if (inv.balance <= 0) { skip('Already paid'); continue; }
    const to = db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email;
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { skip('Client has no email address'); continue; }
    if (ctx.stopping) { skip('The CRM was restarting. Send this one again.'); continue; }
    try { await ctx.sendInvoiceEmail(inv, { to: [to] }); sent++; } catch (e) { skip(e.message); }
  }
  res.json({ sent, skipped });
}));

// ---------- automatic late fees ----------
const applyLateFee = db.transaction((inv, co) => {
  const want = Math.round(inv.balance * (+co.late_fee_percent) / 100);
  db.prepare('UPDATE invoices SET late_fee_applied=1 WHERE id=?').run(inv.id);
  if (want < 1) return 0;
  const t = +inv.tax_rate || 0, base = Math.max(1, Math.round(want / (1 + t / 100)));
  let best = base, bestErr = Infinity;                                    // pick the line amount whose effect on the total (after tax) is closest to the fee
  for (let L = Math.max(1, base - 3); L <= base + 3; L++) { const delta = ctx.docTotals({ ...inv, subtotal: inv.subtotal + L, taxable: inv.taxable + L }).total - inv.total, err = Math.abs(delta - want); if (err < bestErr) { best = L; bestErr = err; } }
  const n = db.prepare('SELECT COUNT(*) n FROM invoice_items WHERE invoice_id=?').get(inv.id).n;
  db.prepare('INSERT INTO invoice_items (invoice_id,description,qty,unit_price,sort) VALUES (?,?,?,?,?)').run(inv.id, `${co.late_fee_label || 'Late fee'} (${+co.late_fee_percent}%)`, 1, best, n);
  logEvent(inv.id, 'late_fee', `${money(best, inv.currency, inv.locale)} added (${+co.late_fee_percent}% of the balance, ${co.late_fee_days} days after the due date)`);
  return best;
});
function runLateFees() {
  let n = 0;
  for (const co of db.prepare('SELECT * FROM companies WHERE late_fee_on=1 AND late_fee_percent>0').all()) {
    const days = Math.max(0, +co.late_fee_days || 0);
    for (const inv of listInvoices("WHERE i.company_id=? AND i.status='sent' AND i.late_fee_applied=0 AND i.late_fee_off=0", co.id)) {
      if (inv.balance <= 0) continue;
      const overdue = Math.round((Date.parse(today()) - Date.parse(inv.due_date)) / 864e5);
      if (overdue > days) { applyLateFee(inv, co); n++; }
    }
  }
  return n;
}
api.get('/audit', wrap((req, res) => {           // administrators only (no permission rule → admin-only by default)
  const before = +req.query.before || 9e15, limit = Math.min(+req.query.limit || 100, 500), q = `%${String(req.query.q || '').replace(/[%_]/g, '')}%`;
  res.json(db.prepare('SELECT * FROM audit_log WHERE id<? AND (user_name LIKE ? OR action LIKE ? OR detail LIKE ?) ORDER BY id DESC LIMIT ?').all(before, q, q, q, limit));
}));
api.delete('/users/:id', wrap((req, res) => {
  const me = authUser(req), u = userRow(+req.params.id);
  if (!u) throw bad('Not found', 404);
  if (u.id === me.id) throw bad('You cannot delete your own account');
  if (u.is_admin && !me.is_admin) throw bad('Only an administrator can delete an administrator', 403);
  if (u.is_admin && u.active && adminCount(u.id) === 0) throw bad('There must always be at least one active administrator');
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(u.id); db.prepare('DELETE FROM users WHERE id=?').run(u.id);
  res.json({ ok: true });
}));
const cleanPerms = p => {
  if (!p || typeof p !== 'object') throw bad('Permissions are required');
  const out = {}; for (const a of AREAS) { const v = p[a] ?? 'none'; if (!(v in LEVEL)) throw bad(`Invalid level for ${a}`); out[a] = v; } return out;
};
const needAdmin = req => { if (!authUser(req).is_admin) throw bad('Only an administrator can manage groups', 403); };
api.get('/groups', wrap((req, res) => res.json({ areas: AREAS, groups: db.prepare('SELECT * FROM user_groups ORDER BY is_admin DESC, name').all().map(groupJson) })));
api.post('/groups', wrap((req, res) => {
  needAdmin(req);
  const name = S.str(60, true)(req.body.name);
  if (db.prepare('SELECT 1 FROM user_groups WHERE name=?').get(name)) throw bad('A group with that name already exists', 409);
  res.json({ id: db.prepare('INSERT INTO user_groups (name,perms) VALUES (?,?)').run(name, JSON.stringify(cleanPerms(req.body.perms))).lastInsertRowid });
}));
api.put('/groups/:id', wrap((req, res) => {
  needAdmin(req);
  const g = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+req.params.id); if (!g) throw bad('Not found', 404);
  if (g.is_admin) throw bad('The Administrators group always has full access and cannot be changed');
  const name = req.body.name !== undefined ? S.str(60, true)(req.body.name) : g.name;
  if (db.prepare('SELECT 1 FROM user_groups WHERE name=? AND id<>?').get(name, g.id)) throw bad('A group with that name already exists', 409);
  db.prepare('UPDATE user_groups SET name=?, perms=? WHERE id=?').run(name, req.body.perms ? JSON.stringify(cleanPerms(req.body.perms)) : g.perms, g.id);
  db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE group_id=?)').run(g.id);   // members pick up the new permissions at next sign-in
  res.json({ ok: true });
}));
api.delete('/groups/:id', wrap((req, res) => {
  needAdmin(req);
  const g = db.prepare('SELECT * FROM user_groups WHERE id=?').get(+req.params.id); if (!g) throw bad('Not found', 404);
  if (g.is_admin) throw bad('The Administrators group cannot be deleted');
  if (db.prepare('SELECT 1 FROM users WHERE group_id=?').get(g.id)) throw bad('Move this group\'s members to another group first');
  db.prepare('DELETE FROM user_groups WHERE id=?').run(g.id); res.json({ ok: true });
}));

Object.assign(ctx, {
  runLateFees
});
};
