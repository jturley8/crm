/* Side preview: on the Contacts, Invoices and Projects lists a click opens the record in a panel on the right and the list stays where it is.
   "Open full page", a double-click or Enter goes to the full page; Cmd/Ctrl-click opens a new tab. Narrow windows and phones go straight
   to the full page, and View has a switch to turn the preview off. The panel lives outside #main, so redrawing the list never touches it. */
(() => {
  'use strict';
  const main = document.getElementById('main'), wide = matchMedia('(min-width:1100px)');
  const LIST = /^#\/(contacts|invoices|projects)(?:\?|$)/, REC = /^#\/(contact|organization|invoice|project)\/(\d+)$/;
  // the columns worth keeping while the list shares the screen; the rest come back when the preview closes
  const KEEP = { contacts: ['Name', 'Status', 'Open projects', 'Organization', 'People'], invoices: ['Number', 'Client', 'Due', 'Status', 'Balance'], projects: ['Project', 'Client', 'Status', 'Unbilled'] };
  let cur = null, seq = 0;
  const page = () => (location.hash.match(LIST) || [])[1] || '', on = () => getPref('peek', '1') === '1';
  const box = document.createElement('aside'); box.id = 'peek'; box.hidden = true; box.setAttribute('aria-label', 'Preview'); document.body.append(box);
  const rows = () => [...main.querySelectorAll('[data-href]')].filter(r => REC.test(r.dataset.href) && r.offsetParent !== null);

  function mark() {                            // highlight the open row and thin out the columns; safe to run again after every redraw
    main.querySelectorAll('.peeked').forEach(r => { if (!cur || r.dataset.href !== cur) { r.classList.remove('peeked'); r.removeAttribute('aria-current'); } });
    if (cur) for (const r of main.querySelectorAll(`[data-href="${cur}"]`)) if (!r.classList.contains('peeked')) { r.classList.add('peeked'); r.setAttribute('aria-current', 'true'); }
    const keep = cur && KEEP[page()], t = main.querySelector(':scope > table');
    if (!t || !t.tHead) return;
    [...t.tHead.rows[0].cells].forEach((th, i) => {
      const name = th.textContent.trim(), off = !!keep && !!name && !keep.includes(name);
      if (th.classList.contains('peekoff') !== off) for (const r of t.rows) r.cells[i]?.classList.toggle('peekoff', off);
    });
  }
  function close(focusRow) {
    if (!cur) return; const row = focusRow && rows().find(r => r.dataset.href === cur);
    cur = null; seq++; box.hidden = true; box.innerHTML = ''; document.body.classList.remove('withpeek'); mark(); if (row) row.focus({ preventScroll: true });
  }
  const place = () => { const tb = document.getElementById('topbar'); box.style.top = Math.max(0, Math.round(tb ? tb.getBoundingClientRect().bottom : 60)) + 'px'; };
  // called wherever a row would open: true means the click was dealt with here
  function open(href, e) {
    if (!REC.test(href)) return false;
    if (e && (e.metaKey || e.ctrlKey)) { window.open(href, '_blank', 'noopener'); return true; }
    if (!wide.matches || !on() || !page()) return false;
    if (e) picked = { x: e.clientX, y: e.clientY, at: Date.now() };
    show(href); return true;
  }
  // a double-click opens the full page. The first click moves the list, so the second can land on another row or on the panel: go by where and when it was
  let picked = null;
  window.addEventListener('click', e => {
    const p = picked; picked = null; if (!p || !cur || Date.now() - p.at > 450 || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) return;
    e.preventDefault(); e.stopPropagation(); const to = cur; close(); location.hash = to;
  }, true);
  async function show(href) {
    const [, kind, id] = href.match(REC), mine = ++seq; cur = href; place(); document.body.classList.add('withpeek'); box.hidden = false; mark();
    const list = rows().map(r => r.dataset.href), i = list.indexOf(href);
    const head = `<div class="pkbar"><button type="button" class="btn sm" data-pk="-1" aria-label="Previous" title="Previous" ${i > 0 ? '' : 'disabled'}>‹</button><button type="button" class="btn sm" data-pk="1" aria-label="Next" title="Next" ${i >= 0 && i < list.length - 1 ? '' : 'disabled'}>›</button><span class="grow"></span><a href="${href}" data-pkfull>Open full page</a><button type="button" class="btn sm" data-pkx aria-label="Close preview" title="Close (Esc)">✕</button></div>`;
    if (box.querySelector('.pkbody')) box.querySelector('.pkbar').outerHTML = head; else box.innerHTML = head + '<div class="pkbody"><p class="muted">Loading…</p></div>';
    box.setAttribute('aria-busy', 'true');
    let html; try { html = await DRAW[kind](id); } catch (err) { html = `<p class="muted">${esc(err.message || 'Could not load this one')}</p>`; }
    if (mine !== seq) return;                  // another row was picked meanwhile
    const b = box.querySelector('.pkbody'); b.innerHTML = html; b.scrollTop = 0; box.setAttribute('aria-busy', 'false');
  }
  async function changed(note) {               // after an action: refresh the panel and the list behind it, without losing your place
    if (note) toast(note); const y = scrollY, href = cur; refreshBadge();
    await route(); requestAnimationFrame(() => { scrollTo(0, y); mark(); }); if (href && page()) show(href);
  }

  /* ---------- what each kind shows ---------- */
  const head = (t, st, sub) => `<h2>${esc(t)} ${st ? badge(st) : ''}</h2>${sub ? `<p class="muted pksub">${sub}</p>` : ''}`;
  const acts = a => { const x = a.filter(Boolean); return x.length ? `<div class="pkacts">${x.join('')}</div>` : ''; };
  const tiles = a => `<div class="pktiles">${a.filter(Boolean).map(([k, v, s, cls]) => `<div class="${cls || ''}"><span>${k}</span><b>${v}</b>${s ? `<small>${s}</small>` : ''}</div>`).join('')}</div>`;
  const line = (l, r) => `<div class="pkline"><span>${l}</span><span>${r}</span></div>`;
  const late = i => Math.max(1, Math.round((Date.parse(today()) - Date.parse(i.due_date)) / 864e5));
  const first = t => String(t || '').split('\n').find(x => x.trim()) || '';
  const noteText = n => n.type === 'email' ? 'Email: ' + ((/^Subject: (.*)$/m.exec(n.text) || [])[1] || '') : (n.type === 'note' ? '' : n.type[0].toUpperCase() + n.type.slice(1) + ': ') + first(n.text);
  const owes = (invs, L) => { const t = {}, open = invs.filter(i => i.status === 'sent' && i.balance > 0), od = open.filter(i => i.display_status === 'overdue').sort((a, b) => a.due_date.localeCompare(b.due_date));
    for (const i of open) t[i.currency] = (t[i.currency] || 0) + i.balance;
    return ['Owes you', Object.keys(t).length ? Object.entries(t).map(([c, v]) => money(v, c, L)).join(' + ') : 'Nothing', od[0] ? `<span class="bad">${esc(od[0].number)} is ${plural(late(od[0]), 'day')} late</span>` : open.length ? 'Not late' : '', od[0] ? 'warn' : '']; };
  const composer = parent => can('contacts', 'edit') ? `<form class="pknote" data-parent='${esc(JSON.stringify(parent))}'><input name="text" placeholder="Add a note" aria-label="Add a note" autocomplete="off"><button class="btn">Add</button></form>` : '';
  const recent = (notes, L) => { const n = (notes || []).filter(x => x.type !== 'system').slice(0, 4); return n.length ? n.map(x => `<p class="pkact">${esc(noteText(x).slice(0, 160))}<br><span class="muted">${esc(fdate(x.date, L))}</span></p>`).join('') : '<p class="muted">Nothing yet.</p>'; };
  const DRAW = {
    async contact(id) {
      const c = await get('/contacts/' + id, true), L = c.locale, g = c.summary || {}, u = g.unbilled, nx = g.next_follow_up, edit = can('contacts', 'edit');
      return head(c.name, c.status, [esc(c.job_title || ''), c.organization_id ? `<a href="#/organization/${c.organization_id}">${esc(c.company)}</a>` : esc(c.company || '')].filter(Boolean).join(' at '))
        + acts([c.phone && `<a class="btn" href="tel:${esc(telHref(c.phone))}">Call</a>`, edit && c.email && `<button type="button" class="btn" data-pkmail="${c.id}">Email</button>`, can('invoices', 'edit') && `<a class="btn primary" href="#/invoice/new?contact=${c.id}">New invoice</a>`])
        + tiles([can('invoices') && owes(c.invoices, L), u && ['Not billed yet', u.value ? money(u.value, u.currency, L) : pmHours(u.hours) + ' h', `${pmHours(u.hours)} hours`],
          can('contacts') && ['Next step', nx ? esc(nx.text) : 'Not set', nx ? `${esc(fdate(nx.due_date, L))}${edit ? ` <button type="button" class="link" data-pkdone="${nx.id}">Mark done</button>` : ''}` : '', 'full' + (nx && nx.due_date < today() ? ' warn' : '')]])
        + (c.phone || c.email ? `<p class="pksub">${[c.phone && telA(c.phone), c.email && `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`].filter(Boolean).join('<br>')}</p>` : '')
        + (can('contacts') ? `<h3>Latest activity</h3>${composer({ contact_id: c.id })}${recent(c.activities, L)}` : '');
    },
    async organization(id) {
      const o = await get('/organizations/' + id, true), L = appLocale();
      return head(o.name, '', o.website ? esc(o.website) : '') + acts([o.phone && `<a class="btn" href="tel:${esc(telHref(o.phone))}">Call</a>`])
        + tiles([can('invoices') && owes(o.invoices || [], L), can('projects') && ['Open projects', (o.projects || []).filter(p => p.status === 'active').length, '']])
        + `<h3>People</h3>${(o.people || []).length ? o.people.slice(0, 8).map(p => `<p class="pkact"><a href="#/contact/${p.id}">${esc(p.name)}</a>${p.job_title ? `<br><span class="muted">${esc(p.job_title)}</span>` : ''}</p>`).join('') : '<p class="muted">Nobody yet.</p>'}`
        + (can('contacts') ? `<h3>Latest activity</h3>${composer({ organization_id: o.id })}${recent(o.activities, L)}` : '');
    },
    async invoice(id) {
      const i = await get('/invoices/' + id, true), L = i.locale, m = v => money(v, i.currency, L), edit = can('invoices', 'edit'), st = i.display_status, draft = i.status === 'draft', open = i.status === 'sent' && i.balance > 0;
      const rem = x => x.type === 'auto_reminder' || (x.type === 'emailed' && /^reminder/.test(x.detail)), WORD = { created: 'Created', sent: 'Marked as sent', emailed: 'Emailed', viewed: 'Opened by client', payment: 'Payment', paid: 'Paid in full', revised: 'Changed after sending', void: 'Voided', credit: 'Credit note', written_off: 'Written off', scheduled: 'Scheduled to send', warning: 'Needs a look' };
      const hist = [...(i.events || [])].sort((a, b) => a.at < b.at ? 1 : -1).map(x => [x, rem(x) ? 'Reminder sent' : WORD[x.type]]).filter(([, w], k, all) => w && !(k && all[k - 1][1] === w)).slice(0, 5);
      return head(i.number, st, `<a href="#/contact/${i.contact_id}">${esc(name(i))}</a>`)
        + acts([edit && draft && `<a class="btn" href="#/invoice/${i.id}">Edit</a>`, edit && draft && `<a class="btn primary" href="#/invoice/${i.id}?send=1">Send invoice</a>`, open && st !== 'overdue' && `<button type="button" class="btn" data-pkcopy="${esc(i.pay_url)}">Copy pay link</button>`,
          edit && open && `<button type="button" class="btn ${st === 'overdue' ? '' : 'primary'}" data-pkpay="${i.id}">Record payment</button>`, edit && open && st === 'overdue' && `<button type="button" class="btn primary" data-pkremind="${i.id}">Send reminder</button>`])
        + `<div class="pkinv"><div class="pkline"><b>${esc((COS.find(c => c.id === i.company_id) || {}).name || '')}</b><span class="${st === 'overdue' ? 'bad' : 'muted'}">Due ${esc(fdate(i.due_date, L))}${st === 'overdue' ? `, ${plural(late(i), 'day')} late` : ''}</span></div>`
        + i.items.map(x => line(esc(x.description) + (+x.qty !== 1 ? ` <span class="muted">× ${+x.qty}</span>` : ''), m(lineNetJS(x)))).join('')
        + (i.discount ? line('Discount', '−' + m(i.discount)) : '') + (i.tax ? line(`${esc(i.tax_label)} ${+i.tax_rate}%`, m(i.tax)) : '') + `<div class="pkline tot"><span>Total</span><span>${m(i.total)}</span></div>`
        + (i.paid - (i.written_off || 0) > 0 ? line('Paid', '−' + m(i.paid - (i.written_off || 0))) : '') + (i.credited ? line('Credited', '−' + m(i.credited)) : '') + (i.written_off ? line('Written off', '−' + m(i.written_off)) : '')
        + (draft || i.status === 'void' ? '' : `<div class="pkline tot"><span>${i.balance < 0 ? 'Refund due to client' : 'Left to pay'}</span><span>${m(Math.abs(i.balance))}</span></div>`) + '</div>'
        + (i.internal_notes ? `<h3>Private notes</h3><p style="white-space:pre-line">${esc(i.internal_notes)}</p>` : '')
        + (hist.length ? `<h3>History</h3>${hist.map(([x, w]) => `<div class="pkhist"><span class="muted">${esc(fdate(String(x.at).slice(0, 10), L))}</span><span>${w}</span></div>`).join('')}` : '');
    },
    async project(id) {
      const p = await get('/projects/' + id, true), L = p.locale, g = p.progress || {}, fixed = p.billing === 'fixed', edit = can('projects', 'edit'), todo = (p.tasks || []).filter(t => !+t.done);
      const un = fixed ? [] : (p.time || []).filter(t => !t.billed_invoice_id), h = un.reduce((n, t) => n + t.hours, 0), v = un.reduce((n, t) => n + lineAmt(t.hours, t.rate || p.rate || 0), 0);
      return head(p.name, p.status, `<a href="#/contact/${p.contact_id}">${esc(name(p))}</a>`)
        + acts([can('time', 'edit') && `<button type="button" class="btn" data-pklog="${p.id}">Log time</button>`, h > 0 && can('invoices', 'edit') && edit && `<a class="btn primary" href="#/project/${p.id}">Bill ${pmHours(h)} h</a>`])
        + tiles([!fixed && can('time') && ['Not billed yet', h ? money(v, p.currency, L) : 'Nothing', h ? `${pmHours(h)} hours` : ''], ['Logged', `${pmHours(g.hours || 0)} h`, g.used_pct != null ? `${g.used_pct}% of budget` : '', g.used_pct >= 100 ? 'warn' : ''], p.due_date && ['Due', esc(fdate(p.due_date, L)), '', p.due_date < today() && p.status !== 'done' ? 'warn' : ''], fixed && ['Fixed fee', p.fixed_fee ? money(p.fixed_fee, p.currency, L) : 'Not set', '']])
        + (can('projects') ? `<h3>Tasks ${p.tasks.length ? `<span class="muted">${p.tasks.length - todo.length} of ${p.tasks.length} done</span>` : ''}</h3>${todo.length ? todo.slice(0, 10).map(t => `<label class="pktask"><input type="checkbox" data-pktask="${p.id}:${t.id}" ${edit ? '' : 'disabled'}><span>${esc(t.title)}${t.due_date ? `<br><span class="${t.due_date < today() ? 'bad' : 'muted'}">Due ${esc(fdate(t.due_date, L))}</span>` : ''}</span></label>`).join('') : `<p class="muted">${p.tasks.length ? 'All done.' : 'No tasks yet.'}</p>`}` : '')
        + (p.notes ? `<h3>Notes</h3><p style="white-space:pre-line">${esc(p.notes)}</p>` : '');
    },
  };

  /* ---------- actions ---------- */
  const step = d => { const l = rows().map(r => r.dataset.href), j = l.indexOf(cur) + d; if (l[j]) { show(l[j]); rows()[j].scrollIntoView({ block: 'nearest' }); } };
  box.addEventListener('click', guard(async e => {
    const t = e.target.closest('button,a'); if (!t) return; const d = t.dataset;
    if (d.pkx !== undefined) return close(true);
    if (d.pk) return step(+d.pk);
    if (d.pkmail) { if (await composeEmail({ contact_id: +d.pkmail })) await changed(); return; }
    if (d.pkdone) { await put('/activities/' + d.pkdone, { done: 1 }); return changed('Done'); }
    if (d.pkcopy) { await navigator.clipboard.writeText(d.pkcopy); return toast('Pay link copied'); }
    if (d.pklog) { const p = await get('/projects/' + d.pklog, true); if (await logTime(p)) toast('Time logged'); const href = cur; if (href && page()) show(href); return; }
    if (d.pkpay) { const i = await get('/invoices/' + d.pkpay, true); if (await receivePayment(i.contact_id, { invoiceId: i.id, currency: i.currency, receiptsOn: i.receipts_on })) await changed(); return; }
    if (d.pkremind) {
      if (!S.smtp_enabled) return toast('Email isn\'t set up yet. Connect an account under Settings, Email.', true);
      const v = await modal('Send payment reminder', [{ name: 'to', label: 'To (comma-separate for several)' }, { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message (sent as a styled email with the PDF attached)', type: 'textarea' }], await get(`/invoices/${d.pkremind}/email-draft?kind=reminder`, true), { submit: 'Send' });
      if (v) { await post(`/invoices/${d.pkremind}/email`, { ...v, kind: 'reminder' }); await changed('Reminder sent'); }
    }
  }));
  box.addEventListener('submit', guard(async e => { e.preventDefault(); const f = e.target, text = f.elements.text.value.trim(); if (!text) return f.elements.text.focus();
    await post('/activities', { ...JSON.parse(f.dataset.parent), type: 'note', text, date: today() }); toast('Note added'); show(cur); }));
  box.addEventListener('change', guard(async e => { const k = e.target.dataset.pktask; if (!k) return; const [p, t] = k.split(':'); await put(`/projects/${p}/tasks/${t}`, { done: e.target.checked ? 1 : 0 }); await changed('Task done'); }));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && cur && !e.defaultPrevented && !document.querySelector('#modalRoot .back, .cmdk, details.menu[open]') && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) close(true); });
  window.addEventListener('hashchange', () => { if (!page()) close(); });
  wide.addEventListener('change', () => { if (!wide.matches) close(); });
  window.addEventListener('scroll', () => { if (cur) place(); }, { passive: true });

  /* ---------- the switch in View, and keeping up with redraws ---------- */
  function toggle() {
    const pop = main.querySelector('.viewmenu > .pop'); if (!pop || !page() || !wide.matches || pop.querySelector('#peekOn')) return;
    const s = document.createElement('div'); s.className = 'vmsec'; s.dataset.k = 'peek'; s.innerHTML = `<label class="chk"><input type="checkbox" id="peekOn" ${on() ? 'checked' : ''}> Open rows in a side preview</label>`;
    s.onchange = e => { setPref('peek', e.target.checked ? '1' : '0'); if (!e.target.checked) close(); }; pop.append(s);
  }
  let q = 0;
  new MutationObserver(() => { if (!q) q = setTimeout(() => { q = 0; try { if (cur && !main.querySelector('form.formpage')) mark(); toggle(); } catch (err) { console.error('preview', err); } }, 30); }).observe(main, { childList: true, subtree: true });
  window.peek = { open, close, get current() { return cur; } };
})();
