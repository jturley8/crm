// PDF invoices, quotes and credit notes; credit notes
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
const rich = require('../lib/richpdf.js');
module.exports = ctx => {
const {
  PassThrough, S, api, app, authed, bad, billTo, blank, cfg, db, explainMailError, fdate, firstOf, fs, getCompany, getInvoiceBy, hexOk, isoDate,
  layoutClean, layoutOf, lineAmt, lineItems, logEvent, logSentEmail, mailOk, money, path, resync, rnd, scope, sendMail, today, token, wrap, ROOT
} = ctx;
// ---------- PDF ----------
const PDFDocument = require('pdfkit');
const FONT_DIR = path.join(ROOT, 'fonts');
// Helvetica only covers Western European text; if a document contains anything else (Greek, Polish, ₹…) switch that whole PDF to the bundled DejaVu Sans
const needsUnicode = (...t) => /[^\x00-\xff\u2013\u2014\u2018\u2019\u201a\u201c\u201d\u201e\u2020\u2021\u2022\u2026\u2030\u2039\u203a\u20ac\u2122]/.test(t.join(' '));
function setupFonts(doc, ...texts) {
  const F = { r: 'Helvetica', b: 'Helvetica-Bold' };
  if (needsUnicode(...texts) && fs.existsSync(path.join(FONT_DIR, 'DejaVuSans.ttf'))) {
    doc.registerFont('Sans', path.join(FONT_DIR, 'DejaVuSans.ttf')); doc.registerFont('Sans-Bold', path.join(FONT_DIR, 'DejaVuSans-Bold.ttf'));
    F.r = 'Sans'; F.b = 'Sans-Bold';
  }
  return F;
}

// ---------- credit notes: reduce what a client owes on a sent invoice (a refund is recorded separately as a negative payment) ----------
function creditTotals(id) {
  const cn = db.prepare('SELECT tax_rate FROM credit_notes WHERE id=?').get(id) || { tax_rate: 0 };
  const r = db.prepare('SELECT COALESCE(SUM(line_amt(qty,unit_price)),0) s, COALESCE(SUM(CASE WHEN notax=0 THEN line_amt(qty,unit_price) END),0) t FROM credit_items WHERE credit_id=?').get(id);
  return ctx.docTotals({ subtotal: r.s, taxable: r.t, tax_rate: cn.tax_rate });
}
function nextCreditNumber(companyId) {
  const co = getCompany(companyId); let n = co.next_credit_number || 1, num;
  do { num = ctx.docNumber(co.credit_prefix || 'CN-', n++, co.number_digits); } while (db.prepare('SELECT 1 FROM credit_notes WHERE company_id=? AND number=?').get(co.id, num));
  db.prepare('UPDATE companies SET next_credit_number=? WHERE id=?').run(n, co.id); return num;
}
const creditOut = id => {
  const c = db.prepare('SELECT cn.*, i.number AS invoice_number, i.token AS invoice_token, ct.name AS contact_name, ct.company AS contact_company, ct.locale AS locale FROM credit_notes cn JOIN invoices i ON i.id=cn.invoice_id JOIN contacts ct ON ct.id=cn.contact_id WHERE cn.id=?').get(id);
  if (!c) return null;
  c.items = db.prepare('SELECT * FROM credit_items WHERE credit_id=? ORDER BY sort,id').all(id); Object.assign(c, creditTotals(id));
  c.refunded = db.prepare("SELECT COALESCE(-SUM(amount),0) r FROM payments WHERE invoice_id=? AND method='refund' AND reference LIKE ?").get(c.invoice_id, `refund-${id}-%`).r;
  return c;
};
api.post('/invoices/:id/credit-notes', wrap((req, res) => {
  const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404);
  if (!['sent', 'paid'].includes(inv.status)) throw bad('Credit notes can only be issued against a sent or paid invoice');
  const items = lineItems(req.body.items).filter(i => !i.kind && (i.description.trim() || i.unit_price));
  if (!items.length) throw bad('Add at least one line to credit');
  if (items.some(i => !(i.qty > 0) || i.unit_price < 0)) throw bad('Quantities must be above zero and prices cannot be negative');
  const date = blank(req.body.date) ? today() : S.date()(req.body.date);
  const tax_rate = inv.tax_rate, total = ctx.docTotals({ subtotal: items.reduce((a, i) => a + lineAmt(i.qty, i.unit_price), 0), taxable: items.reduce((a, i) => a + (i.notax ? 0 : lineAmt(i.qty, i.unit_price)), 0), tax_rate }).total;
  if (total <= 0) throw bad('The credit must be more than zero');
  const room = inv.total - inv.credited - (inv.written_off || 0);           // the written-off part is already off the client's bill
  if (total > room) throw bad(room <= 0 && inv.written_off ? 'This invoice is already written off, so there is nothing left to credit. To credit it instead, remove the write-off from its payments first.'
    : `That is more than can still be credited (${money(Math.max(0, room), inv.currency, inv.locale)}${inv.written_off ? `, after ${money(inv.written_off, inv.currency, inv.locale)} written off` : ''})`);
  const id = db.transaction(() => {
    const r = db.prepare('INSERT INTO credit_notes (company_id,number,invoice_id,contact_id,date,currency,tax_rate,tax_label,reason,notes,token) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(inv.company_id, nextCreditNumber(inv.company_id), inv.id, inv.contact_id, date, inv.currency, tax_rate, inv.tax_label, S.str(500)(req.body.reason), S.str(5000)(req.body.notes), token(16));
    const ins = db.prepare('INSERT INTO credit_items (credit_id,description,details,qty,unit_price,sort,notax) VALUES (?,?,?,?,?,?,?)');
    items.forEach((it, i) => ins.run(r.lastInsertRowid, it.description || 'Credit', it.details || '', it.qty, Math.round(it.unit_price), i, it.notax ? 1 : 0));
    return r.lastInsertRowid;
  })();
  const cn = creditOut(id); logEvent(inv.id, 'credit', `${cn.number} for ${money(cn.total, inv.currency, inv.locale)}`); resync(inv.id);
  res.json({ id, number: cn.number });
}));
api.get('/credit-notes', wrap((req, res) => {
  const co = scope(req);
  res.json(db.prepare('SELECT id FROM credit_notes WHERE (? IS NULL OR company_id=?) ORDER BY date DESC, id DESC LIMIT 500').all(co, co).map(r => creditOut(r.id)).map(({ items, ...c }) => c));
}));
api.get('/credit-notes/:id', wrap((req, res) => { const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404); res.json(c); }));
api.post('/credit-notes/:id/refund', wrap((req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  const inv = getInvoiceBy('id', c.invoice_id), owed = Math.max(0, Math.min(-inv.balance, inv.paid - (inv.written_off || 0))), amount = Math.round(+req.body.amount);   // paid beyond what is owed, and never more than was really paid: a write-off is not money in
  if (!(amount > 0)) throw bad('Enter the amount you are refunding');
  if (amount > owed) throw bad(`Only ${money(owed, inv.currency, inv.locale)} has been paid beyond what is owed on ${inv.number}, so that is the most you can refund`);
  if (!blank(req.body.date) && !isoDate(req.body.date)) throw bad('Invalid date');
  db.prepare("INSERT INTO payments (invoice_id,date,amount,method,reference) VALUES (?,?,?,'refund',?)").run(inv.id, req.body.date || today(), -amount, `refund-${c.id}-${token(4)}`);
  logEvent(inv.id, 'refund', `${money(amount, inv.currency, inv.locale)} refunded (${c.number})`); resync(inv.id); res.json({ ok: true });
}));
api.delete('/credit-notes/:id', wrap((req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  if (c.refunded > 0) throw bad('Money has been refunded against this credit note, so it cannot be deleted');
  db.prepare('DELETE FROM credit_notes WHERE id=?').run(c.id); logEvent(c.invoice_id, 'credit_removed', c.number); resync(c.invoice_id); res.json({ ok: true });
}));
api.get('/credit-notes/:id/pdf', wrap((req, res) => { const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404); sendInvoicePdf(res, creditAsDoc(c)); }));
function creditAsDoc(c) { return { ...c, project_id: db.prepare('SELECT project_id FROM invoices WHERE id=?').get(c.invoice_id)?.project_id || null, kind: 'credit', issue_date: c.date, due_date: c.date, status: 'credit', display_status: 'credit', notes: [c.reason && 'Reason: ' + c.reason, c.notes].filter(Boolean).join('\n'), balance: 0, paid: 0 }; }
api.post('/credit-notes/:id/email', wrap(async (req, res) => {
  const c = creditOut(req.params.id); if (!c) throw bad('Not found', 404);
  if (!mailOk(c.company_id)) throw bad('Email is not set up for this company');
  const to = ctx.parseRecipients(req.body.to); if (!to.length) throw bad('Add an email address');
  const co = getCompany(c.company_id), first = firstOf(db.prepare('SELECT * FROM contacts WHERE id=?').get(c.contact_id)), amount = money(c.total, c.currency, c.locale);
  const subject = S.str(300)(req.body.subject) || `Credit note ${c.number} from ${co.name}`;
  const body = S.str(5000)(req.body.body) || `Hi ${first},\n\nPlease find credit note ${c.number} for ${amount} against invoice ${c.invoice_number}.\n\nThank you,\n${co.name}`;
  const buf = await new Promise((resolve, reject) => { const pt = new PassThrough(), ch = []; pt.on('data', x => ch.push(x)); pt.on('end', () => resolve(Buffer.concat(ch))); pt.on('error', reject); sendInvoicePdf(pt, creditAsDoc(c)); });
  try { await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject, ...ctx.mailParts(co, body, '', ''), attachments: [{ filename: `${c.number}.pdf`, content: buf, contentType: 'application/pdf' }] }); }
  catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logEvent(c.invoice_id, 'emailed', `credit note ${c.number} to ${to.join(', ')}`); logSentEmail({ contact_id: c.contact_id, to, subject, text: body, attach: `${c.number}.pdf` });
  res.json({ ok: true });
}));

const projectName = id => id ? db.prepare('SELECT name FROM projects WHERE id=?').get(id)?.name || '' : '';
function sendInvoicePdf(res, inv) {
  const isQuote = inv.kind === 'quote', isCredit = inv.kind === 'credit';
  const co = getCompany(inv.company_id), LO = layoutOf(co, inv._layout), label = LO.titles[isQuote ? 'quote' : isCredit ? 'credit' : 'invoice'], L = inv.locale, cur = inv.currency;
  const acc = LO.style === 'minimal' ? '#1c2330' : hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = inv._items || db.prepare(`SELECT * FROM ${isQuote ? 'quote_items WHERE quote_id' : isCredit ? 'credit_items WHERE credit_id' : 'invoice_items WHERE invoice_id'}=? ORDER BY sort,id`).all(inv.id);
  const c = inv._billTo || billTo(inv.contact_id);
  const pays = inv._pays || (isQuote || isCredit ? [] : db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id));
  const doc = new PDFDocument({ size: LO.paper, layout: 'portrait', margin: 50, info: { Title: `${label} ${inv.number}`, Author: co.name } });
  const F = setupFonts(doc, co.name, projectName(inv.project_id), co.address, co.invoice_footer, co.terms_text, co.late_fee_label, c.name, c.company, c.address, inv.notes, inv.tax_label, inv.po_number, items.map(i => i.description + ' ' + (i.details || '')).join(' '), co['bank_' + cur]);
  if (res.setHeader) { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${inv.number.replace(/[^\w.-]/g, '_')}.pdf"`); }
  doc.pipe(res);
  const W = doc.page.width - 100, R = 50 + W, INK = '#1c2330', SOFT = '#667085', HAIR = '#e6e9f0';
  const mix = (hex, t) => { const n = parseInt(hex.slice(1), 16); return '#' + [16, 8, 0].map(sh => Math.round(((n >> sh) & 255) * t + 255 * (1 - t)).toString(16).padStart(2, '0')).join(''); };
  const TINT = LO.style === 'minimal' ? '#f4f5f7' : mix(acc, 0.09), GAP = LO.density === 'compact' ? 4 : 9, OFF = doc.page.height - 842;
  const topBar = () => { if (LO.top_bar) doc.rect(0, 0, doc.page.width, 7).fill(acc); };
  topBar();
  // letterhead: logo or company name on the left, document type and number on the right
  let ly = 44, drawn = false;
  if (co.logo && LO.show_logo) { try { const im = doc.openImage(co.logo), k = Math.min(180 / im.width, 56 / im.height); doc.image(im, 50, 38, { width: im.width * k }); ly = 38 + im.height * k + 15; drawn = true; } catch (e) { console.error('logo render', e.message); } }
  if (!drawn) { doc.font(F.b).fontSize(18).fillColor(INK).text(co.name, 50, 42, { width: 280 }); ly = doc.y + 4; }
  else doc.font(F.b).fontSize(10).fillColor(INK).text(co.name, 50, ly - 2, { width: 280 });
  if (LO.show_company_details) doc.font(F.r).fontSize(8.5).fillColor(SOFT).text([co.address, co.email, LO.show_company_tax_id && co.tax_id && 'Tax ID: ' + co.tax_id].filter(Boolean).join('\n'), 50, doc.y + 2, { width: 260, lineGap: 1.5 });
  const headEnd = doc.y;
  doc.font(F.b).fontSize(9).fillColor(acc).text(label.toUpperCase(), 330, 44, { width: R - 330, align: 'right', characterSpacing: 2 });
  doc.font(F.b).fontSize(22).fillColor(INK).text(inv.number, 330, 58, { width: R - 330, align: 'right' });
  if (!LO.show_status) { /* no stamp */ } else if (inv.display_status === 'paid') doc.font(F.b).fontSize(9).fillColor('#14703a').text('PAID', 330, 88, { width: R - 330, align: 'right', characterSpacing: 1.5 });
  else if (inv.display_status === 'overdue' && !isQuote && !isCredit) doc.font(F.b).fontSize(9).fillColor('#a01919').text('OVERDUE', 330, 88, { width: R - 330, align: 'right', characterSpacing: 1.5 });
  // facts row: who it is for, the dates, and the amount that matters
  let y = Math.max(headEnd, 104) + 18;
  doc.moveTo(50, y).lineTo(R, y).lineWidth(0.75).strokeColor(HAIR).stroke();
  y += 14;
  const fy = y, cap = (t, x, w, al) => doc.font(F.b).fontSize(7.5).fillColor(SOFT).text(t.toUpperCase(), x, fy, { width: w, align: al || 'left', characterSpacing: 1 });
  cap(isCredit ? 'Credited to' : LO.labels.billed_to, 50, 200);
  doc.font(F.b).fontSize(10.5).fillColor(INK).text(c.company || c.name, 50, fy + 13, { width: 200 });
  doc.font(F.r).fontSize(9).fillColor(SOFT);
  if (c.company) doc.text(c.name, { width: 200 });
  if (c.address) doc.text(c.address, { width: 200, lineGap: 1 });
  if (c.tax_id && LO.show_client_tax_id) doc.text('Tax ID: ' + c.tax_id, { width: 200 });
  const leftEnd = doc.y;
  cap(LO.labels.issued, 270, 80);
  doc.font(F.r).fontSize(10).fillColor(INK).text(fdate(inv.issue_date, L), 270, fy + 13, { width: 80 });
  if (isCredit) doc.font(F.r).fontSize(8.5).fillColor(SOFT).text('Against ' + inv.invoice_number, 270, fy + 28, { width: 110 });
  else { cap(isQuote ? 'Valid until' : LO.labels.due, 355, 80); doc.font(F.r).fontSize(10).fillColor(INK).text(fdate(inv.due_date, L), 355, fy + 13, { width: 80 }); }
  // the project's name, when this company shows it
  const proj = LO.show_project ? inv._project || projectName(inv.project_id) : ''; let projEnd = 0;
  const fact = (lab, val) => { const top = projEnd ? projEnd + 6 : fy + (isCredit ? 44 : 32); doc.font(F.b).fontSize(7.5).fillColor(SOFT).text(lab.toUpperCase(), 270, top, { width: 165, characterSpacing: 1 }); doc.font(F.r).fontSize(10).fillColor(INK).text(val, 270, top + 12, { width: 165, height: 26, ellipsis: true }); projEnd = Math.min(doc.y, top + 38); };
  if (!isQuote && !isCredit && inv.po_number) fact(LO.labels.po, inv.po_number);
  if (proj) fact(LO.labels.project, proj);
  const amtLabel = isQuote ? LO.labels.total : isCredit ? 'Credit' : inv.balance > 0 ? 'Amount due' : LO.labels.total;
  const amtVal = isQuote || isCredit || inv.balance <= 0 ? inv.total : inv.balance;
  cap(amtLabel, 440, R - 440, 'right');
  doc.font(F.b).fontSize(15).fillColor(acc).text(money(amtVal, cur, L), 440, fy + 11, { width: R - 440, align: 'right' });
  y = Math.max(leftEnd, fy + 40, projEnd) + 22;
  const dated = items.some(i => i.line_date), DX = dated ? 126 : 60;      // a Date column, when any line has one
  const hdr = () => {
    doc.roundedRect(50, y - 6, W, 22, 4).fill(TINT);
    doc.font(F.b).fontSize(7.5).fillColor(SOFT);
    if (dated) doc.text(LO.labels.date.toUpperCase(), 60, y, { characterSpacing: 1 });
    doc.text(LO.labels.description.toUpperCase(), DX, y, { characterSpacing: 1 }); if (LO.show_qty) doc.text(LO.labels.qty.toUpperCase(), 330, y, { width: 40, align: 'right', characterSpacing: 1 }); if (LO.show_rate) doc.text(LO.labels.rate.toUpperCase(), 380, y, { width: 75, align: 'right', characterSpacing: 1 }); doc.text(LO.labels.amount.toUpperCase(), 465, y, { width: R - 475, align: 'right', characterSpacing: 1 });
    y += 24; doc.fillColor(INK).font(F.r).fontSize(10);
  };
  hdr();
  const small = w => rich(doc, F, { size: 8.5, color: SOFT, width: w });
  for (const { row, it, label: lab, amount } of ctx.layLines(items, i => ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt))) {
    if (row !== 'line') {                       // a heading (kept with the line after it), or a section's subtotal
      const head = row === 'head'; doc.font(F.b).fontSize(head ? 10.5 : 9.5); const h = doc.heightOfString(lab, { width: head ? W - 20 : 300 });
      if (y + h + (head ? 40 : 0) > 730 + OFF) { doc.addPage(); topBar(); y = 50; hdr(); doc.font(F.b).fontSize(head ? 10.5 : 9.5); }
      if (head) { y += 5; doc.fillColor(INK).text(lab, 60, y, { width: W - 20 }); }
      else { doc.fillColor(SOFT).text(lab, 455 - 300, y, { width: 300, align: 'right' }); doc.fillColor(INK).text(money(amount, cur, L), 465, y, { width: R - 475, align: 'right' }); }
      y += h + GAP; doc.moveTo(50, y - 4).lineTo(R, y - 4).lineWidth(head ? 0.5 : 0.75).strokeColor(HAIR).stroke(); continue;
    }
    const DW = (LO.show_qty || LO.show_rate ? 262 : 390) - (DX - 60), dt = [ctx.lineNote(it, inv, cur, L), LO.show_item_details ? String(it.details || '').trim() : ''].filter(Boolean).join('\n'), h0 = doc.heightOfString(it.description, { width: DW });
    const hd = dt ? small(DW).height(dt) + 2 : 0; doc.font(F.r).fontSize(10);
    const h = h0 + hd;
    if (y + h > 730 + OFF) { doc.addPage(); topBar(); y = 50; hdr(); }
    doc.font(F.r).fontSize(10).fillColor(INK).text(it.description, DX, y, { width: DW }); if (it.line_date) doc.fontSize(9).fillColor(SOFT).text(fdate(it.line_date, L), 60, y + 0.5, { width: 64 });
    if (dt) small(DW).draw(dt, DX, y + h0 + 2, (at, lh) => { if (at + lh <= 780 + OFF) return at; doc.addPage(); topBar(); y = 50 - h0 - hd; return 50; });
    doc.font(F.r).fontSize(10).fillColor(INK); if (LO.show_qty) doc.text(String(+it.qty), 330, y, { width: 40, align: 'right' }); if (LO.show_rate) doc.text(money(it.unit_price, cur, L), 380, y, { width: 75, align: 'right' });
    doc.text(money(ctx.lineNet(it.qty, it.unit_price, it.disc_pct, it.disc_amt), cur, L), 465, y, { width: R - 475, align: 'right' });
    y += Math.max(h, 12) + GAP;
    doc.moveTo(50, y - 4).lineTo(R, y - 4).lineWidth(0.5).strokeColor(HAIR).stroke();
  }
  if (y > 640 + OFF) { doc.addPage(); topBar(); y = 50; }
  y += 6;
  const line = (lab, val) => { doc.font(F.r).fontSize(10).fillColor(SOFT).text(lab, 330, y, { width: 110 }); doc.fillColor(INK).text(val, 440, y, { width: R - 450, align: 'right' }); y += 17; };
  const show = ctx.totalLines(inv, pays.length);
  if (show.sub) line(LO.labels.subtotal, money(inv.subtotal, cur, L));
  if (inv.discount) line(ctx.discountLabel(inv), '-' + money(inv.discount, cur, L));
  if (inv.tax_rate) line(`${inv.tax_label} (${+inv.tax_rate}%)`, money(inv.tax, cur, L));
  const grand = (lab, val) => { y += 4; doc.roundedRect(320, y - 6, R - 320, 30, 5).fill(TINT); doc.font(F.b).fontSize(11).fillColor(INK).text(lab, 332, y + 4.5, { width: 100 }); doc.fillColor(acc).fontSize(13).text(val, 430, y + 3.5, { width: R - 442, align: 'right' }); y += 38; };
  if (isQuote || isCredit) grand(isCredit ? 'Total credited' : LO.labels.total, money(inv.total, cur, L));
  else {
    if (show.total) line(LO.labels.total, money(inv.total, cur, L));
    for (const p of pays) line(`${p.method === 'credit' ? 'Credit applied' : p.method === 'writeoff' ? 'Written off' : 'Paid'} ${fdate(p.date, L)}`, '-' + money(p.amount, cur, L));
    if (inv.credited > 0) line('Credited', '-' + money(inv.credited, cur, L));
    grand(LO.labels.balance_due, money(inv.balance, cur, L));
  }
  // how to pay: one clear button, then the bank details
  const bank = ctx.bankLines(co['bank_' + cur]);
  const btn = (text, url) => { if (y > 730 + OFF) { doc.addPage(); topBar(); y = 50; } doc.roundedRect(50, y, 170, 30, 6).fill(acc); doc.font(F.b).fontSize(10.5).fillColor('#fff').text(text, 50, y + 9, { width: 170, align: 'center', link: url }); doc.link(50, y, 170, 30, url); y += 44; };
  if (LO.show_pay_buttons && isQuote && ['sent', 'accepted'].includes(inv.status)) btn('View and respond online', `${cfg.BASE_URL}/quote/${inv.token}`);
  if (LO.show_pay_buttons && !isQuote && !isCredit && inv.balance > 0 && cfg.stripe && inv.status === 'sent') btn('Pay online by card', `${cfg.BASE_URL}/pay/${inv.token}`);
  if (LO.show_pay_buttons && !isQuote && !isCredit && inv.balance > 0 && inv.status === 'sent' && co.payment_url) btn(co.payment_label || 'Pay online', co.payment_url);
  if (LO.show_bank && !isQuote && inv.balance > 0 && bank) {
    const bh = doc.heightOfString(bank + `\nReference: ${inv.number}`, { width: W - 28 }) + 28;
    if (y + bh > 750 + OFF) { doc.addPage(); topBar(); y = 50; }
    doc.roundedRect(50, y, W, bh, 6).fill('#f6f8fb');
    doc.font(F.b).fontSize(9.5).fillColor(INK).text(`Pay by bank transfer (${cur})`, 64, y + 12, { width: W - 28 });
    doc.font(F.r).fontSize(9.5).fillColor(INK).text(bank + `\nReference: ${inv.number}`, 64, doc.y + 3, { width: W - 28 });
    y += bh + 14;
  }
  if (inv.notes && LO.show_notes) y = rich(doc, F, { size: 9.5, color: INK, width: W, link: acc }).draw(inv.notes, 50, y, (at, lh) => { if (at + lh <= 785 + OFF) return at; doc.addPage(); topBar(); return 50; }) + 12;
  if (LO.show_terms && !isQuote && !isCredit && co.terms_text) { doc.font(F.b).fontSize(8).fillColor(SOFT).text('TERMS', 50, y, { characterSpacing: 1 }); doc.font(F.r).fontSize(8.5).fillColor(SOFT).text(co.terms_text, 50, doc.y + 3, { width: W }); y = doc.y + 10; }
  const fy2 = Math.max(y + 12, 765 + OFF);
  doc.moveTo(50, fy2 - 8).lineTo(R, fy2 - 8).lineWidth(0.5).strokeColor(HAIR).stroke();
  doc.font(F.r).fontSize(8.5).fillColor(SOFT).text(LO.show_footer ? co.invoice_footer || '' : '', 50, fy2, { width: W, align: 'center' });
  doc.end();
}
api.get('/companies/:id/layout-preview.pdf', wrap((req, res) => {       // a sample invoice drawn with the layout being edited (or the saved one)
  const co = db.prepare('SELECT * FROM companies WHERE id=?').get(req.params.id); if (!co) throw bad('Not found', 404);
  let draft; if (req.query.l) { try { draft = JSON.parse(String(req.query.l).slice(0, 6000)); } catch { throw bad('The layout could not be read'); } }
  const items = [{ description: 'Website design', details: 'Homepage and three inner pages', qty: 1, unit_price: 240000 }, { description: 'Consulting', details: '', qty: 6.5, unit_price: 15000 }, { description: 'Hosting (annual)', details: 'Includes backups and SSL', qty: 1, unit_price: 18000 }];
  const subtotal = items.reduce((a, i) => a + lineAmt(i.qty, i.unit_price), 0), rate = 10, tax = rnd(subtotal * rate / 100), total = subtotal + tax;
  sendInvoicePdf(res, { kind: 'invoice', id: 0, number: `${co.invoice_prefix || 'INV-'}1001`, company_id: co.id, locale: 'en-US', currency: 'USD', issue_date: today(), due_date: today(), status: 'sent', display_status: 'sent', subtotal, tax_rate: rate, tax_label: 'Tax', tax, total, paid: 0, balance: total, notes: 'Sample invoice: this is how your layout looks.', token: 'preview', _project: 'Office move',
    _layout: draft ? layoutClean(draft) : layoutOf(co), _items: items, _pays: [], _billTo: { name: 'Sample Client', company: 'Example Co', address: '12 Market Street\nSpringfield', tax_id: 'TAX-0000' } });
}));
app.get('/pay/:token/pdf', wrap((req, res) => {
  const inv = getInvoiceBy('token', req.params.token);
  if (!inv || inv.status === 'draft' && !authed(req)) return res.status(404).send('Invoice not found');
  sendInvoicePdf(res, inv);
}));
// live preview: the invoice as it stands in the editor, before saving (nothing is stored)
api.post('/invoices/preview.pdf', wrap((req, res) => {
  const b = req.body || {}, base = b.id ? getInvoiceBy('id', b.id) : null;
  if (b.id && !base) throw bad('Not found', 404);
  const contact_id = base ? base.contact_id : +b.contact_id, c = contact_id && db.prepare('SELECT * FROM contacts WHERE id=?').get(contact_id);
  if (!c) throw bad('Choose a client first');
  const items = ctx.lineItems(Array.isArray(b.items) ? b.items : []).filter(i => i.description || i.kind || i.qty || i.unit_price);
  const subtotal = items.reduce((a, i) => a + ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt), 0), taxable = items.filter(i => !i.notax).reduce((a, i) => a + ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt), 0);
  const tax_rate = Math.max(0, Math.min(100, +b.tax_rate || 0)), t = ctx.docTotals({ subtotal, taxable, tax_rate, discount_pct: +b.discount_pct || 0, discount_amt: +b.discount_amt || 0 });
  const paid = base ? base.paid : 0, credited = base ? base.credited || 0 : 0;
  const co = base ? base.company_id : +b.company_id || c.company_id;
  const inv = { ...(base || { id: 0, kind: 'invoice', status: 'draft', display_status: 'draft', token: '', number: 'Draft' }), kind: 'invoice', company_id: co, contact_id, locale: c.locale, currency: String(b.currency || (base && base.currency) || c.currency),
    number: String(b.number || (base && base.number) || 'Draft').slice(0, 40), issue_date: ISO_D.test(b.issue_date) ? b.issue_date : (base ? base.issue_date : today()), due_date: ISO_D.test(b.due_date) ? b.due_date : (base ? base.due_date : today()),
    tax_label: String(b.tax_label || 'Tax').slice(0, 40), tax_rate, discount_pct: +b.discount_pct || 0, discount_amt: +b.discount_amt || 0, project_id: 'project_id' in b ? db.prepare('SELECT id FROM projects WHERE id=? AND contact_id=?').get(+b.project_id || 0, contact_id)?.id || null : base ? base.project_id : null, notes: String(b.notes || '').slice(0, 5000), po_number: String(b.po_number ?? (base?.po_number || '')).slice(0, 60), deposit: +b.deposit || 0,
    ...t, paid, credited, balance: t.total - paid - credited, _items: items };
  if (!base) inv._pays = [];
  sendInvoicePdf(res, inv);
}));
const ISO_D = /^\d{4}-\d{2}-\d{2}$/;
api.get('/invoices/:id/pdf', wrap((req, res) => { const inv = getInvoiceBy('id', req.params.id); if (!inv) throw bad('Not found', 404); sendInvoicePdf(res, inv); }));

Object.assign(ctx, {
  PDFDocument, creditTotals, projectName, sendInvoicePdf, setupFonts
});
};
