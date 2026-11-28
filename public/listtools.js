/* List tools, on top of the list screens (loads before views.js so the tick-box column is in place before Grid/Cards read the table):
   1. Saved views: the filters, view, columns, density and sort of a list, saved by name ("Overdue UK clients") to your account.
   2. Bulk actions on People: tick rows, then tag, set status, email, export (CSV or vCard) or delete.
   3. Keyboard: j / k move through the rows, Enter (or o) opens, x ticks.
   4. Grid view: double-click a person's email, phone or status (or an organization's phone) to change it in place. */
(() => {
  'use strict';
  const main = document.getElementById('main'); if (!main) return;
  const LIST = /^#\/(contacts|projects|invoices|quotes|time|expenses|tasks|products)(?:\?|$)/;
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
      hash: location.hash, mode: cur.mode || 'list', modePref: cur.pref, colsPref: 'cols:' + (cur.key || pageOf()), cols: getPref('cols:' + (cur.key || pageOf()), '[]'),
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
    if (bar.querySelector('.svmenu')) return;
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
    document.addEventListener('click', e => { if (d.isConnected && d.open && !d.contains(e.target)) d.open = false; });
    const seg = bar.querySelector('.seg[aria-label="View"]');
    if (seg) seg.after(d); else bar.insertBefore(d, bar.querySelector('.mkbtns') || bar.querySelector('.btn.primary') || null);
  }

  /* ---------- 2. bulk actions on People ---------- */
  const peopleTable = () => /^#\/contacts/.test(location.hash) && (new URLSearchParams(location.hash.split('?')[1] || '').get('tab') || getPref('contactsTab', 'people')) === 'people' ? main.querySelector(':scope > table') : null;
  function addPicks(tbl) {
    if (tbl.dataset.picks) return; tbl.dataset.picks = '1';
    tbl.tHead.rows[0].insertAdjacentHTML('afterbegin', '<th class="pickc"><input type="checkbox" id="cpAll" aria-label="Select all shown"></th>');
    for (const tr of tbl.tBodies[0].rows) { const id = (tr.dataset.href || '').split('/').pop(); tr.insertAdjacentHTML('afterbegin', `<td class="pickc"><input type="checkbox" class="cpick" value="${esc(id)}" aria-label="Select"></td>`); }
  }
  function bulkBar() {
    const tbl = main.querySelector('table'); if (!tbl || !tbl.querySelector('.cpick') || main.querySelector('#cbulk')) return;
    const holder = tbl.closest('.gridwrap') || tbl;
    holder.insertAdjacentHTML('beforebegin', `<div class="bulk hidden" id="cbulk"><b id="cbulkN"></b><button class="btn sm" data-b="tag">Add tag</button><button class="btn sm" data-b="status">Set status</button><button class="btn sm" data-b="email">Email</button><button class="btn sm" data-b="csv">Export CSV</button><button class="btn sm" data-b="vcf">Export vCard</button><button class="btn sm danger" data-b="delete">Delete</button><button class="btn sm" data-b="clear">Clear</button></div>`);
    main.querySelector('#cbulk').addEventListener('click', guard(async e => {
      const b = e.target.closest('[data-b]'); if (!b) return; const ids = picks(); if (!ids.length && b.dataset.b !== 'clear') return;
      const act = b.dataset.b;
      if (act === 'clear') { main.querySelectorAll('.cpick,#cpAll').forEach(x => x.checked = false); upd(); return; }
      const people = (await get('/contacts')).filter(c => ids.includes(c.id));
      const each = async (fn, done) => { let ok = 0, bad = 0; for (const c of people) { try { await fn(c); ok++; } catch { bad++; } } toast(`${done} ${ok}${bad ? `, ${bad} could not be changed` : ''}`, !!bad); route(); };
      if (act === 'tag') { const v = await modal('Add a tag', [{ name: 'tag', label: `Tag to add to ${people.length} ${people.length === 1 ? 'person' : 'people'}` }], {}, { submit: 'Add tag' }); const t = String(v?.tag || '').trim(); if (!t) return; await each(c => put('/contacts/' + c.id, { tags: [...String(c.tags || '').split(',').filter(Boolean), t].join(',') }), 'Tagged'); }
      else if (act === 'status') { const v = await modal('Set status', [{ name: 'status', label: 'New status', type: 'select', options: (LISTS.contact_statuses || ['lead', 'client', 'inactive']).map(s => [s, s]) }], {}, { submit: 'Set status' }); if (!v) return; await each(c => put('/contacts/' + c.id, { status: v.status }), 'Updated'); }
      else if (act === 'email') { const to = people.map(c => c.email).filter(Boolean); if (!to.length) return toast('None of them has an email address', true); location.href = 'mailto:?bcc=' + encodeURIComponent(to.join(',')); if (to.length < people.length) toast(`${people.length - to.length} without an email address left out`); }
      else if (act === 'csv') {
        const cols = ['name', 'first_name', 'last_name', 'company', 'job_title', 'email', 'phone', 'status', 'tags', 'street', 'address2', 'city', 'region', 'postcode', 'country'];
        const cell = v => { const s = String(v ?? ''); return /[",\n\r]|^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; };
        download(new Blob(['﻿' + [cols.join(','), ...people.map(c => cols.map(k => cell(c[k])).join(','))].join('\r\n')], { type: 'text/csv' }), `people-${today()}.csv`);
      } else if (act === 'vcf') {
        const cards = []; for (const c of people) cards.push(await (await fetch(`/api/contacts/${c.id}/vcard.vcf`, { credentials: 'same-origin' })).text());
        download(new Blob(cards, { type: 'text/vcard' }), `people-${today()}.vcf`);
      } else if (act === 'delete') { if (!(await confirmBox(`Delete ${people.length} ${people.length === 1 ? 'person' : 'people'} and their projects, time and notes? People with invoices are kept.`))) return; await each(c => del('/contacts/' + c.id), 'Deleted'); }
    }));
  }
  const picks = () => [...main.querySelectorAll('.cpick:checked')].map(x => +x.value).filter(Boolean);
  const upd = () => { const b = main.querySelector('#cbulk'); if (!b) return; const n = picks().length; b.classList.toggle('hidden', !n); main.querySelector('#cbulkN').textContent = n + ' selected'; };
  main.addEventListener('change', e => { if (e.target.id === 'cpAll') main.querySelectorAll('tbody tr:not([hidden]) .cpick').forEach(x => x.checked = e.target.checked); if (e.target.matches('.cpick, #cpAll')) upd(); });
  main.addEventListener('click', e => { if (e.target.closest('.pickc')) e.stopPropagation(); }, true);           // ticking a box does not open the person
  const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000); };

  /* ---------- 3. keyboard ---------- */
  let at = -1;
  const rows = () => [...main.querySelectorAll('tbody tr[data-href]:not([hidden]), .vcard[data-href]')].filter(r => r.offsetParent !== null);
  const mark = i => { const r = rows(); if (!r.length) return; at = Math.max(0, Math.min(r.length - 1, i)); r.forEach((x, k) => x.classList.toggle('kbsel', k === at)); r[at].scrollIntoView({ block: 'nearest' }); };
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
    const href = td.closest('tr').dataset.href; openTimer = setTimeout(() => { if (!td.querySelector('.ined')) location.hash = href; }, 280);
  }, true);
  main.addEventListener('dblclick', () => clearTimeout(openTimer), true);

  /* ---------- wiring ---------- */
  new MutationObserver(() => {
    at = -1;
    const page = pageOf(); if (!page) return;
    const t = peopleTable(); if (t) addPicks(t);                                                 // now, before views.js re-presents the table
    requestAnimationFrame(() => { const bar = main.querySelector('.bar'); if (bar && bar.dataset.vw) { viewsMenu(bar, page); restoreSort(); } if (main.querySelector('.cpick')) bulkBar(); });
  }).observe(main, { childList: true });
})();
