// Client-facing pages: invoice and payment page, client portal, email sign-in callback, card checkout
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  app, applyIntegrations, authed, cfg, db, esc, express, fdate, getCompany, logEvent, mailConf, mailers, mcKey, money, oauthStates,
  oauthTokenUrl, seal, setSetting, wrap
} = ctx;
// ---------- public invoice / payment page ----------
const pageCss = acc => `:root{--ac:${acc}}
body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;color:#1c2330;background:#f3f5f8;margin:0;padding:24px}
.sheet{max-width:780px;margin:0 auto;background:#fff;padding:40px;border-radius:10px;box-shadow:0 2px 12px #0001}
h1{margin:0;font-size:28px}.top .r h1{color:var(--ac)}.top{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap}
@media(max-width:560px){.top .r{text-align:left;width:100%}}
.badge{display:inline-block;padding:3px 10px;border-radius:99px;font-size:12px;font-weight:700;background:#e8edf5}
.badge.PAID{background:#d6f5df;color:#14703a}.badge.OVERDUE{background:#fde0e0;color:#a01919}
table{width:100%;border-collapse:collapse;margin:28px 0 8px}th{text-align:left;font-size:12px;text-transform:uppercase;color:#667;border-bottom:2px solid var(--ac);padding:8px 6px}
td{padding:9px 6px;border-bottom:1px solid #eef1f6;vertical-align:top}.r{text-align:right}.ld{white-space:nowrap;color:#667085;font-size:14px}tr.head td{font-weight:700;padding-top:16px}tr.sub td{font-weight:600}.ldet{margin-top:3px;font-size:13px;color:#667085;line-height:1.4}
.tot{margin-left:auto;width:280px}.tot div{display:flex;justify-content:space-between;padding:4px 0}.tot .big{font-size:18px;font-weight:700;border-top:2px solid var(--ac);margin-top:6px;padding-top:8px}
.rt{white-space:normal!important}.rt>div{white-space:pre-wrap;min-height:1.2em}.rt ul,.rt ol{margin:3px 0;padding-left:20px}.rt a{color:inherit}.box{background:#f6f8fb;border-radius:8px;padding:16px;margin-top:22px;white-space:pre-wrap}
.pay{display:inline-block;background:var(--ac);color:#fff;border:0;border-radius:8px;padding:13px 26px;font-size:16px;font-weight:600;cursor:pointer}.pay.alt{background:#fff;color:var(--ac);border:2px solid var(--ac);padding:11px 24px}
.terms{font-size:13px;color:#445;background:#f6f8fb;border-radius:8px;padding:12px 14px;margin:18px 0 10px;white-space:pre-wrap}.agree{display:flex;gap:9px;align-items:flex-start;margin:0 0 14px}.agree input{margin-top:3px}

.muted{color:#667}.note{padding:10px 14px;border-radius:8px;margin-bottom:16px}.ok{background:#d6f5df}.warn{background:#fff3cd}
@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.noprint{display:none}}
body{-webkit-font-smoothing:antialiased;font-size:16px;line-height:1.55}
.sheet{border:1px solid #e7eaf0;box-shadow:0 1px 2px #1c233010,0 8px 28px #1c23300d;border-radius:14px}
td,.tot,.big,.big2{font-variant-numeric:tabular-nums}
th{letter-spacing:.04em}
.badge{letter-spacing:.03em}.badge.SENT,.badge.VIEWED{background:#e0ecff;color:#1d4ed8}.badge.DRAFT{background:#eceff3;color:#4b5563}
.pay{box-shadow:0 1px 2px #0002;transition:filter .15s,transform .05s}.pay:hover{filter:brightness(1.08)}.pay:active{transform:translateY(1px)}
.pay:focus-visible,input:focus-visible,textarea:focus-visible,a:focus-visible{outline:3px solid color-mix(in srgb,var(--ac) 45%,transparent);outline-offset:2px}
@media(max-width:600px){body{padding:10px}.sheet{padding:22px 18px}.tot{width:100%}.pay{width:100%;box-sizing:border-box;text-align:center}table{display:block;overflow-x:auto}}
@media(prefers-color-scheme:dark){@media not print{body{background:#14161a;color:#e6e9ef}.sheet{background:#1c1f26;border-color:#2b303a;box-shadow:none}td{border-color:#2b303a}th{color:#9aa3b2}.box,.terms{background:#242932;color:#cfd5e0}.muted,.ldet{color:#9aa3b2}.badge{background:#2b303a;color:#cfd5e0}.badge.PAID{background:#14391f;color:#8fe0ab}.badge.OVERDUE{background:#4a1c1c;color:#ffb4b4}.ok{background:#14391f}.warn{background:#4a3b12}input,textarea{background:#14161a;color:#e6e9ef;border-color:#3a4150!important}.pay.alt{background:transparent}}}
`;
const depositDue = inv => inv.deposit > 0 && inv.paid === 0 && inv.status === 'sent' && inv.deposit < inv.balance ? inv.deposit : 0;
// the contact as printed on documents: a person without an address of their own uses their organization's
const billTo = id => { const c = db.prepare('SELECT * FROM contacts WHERE id=?').get(id); if (c && !String(c.address || '').trim() && c.organization_id) { const o = db.prepare('SELECT address FROM organizations WHERE id=?').get(c.organization_id); if (o && o.address) c.address = o.address; } return c; };
function renderInvoicePage(inv, { paidFlag, cancelled, admin, embed } = {}) {      // embed: shown inside the CRM's own invoice screen, so without the pay buttons and links
  const co = getCompany(inv.company_id), L = inv.locale, cur = inv.currency;
  const LO = ctx.layoutOf(co), bank = LO.show_bank ? ctx.bankLines(co['bank_' + cur]) : '';
  const acc = LO.style === 'minimal' ? '#1c2330' : ctx.hexOk(co.accent) ? co.accent : '#3b6cf6';
  const items = db.prepare('SELECT * FROM invoice_items WHERE invoice_id=? ORDER BY sort,id').all(inv.id);
  const dated = items.some(i => i.line_date), cols = 2 + (dated ? 1 : 0) + (LO.show_qty ? 1 : 0) + (LO.show_rate ? 1 : 0);
  const c = billTo(inv.contact_id);
  const pays = db.prepare('SELECT * FROM payments WHERE invoice_id=? ORDER BY date').all(inv.id);
  const canPay = cfg.stripe && inv.balance > 0 && ['sent'].includes(inv.status);
  const badge = inv.display_status.toUpperCase();
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(inv.number)}</title>
<style>${pageCss(acc)}${embed ? 'body{background:#fff;padding:0;margin:0}.sheet{box-shadow:none;border:0;border-radius:0;margin:0;max-width:none}.noprint{display:none!important}' : ''}</style></head><body><div class="sheet">${admin ? `<p class="noprint" style="margin:0 0 14px"><a href="/#/invoice/${inv.id}" target="_top">← Back to the CRM</a> <span class="muted">· this is what your client sees</span></p>` : ''}
${paidFlag ? '<div class="note ok noprint">Thank you — your payment is being processed and this invoice will update shortly.</div>' : ''}
${cancelled ? '<div class="note warn noprint">Payment was cancelled. You can try again below.</div>' : ''}
<div class="top"><div>${co.logo && LO.show_logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:70px;max-width:240px;display:block;margin-bottom:12px">` : `<h1>${esc(co.name)}</h1>`}${LO.show_company_details ? `<div class="muted" style="white-space:pre-line">${co.logo && LO.show_logo ? '<b>' + esc(co.name) + '</b>\n' : ''}${esc(co.address)}${co.email ? '\n' + esc(co.email) : ''}${LO.show_company_tax_id && co.tax_id ? '\nTax ID: ' + esc(co.tax_id) : ''}</div>` : ''}</div>
<div class="r"><h1>${esc(LO.titles.invoice.toUpperCase())}</h1><div><b>${esc(inv.number)}</b>${LO.show_status && (admin || !['SENT', 'VIEWED'].includes(badge)) ? ` <span class="badge ${badge}">${badge}</span>` : ''}</div>
<div class="muted">${esc(LO.labels.issued)} ${esc(fdate(inv.issue_date, L))}<br>${esc(LO.labels.due)} ${esc(fdate(inv.due_date, L))}${inv.po_number ? `<br>${esc(LO.labels.po)}: ${esc(inv.po_number)}` : ''}${LO.show_project && ctx.projectName(inv.project_id) ? `<br>${esc(LO.labels.project)}: ${esc(ctx.projectName(inv.project_id))}` : ''}</div></div></div>
<div style="margin-top:26px"><div class="muted">${esc(LO.labels.billed_to)}</div><b>${esc(c.company || c.name)}</b>${c.company ? '<br>' + esc(c.name) : ''}<div style="white-space:pre-line">${esc(c.address)}</div>${c.tax_id && LO.show_client_tax_id ? '<div class="muted">Tax ID: ' + esc(c.tax_id) + '</div>' : ''}</div>
<table><thead><tr>${dated ? `<th>${esc(LO.labels.date)}</th>` : ''}<th>${esc(LO.labels.description)}</th>${LO.show_qty ? `<th class="r">${esc(LO.labels.qty)}</th>` : ''}${LO.show_rate ? `<th class="r">${esc(LO.labels.rate)}</th>` : ''}<th class="r">${esc(LO.labels.amount)}</th></tr></thead><tbody>
${ctx.layLines(items, i => ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt)).map(({ row, it: i, label, amount }) => row !== 'line' ? `<tr class="${row}">${row === 'head' ? `<td colspan="${cols}">${esc(label)}</td>` : `<td colspan="${cols - 1}" class="r">${esc(label)}</td><td class="r">${money(amount, cur, L)}</td>`}</tr>` : `<tr>${dated ? `<td class="ld">${i.line_date ? esc(fdate(i.line_date, L)) : ''}</td>` : ''}<td>${esc(i.description)}${ctx.lineNote(i, inv, cur, L) ? `<div class="ldet">${esc(ctx.lineNote(i, inv, cur, L))}</div>` : ''}${i.details && LO.show_item_details ? `<div class="ldet rt">${ctx.RT.html(i.details)}</div>` : ''}</td>${LO.show_qty ? `<td class="r">${+i.qty}</td>` : ''}${LO.show_rate ? `<td class="r">${money(i.unit_price, cur, L)}</td>` : ''}<td class="r">${money(ctx.lineNet(i.qty, i.unit_price, i.disc_pct, i.disc_amt), cur, L)}</td></tr>`).join('')}
</tbody></table>
<div class="tot">${ctx.totalLines(inv, pays.length).sub ? `<div><span>${esc(LO.labels.subtotal)}</span><span>${money(inv.subtotal, cur, L)}</span></div>` : ''}
${inv.discount ? `<div><span>${esc(ctx.discountLabel(inv))}</span><span>−${money(inv.discount, cur, L)}</span></div>` : ''}
${inv.tax_rate ? `<div><span>${esc(inv.tax_label)} (${+inv.tax_rate}%)</span><span>${money(inv.tax, cur, L)}</span></div>` : ''}
${ctx.totalLines(inv, pays.length).total ? `<div><span>${esc(LO.labels.total)}</span><span>${money(inv.total, cur, L)}</span></div>` : ''}
${pays.map(p => `<div class="muted"><span>${p.method === 'credit' ? 'Credit applied' : p.method === 'writeoff' ? 'Written off' : 'Paid'} ${esc(fdate(p.date, L))}</span><span>−${money(p.amount, cur, L)}</span></div>`).join('')}${inv.credited > 0 ? `<div class="muted"><span>Credited</span><span>−${money(inv.credited, cur, L)}</span></div>` : ''}
<div class="big"><span>${esc(LO.labels.balance_due)}</span><span>${money(inv.balance, cur, L)}</span></div>${depositDue(inv) ? `<div class="muted"><span>Deposit requested</span><span>${money(depositDue(inv), cur, L)}</span></div>` : ''}</div>
${inv.notes && LO.show_notes ? `<div class="box rt">${ctx.RT.html(inv.notes)}</div>` : ''}
${(LO.show_terms || +co.require_terms) && co.terms_text && inv.balance > 0 ? `<div class="terms"><b>Terms</b>\n${esc(co.terms_text)}</div>` : ''}
${canPay ? `<form method="post" action="/pay/${esc(inv.token)}/checkout" class="noprint" style="margin-top:20px">${+co.require_terms ? '<label class="agree"><input type="checkbox" name="agree" value="1" required><span>I have read and agree to the terms above.</span></label>' : ''}${depositDue(inv) ? `<button class="pay" name="amount" value="deposit">Pay deposit ${money(depositDue(inv), cur, L)}</button> <button class="pay alt" name="amount" value="full">Pay full balance ${money(inv.balance, cur, L)}</button>` : `<button class="pay" name="amount" value="full">Pay ${money(inv.balance, cur, L)} by card or bank</button>`}</form>` : ''}
${co.payment_url && inv.balance > 0 && inv.status === 'sent' ? `<p class="noprint" style="margin-top:${canPay ? 12 : 24}px"><a class="pay" style="text-decoration:none" href="${esc(co.payment_url)}" target="_blank" rel="noopener noreferrer">${esc(co.payment_label || (canPay ? 'Pay another way' : 'Pay online'))}</a></p>` : ''}
${inv.balance > 0 && bank.trim() ? `<div class="box"><b>Pay by bank transfer (${esc(cur)})</b>\n${esc(bank)}\nReference: ${esc(inv.number)}</div>` : ''}
${LO.show_footer ? `<p class="muted" style="margin-top:28px">${esc(co.invoice_footer)}</p>` : ''}
<p class="noprint"><a href="/pay/${esc(inv.token)}/pdf" target="_blank">Download PDF</a>${c.portal_token ? ` &nbsp;·&nbsp; <a href="/portal/${esc(c.portal_token)}">All your invoices</a>` : ''}</p>
${ctx.poweredBy()}</div></body></html>`;
}

app.get('/pay/:token', wrap((req, res) => {
  const inv = ctx.getInvoiceBy('token', req.params.token);
  if (!inv || inv.status === 'draft' && !authed(req)) return res.status(404).send('Invoice not found');
  if (!authed(req) && !db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='viewed' AND at > datetime('now','-6 hours')").get(inv.id)) {
    const first = !db.prepare("SELECT 1 FROM invoice_events WHERE invoice_id=? AND type='viewed'").get(inv.id);
    logEvent(inv.id, 'viewed');
    const co = getCompany(inv.company_id);
    if (first && +co.notify_viewed && inv.status !== 'draft') ctx.notifyOwner(co, `${inv.contact_company || inv.contact_name} opened invoice ${inv.number}`, `${inv.contact_company || inv.contact_name} has just opened invoice ${inv.number} (${money(inv.total, inv.currency, inv.locale)}).\n\n${cfg.BASE_URL}/#/invoice/${inv.id}`);
  }
  res.send(renderInvoicePage(inv, { paidFlag: req.query.paid, cancelled: req.query.cancelled, admin: authed(req), embed: authed(req) && req.query.embed === '1' }));
}));
// ---------- client portal: one private link per client, listing their invoices, quotes and payments ----------
const portalLink = c => `${cfg.BASE_URL}/portal/${c.portal_token}`;
function renderPortal(c) {
  const co = getCompany(c.company_id), L = c.locale, acc = ctx.hexOk(co.accent) ? co.accent : '#3b6cf6', tk = esc(c.portal_token);
  const all = ctx.listInvoices('WHERE i.contact_id=?', c.id).filter(i => ['sent', 'paid'].includes(i.status));
  const open = all.filter(i => i.status === 'sent' && i.balance > 0).sort((a, b) => a.due_date.localeCompare(b.due_date)), done = all.filter(i => !open.includes(i)).slice(0, 50);
  const quotes = db.prepare(`${ctx.QUOTE_SQL} WHERE q.contact_id=? AND q.status IN ('sent','accepted') ORDER BY q.id DESC LIMIT 20`).all(c.id).map(ctx.decorateQuote);
  const pays = db.prepare('SELECT p.date,p.amount,p.method,i.number,i.currency,i.token FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.contact_id=? ORDER BY p.date DESC,p.id DESC LIMIT 20').all(c.id);
  const owed = {}; for (const i of open) owed[i.currency] = (owed[i.currency] || 0) + i.balance;
  const owedTxt = Object.entries(owed).map(([cur, v]) => money(v, cur, L)).join('  +  ');
  return `<!doctype html><html lang="${esc(L)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(co.name)} — your account</title>
<style>${pageCss(acc)}a{color:var(--ac)}.sheet{max-width:900px}h2{font-size:17px;margin:34px 0 4px}.big2{font-size:34px;font-weight:700;letter-spacing:-.02em;margin:2px 0}.pill{display:inline-block;padding:2px 10px;border-radius:99px;font-size:12px;font-weight:600;background:#eef1f6}.pill.od{background:#fde8e6;color:#a4271c}a.btn{display:inline-block;background:var(--ac);color:#fff;text-decoration:none;border-radius:8px;padding:7px 14px;font-weight:600;font-size:14px}</style></head><body><div class="sheet">
<div class="top"><div>${co.logo ? `<img src="/logo/${co.id}?v=${co.logo_v}" alt="${esc(co.name)}" style="max-height:60px;max-width:220px;display:block">` : `<h1>${esc(co.name)}</h1>`}</div>
<div class="r muted">Account for<br><b style="color:#111">${esc(c.company || c.name)}</b></div></div>
<h2>${owedTxt ? 'Amount due' : 'You are all paid up'}</h2>${owedTxt ? `<div class="big2">${esc(owedTxt)}</div>` : '<p class="muted">Thank you. Nothing is outstanding.</p>'}
${open.length ? `<table><thead><tr><th>Invoice</th><th>Issued</th><th>Due</th><th class="r">Balance</th><th></th></tr></thead><tbody>${open.map(i => `<tr><td><b>${esc(i.number)}</b> ${i.display_status === 'overdue' ? '<span class="pill od">Overdue</span>' : ''}</td><td>${esc(fdate(i.issue_date, L))}</td><td>${esc(fdate(i.due_date, L))}</td><td class="r">${money(i.balance, i.currency, L)}</td><td class="r"><a class="btn" href="/pay/${esc(i.token)}">View and pay</a></td></tr>`).join('')}</tbody></table>
<p><a href="/portal/${tk}/statement.pdf" target="_blank">Download statement (PDF)</a></p>` : ''}
${quotes.length ? `<h2>Quotes</h2><table><tbody>${quotes.map(q => `<tr><td><b>${esc(q.number)}</b></td><td class="muted">${esc(q.display_status)}</td><td class="r">${money(q.total, q.currency, L)}</td><td class="r"><a href="/quote/${esc(q.token)}">Open</a></td></tr>`).join('')}</tbody></table>` : ''}
${done.length ? `<h2>Paid invoices</h2><table><tbody>${done.map(i => `<tr><td><b>${esc(i.number)}</b></td><td>${esc(fdate(i.issue_date, L))}</td><td class="r">${money(i.total, i.currency, L)}</td><td class="r"><a href="/pay/${esc(i.token)}">View</a></td></tr>`).join('')}</tbody></table>` : ''}
${pays.length ? `<h2>Payments received</h2><table><tbody>${pays.map(p => `<tr><td>${esc(fdate(p.date, L))}</td><td>${esc(p.number)}</td><td class="muted">${esc(p.method === 'credit' ? 'credit applied' : p.method === 'writeoff' ? 'written off' : p.method)}</td><td class="r">${money(p.amount, p.currency, L)}</td></tr>`).join('')}</tbody></table>` : ''}
<p class="muted" style="margin-top:34px">Questions? ${co.email ? `Email <a href="mailto:${esc(co.email)}">${esc(co.email)}</a>.` : `Contact ${esc(co.name)}.`}</p>${ctx.poweredBy()}</div></body></html>`;
}
const portalContact = t => /^[\w-]{16,64}$/.test(t || '') ? db.prepare('SELECT * FROM contacts WHERE portal_token=?').get(t) : null;
app.get('/portal/:token', wrap((req, res) => { const c = portalContact(req.params.token); if (!c) return res.status(404).send('Page not found'); res.send(renderPortal(c)); }));
app.get('/portal/:token/statement.pdf', wrap((req, res) => { const c = portalContact(req.params.token); if (!c) return res.status(404).send('Page not found'); ctx.sendStatement(c, res); }));
app.get('/oauth/callback', wrap(async (req, res) => {       // the provider sends the browser back here; the one-time state proves an administrator started it
  const back = (k, v) => res.redirect(`/#/settings?${k}=${encodeURIComponent(String(v).slice(0, 200))}`);
  const st = oauthStates.get(String(req.query.state || '')); oauthStates.delete(String(req.query.state || ''));
  if (!st || st.exp < Date.now()) return back('mail_error', 'That sign-in link expired. Start again from Settings.');
  if (st.purpose === 'drive') return ctx.driveCallback(req, res, st);
  if (req.query.error) return back('mail_error', req.query.error_description || req.query.error);
  const c = mailConf(st.company_id || null), code = String(req.query.code || '');
  const back2 = (k, v) => st.company_id ? res.redirect(`/#/company/${st.company_id}?${k}=${encodeURIComponent(String(v).slice(0, 200))}`) : back(k, v);
  if (!code || c.oauth_provider !== st.provider) return back2('mail_error', 'The sign-in did not complete. Start again.');
  try {
    const r = await fetch(oauthTokenUrl(st.provider, c), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${cfg.BASE_URL}/oauth/callback`, client_id: c.oauth_client_id, client_secret: c.oauth_client_secret, code_verifier: st.verifier }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_description || j.error || 'The provider refused the request');
    if (!j.refresh_token) throw new Error('The provider did not allow ongoing access. Remove this app from your account\'s connected apps and try again.');
    let email = ''; try { const pl = JSON.parse(Buffer.from(String(j.id_token).split('.')[1], 'base64url').toString()); email = String(pl.email || pl.preferred_username || ''); } catch { }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Could not read the email address of the account you signed in with');
    if (st.company_id) { setSetting(mcKey(st.company_id, 'oauth_refresh'), seal(j.refresh_token)); setSetting(mcKey(st.company_id, 'oauth_email'), email); mailers.clear(); }
    else { setSetting('int_oauth_refresh', seal(j.refresh_token)); setSetting('int_oauth_email', email); applyIntegrations(); }
    back2('mail', email);
  } catch (e) { back2('mail_error', e.message); }
}));
app.post('/pay/:token/checkout', express.urlencoded({ extended: false, limit: '5kb' }), wrap(async (req, res) => {
  const inv = ctx.getInvoiceBy('token', req.params.token);
  if (!cfg.stripe || !inv || inv.status !== 'sent' || inv.balance <= 0) return res.status(400).send('Payment not available');
  const co = getCompany(inv.company_id);
  if (+co.require_terms && co.terms_text && req.body?.agree !== '1') return res.status(400).send('Please tick the box to agree to the terms, then try again.');
  const dep = req.body?.amount === 'deposit' ? depositDue(inv) : 0, amountDue = dep || inv.balance;   // the amount is decided here, never taken from the form
  if (+co.require_terms && co.terms_text) logEvent(inv.id, 'terms', 'Client agreed to the terms before paying');
  const session = await cfg.stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{ quantity: 1, price_data: { currency: inv.currency.toLowerCase(), unit_amount: amountDue, product_data: { name: `Invoice ${inv.number}${dep ? ' (deposit)' : ''}` } } }],
    customer_email: db.prepare('SELECT email FROM contacts WHERE id=?').get(inv.contact_id).email || undefined,
    metadata: { invoice_id: String(inv.id) },
    payment_intent_data: { metadata: { invoice_id: String(inv.id), invoice_number: inv.number } },
    success_url: `${cfg.BASE_URL}/pay/${inv.token}?paid=1`,
    cancel_url: `${cfg.BASE_URL}/pay/${inv.token}?cancelled=1`,
  });
  res.redirect(303, session.url);
}));

Object.assign(ctx, {
  billTo, pageCss, portalLink
});
};
