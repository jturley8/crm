/* Invoicing reports: Sales by client and Payments received, for any period, with a chart, totals, and Excel / CSV export.
   #/reports/clients?from=&to=&currency=   #/reports/payments?from=&to=&currency= */
(() => {
  'use strict';
  const KIND = { payment: 'Payment', refund: 'Refund', kept_as_credit: 'Kept as credit', credit_refund: 'Credit refunded' };
  const curOrder = totals => Object.keys(totals).sort((a, b) => Math.abs(sumOf(totals[b])) - Math.abs(sumOf(totals[a])));
  const sumOf = t => typeof t === 'number' ? t : (t.billed || 0) + (t.received || 0);
  const span = (f, t) => `${fdate(f)} – ${fdate(t)}`;

  // the period, currency and export controls shared by both reports
  function head(kind, title, r, curs) {
    const Q = qs(), preset = DATE_PRESETS().find(p => p[2] === r.from && p[3] === r.to), cur = Q.get('currency') || '';
    const exp = f => { const p = new URLSearchParams({ from: r.from, to: r.to, format: f }); if (cur) p.set('currency', cur); if (scopeId()) p.set('company', scopeId()); return `/api/reports/${kind === 'clients' ? 'sales-by-client' : 'payments'}?${p}`; };
    return `<nav class="crumbs" aria-label="Breadcrumb"><a href="#/reports">Reports</a></nav>
      <div class="bar"><h1 class="grow">${title}</h1><a class="btn" href="${exp('xlsx')}" download>Export to Excel</a><a class="btn" href="${exp('csv')}" download>CSV</a><button class="btn" type="button" id="rpPrint">Print</button></div>
      <form class="rpbar" id="rpForm" aria-label="Report period">
        <label>Period <select id="rpPreset">${DATE_PRESETS().map(p => `<option value="${p[0]}" ${preset && preset[0] === p[0] ? 'selected' : ''}>${p[1]}</option>`).join('')}<option value="custom" ${preset ? '' : 'selected'}>Between dates…</option></select></label>
        <span class="rpdates ${preset ? 'hidden' : ''}"><input type="date" name="from" value="${r.from}" aria-label="From"><span>to</span><input type="date" name="to" value="${r.to}" aria-label="To"><button class="btn sm" type="submit">Show</button></span>
        ${curs.length > 1 || cur ? `<label>Currency <select name="currency" id="rpCur"><option value="">All</option>${[...new Set([...curs, cur].filter(Boolean))].map(c => `<option ${c === cur ? 'selected' : ''}>${c}</option>`).join('')}</select></label>` : ''}
        <span class="muted rpspan">${span(r.from, r.to)}</span>
      </form>`;
  }
  function wireHead(kind) {
    const f = $('#rpForm'), go = (from, to) => { const p = new URLSearchParams({ from, to }); const c = $('#rpCur')?.value; if (c) p.set('currency', c); location.hash = `#/reports/${kind}?${p}`; };
    $('#rpPreset').onchange = e => { const p = DATE_PRESETS().find(x => x[0] === e.target.value); if (p) go(p[2], p[3]); else f.querySelector('.rpdates').classList.remove('hidden'); };
    f.onsubmit = e => { e.preventDefault(); if (f.elements.from.value && f.elements.to.value) go(f.elements.from.value, f.elements.to.value); };
    if ($('#rpCur')) $('#rpCur').onchange = () => go(f.elements.from.value, f.elements.to.value);
    $('#rpPrint').onclick = () => window.print();
  }
  const query = () => { const Q = qs(), p = new URLSearchParams(), pr = DATE_PRESETS().find(x => x[0] === 'this_year'); p.set('from', Q.get('from') || pr[2]); p.set('to', Q.get('to') || pr[3]); if (Q.get('currency')) p.set('currency', Q.get('currency')); return p; };

  async function salesByClientView() {
    const r = await get('/reports/sales-by-client?' + query()), curs = curOrder(r.totals), L = appLocale();
    const strip = c => { const t = r.totals[c]; return `<div class="sumstrip slim rpstrip"><div><span>Billed${curs.length > 1 ? ` (${c})` : ''}</span><b>${money(t.billed, c, L)}</b></div><div><span>Received</span><b>${money(t.received, c, L)}</b></div>${t.written_off ? `<div><span>Written off</span><b>${money(t.written_off, c, L)}</b></div>` : ''}<div class="${t.overdue ? 'due late' : ''}"><span>Owed now</span><b>${money(t.owed, c, L)}</b></div><div><span>Invoices issued</span><b>${t.invoices}</b></div></div>`; };
    const chart = c => { const top = r.rows.filter(x => x.currency === c && (x.billed || x.received)).slice(0, 10), max = Math.max(1, ...top.map(x => Math.max(x.billed, x.received)));
      return top.length ? `<figure class="hbars" aria-label="Billed and received by client, ${c}"><figcaption><span><i class="k1"></i>Billed</span><span><i class="k2"></i>Received</span></figcaption>${top.map(x => `<div class="hb"><a href="#/contact/${x.contact_id}">${esc(x.name)}</a><div class="hbt"><i class="k1" style="width:${(x.billed / max * 100).toFixed(1)}%"></i>${x.received > 0 ? `<i class="k2" style="width:${(x.received / max * 100).toFixed(1)}%"></i>` : ""}</div><span class="num">${money(x.billed, c, L)}<br><small>${money(x.received, c, L)}</small></span></div>`).join('')}</figure>` : ''; };
    const table = c => { const rows = r.rows.filter(x => x.currency === c), t = r.totals[c];
      return `<table class="rptab"><thead><tr><th>Client</th><th class="r">Invoices</th><th class="r">Billed</th><th class="r">Received</th><th class="r">Written off</th><th class="r">Owed now</th></tr></thead><tbody>${rows.map(x => `<tr data-href="#/contact/${x.contact_id}"><td><a href="#/contact/${x.contact_id}"><b>${esc(x.name)}</b></a>${x.person ? `<div class="muted small">${esc(x.person)}</div>` : ''}</td><td class="r">${x.invoices || ''}</td><td class="r">${money(x.billed, c, L)}</td><td class="r">${money(x.received, c, L)}</td><td class="r">${x.written_off ? money(x.written_off, c, L) : ''}</td><td class="r">${x.owed ? money(x.owed, c, L) : '<span class="muted">—</span>'}${x.overdue ? `<div class="bad small">${money(x.overdue, c, L)} overdue</div>` : ''}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th scope="row">Total</th><td class="r">${t.invoices}</td><td class="r">${money(t.billed, c, L)}</td><td class="r">${money(t.received, c, L)}</td><td class="r">${t.written_off ? money(t.written_off, c, L) : ''}</td><td class="r">${money(t.owed, c, L)}</td></tr></tfoot></table>`; };
    view(head('clients', 'Sales by client', r, curs)
      + (r.rows.length ? curs.map(c => `${curs.length > 1 ? `<h2 class="rpcur">${c}</h2>` : ''}${strip(c)}${chart(c)}${table(c)}`).join('') : `<div class="empty">No invoices or payments between ${span(r.from, r.to)}.</div>`)
      + `<p class="muted small rpnote">Billed counts invoices issued in the period (less credit notes). Received counts money that arrived in the period, including money kept as credit and less refunds; credit moved onto an invoice is not counted again. Owed now is what each client owes today.</p>`);
    wireHead('clients');
  }

  async function paymentsView() {
    const r = await get('/reports/payments?' + query()), curs = curOrder(r.totals), L = appLocale(), main = curs[0];
    const max = main ? Math.max(1, ...r.by_month.map(m => Math.max(0, m.by_currency[main] || 0))) : 1;
    const chart = main ? `<figure class="vbars" aria-label="Money received by month, ${main}"><div class="bars">${r.by_month.map(m => { const v = m.by_currency[main] || 0; return `<div title="${esc(Object.entries(m.by_currency).map(([c, x]) => money(x, c, L)).join(', ') || 'Nothing')}"><i style="height:${Math.max(0, v) / max * 130}px"></i>${new Date(m.month + '-01T12:00').toLocaleDateString(L, { month: 'short' })}</div>`; }).join('')}</div><figcaption class="muted small">${main} received each month${curs.length > 1 ? '; hover a month for every currency' : ''}</figcaption></figure>` : '';
    const strip = `<div class="sumstrip slim rpstrip">${curs.map(c => `<div><span>Received (${c})</span><b>${money(r.totals[c], c, L)}</b></div>`).join('')}<div><span>Payments</span><b>${r.rows.filter(x => x.kind === 'payment').length}</b></div></div>`;
    const methods = curs.map(c => `<table class="rptab small"><thead><tr><th>${curs.length > 1 ? c + ' by method' : 'By method'}</th><th class="r">Amount</th></tr></thead><tbody>${Object.entries(r.by_method[c]).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="r">${money(v, c, L)}</td></tr>`).join('')}</tbody></table>`).join('');
    const list = `<table class="rptab"><thead><tr><th>Date</th><th>Client</th><th>Invoice</th><th>What</th><th>Method</th><th>Reference</th><th class="r">Amount</th></tr></thead><tbody>${r.rows.map(x => `<tr${x.invoice_id ? ` data-href="#/invoice/${x.invoice_id}"` : ''}><td class="num">${esc(fdate(x.date))}</td><td><a href="#/contact/${x.contact_id}">${esc(x.client)}</a></td><td>${x.number ? `<a href="#/invoice/${x.invoice_id}">${esc(x.number)}</a>` : ''}</td><td>${KIND[x.kind]}</td><td>${esc(x.method_name)}</td><td>${esc(x.reference)}</td><td class="r${x.amount < 0 ? ' bad' : ''}">${money(x.amount, x.currency, L)}</td></tr>`).join('')}</tbody>
      <tfoot>${curs.map(c => `<tr><th scope="row">Total ${c}</th><td></td><td></td><td></td><td></td><td></td><td class="r">${money(r.totals[c], c, L)}</td></tr>`).join('')}</tfoot></table>`;
    view(head('payments', 'Payments received', r, curs) + (r.rows.length ? strip + `<div class="rpgrid">${chart}<div>${methods}</div></div>` + list : `<div class="empty">No payments between ${span(r.from, r.to)}.</div>`)
      + `<p class="muted small rpnote">Includes money kept as credit for a client and refunds. Credit moved onto an invoice and write-offs are not money received, so they are left out.</p>`);
    wireHead('payments');
  }
  routes.push([/^\/reports\/clients$/, salesByClientView], [/^\/reports\/payments$/, paymentsView]);
})();
