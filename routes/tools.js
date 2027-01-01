// Search, CSV import, file attachments
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  CURRENCIES, S, STAGES, STAGE_LABEL, actor, api, audit, authUser, bad, can, contactStatuses, countryCode, createDeal, createRow, db, express, isoDate,
  scope, today, wrap
} = ctx;
// ---------- search ----------
api.get('/search', wrap((req, res) => {
  const q = `%${String(req.query.q || '').trim().replace(/[%_]/g, '')}%`, co = scope(req);
  if (q.length < 3) return res.json([]);
  const out = [], u = authUser(req);
  if (can(u, 'contacts')) for (const o of db.prepare('SELECT id,name,website FROM organizations WHERE name LIKE ? OR website LIKE ? LIMIT 4').all(q, q)) out.push({ type: 'Organization', label: o.name, sub: o.website || 'Organization', href: `#/organization/${o.id}` });
  if (can(u, 'contacts')) for (const c of db.prepare(`SELECT id,name,company,email FROM contacts WHERE (name LIKE ? OR company LIKE ? OR email LIKE ?) AND (? IS NULL OR company_id=?) LIMIT 6`).all(q, q, q, co, co)) out.push({ type: 'Contact', label: c.company || c.name, sub: c.email || c.name, href: `#/contact/${c.id}` });
  if (can(u, 'contacts')) for (const d of db.prepare(`SELECT id,title,stage,lead_name,lead_company FROM deals WHERE (title LIKE ? OR lead_name LIKE ? OR lead_company LIKE ? OR lead_email LIKE ?) AND (? IS NULL OR company_id IS NULL OR company_id=?) LIMIT 5`).all(q, q, q, q, co, co)) out.push({ type: 'Lead', label: d.title, sub: `${STAGE_LABEL[d.stage]} · ${d.lead_company || d.lead_name}`, href: `#/deal/${d.id}` });
  if (can(u, 'contacts')) for (const c of db.prepare(`SELECT DISTINCT c.id,c.name,c.company,cp.value FROM contact_points cp JOIN contacts c ON c.id=cp.contact_id WHERE cp.value LIKE ? AND (? IS NULL OR c.company_id=?) LIMIT 4`).all(q, co, co)) out.push({ type: 'Contact', label: c.company || c.name, sub: c.value, href: `#/contact/${c.id}` });
  if (can(u, 'projects')) for (const p of db.prepare(`SELECT p.id,p.name,c.company,c.name cname FROM projects p JOIN contacts c ON c.id=p.contact_id WHERE p.name LIKE ? AND (? IS NULL OR c.company_id=?) LIMIT 6`).all(q, co, co)) out.push({ type: 'Project', label: p.name, sub: p.company || p.cname, href: `#/project/${p.id}` });
  if (can(u, 'invoices')) for (const i of db.prepare(`SELECT i.id,i.number,c.company,c.name cname FROM invoices i JOIN contacts c ON c.id=i.contact_id WHERE (i.number LIKE ? OR i.notes LIKE ?) AND (? IS NULL OR i.company_id=?) LIMIT 6`).all(q, q, co, co)) out.push({ type: 'Invoice', label: i.number, sub: i.company || i.cname, href: `#/invoice/${i.id}` });
  if (can(u, 'quotes')) for (const x of db.prepare(`SELECT q.id,q.number,c.company,c.name cname FROM quotes q JOIN contacts c ON c.id=q.contact_id WHERE (q.number LIKE ? OR q.notes LIKE ?) AND (? IS NULL OR q.company_id=?) LIMIT 4`).all(q, q, co, co)) out.push({ type: 'Quote', label: x.number, sub: x.company || x.cname, href: `#/quote/${x.id}` });
  if (can(u, 'expenses')) for (const x of db.prepare(`SELECT id,vendor,category,notes FROM expenses WHERE (vendor LIKE ? OR notes LIKE ?) AND (? IS NULL OR company_id=?) LIMIT 4`).all(q, q, co, co)) out.push({ type: 'Expense', label: x.vendor || x.category, sub: x.notes || x.category, href: `#/expenses?q=${encodeURIComponent(x.vendor || x.notes)}` });
  if (can(u, 'invoices') || can(u, 'quotes')) for (const x of db.prepare('SELECT id,description,details,unit_price FROM catalog_items WHERE description LIKE ? OR details LIKE ? LIMIT 4').all(q, q)) out.push({ type: 'Product', label: x.description, sub: x.details || 'Product or service', href: `#/products?q=${encodeURIComponent(x.description)}` });
  res.json(out);
}));


// ---------- CSV import: the browser reads the file and maps columns; this validates and saves the rows ----------
const IMPORT_MAX = 5000;
const IMPORT_FIELDS = {
  contacts: ['first_name', 'last_name', 'name', 'company', 'email', 'phone', 'job_title', 'street', 'address2', 'city', 'region', 'postcode', 'country', 'currency', 'tax_id', 'notes', 'status'],
  leads: ['lead_first_name', 'lead_last_name', 'lead_name', 'lead_company', 'lead_email', 'lead_phone', 'title', 'source', 'value', 'stage', 'note'],
  expenses: ['date', 'vendor', 'category', 'amount', 'currency', 'notes'],
  prospects: ['org_name', 'first_name', 'last_name', 'name', 'role', 'email', 'phone', 'website', 'city', 'country', 'sector', 'size_note', 'fit_reason', 'source_url', 'notes'],
};
function importDate(v, fmt) {
  v = String(v || '').trim(); if (!v) return '';
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); let y, mo, d;
  if (m) [y, mo, d] = [m[1], m[2], m[3]];
  else if ((m = v.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/))) { const [a, b] = [m[1], m[2]]; y = m[3].length === 2 ? '20' + m[3] : m[3]; [mo, d] = fmt === 'uk' ? [b, a] : [a, b]; }
  else throw bad(`"${v}" is not a date I can read`);
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!isoDate(iso)) throw bad(`"${v}" is not a real date`); return iso;
}
const importMoney = v => { const t = String(v ?? '').replace(/[^0-9.,\-]/g, '').replace(/,(?=\d{3}(\D|$))/g, ''); const n = parseFloat(t.replace(',', '.')); if (!Number.isFinite(n)) throw bad(`"${v}" is not an amount`); return Math.round(n * 100); };
api.post('/import/rows', wrap((req, res) => {
  const u = authUser(req), { type, rows, dry_run, date_format } = req.body || {};
  if (!IMPORT_FIELDS[type]) throw bad('Choose what you are importing');
  if (!can(u, type === 'expenses' ? 'expenses' : 'contacts', 'edit')) throw bad('You do not have permission to import this', 403);
  if (!Array.isArray(rows) || !rows.length) throw bad('The file has no rows');
  if (rows.length > IMPORT_MAX) throw bad(`Please import ${IMPORT_MAX} rows or fewer at a time`);
  const out = { created: 0, skipped: [], errors: [], total: rows.length }, seen = new Set(), co = scope(req);
  const key = (...p) => p.map(x => String(x || '').trim().toLowerCase()).join('|');
  const exists = {
    contacts: (r) => (r.email && db.prepare('SELECT 1 FROM contacts WHERE lower(email)=lower(?) UNION SELECT 1 FROM contact_points WHERE kind=\'email\' AND lower(value)=lower(?)').get(r.email, r.email))
      || (!r.email && r.name && db.prepare('SELECT 1 FROM contacts WHERE lower(name)=lower(?) AND lower(company)=lower(?)').get(r.name, r.company || '')),
    leads: (r) => r.lead_email && db.prepare('SELECT 1 FROM deals WHERE lower(lead_email)=lower(?)').get(r.lead_email),
    prospects: (r) => ctx.prospectDuplicate(r),
    expenses: (r) => db.prepare('SELECT 1 FROM expenses WHERE date=? AND lower(vendor)=lower(?) AND amount=?').get(r.date, r.vendor || '', r.amount),
  }[type];
  const go = db.transaction(() => {
    rows.forEach((raw, i) => {
      const line = i + 2;                                 // row 1 of the file is the header
      try {
        const r = {}; for (const f of IMPORT_FIELDS[type]) { const v = raw[f]; if (v !== undefined && String(v).trim() !== '') r[f] = String(v).trim().slice(0, 10000); }
        let pts = Array.isArray(raw.points) ? raw.points.slice(0, 20).map(x => ({ kind: x?.kind === 'phone' ? 'phone' : 'email', label: String(x?.label || '').trim().slice(0, 30), value: String(x?.value || '').trim().slice(0, 200) })).filter(x => x.value) : [];
        if (type === 'contacts') pts = pts.filter(x => { if (x.kind !== 'email') return true; try { S.email(x.value); return true; } catch { return false; } }).filter(x => x.kind !== 'email' || x.value.toLowerCase() !== String(r.email || '').toLowerCase());   // an extra that is not a real email, or repeats the main one, is dropped
        if (type === 'contacts' && pts.length) r.points = pts;
        else if (type === 'prospects' && pts.length) r.notes = [r.notes, ...pts.map(x => `${x.label || (x.kind === 'email' ? 'Email' : 'Phone')}: ${x.value}`)].filter(Boolean).join('\n');   // a prospect holds one email and one phone too
        else if (type === 'leads' && pts.length) r.note = [r.note, ...pts.map(x => `${x.label || (x.kind === 'email' ? 'Email' : 'Phone')}: ${x.value}`)].filter(Boolean).join('\n');   // a lead holds one email and one phone, so the rest go into its note
        if (!Object.keys(r).length) return;               // blank line
        if (type === 'contacts') {
          if (!r.name && !r.first_name && !r.last_name) throw bad('No name');
          r.status = (r.status && contactStatuses().find(x => x.toLowerCase() === r.status.toLowerCase())) || 'client';
          if (r.country) r.country = countryCode(r.country);
          if (r.currency) r.currency = r.currency.toUpperCase(); if (r.currency && !CURRENCIES.includes(r.currency)) delete r.currency;
          if (co) r.company_id = co;
          r.name ||= [r.first_name, r.last_name].filter(Boolean).join(' ');
        } else if (type === 'prospects') {
          if (!r.org_name && !r.name && !r.first_name && !r.last_name) throw bad('No company or name');
          if (r.email) S.email(r.email);
        } else if (type === 'leads') {
          if (!r.lead_name && !r.lead_first_name && !r.lead_last_name && !r.lead_company && !r.title) throw bad('No name, company or title');
          if (r.value) r.value = importMoney(r.value);
          if (r.stage) { const st = r.stage.toLowerCase(); r.stage = STAGES.includes(st) ? st : 'new'; }
        } else {
          r.date = importDate(r.date, date_format) || today(); if (!r.amount) throw bad('No amount'); r.amount = importMoney(r.amount);
          if (r.currency) { r.currency = r.currency.toUpperCase(); if (!CURRENCIES.includes(r.currency)) delete r.currency; }
        }
        const sig = type === 'prospects' ? key(r.email || r.website || r.org_name, r.org_name) : type === 'contacts' ? key(r.email || r.name, r.company) : type === 'leads' ? key(r.lead_email || r.lead_name || r.lead_company || r.title) : key(r.date, r.vendor, r.amount);
        if (seen.has(sig) || exists(r)) { out.skipped.push({ line, reason: 'Already exists' }); return; }
        seen.add(sig);
        if (type === 'contacts') createRow('contacts', r); else if (type === 'prospects') ctx.prospectInsert(r, co); else if (type === 'leads') createDeal(r, co); else createRow('expenses', r);
        out.created++;
      } catch (e) { out.errors.push({ line, reason: e.message }); }
    });
    if (dry_run) throw Object.assign(new Error('dry-run'), { dry: true });
  });
  try { go(); } catch (e) { if (!e.dry) throw e; }
  if (!dry_run && out.created) audit('import', { user: u, detail: `${type}: ${out.created} rows`, status: 200, ip: req.ip });
  res.json(out);
}));


// ---------- file attachments (stored inside the database, so backups and restores always include them) ----------
const FILE_MAX = 15 * 1024 * 1024, FILE_AREA = { contact: 'contacts', organization: 'contacts', deal: 'contacts', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const FILE_TABLE = { contact: 'contacts', organization: 'organizations', deal: 'deals', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' };
const fileAccess = (req, type, id, level) => {
  const area = FILE_AREA[type]; if (!area) throw bad('Unknown record type');
  if (!can(authUser(req), area, level)) throw bad('You do not have access to these files', 403);
  if (!db.prepare(`SELECT 1 FROM ${FILE_TABLE[type]} WHERE id=?`).get(id)) throw bad('That record no longer exists', 404);
};
const safeName = n => String(n || 'file').replace(/[\\/\0\r\n"<>:*?|]/g, '_').replace(/^\.+/, '').trim().slice(0, 150) || 'file';
api.get('/files', wrap((req, res) => {
  const type = String(req.query.type || ''), id = +req.query.id || 0; fileAccess(req, type, id, 'view');
  res.json(db.prepare('SELECT id,name,mime,size,attach_to_email,by,created_at FROM files WHERE owner_type=? AND owner_id=? ORDER BY id DESC').all(type, id));
}));
api.post('/files', express.raw({ type: () => true, limit: FILE_MAX + 1024 }), wrap((req, res) => {
  const type = String(req.query.type || ''), id = +req.query.id || 0; fileAccess(req, type, id, 'edit');
  const buf = req.body; if (!Buffer.isBuffer(buf) || !buf.length) throw bad('That file is empty');
  if (buf.length > FILE_MAX) throw bad(`Files can be up to ${FILE_MAX / 1048576} MB`, 413);
  if (db.prepare('SELECT COUNT(*) n FROM files WHERE owner_type=? AND owner_id=?').get(type, id).n >= 50) throw bad('That record already has 50 files');
  const name = safeName(req.query.name), r = db.prepare('INSERT INTO files (owner_type,owner_id,name,mime,size,by,data) VALUES (?,?,?,?,?,?,?)')
    .run(type, id, name, String(req.query.mime || '').slice(0, 100), buf.length, actor.getStore()?.name || '', buf);
  res.json({ id: r.lastInsertRowid, name, size: buf.length });
}));
// counts for list screens
api.get('/files/counts', wrap((req, res) => {
  const type = String(req.query.type || ''); if (!FILE_AREA[type]) throw bad('Unknown record type');
  if (!can(authUser(req), FILE_AREA[type], 'view')) throw bad('You do not have access to these files', 403);
  res.json(Object.fromEntries(db.prepare('SELECT owner_id, COUNT(*) n FROM files WHERE owner_type=? GROUP BY owner_id').all(type).map(r => [r.owner_id, r.n])));
}));
api.get('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'view');
  res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `attachment; filename="${f.name.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
  res.send(f.data);
}));
api.put('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'edit');
  if ('attach_to_email' in req.body) db.prepare('UPDATE files SET attach_to_email=? WHERE id=?').run(S.bool(req.body.attach_to_email), f.id);
  if (req.body.name) db.prepare('UPDATE files SET name=? WHERE id=?').run(safeName(req.body.name), f.id);
  res.json({ ok: true });
}));
api.delete('/files/:id', wrap((req, res) => {
  const f = db.prepare('SELECT * FROM files WHERE id=?').get(req.params.id); if (!f) throw bad('Not found', 404);
  fileAccess(req, f.owner_type, f.owner_id, 'edit'); res.json({ ok: true, undo: ctx.trash('file', f.id, f.name, () => db.prepare('DELETE FROM files WHERE id=?').run(f.id)) });
}));
const emailFiles = (type, id) => db.prepare('SELECT name,mime,data FROM files WHERE owner_type=? AND owner_id=? AND attach_to_email=1 ORDER BY id').all(type, id).map(f => ({ filename: f.name, content: f.data, contentType: f.mime || 'application/octet-stream' }));

Object.assign(ctx, {
  emailFiles
});
};
