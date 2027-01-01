// Helpers: dates in the business timezone, money, escaping, validators
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  cfg, crypto, db, getSettings
} = ctx;
// ---------- helpers ----------
// The CRM is built by BoxToBox.tech. Pages and emails your clients see carry a small credit (Settings → General can hide it).
const MAKER = { name: 'BoxToBox.tech', url: 'https://boxtobox.tech' };
const poweredBy = (style = '') => getSettings().powered_by === '0' ? '' : `<p class="noprint pby" style="margin-top:28px;font-size:12px;color:#8a93a3;${style}">Powered by <a href="${MAKER.url}" target="_blank" rel="noopener" style="color:inherit">${MAKER.name}</a></p>`;
const bizTz = () => { if (Date.now() - cfg.tzCache.at > 30000) cfg.tzCache = { v: getSettings().timezone || 'UTC', at: Date.now() }; return cfg.tzCache.v; };
const dayFmt = {};
const today = () => {                       // today's date in the BUSINESS timezone, not UTC
  const z = bizTz();
  try { return (dayFmt[z] ??= new Intl.DateTimeFormat('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit' })).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
};
const hourNow = () => { try { return +new Intl.DateTimeFormat('en-GB', { timeZone: bizTz(), hour: '2-digit', hour12: false }).format(new Date()) % 24; } catch { return new Date().getUTCHours(); } };
const isoDate = s => { if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + 'T00:00:00Z'); return !isNaN(d) && d.toISOString().slice(0, 10) === s; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (minor, cur, locale = 'en-US') => { try { return new Intl.NumberFormat(locale, { style: 'currency', currency: cur }).format(minor / 100); } catch { return `${(minor / 100).toFixed(2)} ${cur}`; } };
const fdate = (iso, locale = 'en-US') => { if (!iso) return ''; try { return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z')); } catch { return String(iso); } };
const token = (n = 24) => crypto.randomBytes(n).toString('base64url');
const addDays = (iso, d) => { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
function addMonths(iso, m) {
  const [y, mo, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}
const fail = (res, e) => { if (!e.status) { if (/FOREIGN KEY/.test(e.message)) e = Object.assign(new Error('This record is still used by other records, so it cannot be deleted'), { status: 409 }); else if (/UNIQUE/.test(e.message)) e = Object.assign(new Error('That value is already in use'), { status: 409 }); } if (!e.status) console.error(e); if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong: ' + e.message }); };
const wrap = fn => (req, res, next) => { try { const r = fn(req, res, next); if (r && typeof r.catch === 'function') r.catch(e => fail(res, e)); } catch (e) { fail(res, e); } };   // handles sync errors AND async rejections
process.on('unhandledRejection', e => console.error('unhandled rejection', e));
const { AsyncLocalStorage } = require('async_hooks');
const actor = new AsyncLocalStorage();       // who is making the current request, so the activity timeline can say who did what
// bank details with the empty labels left out ('Bank:' with nothing after it); '' when nothing is filled in
const bankLines = t => String(t || '').split('\n').map(l => l.trimEnd()).filter(l => l.trim() && !/:\s*$/.test(l)).join('\n');
// 'INV-' + 1042 with 6 digits → 'INV-001042'. 0 digits = no padding.
const docNumber = (prefix, n, digits) => (prefix || '') + String(n).padStart(Math.max(0, Math.min(12, +digits || 0)), '0');
const logEvent = (invoiceId, type, detail = '') => db.prepare('INSERT INTO invoice_events (invoice_id,type,detail,by) VALUES (?,?,?,?)').run(invoiceId, type, detail, actor.getStore()?.name || '');
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
const CURRENCIES = ['USD', 'GBP', 'EUR'], LOCALES = ['en-US', 'en-GB'];
const blank = v => v === '' || v === null || v === undefined;
const customFieldDefs = () => { try { const a = JSON.parse(getSettings().custom_fields || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const S = {                                   // field validators: return the cleaned value or throw a 400
  str: (n = 500, req = false) => v => { v = String(v ?? '').trim(); if (v.length > n) throw bad(`Text is too long (max ${n})`); if (req && !v) throw bad('A required field is empty'); return v; },
  email: v => { v = String(v ?? '').trim(); if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw bad(`"${v}" is not a valid email address`); return v; },
  enm: (...o) => v => { if (blank(v)) return undefined; if (!o.includes(v)) throw bad(`Invalid value "${v}"`); return v; },
  date: opt => v => { if (blank(v)) return opt ? '' : undefined; if (!isoDate(v)) throw bad('Invalid date (expected YYYY-MM-DD)'); return v; },
  num: (min, max, nullable) => v => { if (blank(v)) { if (nullable) return null; if (min <= 0) return 0; throw bad('A number is required'); } const n = +v; if (!Number.isFinite(n) || n < min || n > max) throw bad(`Number out of range (${min} to ${max})`); return n; },
  int: (min, max, nullable) => v => { const n = S.num(min, max, nullable)(v); return n === null ? null : Math.round(n); },
  fk: (table, opt) => v => { if (blank(v)) { if (opt) return null; throw bad('A linked record is required'); } if (!db.prepare(`SELECT 1 FROM ${table} WHERE id=?`).get(+v)) throw bad('Linked record not found'); return +v; },
  tags: v => {                                                    // "a, b" or ["a","b"] → "a,b" (no duplicates, no % _ or commas inside a tag)
    const raw = Array.isArray(v) ? v : String(v ?? '').split(','), seen = new Set(), out = [];
    for (let t of raw) { t = String(t ?? '').replace(/[%_,]/g, ' ').replace(/\s+/g, ' ').trim(); if (!t) continue; if (t.length > 40) throw bad('A tag can be at most 40 characters'); if (!seen.has(t.toLowerCase())) { seen.add(t.toLowerCase()); out.push(t); } }
    if (out.length > 20) throw bad('At most 20 tags'); return out.join(',');
  },
  custom: v => {                                                  // { key: value } for the fields set up in Settings; unknown keys are dropped
    if (typeof v === 'string') { try { v = JSON.parse(v || '{}'); } catch { throw bad('Custom fields are not valid'); } }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Custom fields are not valid');
    const out = {};
    for (const f of customFieldDefs()) {
      let x = v[f.key]; if (x === undefined || x === null) continue; x = String(x).trim(); if (x.length > 500) throw bad(`${f.label} is too long (max 500)`);
      if (x && f.type === 'number' && !Number.isFinite(+x)) throw bad(`${f.label} must be a number`);
      if (x && f.type === 'date' && !isoDate(x)) throw bad(`${f.label} must be a date`);
      if (x) out[f.key] = x;
    }
    return JSON.stringify(out);
  },
  bool: v => (v && v !== '0' && v !== 'false') ? 1 : 0,
  url: v => { v = String(v ?? '').trim(); if (!v) return ''; let u; try { u = new URL(v); } catch { throw bad('Enter a full web address starting with https://'); } if (u.protocol !== 'https:' || v.length > 500) throw bad('The payment link must be a secure https:// address'); return u.href; },
};
const clean = (obj, schema, partial) => {      // validate only known keys; on create every key in `schema` that has a default may be omitted
  const out = {};
  for (const [k, fn] of Object.entries(schema)) { if (obj[k] === undefined) continue; const v = fn(obj[k]); if (v !== undefined) out[k] = v; }
  return out;
};
const lineItems = items => {
  if (!Array.isArray(items)) throw bad('Items must be a list');
  if (items.length > 200) throw bad('Too many line items');
  return items.map(it => it && ['head', 'section'].includes(it.kind) ? { kind: it.kind, description: S.str(200)(it.description), details: '', line_date: '', qty: 0, unit_price: 0, time_entry_ids: [], expense_id: null, disc_pct: 0, disc_amt: 0, notax: false } : {
    kind: '', line_date: S.date(true)(it.line_date), description: S.str(1000)(it.description), details: S.str(2000)(it.details), qty: S.num(-1e6, 1e6)(blank(it.qty) ? 0 : it.qty),
    unit_price: S.int(-1e11, 1e11)(blank(it.unit_price) ? 0 : it.unit_price), time_entry_ids: Array.isArray(it.time_entry_ids) ? it.time_entry_ids.map(Number).filter(Number.isInteger) : [], expense_id: Number.isInteger(+it.expense_id) && +it.expense_id > 0 ? +it.expense_id : null,
    disc_pct: S.num(0, 100)(blank(it.disc_pct) ? 0 : it.disc_pct), disc_amt: S.int(0, 1e11)(blank(it.disc_amt) ? 0 : it.disc_amt), notax: it.notax === true || it.notax === 1 || it.notax === '1',
  });
};
// a short mark of what an invoice or quote says, so a save can tell that someone else has changed it since it was opened
const docRev = (row, fields, items) => crypto.createHash('sha1').update(JSON.stringify([fields.filter(k => k !== 'reminders_paused').map(k => String(row[k] ?? '')), items.map(i => [i.kind || '', i.description, i.details || '', +i.qty, +i.unit_price, +i.disc_pct || 0, +i.disc_amt || 0, +i.notax || 0, i.line_date || '', i.expense_id || 0])])).digest('base64url').slice(0, 16);
// refuses a save made from an out-of-date copy, and an automatic one to something no longer a draft
const freshDoc = (b, row, rev, what) => {
  if (b.autosave && (row.status !== 'draft' || row.send_on)) throw bad(`This ${what} is no longer an ordinary draft, so your latest changes were not saved`, 409);
  if (b.rev && b.rev !== rev) throw bad(`This ${what} was changed in another window or by someone else`, 409);
};
// the order a document is drawn in: its lines, with headings, and a subtotal at the end of each section that asks for one (before any whole-document discount or tax)
const layLines = (items, net) => {
  const out = []; let sec = null;
  const end = () => { if (sec && sec.n) out.push({ row: 'sub', label: `${sec.label} subtotal`.trim(), amount: sec.sum }); sec = null; };
  for (const it of items) {
    if (it.kind) { end(); if (it.description) out.push({ row: 'head', label: it.description }); if (it.kind === 'section') sec = { label: it.description, sum: 0, n: 0 }; continue; }
    out.push({ row: 'line', it }); if (sec) { sec.sum += net(it); sec.n++; }
  }
  end(); return out;
};

// what a client sees under a line: its discount, and that it is not taxed (only when the document has tax)
const lineNote = (it, d, cur, L) => [
  +it.disc_pct ? `Discount ${+it.disc_pct}%` : +it.disc_amt ? `Discount ${money(it.disc_amt, cur, L)}` : '',
  it.notax && +d.tax_rate ? `No ${d.tax_label || 'tax'}` : '',
].filter(Boolean).join(' · ');
// which lines the totals need: Subtotal and Total are left out when they would only repeat the final figure
const totalLines = (d, payments = 0) => { const sub = !!(d.discount || +d.tax_rate); return { sub, total: sub || payments > 0 || d.credited > 0 }; };
const discountLabel = d => +d.discount_pct ? `Discount (${+d.discount_pct}%)` : 'Discount';

Object.assign(ctx, {
  discountLabel, totalLines, layLines, docRev, freshDoc, lineNote, CURRENCIES, LOCALES, S, actor, addDays, addMonths, bad, blank, clean, customFieldDefs, esc, fdate, hourNow, isoDate, lineItems, logEvent, money, today,
  token, wrap, MAKER, poweredBy, docNumber, bankLines
});
};
