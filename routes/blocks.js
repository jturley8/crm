// Prepaid hour blocks: a client buys a block of hours up front (one invoice); hourly time logged for them then counts down the block
// instead of being billed again. Time that would go past the block is split, so the rest stays unbilled. Loaded after invoices and records.
module.exports = ctx => {
const { S, api, authUser, bad, can, blank, createInvoice, db, getInvoiceBy, logEvent, today, wrap } = ctx;

db.exec(`CREATE TABLE IF NOT EXISTS hour_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  project_id INTEGER,                         -- only this project's time, or any of the client's hourly projects when empty
  hours REAL NOT NULL, rate INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL, invoice_id INTEGER, status TEXT NOT NULL DEFAULT 'active',   -- active | void
  note TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
try { db.exec('ALTER TABLE time_entries ADD COLUMN block_id INTEGER'); } catch { /* already there */ }
db.exec('CREATE INDEX IF NOT EXISTS idx_time_block ON time_entries(block_id)');

const WARN = 0.8;     // "running low" from 80% used
const usedOf = id => db.prepare('SELECT COALESCE(SUM(hours),0) h FROM time_entries WHERE block_id=?').get(id).h;
function blockOut(b) {
  const used = +usedOf(b.id).toFixed(2), inv = b.invoice_id ? getInvoiceBy('id', b.invoice_id) : null;
  const remaining = +Math.max(0, b.hours - used).toFixed(2), pct = b.hours ? Math.min(1, used / b.hours) : 1;
  return { ...b, used, remaining, pct: +pct.toFixed(3), low: b.status === 'active' && pct >= WARN, used_up: remaining <= 0,
    project_name: b.project_id ? db.prepare('SELECT name FROM projects WHERE id=?').get(b.project_id)?.name || '' : '',
    invoice_number: inv?.number || '', invoice_status: inv?.display_status || '', currency: inv?.currency || db.prepare('SELECT currency FROM contacts WHERE id=?').get(b.contact_id)?.currency };
}

// put the client's unbilled hourly time onto their blocks, oldest block first; splits an entry that runs past what is left
function applyBlocks(contactId) {
  if (!contactId) return 0;
  const blocks = db.prepare("SELECT * FROM hour_blocks WHERE contact_id=? AND status='active' ORDER BY start_date, id").all(contactId);
  if (!blocks.length) return 0;
  let moved = 0;
  db.transaction(() => {
    for (let guard = 0; guard < 2000; guard++) {
      const left = blocks.map(b => ({ b, rem: +(b.hours - usedOf(b.id)).toFixed(4) })).filter(x => x.rem > 0);
      if (!left.length) break;
      const e = db.prepare(`SELECT t.* FROM time_entries t JOIN projects p ON p.id=t.project_id WHERE p.contact_id=? AND p.billing<>'fixed' AND t.billed_invoice_id IS NULL AND t.hours>0
        ORDER BY t.date, t.id`).all(contactId).find(t => left.some(x => t.date >= x.b.start_date && (!x.b.project_id || x.b.project_id === t.project_id)));
      if (!e) break;
      const x = left.find(x => e.date >= x.b.start_date && (!x.b.project_id || x.b.project_id === e.project_id));
      if (e.hours > x.rem + 1e-9) {        // split: the part that fits goes on the block, the rest stays to bill
        const rest = +(e.hours - x.rem).toFixed(4), cols = Object.keys(e).filter(k => !['id', 'hours', 'block_id', 'billed_invoice_id'].includes(k));
        db.prepare(`INSERT INTO time_entries (${cols.join(',')},hours) VALUES (${cols.map(() => '?').join(',')},?)`).run(...cols.map(k => e[k]), rest);
        db.prepare('UPDATE time_entries SET hours=? WHERE id=?').run(x.rem, e.id);
      }
      db.prepare('UPDATE time_entries SET block_id=?, billed_invoice_id=? WHERE id=?').run(x.b.id, x.b.invoice_id, e.id); moved++;
    }
  })();
  return moved;
}
const contactOfProject = pid => db.prepare('SELECT contact_id FROM projects WHERE id=?').get(pid)?.contact_id;
// a covered entry being edited or deleted comes off its block first (and goes back on, if it still fits, after the edit)
const releaseEntry = row => { if (row && row.block_id) db.prepare('UPDATE time_entries SET block_id=NULL, billed_invoice_id=NULL WHERE id=?').run(row.id); };
// the block's invoice was voided or deleted: the block ends and its time goes back to unbilled
const blocksInvoiceGone = invoiceId => {
  const ids = db.prepare("SELECT id FROM hour_blocks WHERE invoice_id=? AND status='active'").all(invoiceId).map(r => r.id);
  for (const id of ids) { db.prepare('UPDATE time_entries SET block_id=NULL, billed_invoice_id=NULL WHERE block_id=?').run(id); db.prepare("UPDATE hour_blocks SET status='void' WHERE id=?").run(id); }
};

api.get('/hour-blocks', wrap((req, res) => {
  const cid = +req.query.contact_id || null, pid = +req.query.project_id || null, low = req.query.low === '1';
  let rows = db.prepare(`SELECT * FROM hour_blocks WHERE (? IS NULL OR contact_id=?) AND (? IS NULL OR project_id IS NULL OR project_id=?) ${cid || pid ? '' : "AND status='active'"} ORDER BY start_date DESC, id DESC`).all(cid, cid, pid, pid).map(blockOut);
  if (pid) rows = rows.filter(b => !b.project_id || b.project_id === pid || db.prepare('SELECT contact_id FROM projects WHERE id=?').get(pid)?.contact_id === b.contact_id);
  if (low) rows = rows.filter(b => b.low);
  // hours used and left are for everyone who logs time; the price is for people who see projects or invoices, and the invoice itself for invoices
  const u = authUser(req), money = can(u, 'projects|invoices'), inv = can(u, 'invoices');
  res.json(rows.map(b => { const o = { ...b }; if (!money) delete o.rate; if (!inv) for (const k of ['invoice_id', 'invoice_number', 'invoice_status']) delete o[k]; return o; }));
}));
api.post('/hour-blocks', wrap((req, res) => {
  const b = req.body, c = db.prepare('SELECT * FROM contacts WHERE id=?').get(+b.contact_id); if (!c) throw bad('Client not found');
  const hours = S.num(0.25, 10000)(b.hours), rate = S.int(0, 1e9)(blank(b.rate) ? 0 : b.rate), start = blank(b.start_date) ? today() : S.date()(b.start_date), note = S.str(200)(b.note) || '';
  if (!hours) throw bad('How many hours are in the block?');
  const pid = blank(b.project_id) ? null : +b.project_id;
  if (pid) { const p = db.prepare('SELECT * FROM projects WHERE id=?').get(pid); if (!p || p.contact_id !== c.id) throw bad('That project belongs to a different client'); if (p.billing === 'fixed') throw bad('A fixed-fee project is not billed by the hour'); }
  const id = db.transaction(() => {
    const pname = pid ? db.prepare('SELECT name FROM projects WHERE id=?').get(pid).name : '';
    const invoice_id = createInvoice({ contact_id: c.id, project_id: pid, notes: '', items: [{ description: `Prepaid hours${pname ? ': ' + pname : ''}${note ? ' (' + note + ')' : ''}`, details: `A block of ${+hours} hours, used from ${start}`, qty: hours, unit_price: rate }] });
    const bid = db.prepare('INSERT INTO hour_blocks (contact_id,project_id,hours,rate,start_date,invoice_id,note) VALUES (?,?,?,?,?,?,?)').run(c.id, pid, hours, rate, start, invoice_id, note).lastInsertRowid;
    logEvent(invoice_id, 'created', `prepaid block of ${+hours} hours`);
    return bid;
  })();
  applyBlocks(c.id);
  const out = blockOut(db.prepare('SELECT * FROM hour_blocks WHERE id=?').get(id));
  res.json(out);
}));
api.delete('/hour-blocks/:id', wrap((req, res) => {
  const b = db.prepare('SELECT * FROM hour_blocks WHERE id=?').get(req.params.id); if (!b) throw bad('Not found', 404);
  const inv = b.invoice_id ? getInvoiceBy('id', b.invoice_id) : null;
  if (inv && !['draft', 'void'].includes(inv.status)) throw bad(`Its invoice ${inv.number} has gone out. Void that invoice to cancel the block.`);
  db.transaction(() => {
    db.prepare('UPDATE time_entries SET block_id=NULL, billed_invoice_id=NULL WHERE block_id=?').run(b.id);
    db.prepare('DELETE FROM hour_blocks WHERE id=?').run(b.id);
    if (inv && inv.status === 'draft') db.prepare('DELETE FROM invoices WHERE id=?').run(inv.id);
  })();
  res.json({ ok: true });
}));

const lowBlocks = co => db.prepare(`SELECT b.*, COALESCE(NULLIF(c.company,''), c.name) AS client FROM hour_blocks b JOIN contacts c ON c.id=b.contact_id WHERE b.status='active' AND (? IS NULL OR c.company_id=?)`).all(co, co)
  .map(b => ({ ...blockOut(b), client: b.client })).filter(b => b.low).map(b => ({ id: b.id, contact_id: b.contact_id, client: b.client, used_up: b.used_up, remaining: b.remaining }));
Object.assign(ctx, { lowBlocks, applyBlocks, blocksInvoiceGone, contactOfProject, releaseEntry });
};
