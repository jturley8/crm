// Client statements: everything for a period (balance brought forward, invoices, payments and credit notes with a running balance,
// balance carried forward), the invoices still open, emailed from the CRM, and optionally sent on the 1st of each month.
// Without a period it is the classic "what you owe today" list. Loaded after quotes (replaces its sendStatement) and email.
module.exports = ctx => {
const { PDFDocument, S, addDays, api, bad, billTo, blank, cfg, db, fdate, getCompany, hexOk, hourNow, listInvoices, logSentEmail, mailOk, mailParts,
  money, parseRecipients, sendMail, setupFonts, today, wrap, explainMailError } = ctx;

try { db.exec("ALTER TABLE contacts ADD COLUMN statement_monthly INTEGER DEFAULT 0"); } catch { /* there */ }
try { db.exec("ALTER TABLE contacts ADD COLUMN statement_to TEXT DEFAULT ''"); } catch { /* there */ }
try { db.exec("ALTER TABLE contacts ADD COLUMN statement_sent TEXT DEFAULT ''"); } catch { /* there */ }   // the last month sent, YYYY-MM

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const monthOf = d => { const [y, m] = d.split('-').map(Number); const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return { from: `${d.slice(0, 7)}-01`, to: `${d.slice(0, 7)}-${String(last).padStart(2, '0')}` }; };
const prevMonth = d => monthOf(addDays(`${d.slice(0, 7)}-01`, -1));
const periodOf = q => {
  if (blank(q.from) && blank(q.to)) return null;
  const from = String(q.from || ''), to = blank(q.to) ? today() : String(q.to);
  if (!ISO.test(from) || !ISO.test(to) || from > to) throw bad('Choose a valid period');
  return { from, to };
};

// the numbers: one section per currency the client is billed in
function statementData(c, period) {
  const invs = listInvoices('WHERE i.contact_id=?', c.id).filter(i => i.status === 'sent' || i.status === 'paid');
  const open = invs.filter(i => i.status === 'sent' && i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
  if (!period) return { period: null, open, sections: [] };
  const ids = invs.map(i => i.id), byId = Object.fromEntries(invs.map(i => [i.id, i]));
  const pays = ids.length ? db.prepare(`SELECT * FROM payments WHERE invoice_id IN (${ids.map(() => '?').join(',')}) ORDER BY date, id`).all(...ids) : [];
  const credits = ids.length ? db.prepare(`SELECT * FROM credit_notes WHERE invoice_id IN (${ids.map(() => '?').join(',')}) ORDER BY date, id`).all(...ids).map(cn => ({ ...cn, ...ctx.creditTotals(cn.id) })) : [];
  const moves = [
    ...invs.map(i => ({ date: i.issue_date, kind: 'invoice', ref: i.number, detail: `Invoice${i.project_name ? ' · ' + i.project_name : ''}`, debit: i.total, credit: 0, currency: i.currency, sort: 0 })),
    ...pays.filter(p => p.method !== 'credit').map(p => ({ date: p.date, kind: 'payment', ref: byId[p.invoice_id].number, detail: p.method === 'writeoff' ? 'Written off' : `Payment${p.method ? ' · ' + p.method : ''}${p.amount < 0 ? ' (refund)' : ''}`, debit: p.amount < 0 ? -p.amount : 0, credit: p.amount > 0 ? p.amount : 0, currency: byId[p.invoice_id].currency, sort: 1 })),
    // money kept as credit on the account, and credit paid back; credit moved onto an invoice changes nothing overall, so it isn't listed
    ...db.prepare("SELECT * FROM client_credit WHERE contact_id=? AND kind IN ('overpayment','refund') ORDER BY date, id").all(c.id).map(k => ({ date: k.date, kind: 'payment', ref: k.reference || '', detail: k.kind === 'refund' ? 'Credit refunded' : `Payment kept as credit${k.method ? ' · ' + k.method : ''}`, debit: k.amount < 0 ? -k.amount : 0, credit: k.amount > 0 ? k.amount : 0, currency: k.currency, sort: 1 })),
    ...credits.map(cn => ({ date: cn.date, kind: 'credit', ref: cn.number, detail: `Credit note for ${byId[cn.invoice_id].number}`, debit: 0, credit: cn.total, currency: cn.currency, sort: 2 })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.sort - b.sort);
  const sections = [...new Set(moves.map(m => m.currency))].sort().map(cur => {
    const mine = moves.filter(m => m.currency === cur), opening = mine.filter(m => m.date < period.from).reduce((n, m) => n + m.debit - m.credit, 0);
    let bal = opening; const lines = mine.filter(m => m.date >= period.from && m.date <= period.to).map(m => ({ ...m, balance: (bal += m.debit - m.credit) }));
    return { currency: cur, opening, lines, closing: bal, invoiced: lines.reduce((n, m) => n + m.debit, 0), received: lines.reduce((n, m) => n + m.credit, 0) };
  }).filter(s => s.lines.length || s.opening || s.closing);
  return { period, open, sections };
}

function statementDoc(c, period) {
  const co = getCompany(c.company_id), L = c.locale, d = statementData(c, period), acc = hexOk(co.accent) ? co.accent : '#3b6cf6';
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Statement – ${c.company || c.name}`, Author: co.name } });
  const F = setupFonts(doc, co.name, co.address, c.name, c.company, c.address, d.open.map(i => i.number).join(' '), ...d.sections.flatMap(s => s.lines.map(l => l.detail)), co.bank_USD, co.bank_GBP, co.bank_EUR);
  let y = 50;
  if (co.logo) { try { const im = doc.openImage(co.logo), k = Math.min(170 / im.width, 55 / im.height); doc.image(im, 50, 45, { width: im.width * k }); y = 45 + im.height * k + 13; } catch { /* unreadable logo: name instead */ } }
  if (y === 50) { doc.font(F.b).fontSize(18).fillColor('#000').text(co.name, 50, 50); y = 76; }
  doc.font(F.r).fontSize(9).fillColor('#555').text([co.address, co.email].filter(Boolean).join('\n'), 50, y, { width: 250 });
  doc.fillColor(acc).font(F.b).fontSize(22).text('STATEMENT', 300, 50, { width: 245, align: 'right' });
  doc.fillColor('#555').font(F.r).fontSize(9).text(d.period ? `${fdate(d.period.from, L)} – ${fdate(d.period.to, L)}` : `As of ${fdate(today(), L)}`, 300, 78, { width: 245, align: 'right' });
  y = Math.max(doc.y, 120) + 24;
  doc.fillColor('#000').font(F.b).fontSize(12).text(c.company || c.name, 50, y); doc.font(F.r).fontSize(10); if (c.company) doc.text(c.name); if (c.address) doc.text(c.address);
  y = doc.y + 22;
  const room = h => { if (y + h > 770) { doc.addPage(); y = 50; return true; } return false; };
  const rule = () => { doc.moveTo(50, y).lineTo(545, y).lineWidth(0.5).strokeColor('#ddd').stroke(); };

  // activity for the period, a section per currency
  for (const s of d.sections) {
    const cur = s.currency, m = v => money(v, cur, L);
    const head = () => { doc.font(F.b).fontSize(8).fillColor('#555'); doc.text('DATE', 50, y); doc.text('REFERENCE', 120, y); doc.text('DETAILS', 205, y); doc.text('CHARGES', 330, y, { width: 70, align: 'right' }); doc.text('PAYMENTS', 400, y, { width: 70, align: 'right' }); doc.text('BALANCE', 470, y, { width: 75, align: 'right' }); y += 14; rule(); y += 6; doc.font(F.r).fontSize(9).fillColor('#000'); };
    room(80);
    if (d.sections.length > 1) { doc.font(F.b).fontSize(11).fillColor('#000').text(`Account in ${cur}`, 50, y); y += 18; }
    head();
    doc.font(F.b).text(fdate(d.period.from, L), 50, y).text('Balance brought forward', 205, y).text(m(s.opening), 470, y, { width: 75, align: 'right' }); doc.font(F.r); y += 16;
    for (const l of s.lines) {
      if (room(16)) head();
      doc.text(fdate(l.date, L), 50, y).text(l.ref, 120, y, { width: 82, lineBreak: false, ellipsis: true }).text(l.detail, 205, y, { width: 125, lineBreak: false, ellipsis: true });
      if (l.debit) doc.text(m(l.debit), 330, y, { width: 70, align: 'right' });
      if (l.credit) doc.text(m(l.credit), 400, y, { width: 70, align: 'right' });
      doc.text(m(l.balance), 470, y, { width: 75, align: 'right' }); y += 16;
    }
    if (!s.lines.length) { doc.fillColor('#777').text('No activity in this period.', 205, y); doc.fillColor('#000'); y += 16; }
    y += 2; rule(); y += 8;
    doc.font(F.b).text(fdate(d.period.to, L), 50, y).text(s.closing < 0 ? 'Balance in your favour' : 'Balance carried forward', 205, y).text(m(Math.abs(s.closing)), 470, y, { width: 75, align: 'right' }); y += 28;
  }
  if (d.period && !d.sections.length) { doc.font(F.r).fontSize(10).fillColor('#777').text('No invoices, payments or credits in this period.', 50, y); y += 28; }

  // invoices still to pay (today)
  room(60);
  doc.font(F.b).fontSize(11).fillColor('#000').text(d.period ? `Still to pay, as of ${fdate(today(), L)}` : 'Invoices to pay', 50, y); y += 18;
  const ohead = () => { doc.font(F.b).fontSize(8).fillColor('#555'); doc.text('INVOICE', 50, y); doc.text('ISSUED', 150, y); doc.text('DUE', 235, y); doc.text('STATUS', 320, y); doc.text('TOTAL', 380, y, { width: 75, align: 'right' }); doc.text('BALANCE', 465, y, { width: 80, align: 'right' }); y += 14; doc.font(F.r).fontSize(10); };
  const totals = {};
  if (!d.open.length) { doc.font(F.r).fontSize(10).fillColor('#000').text('Nothing outstanding. Thank you.', 50, y); y += 18; }
  else ohead();
  for (const i of d.open) {
    if (room(18)) ohead();
    doc.fillColor(i.display_status === 'overdue' ? '#a01919' : '#000');
    doc.text(i.number, 50, y); doc.text(fdate(i.issue_date, L), 150, y); doc.text(fdate(i.due_date, L), 235, y); doc.text(i.display_status === 'overdue' ? 'OVERDUE' : 'Open', 320, y);
    doc.text(money(i.total, i.currency, L), 380, y, { width: 75, align: 'right' }); doc.text(money(i.balance, i.currency, L), 465, y, { width: 80, align: 'right' });
    totals[i.currency] = (totals[i.currency] || 0) + i.balance; y += 18;
  }
  doc.fillColor('#000'); y += 10;
  for (const [cur, v] of Object.entries(totals)) { room(20); doc.font(F.b).fontSize(12).text(`Total due (${cur})`, 300, y, { width: 150 }).text(money(v, cur, L), 450, y, { width: 95, align: 'right' }); y += 20; }
  const banks = Object.keys(totals).map(cur => ctx.bankLines(co['bank_' + cur]) && `Pay by bank transfer (${cur})\n${ctx.bankLines(co['bank_' + cur])}`).filter(Boolean);
  if (banks.length) { y += 14; room(90); doc.font(F.r).fontSize(10); doc.text(banks.join('\n\n'), 50, y, { width: 300 }); }
  doc.end();
  return { doc, data: d };
}
const fileName = (c, p) => `statement-${(c.company || c.name).replace(/[^\w-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || c.id}${p ? `-${p.from}-to-${p.to}` : ''}.pdf`;
function sendStatement(c, res, period = null) {
  const { doc } = statementDoc(c, period);
  res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `inline; filename="${fileName(c, period)}"`); doc.pipe(res);
}
const toBuffer = doc => new Promise((ok, no) => { const parts = []; doc.on('data', b => parts.push(b)); doc.on('end', () => ok(Buffer.concat(parts))); doc.on('error', no); });

const defaultMail = (c, period, d) => {
  const co = getCompany(c.company_id), first = (c.name || '').split(' ')[0] || 'there', L = c.locale;
  const owed = Object.entries(d.open.reduce((t, i) => ({ ...t, [i.currency]: (t[i.currency] || 0) + i.balance }), {})).map(([cur, v]) => money(v, cur, L)).join(' and ');
  return {
    subject: `Statement ${period ? `for ${fdate(period.from, L)} – ${fdate(period.to, L)}` : `as of ${fdate(today(), L)}`} from ${co.name}`,
    body: `Hi ${first},\n\nPlease find attached your statement${period ? ` for ${fdate(period.from, L)} to ${fdate(period.to, L)}` : ''}.\n\n${owed ? `The balance outstanding is ${owed}.` : 'There is nothing outstanding. Thank you.'}\n\nThanks,\n${co.name}`,
  };
};
async function emailStatement(c, period, { to, subject, body }) {
  const co = getCompany(c.company_id), { doc, data } = statementDoc(c, period), pdf = await toBuffer(doc), def = defaultMail(c, period, data);
  const subj = subject || def.subject, txt = body || def.body;
  try {
    await sendMail({ copy: true, co, replyTo: co.email || undefined, to, subject: subj,
      ...mailParts(co, txt, c.portal_token ? `${cfg.BASE_URL}/portal/${c.portal_token}` : '', c.portal_token ? 'View your account' : '', null),
      attachments: [{ filename: fileName(c, period), content: pdf, contentType: 'application/pdf' }] });
  } catch (e) { throw bad('Email could not be sent. ' + explainMailError(e), 502); }
  logSentEmail({ contact_id: c.id, to, subject: subj, text: txt, attach: fileName(c, period) });
}

api.get('/contacts/:id/statement.pdf', wrap((req, res) => { const c = billTo(req.params.id); if (!c) throw bad('Not found', 404); sendStatement(c, res, periodOf(req.query)); }));
api.get('/contacts/:id/statement', wrap((req, res) => {          // the summary and default email for the statement screen
  const c = billTo(req.params.id); if (!c) throw bad('Not found', 404);
  const period = periodOf(req.query), d = statementData(c, period);
  res.json({ contact_id: c.id, name: c.company || c.name, email: c.statement_to || c.email || '', monthly: !!c.statement_monthly, mail_ok: mailOk(c.company_id), sections: d.sections.map(s => ({ ...s, lines: s.lines.length })), open: d.open.length, ...defaultMail(c, period, d) });
}));
api.post('/contacts/:id/statement/email', wrap(async (req, res) => {
  const c = billTo(req.params.id); if (!c) throw bad('Not found', 404);
  if (!mailOk(c.company_id)) throw bad('Email is not set up for this company yet. Add it on the Companies page, or under Settings → Email');
  await emailStatement(c, periodOf(req.body.period || {}), { to: parseRecipients(req.body.to), subject: String(req.body.subject || '').slice(0, 300), body: String(req.body.body || '').slice(0, 10000) });
  res.json({ ok: true });
}));
api.put('/contacts/:id/statement', wrap((req, res) => {           // the monthly send, on or off, and who it goes to
  const c = billTo(req.params.id); if (!c) throw bad('Not found', 404);
  const on = S.bool(req.body.monthly) ? 1 : 0, to = blank(req.body.to) ? '' : parseRecipients(req.body.to).join(', ');
  if (on && !(to || c.email)) throw bad('Add an email address for the statement');
  db.prepare('UPDATE contacts SET statement_monthly=?, statement_to=? WHERE id=?').run(on, to, c.id);
  res.json({ ok: true });
}));

// on the 1st (from 8am business time): last month's statement to each client who has it turned on, if there was activity or anything is owed
let busy = false;
async function runMonthlyStatements(force = false) {
  const t = today(); if (busy || (!force && (hourNow() < 8 || t.slice(8) > '07'))) return 0;    // a few days' grace in case the server was down on the 1st
  busy = true; let sent = 0;
  try {
    const p = prevMonth(t), month = p.from.slice(0, 7);
    for (const c of db.prepare("SELECT * FROM contacts WHERE statement_monthly=1 AND COALESCE(statement_sent,'')<?").all(month)) {
      if (ctx.stopping) break;
      if (!mailOk(c.company_id)) continue;
      const d = statementData(c, p);
      if (d.sections.some(s => s.lines.length) || d.open.length) {
        try { await emailStatement(c, p, { to: parseRecipients(c.statement_to || c.email) }); sent++; }
        catch (e) { console.error('monthly statement', c.id, e.message); continue; }      // tried again on the next run
      }
      db.prepare('UPDATE contacts SET statement_sent=? WHERE id=?').run(month, c.id);
    }
  } finally { busy = false; }
  return sent;
}

Object.assign(ctx, { monthOf, prevMonth, runMonthlyStatements, sendStatement, statementData });
};
