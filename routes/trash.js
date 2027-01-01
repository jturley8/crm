// Recently deleted: what was deleted in the last 30 days, kept whole (with its notes, files, tasks and time) so it can be put back
module.exports = ctx => {
const { addDays, api, audit, authUser, bad, can, db, today, wrap } = ctx;
const KEEP = 30;
// each kind: what it is called, the area a person needs, and where it opens once it is back
const KINDS = {
  person: ['Person', 'contacts', id => '#/contact/' + id], organization: ['Organization', 'contacts', id => '#/organization/' + id], lead: ['Lead', 'contacts', id => '#/deal/' + id],
  prospect: ['Prospect', 'contacts', id => '#/prospect/' + id], note: ['Note', 'contacts', () => ''], project: ['Project', 'projects', id => '#/project/' + id], task: ['Task', 'projects', () => ''],
  time: ['Time entry', 'time', () => '#/time'], expense: ['Expense', 'expenses', () => '#/expenses'], quote: ['Quote', 'quotes', id => '#/quote/' + id],
  invoice: ['Draft invoice', 'invoices', id => '#/invoice/' + id], recurring: ['Recurring invoice', 'recurring', id => '#/recurring/' + id], file: ['File', '', () => ''],
};
// While something is being deleted, short-lived triggers note every row that goes with it, and every row that only loses its link to it.
// They exist just for that one transaction, so nothing else the CRM does is touched or slowed.
let rows = null;
db.function('trash_row', { varargs: true, directOnly: false }, (op, tbl, rowid, ...v) => { rows && rows.push({ op, tbl, rowid, v }); return 0; });
const SKIP = new Set(['trash', 'trash_rows', 'settings', 'sessions', 'audit_log', 'companies', 'users', 'user_groups']);
const q = n => '"' + n.replace(/"/g, '""') + '"';
const tables = () => db.prepare("SELECT name FROM main.sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name).filter(t => !SKIP.has(t))
  .map(name => ({ name, cols: db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(c => c.name) }));
const watch = list => list.forEach(({ name, cols }, i) => {
  const old = cols.map(c => 'OLD.' + q(c)).join(',');
  db.exec(`CREATE TEMP TRIGGER trash_d${i} BEFORE DELETE ON main.${q(name)} BEGIN SELECT trash_row('D','${name}',OLD.rowid,${old}); END;
    CREATE TEMP TRIGGER trash_u${i} BEFORE UPDATE ON main.${q(name)} BEGIN SELECT trash_row('U','${name}',OLD.rowid,${old}); END;`);
});
const unwatch = list => list.forEach((t, i) => db.exec(`DROP TRIGGER IF EXISTS temp.trash_d${i}; DROP TRIGGER IF EXISTS temp.trash_u${i};`));
const words = t => ctx.RT.first(String(t || '')).replace(/\s+/g, ' ').trim().slice(0, 120);
// runs fn (which does the deleting) and keeps what it removed. Returns the id to undo it with
ctx.trash = (kind, id, label, fn) => db.transaction(() => {
  const list = tables(), byName = new Map(list.map(t => [t.name, t.cols]));
  let got; watch(list); rows = [];
  try { fn(); got = rows; } finally { rows = null; unwatch(list); }
  const gone = new Set(got.filter(r => r.op === 'D').map(r => r.tbl + ':' + r.rowid)), seen = new Set();
  const t = db.prepare('INSERT INTO trash (kind,label,ref_id,by,on_date) VALUES (?,?,?,?,?)').run(kind, words(label) || KINDS[kind][0], +id, ctx.actor.getStore()?.name || '', today()).lastInsertRowid;
  const ins = db.prepare('INSERT INTO trash_rows (trash_id,op,tbl,rid,data,bin) VALUES (?,?,?,?,?,?)');
  for (const r of got) {
    const key = r.op + r.tbl + ':' + r.rowid; if (seen.has(key)) continue; seen.add(key);      // the first sight of a row is how it was before
    const cols = byName.get(r.tbl); let data = Object.fromEntries(cols.map((c, i) => [c, r.v[i]])), bin = null;
    if (r.op === 'U') {
      if (gone.has(r.tbl + ':' + r.rowid)) { const d = got.find(x => x.op === 'D' && x.tbl === r.tbl && x.rowid === r.rowid); d.v = r.v; continue; }      // changed and then deleted: keep it as it first was
      const now = db.prepare(`SELECT * FROM ${q(r.tbl)} WHERE rowid=?`).get(r.rowid); if (!now) continue;
      data = Object.fromEntries(cols.filter(c => !Buffer.isBuffer(data[c]) && data[c] !== now[c]).map(c => [c, [data[c], now[c]]])); if (!Object.keys(data).length) continue;
    } else for (const c of cols) if (Buffer.isBuffer(data[c])) { bin = data[c]; data[c] = { bin: 1 }; }                  // a file's contents
    ins.run(t, r.op, r.tbl, r.rowid, JSON.stringify(data), bin);
  }
  return Number(t);
})();
const prune = ctx.pruneTrash = () => db.prepare('DELETE FROM trash WHERE on_date<?').run(addDays(today(), -KEEP)).changes;
const areaOf = t => t.kind === 'file' ? JSON.parse(db.prepare("SELECT data FROM trash_rows WHERE trash_id=? AND tbl='files'").get(t.id)?.data || '{}').owner_type : null;
const FILE_AREA = { contact: 'contacts', organization: 'contacts', deal: 'contacts', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const mayEdit = (u, t) => can(u, KINDS[t.kind]?.[1] || FILE_AREA[areaOf(t)] || 'settings', 'edit');
const one = req => { const t = db.prepare('SELECT * FROM trash WHERE id=?').get(+req.params.id); if (!t) throw bad('That is no longer in Recently deleted', 404); if (!mayEdit(authUser(req), t)) throw bad('You do not have access to this', 403); return t; };
api.get('/deleted', wrap((req, res) => {
  prune(); const u = authUser(req);
  res.json({ keep: KEEP, rows: db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM trash_rows r WHERE r.trash_id=t.id AND r.op='D') AS n FROM trash t ORDER BY t.id DESC LIMIT 500`).all().filter(t => KINDS[t.kind] && mayEdit(u, t))
    .map(t => ({ id: t.id, kind: KINDS[t.kind][0], label: t.label, by: t.by, date: t.on_date, until: addDays(t.on_date, KEEP), with: t.n - 1 })) });
}));
api.post('/deleted/:id/restore', wrap((req, res) => {
  const t = one(req);
  try {
    db.transaction(() => {
      db.pragma('defer_foreign_keys = ON');                       // a person's notes may come back before the person: the links are checked at the end
      for (const r of db.prepare('SELECT * FROM trash_rows WHERE trash_id=? ORDER BY op, id').all(t.id)) {
        const d = JSON.parse(r.data), have = new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(r.tbl).map(c => c.name)), cols = Object.keys(d).filter(c => have.has(c));
        if (!cols.length) continue;
        if (r.op === 'D') db.prepare(`INSERT INTO ${q(r.tbl)} (${cols.map(q).join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map(c => d[c] && d[c].bin ? r.bin : d[c]));
        else for (const c of cols) db.prepare(`UPDATE ${q(r.tbl)} SET ${q(c)}=? WHERE rowid=? AND ${q(c)} IS ?`).run(d[c][0], r.rid, d[c][1]);      // put the link back, unless it has been changed since
      }
      if (db.pragma('foreign_key_check').length) throw Object.assign(new Error('link'), { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' });
      db.prepare('DELETE FROM trash WHERE id=?').run(t.id);
    })();
  } catch (e) {
    if (/FOREIGNKEY/.test(e.code)) throw bad('This belongs to something that has been deleted too. Restore that first.');
    if (/UNIQUE|PRIMARYKEY/.test(e.code)) throw bad('Something with the same number or details has been added since, so this cannot be put back.');
    throw e;
  }
  audit('restore', { user: authUser(req), detail: `${KINDS[t.kind][0]}: ${t.label}`, status: 200, ip: req.ip });
  res.json({ ok: true, href: KINDS[t.kind][2](t.ref_id) });
}));
api.delete('/deleted/:id', wrap((req, res) => { const t = one(req); db.prepare('DELETE FROM trash WHERE id=?').run(t.id); res.json({ ok: true }); }));
};
