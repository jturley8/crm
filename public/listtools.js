/* List tools, on top of the list screens (loads before views.js so the tick-box column is in place before Grid/Cards read the table):
   1. Saved views: the filters, view, columns, density and sort of a list, saved by name ("Overdue UK clients") to your account.
   2. Bulk actions on People, Leads (list view), Projects (list view) and Expenses: tick rows, then act on them all at once.
   3. Keyboard: j / k move through the rows, Enter (or o) opens, x ticks.
   4. Grid view: double-click a person's email, phone or status (or an organization's phone) to change it in place. */
(() => {
  'use strict';
  const main = document.getElementById('main'); if (!main) return;
  const LIST = /^#\/(contacts|projects|invoices|quotes|time|expenses|tasks|products|prospects|credits|recurring)(?:\?|$)/;
  const typing = el => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  const pageOf = () => (location.hash.match(LIST) || [])[1];
  const KEY = 'savedviews';
  let VIEWS = null, loading = null;           // saved views live in your account; views saved by an earlier version in this browser move there once
  const loadViews = () => loading ??= get('/account/views').then(async v => {
    VIEWS = v && typeof v === 'object' ? v : {};
    let local = {}; try { local = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { /* nothing to move */ }
    if (Object.keys(local).length) {
      for (const [p, l] of Object.entries(local)) { const have = new Set((VIEWS[p] || []).map(x => x.name.toLowerCase())); VIEWS[p] = [...(VIEWS[p] || []), ...(Array.isArray(l) ? l : []).filter(x => x && x.name && !have.has(x.name.toLowerCase()))]; }
      VIEWS = await put('/account/views', { views: VIEWS }); try { localStorage.removeItem(KEY); } catch { /* fine */ }
    }
    return VIEWS;
  }).catch(() => { loading = null; return VIEWS || {}; });
  const all = () => VIEWS || {};
  const store = async v => { VIEWS = v; try { VIEWS = await put('/account/views', { views: v }); } catch (e) { toast(e.message || 'Could not save that view', true); } };
  const PENDING = 'savedview:sort';

  /* ---------- 1. saved views ---------- */
  function capture() {
    const cur = window.vwCurrent || {}, th = main.querySelector('thead th[aria-sort=ascending], thead th[aria-sort=descending]');
    return {
      hash: location.hash, mode: cur.mode || 'list', modePref: cur.pref, colsPref: 'cols:' + (cur.key || pageOf()), cols: getPref('cols:' + (cur.key || pageOf()), '') || cur.cols || '[]',
      density: getPref('density', 'standard'), sort: th ? { col: th.firstChild ? th.firstChild.textContent.trim() : th.textContent.trim(), dir: th.getAttribute('aria-sort') } : null,
    };
  }
  function apply(v) {
    if (v.modePref) setPref(v.modePref, v.mode);
    if (v.colsPref) setPref(v.colsPref, v.cols || '[]');
    if (v.density) setPref('density', v.density);
    try { if (v.sort) sessionStorage.setItem(PENDING, JSON.stringify(v.sort)); else sessionStorage.removeItem(PENDING); } catch { /* sort is not restored */ }
    if (location.hash === v.hash) route(); else location.hash = v.hash;
  }
  function restoreSort() {
    let s; try { s = JSON.parse(sessionStorage.getItem(PENDING) || 'null'); sessionStorage.removeItem(PENDING); } catch { return; }
    if (!s) return;
    const th = [...main.querySelectorAll('thead th.sortable')].find(t => (t.firstChild ? t.firstChild.textContent.trim() : t.textContent.trim()) === s.col); if (!th) return;
    for (let i = 0; i < 3 && th.getAttribute('aria-sort') !== s.dir; i++) th.click();
  }
  function viewsMenu(bar, page) {
    if (bar.querySelector('.svmenu') || (bar.parentElement && bar.parentElement.querySelector(':scope > .tabrow .svmenu'))) return;   // the toolbar may have moved it into the View menu
    const mine = () => all()[page] || [];
    const d = document.createElement('details'); d.className = 'colpick svmenu';
    const paint = () => {
      const list = mine();
      d.innerHTML = `<summary class="btn" aria-label="Saved views">Views${list.length ? ` <span class="muted">${list.length}</span>` : ''}</summary><div class="pop">
        ${list.length ? list.map((v, i) => `<div class="svrow"><button type="button" class="svgo" data-i="${i}">${esc(v.name)}</button><button type="button" class="svdel" data-del="${i}" aria-label="Delete ${esc(v.name)}" title="Delete">×</button></div>`).join('') : '<p class="muted" style="margin:4px 8px">No saved views yet.</p>'}
        <button type="button" class="btn sm primary" data-save>Save this view…</button></div>`;
    };
    paint(); loadViews().then(() => { if (d.isConnected) paint(); });
    d.addEventListener('click', guard(async e => {
      const go = e.target.closest('[data-i]'), rm = e.target.closest('[data-del]');
      if (go) { d.open = false; apply(mine()[+go.dataset.i]); return; }
      if (rm) { e.preventDefault(); const A = all(), v = mine()[+rm.dataset.del]; if (!(await confirmBox(`Delete the saved view “${v.name}”?`))) return; A[page] = mine().filter((_, i) => i !== +rm.dataset.del); await store(A); paint(); d.open = true; return; }
      if (e.target.closest('[data-save]')) {
        d.open = false;
        const r = await modal('Save this view', [{ type: 'note', html: 'Keeps the filters, search, view, columns, density and sort you have now. Saved to your account, so it is on every device you sign in to.' }, { name: 'name', label: 'Name' }], {}, { submit: 'Save' });
        if (!r || !String(r.name || '').trim()) return;
        const A = all(), list = (A[page] || []).filter(x => x.name.toLowerCase() !== r.name.trim().toLowerCase());
        list.push({ name: r.name.trim().slice(0, 60), ...capture() }); A[page] = list.slice(-30); await store(A); toast('View saved'); paint();
      }
    }));
    d.dataset.shut = '';
    const seg = bar.querySelector('.seg[aria-label="View"]');
    if (seg) seg.after(d); else bar.insertBefore(d, bar.querySelector(':scope > .mkbtns') || bar.querySelector(':scope > .btn.primary') || null);
  }

  /* ---------- 2. bulk actions: People, Leads (list), Projects (list), Expenses, Prospects ---------- */
  const hashIs = re => re.test(location.hash);
  const hrefId = tr => +((tr.dataset.href || '').split('/').pop()) || 0;
  const csvCell = v => { const s = String(v ?? ''); return /[",\n\r]|^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };
  const csvOf = (rows, cols) => '﻿' + [cols.join(','), ...rows.map(r => cols.map(k => csvCell(r[k] && typeof r[k] === 'number' && /value|amount|^total$/.test(k) ? r[k] / 100 : r[k])).join(','))].join('\r\n');
  const ask = async (title, field, submit) => (await modal(title, [field], {}, { submit })) || null;
  const BULK = {
    people: {
      table: () => hashIs(/^#\/contacts/) && (new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || getPref('contactsTab2', 'people')) === 'people' ? main.querySelector(':scope > table') : null,
      id: hrefId, area: 'contacts', noun: ['person', 'people'], list: () => get('/contacts'), api: '/contacts/',
      cols: ['name', 'first_name', 'last_name', 'company', 'job_title', 'email', 'phone', 'status', 'tags', 'street', 'address2', 'city', 'region', 'postcode', 'country'],
      actions: [['cnext', 'Set next step'], ['tag', 'Add tag'], ['status', 'Set status'], ['email', 'Email'], ['csv', 'Export CSV'], ['vcf', 'Export vCard'], ['delete', 'Delete']],
      deleteNote: 'and their projects, time and notes? People with invoices are kept.',
    },
    orgs: {
      table: () => hashIs(/^#\/contacts/) && (new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || getPref('contactsTab2', 'people')) === 'orgs' ? main.querySelector(':scope > table') : null,
      id: hrefId, area: 'contacts', noun: ['organization', 'organizations'], list: () => get('/organizations'), api: '/organizations/',
      cols: ['name', 'website', 'phone', 'street', 'address2', 'city', 'region', 'postcode', 'country', 'tax_id', 'people'],
      actions: [['cnext', 'Set next step'], ['csv', 'Export CSV'], ['delete', 'Delete']],
      deleteNote: '? Organizations that still have people are kept.',
    },
    leads: {
      table: () => hashIs(/^#\/leads/) ? main.querySelector('#lTable') : null,
      id: hrefId, area: 'contacts', noun: ['lead', 'leads'], list: () => get('/deals'), api: '/deals/',
      cols: ['title', 'who', 'org', 'email', 'phone', 'stage', 'value', 'currency', 'source', 'expected_close', 'next_step', 'next_step_date', 'tags'],
      actions: [['stage', 'Move to stage'], ['lnext', 'Set next step'], ['tag', 'Add tag'], ['csv', 'Export CSV'], ['delete', 'Delete']],
    },
    projects: {
      table: () => hashIs(/^#\/projects(\?|$)/) && main.querySelector(':scope > table tr[data-href^="#/project/"]') ? main.querySelector(':scope > table') : null,
      id: hrefId, area: 'projects', noun: ['project', 'projects'], list: () => get('/projects'), api: '/projects/',
      cols: ['name', 'contact_name', 'contact_company', 'status', 'start_date', 'due_date', 'hours', 'unbilled_hours'],
      actions: [['pstatus', 'Set status'], ['csv', 'Export CSV'], ['delete', 'Delete']],
      deleteNote: 'and their time? Projects with invoices are kept.',
    },
    prospects: {
      table: () => hashIs(/^#\/prospects(\?|$)/) ? main.querySelector(':scope > table#pTable') : null,
      id: tr => +tr.dataset.id || 0, area: 'contacts', noun: ['prospect', 'prospects'], list: () => get('/prospects'), api: '/prospects/',
      cols: ['org_name', 'first_name', 'last_name', 'role', 'email', 'phone', 'website', 'city', 'country', 'sector', 'size_note', 'status', 'last_contacted', 'next_follow_up', 'fit_reason', 'source_url', 'notes'],
      actions: [['prstatus', 'Set status'], ['prfollow', 'Set follow-up'], ['csv', 'Export CSV'], ['delete', 'Delete']],
    },
    quotes: {
      table: () => hashIs(/^#\/quotes(\?|$)/) ? main.querySelector(':scope > table.flist') : null,
      id: hrefId, area: 'quotes', noun: ['quote', 'quotes'], list: () => get('/quotes'), api: '/quotes/',
      cols: ['number', 'contact_name', 'contact_company', 'issue_date', 'valid_until', 'display_status', 'currency', 'total', 'invoice_number'],
      actions: [['csv', 'Export CSV'], ['delete', 'Delete']],
    },
    expenses: {
      table: () => hashIs(/^#\/expenses(\?|$)/) && main.querySelector(':scope > table tr[data-eid]') ? main.querySelector(':scope > table') : null,
      id: tr => +tr.dataset.eid || 0, area: 'expenses', noun: ['expense', 'expenses'], list: () => get('/expenses'), api: '/expenses/',
      cols: ['date', 'vendor', 'category', 'amount', 'currency', 'billable', 'notes'],
      actions: [['category', 'Set category'], ['billable', 'Billable'], ['notbillable', 'Not billable'], ['csv', 'Export CSV'], ['delete', 'Delete']],
    },
  };
  const findBulk = () => { for (const [k, c] of Object.entries(BULK)) { const t = c.table(); if (t) return [k, c, t]; } return []; };
  function addPicks(tbl, c) {
    if (tbl.dataset.picks || !can(c.area, 'edit')) return; tbl.dataset.picks = '1';
    tbl.tHead.rows[0].insertAdjacentHTML('afterbegin', '<th class="pickc"><input type="checkbox" id="cpAll" aria-label="Select all shown"></th>');
    for (const tr of tbl.tBodies[0].rows) tr.insertAdjacentHTML('afterbegin', `<td class="pickc"><input type="checkbox" class="cpick" value="${c.id(tr)}" aria-label="Select"></td>`);
  }
  function bulkBar() {
    const [kind, c] = findBulk(), tbl = main.querySelector('table .cpick')?.closest('table'); if (!kind || !tbl || main.querySelector('#cbulk')) return;
    (tbl.closest('.gridwrap') || tbl).insertAdjacentHTML('beforebegin', `<div class="bulk hidden" id="cbulk"><b id="cbulkN"></b>${c.actions.map(([a, l]) => `<button class="btn sm ${a === 'delete' ? 'danger' : ''}" data-b="${a}">${l}</button>`).join('')}<button class="btn sm" data-b="clear">Clear</button></div>`);
    main.querySelector('#cbulk').addEventListener('click', guard(async e => {
      const b = e.target.closest('[data-b]'); if (!b) return; const ids = picks(), act = b.dataset.b;
      if (act === 'clear') { main.querySelectorAll('.cpick,#cpAll').forEach(x => x.checked = false); upd(); return; }
      if (!ids.length) return;
      const recs = (await c.list()).filter(r => ids.includes(r.id)), n = recs.length, noun = c.noun[n === 1 ? 0 : 1];
      const each = async (fn, done) => { let ok = 0, bad = 0, why = ''; for (const r of recs) { try { await fn(r); ok++; } catch (err) { bad++; why = why || err.message; } } toast(`${done} ${ok}${bad ? `. ${bad} not changed: ${why}` : ''}`, !!bad); route(); };
          if (act === 'csv') return download(new Blob([csvOf(recs, c.cols)], { type: 'text/csv' }), `${c.noun[1]}-${today()}.csv`);
      if (act === 'delete') { if (await confirmBox(`Delete ${n} ${noun}${c.deleteNote ? (/^[?]/.test(c.deleteNote) ? '' : ' ') + c.deleteNote : '?'}`)) await each(r => del(c.api + r.id), 'Deleted'); return; }
      if (act === 'tag') { const v = await ask('Add a tag', { name: 'tag', label: `Tag to add to ${n} ${noun}` }, 'Add tag'); const t = String(v?.tag || '').trim(); if (t) await each(r => put(c.api + r.id, { tags: [...String(r.tags || '').split(',').filter(Boolean), t].join(',') }), 'Tagged'); return; }
      if (act === 'status') { const v = await ask('Set status', { name: 'status', label: 'New status', type: 'select', options: (LISTS.contact_statuses || ['lead', 'client', 'inactive']).map(x => [x, x]) }, 'Set status'); if (v) await each(r => put(c.api + r.id, { status: v.status }), 'Updated'); return; }
      if (act === 'cnext') {
        const v = await modal('Set next step', [{ type: 'note', html: `Adds this follow-up to ${n} ${noun}.` }, { name: 'text', label: 'What needs doing?' }, { name: 'due_date', label: 'When', type: 'date' }], { due_date: addDays(today(), 1) }, { submit: 'Set next step' }); if (!v) return;
        const text = String(v.text || '').trim(); if (!text || !v.due_date) return toast('Say what needs doing and when', true);
        await each(r => post('/activities', { [kind === 'orgs' ? 'organization_id' : 'contact_id']: r.id, type: 'task', text, date: today(), due_date: v.due_date }), 'Set for'); return;
      }
      if (act === 'prstatus') { const v = await ask('Set status', { name: 'status', label: 'New status', type: 'select', options: [['new', 'New'], ['contacted', 'Contacted'], ['replied', 'Replied'], ['meeting', 'Meeting'], ['not_interested', 'Not interested'], ['do_not_contact', 'Do not contact']] }, 'Set status'); if (v) await each(r => put(c.api + r.id, { status: v.status }), 'Updated'); return; }
      if (act === 'prfollow') { const v = await ask('Set follow-up', { name: 'date', label: `Follow up with ${n} ${noun} on (leave empty to clear)`, type: 'date', default: addDays(today(), 1) }, 'Set follow-up'); if (v) await each(r => put(c.api + r.id, { next_follow_up: v.date || '' }), 'Updated'); return; }
      if (act === 'lnext') { const v = await ask('Set next step', { name: 'date', label: `Next step for ${n} ${noun} on (leave empty to clear the date)`, type: 'date', default: addDays(today(), 1) }, 'Set date'); if (v) await each(r => { if (!r.open) throw new Error('closed leads have no next step'); return put(c.api + r.id, { next_step_date: v.date || '' }); }, 'Updated'); return; }
      if (act === 'pstatus') { const v = await ask('Set status', { name: 'status', label: 'New status', type: 'select', options: [['proposed', 'Proposed'], ['active', 'Active'], ['on_hold', 'On hold'], ['done', 'Done']] }, 'Set status'); if (v) await each(r => put(c.api + r.id, { status: v.status }), 'Updated'); return; }
      if (act === 'stage') {
        const v = await modal('Move to stage', [{ name: 'stage', label: 'Stage', type: 'select', options: STAGES }, { name: 'lost_reason', label: 'Why were they lost? (only for Lost)' }], { stage: 'contacted' }, { submit: 'Move' });
        if (v) await each(r => post(`/deals/${r.id}/stage`, { stage: v.stage, lost_reason: v.stage === 'lost' ? v.lost_reason : undefined }), 'Moved'); return;
      }
      if (act === 'category') { const v = await ask('Set category', { name: 'category', label: 'Category', list: LISTS.expense_categories || [] }, 'Set category'); const cat = String(v?.category || '').trim(); if (cat) { await each(r => put(c.api + r.id, { category: cat }), 'Updated'); if (typeof learnList === 'function') learnList('expense_categories', cat); } return; }
      if (act === 'billable' || act === 'notbillable') { await each(r => put(c.api + r.id, { billable: act === 'billable' ? 1 : 0 }), 'Updated'); return; }
      if (act === 'email') { const to = recs.map(r => r.email).filter(Boolean); if (!to.length) return toast('None of them has an email address', true);
        if (to.length > 40) { try { await navigator.clipboard.writeText(to.join(', ')); toast(`${to.length} addresses copied. Paste them into the BCC line of a new email.`); } catch { toast('Too many addresses for one email link. Select fewer, or use Export CSV.', true); } return; }   // mail apps cut off very long links
        location.href = 'mailto:?bcc=' + encodeURIComponent(to.join(',')); if (to.length < n) toast(`${n - to.length} without an email address left out`); return; }
      if (act === 'vcf') { const cards = []; for (const r of recs) cards.push(await (await fetch(`/api/contacts/${r.id}/vcard.vcf`, { credentials: 'same-origin' })).text()); download(new Blob(cards, { type: 'text/vcard' }), `people-${today()}.vcf`); }
    }));
  }
  const picks = () => [...main.querySelectorAll('.cpick:checked')].map(x => +x.value).filter(Boolean);
  const upd = () => { const b = main.querySelector('#cbulk'); if (!b) return; const n = picks().length; b.classList.toggle('hidden', !n); main.querySelector('#cbulkN').textContent = n + ' selected'; };
  main.addEventListener('change', e => { if (e.target.id === 'cpAll') main.querySelectorAll('tbody tr:not([hidden]):not(.hidden) .cpick').forEach(x => x.checked = e.target.checked); if (e.target.matches('.cpick, #cpAll')) upd(); });
  main.addEventListener('click', e => { if (e.target.closest('.pickc')) e.stopPropagation(); }, true);           // ticking a box does not open the person
  const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); };

  /* ---------- 3. keyboard ---------- */
  let at = -1;
  const rows = () => [...main.querySelectorAll('tbody tr[data-href]:not([hidden]), .vcard[data-href]')].filter(r => r.offsetParent !== null);
  const mark = i => { const r = rows(); if (!r.length) return; at = Math.max(0, Math.min(r.length - 1, i)); r.forEach((x, k) => x.classList.toggle('kbsel', k === at)); r[at].scrollIntoView({ block: 'nearest' }); if (window.peek?.current) window.peek.open(r[at].dataset.href); };
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector('#modalRoot .back, .cmdk') || !pageOf()) return;
    const r = rows(); if (!r.length) return;
    if (e.key === 'j' || e.key === 'ArrowDown' && at >= 0) { e.preventDefault(); mark(at + 1); }
    else if (e.key === 'k' || e.key === 'ArrowUp' && at >= 0) { e.preventDefault(); mark(at < 0 ? 0 : at - 1); }
    else if ((e.key === 'Enter' || e.key === 'o') && at >= 0 && r[at] && !e.target.closest('button,a,summary')) { e.preventDefault(); location.hash = r[at].dataset.href; }
    else if (e.key === 'x' && at >= 0 && r[at]) { const c = r[at].querySelector('input[type=checkbox]'); if (c) { e.preventDefault(); c.checked = !c.checked; c.dispatchEvent(new Event('change', { bubbles: true })); } }
  });

  /* ---------- 4. edit in place (Grid view): double-click a person's email, phone or status, or an organization's phone ---------- */
  const EDIT = { contact: { Email: { f: 'email', type: 'email' }, Phone: { f: 'phone', type: 'tel' }, Status: { f: 'status', type: 'status' } }, organization: { Phone: { f: 'phone', type: 'tel' } } };
  const editInfo = td => {
    const tbl = td.closest('table.sheetgrid'), tr = td.closest('tr[data-href]'); if (!tbl || !tr || !can('contacts', 'edit')) return null;
    const m = tr.dataset.href.match(/^#\/(contact|organization)\/(\d+)$/); if (!m) return null;
    const th = tbl.tHead.rows[0].cells[td.cellIndex], name = th ? (th.firstChild ? th.firstChild.textContent : th.textContent).trim() : '';
    const e = (EDIT[m[1]] || {})[name]; return e ? { ...e, kind: m[1], id: +m[2] } : null;
  };
  main.addEventListener('mouseover', e => { const td = e.target.closest('table.sheetgrid td'); if (td && !td.dataset.ed) { td.dataset.ed = editInfo(td) ? '1' : '0'; if (td.dataset.ed === '1') td.title = (td.title ? td.title + ' · ' : '') + 'Double-click to edit'; } });
  main.addEventListener('dblclick', e => {
    const td = e.target.closest('table.sheetgrid td'); if (!td || td.querySelector('.ined')) return; const info = editInfo(td); if (!info) return;
    e.preventDefault(); e.stopPropagation();
    const before = td.innerHTML, cur = td.textContent.trim(), api = info.kind === 'contact' ? '/contacts/' : '/organizations/';
    td.innerHTML = info.type === 'status'
      ? `<select class="ined" aria-label="Status">${(LISTS.contact_statuses || ['lead', 'client', 'inactive']).map(s => `<option ${s.toLowerCase() === cur.toLowerCase() ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>`
      : `<input class="ined" type="${info.type}" value="${esc(cur)}" aria-label="${esc(info.f)}">`;
    const inp = td.querySelector('.ined'); inp.focus(); if (inp.select) inp.select();
    let done = false;
    const finish = async save => {
      if (done) return; done = true;
      const v = inp.value.trim();
      if (!save || v === cur) { td.innerHTML = before; return; }
      try {
        await put(api + info.id, { [info.f]: v });
        const fresh = await get(api + info.id), val = fresh[info.f] || '';
        td.innerHTML = info.f === 'status' ? badge(val) : info.f === 'email' ? (val ? `<a href="mailto:${esc(val)}">${esc(val)}</a>` : '') : esc(val);
        td.title = val; td.classList.add('saved'); setTimeout(() => td.classList.remove('saved'), 900);
      } catch (err) { td.innerHTML = before; toast(err.message || 'Could not save', true); }
    };
    inp.addEventListener('keydown', k => { if (k.key === 'Enter') { k.preventDefault(); finish(true); } else if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); finish(false); } });
    inp.addEventListener('blur', () => finish(true));
    if (info.type === 'status') inp.addEventListener('change', () => inp.blur());
    inp.addEventListener('click', k => k.stopPropagation());
  }, true);
  main.addEventListener('click', e => { if (e.target.closest('.ined')) e.stopPropagation(); }, true);
  let openTimer = null;                 // on an editable cell, a single click still opens the record, a moment later, so a double-click can edit instead
  main.addEventListener('click', e => {
    const td = e.target.closest('table.sheetgrid td'); if (!td || e.target.closest('a,button,input,select') || !editInfo(td)) return;
    e.stopPropagation(); clearTimeout(openTimer);
    if (e.detail > 1) return;
    const href = td.closest('tr').dataset.href; openTimer = setTimeout(() => { if (!td.querySelector('.ined') && !window.peek?.open(href)) location.hash = href; }, 280);
  }, true);
  main.addEventListener('dblclick', () => clearTimeout(openTimer), true);

  /* ---------- wiring ---------- */
  let queued = false;
  new MutationObserver(muts => {
    const page = pageOf(), [, c, t] = findBulk();
    if (t) addPicks(t, c);                                                       // now, before views.js re-presents the table
    if (!muts.some(m => m.target === main) && queued) return;
    if (muts.some(m => m.target === main)) at = -1;
    queued = true;
    requestAnimationFrame(() => { queued = false; const bar = main.querySelector('.bar'); if (page && bar && bar.dataset.vw) { viewsMenu(bar, page); restoreSort(); } if (main.querySelector('.cpick')) bulkBar(); });
  }).observe(main, { childList: true, subtree: true });
})();
