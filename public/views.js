/* Alternate views (build 9).
   Every list page gets a View switcher in the same place (after the page title) and remembers the choice per page:
   Contacts / Products → List, Grid, Cards · Projects → List, Board, Cards · Invoices / Quotes → List, Grid, Cards, Board
   Time → List, Grid, Cards, Week (timesheet grid) · Expenses → List, Grid, Cards, Categories · Follow-ups → List, Calendar.
   List and Grid have a Density menu (Compact / Standard / Cozy), shared by every list. Grid is spreadsheet-style with resizable columns.
   Lists also get sortable columns and a column chooser. On a phone the default is Cards where there is one.
   The screens in app.js stay as they are: this file reads what they rendered and re-presents it, so the two cannot disagree. */
(() => {
  'use strict';
  const L = ['list', 'List'], G = ['grid', 'Grid'], C = ['cards', 'Cards'];
  const PAGES = {
    contacts: { modes: [L, G, C], key: () => 'contacts:' + (qs().get('tab') || getPref('contactsTab2', 'people')),
      hide: { get list() { return ['City', 'Tags', 'Country', 'Unbilled', 'Open projects', 'Website', ...(innerWidth < 1360 ? ['Phone', 'Billed by'] : [])]; } } },
    projects: { modes: [L, ['board', 'Board'], C], pref: 'projView', own: true,          // has its own switcher; density still applies
      hide: { get list() { return innerWidth < 1360 ? ['Hours', 'Last worked'] : []; } } },
    invoices: { modes: [L, G, C, ['board', 'Board']], board: { cols: [['draft', 'Draft'], ['sent', 'Sent'], ['overdue', 'Overdue'], ['paid', 'Paid']] } },
    quotes: { modes: [L, G, C, ['board', 'Board']], board: { cols: [['draft', 'Draft'], ['sent', 'Sent'], ['accepted', 'Accepted'], ['declined', 'Declined']], map: s => s === 'viewed' ? 'sent' : s === 'expired' ? 'declined' : s } },
    time: { modes: [L, G, C, ['week', 'Week']] },
    expenses: { modes: [L, G, C, ['categories', 'Categories']] },
    tasks: { modes: [L, ['calendar', 'Calendar']] },
    products: { modes: [L, G, C] },
    prospects: { modes: [L, G, C, ['board', 'Board']], pref: 'view:prospects', key: () => 'prospects:' + modeOf(PAGES.prospects, 'prospects'),      // List and Grid each remember their own columns
      hide: { get list() { return ['Contact', 'Role', 'Country', 'Emails sent', 'Last contact', 'Why', 'Source', 'Added', ...(innerWidth < 1360 ? ['Website', 'Size'] : []), ...(innerWidth < 1160 ? ['Sector', 'City'] : [])]; } },      // fewer to start with on a narrow window
      board: { move: 'pstatus', get cols() { return PSTAT; } } },
    credits: { modes: [L, G, C] },
    recurring: { modes: [L, G, C] },
    leads: { modes: [['board', 'Board'], L, G], pref: 'leadView', def: 'board', key: () => 'leads:' + modeOf(PAGES.leads, 'leads'),          // the board is drawn by leads.js
      hide: { get list() { return ['Contact', 'Company', 'Tags', 'Added', ...CFIELDS.map(f => f.label), ...(innerWidth < 1360 ? ['Source', 'Expected close'] : []), ...(innerWidth < 1160 ? ['Phone'] : [])]; } } },
  };
  const narrow = () => matchMedia('(max-width:640px)').matches;
  const prefName = (P, page) => P.pref || 'view:' + (P.key ? P.key() : page);
  const modeOf = (P, page) => { const s = getPref(prefName(P, page), ''); return P.modes.some(m => m[0] === s) ? s : P.def || (narrow() && P.modes.some(m => m[0] === 'cards') ? 'cards' : 'list'); };
  window.vwMode = (pref, def = 'list') => getPref(pref, '') || (narrow() && def === 'list' ? 'cards' : def);   // used by the Projects screen's own switcher

  /* ---------- helpers ---------- */
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parseIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const plusDays = (s, n) => { const d = parseIso(s); d.setDate(d.getDate() + n); return iso(d); };
  const mondayOf = s => plusDays(s, -((parseIso(s).getDay() + 6) % 7));
  const loc = () => (typeof S !== 'undefined' && S.default_locale) || undefined;
  const heads = tbl => [...tbl.tHead.rows[0].cells].map(th => ({ t: th.textContent.trim(), chk: !!th.querySelector('input'), only: th.dataset.only || '' }));      // only: the views besides List and Grid that show this column
  const bodyRows = tbl => [...tbl.tBodies[0].rows];

  /* ---------- sorting ---------- */
  const num = s => {
    const t = s.replace(/[^\d.,\-−]/g, '').replace('−', '-'); if (!/\d/.test(t)) return NaN;
    const m = t.match(/[.,](\d{1,2})$/), frac = m ? m[1] : '', int = (m ? t.slice(0, -m[0].length) : t).replace(/[.,]/g, '');
    return parseFloat(int + (frac ? '.' + frac : ''));
  };
  const asDate = s => {
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
    m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
    if (m) { let [a, b] = [+m[1], +m[2]]; const us = a <= 12 && (b > 12 || (b <= 12 && /^en-US/.test(loc() || 'en-US'))); const [mo, d] = us ? [a, b] : [b, a]; return Date.UTC(+m[3], mo - 1, d); }
    if (/[A-Za-z]{3}/.test(s) && /\d{4}/.test(s)) { const t = Date.parse(s); if (!isNaN(t)) return t; }
    return NaN;
  };
  const sortKey = td => {
    const s = (td?.dataset.sort ?? td?.textContent ?? '').trim();
    if (!s || s === '—' || s === '-') return { empty: true };
    const d = asDate(s); if (!isNaN(d)) return { n: d };
    if (!/\p{L}/u.test(s) || /^[A-Z]{3}\s?[\d.,\s]+$/.test(s)) { const n = num(s); if (!isNaN(n)) return { n }; }
    return { s };
  };
  function wireSort(tbl, key) {
    const ths = [...tbl.tHead.rows[0].cells], tb = tbl.tBodies[0], rows = bodyRows(tbl);
    rows.forEach((r, i) => r.dataset.i = i);
    const sortable = ths.map((th, i) => th.textContent.trim() && !th.querySelector('input') ? i : -1).filter(i => i >= 0);
    for (const i of sortable) {
      const th = ths[i]; th.classList.add('sortable'); th.tabIndex = 0; th.setAttribute('aria-sort', 'none');
      const go = () => {
        const next = { none: 'ascending', ascending: 'descending', descending: 'none' }[th.getAttribute('aria-sort')];
        sortable.forEach(j => ths[j].setAttribute('aria-sort', 'none')); th.setAttribute('aria-sort', next);
        const keyed = bodyRows(tbl).map(r => ({ r, k: sortKey(r.cells[i]), i: +r.dataset.i })), dir = next === 'descending' ? -1 : 1;
        keyed.sort((a, b) => {
          if (next === 'none') return a.i - b.i;
          if (a.k.empty || b.k.empty) return a.k.empty === b.k.empty ? a.i - b.i : a.k.empty ? 1 : -1;          // blanks always last
          const c = a.k.n !== undefined && b.k.n !== undefined ? a.k.n - b.k.n : String(a.k.s ?? a.k.n).localeCompare(String(b.k.s ?? b.k.n), undefined, { numeric: true, sensitivity: 'base' });
          return c * dir || a.i - b.i;
        });
        tb.append(...keyed.map(x => x.r));
        if (key) setPref('sort:' + key, next === 'none' ? '' : JSON.stringify({ col: th.textContent.trim(), dir: next }));   // remembered for next time
        document.dispatchEvent(new CustomEvent('crm:sorted', { detail: { col: th.textContent.trim(), dir: next } }));
      };
      th.onclick = go; th.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
    }
    let saved = null; try { saved = key && JSON.parse(getPref('sort:' + key, '') || 'null'); } catch { saved = null; }
    const th = saved && sortable.map(i => ths[i]).find(t => t.textContent.trim() === saved.col);
    if (th) for (let n = 0; n < 2 && th.getAttribute('aria-sort') !== saved.dir; n++) th.click();
  }

  /* ---------- column chooser ---------- */
  function colPicker(bar, tbl, key, def = []) {          // def: columns that start out hidden
    const H = heads(tbl), opts = H.map((h, i) => ({ n: h.t, i })).filter(o => o.n && !H[o.i].chk);
    if (opts.length < 5) return;
    const pk = 'cols:' + key; let hidden; try { hidden = JSON.parse(getPref(pk, '') || JSON.stringify(def)); } catch { hidden = []; }
    const apply = () => {
      const off = new Set(opts.filter(o => hidden.includes(o.n) && o !== opts[0]).map(o => o.i));
      for (const r of [...tbl.tHead.rows, ...bodyRows(tbl)]) [...r.cells].forEach((c, i) => c.style.display = off.has(i) ? 'none' : '');
    };
    const d = document.createElement('details'); d.className = 'colpick';
    d.innerHTML = `<summary class="btn" aria-label="Choose columns">Columns</summary><div class="pop">${opts.map((o, k) => `<label class="chk"><input type="checkbox" data-c="${k}" ${hidden.includes(o.n) && k ? '' : 'checked'} ${k ? '' : 'disabled'}> ${esc(o.n)}</label>`).join('')}<button type="button" class="btn sm" data-reset>Show all</button></div>`;
    d.onchange = e => { const k = e.target.dataset.c; if (k === undefined) return; const n = opts[+k].n; hidden = e.target.checked ? hidden.filter(x => x !== n) : [...hidden, n]; setPref(pk, JSON.stringify(hidden)); apply(); };
    d.querySelector('[data-reset]').onclick = () => { hidden = []; setPref(pk, '[]'); d.querySelectorAll('input[data-c]').forEach(x => x.checked = true); apply(); };
    d.dataset.shut = '';
    bar.insertBefore(d, bar.querySelector(':scope > .mkbtns') || bar.querySelector(':scope > .btn.primary') || null); apply();
  }

  /* ---------- density (Compact / Standard / Cozy, like Outlook) and the grid ---------- */
  const DENS = [['compact', 'Compact'], ['standard', 'Standard'], ['cozy', 'Cozy']];
  const density = () => { const d = getPref('density', 'standard'); return DENS.some(x => x[0] === d) ? d : 'standard'; };
  const applyDensity = () => { const m = document.getElementById('main'); if (m) DENS.forEach(([k]) => m.classList.toggle('dens-' + k, density() === k)); };
  function densityPicker(bar) {
    const d = document.createElement('details'); d.className = 'colpick denspick';
    d.innerHTML = `<summary class="btn" aria-label="Row density">Density</summary><div class="pop" role="radiogroup" aria-label="Row density">${DENS.map(([k, l]) => `<label class="chk"><input type="radio" name="dens" value="${k}" ${density() === k ? 'checked' : ''}> ${l}</label>`).join('')}</div>`;
    d.onchange = e => { if (e.target.name !== 'dens') return; setPref('density', e.target.value); applyDensity(); };
    d.dataset.shut = '';
    bar.insertBefore(d, bar.querySelector(':scope > .colpick') || bar.querySelector(':scope > .mkbtns') || bar.querySelector(':scope > .btn.primary') || null);
  }
  function toGrid(tbl, key) {           // spreadsheet-style: gridlines, sticky header and first column, one line per cell, columns you can widen by dragging
    const wrap = document.createElement('div'); wrap.className = 'gridwrap'; tbl.before(wrap); wrap.append(tbl); tbl.classList.add('sheetgrid');
    if (tbl.tHead.rows[0].cells[0]?.querySelector('input')) {       // a tick-box column: keep the record's name pinned beside it too
      tbl.classList.add('pick1');
      const pin = () => { const w = tbl.tHead.rows[0].cells[0].getBoundingClientRect().width; for (const r of [...tbl.tHead.rows, ...bodyRows(tbl)]) if (r.cells[1]) r.cells[1].style.left = w + 'px'; };
      requestAnimationFrame(pin);
    }
    const pk = 'gridw:' + key; let w; try { w = JSON.parse(getPref(pk, '{}')); } catch { w = {}; }
    for (const tr of bodyRows(tbl)) for (const td of tr.cells) { const t = td.textContent.trim(); if (t && !td.title) td.title = t; }
    [...tbl.tHead.rows[0].cells].forEach(th => {
      const name = th.textContent.trim(); if (!name || th.querySelector('input')) return;
      if (w[name]) th.style.width = th.style.minWidth = th.style.maxWidth = w[name] + 'px';
      const h = document.createElement('span'); h.className = 'gres'; h.setAttribute('aria-hidden', 'true'); h.title = 'Drag to widen · double-click to reset'; th.append(h);
      h.onclick = e => e.stopPropagation();               // not a sort click
      h.ondblclick = e => { e.stopPropagation(); delete w[name]; setPref(pk, JSON.stringify(w)); th.style.width = th.style.minWidth = th.style.maxWidth = ''; };
      h.onpointerdown = e => {
        e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId);
        const x0 = e.clientX, w0 = th.getBoundingClientRect().width;
        h.onpointermove = ev => { const nw = Math.max(48, Math.min(800, Math.round(w0 + ev.clientX - x0))); th.style.width = th.style.minWidth = th.style.maxWidth = nw + 'px'; w[name] = nw; };
        h.onpointerup = () => { h.onpointermove = h.onpointerup = null; setPref(pk, JSON.stringify(w)); };
      };
    });
  }

  /* ---------- cards and boards (re-presenting the rendered table) ---------- */
  function cardHtml(tr, H, pi, skip = -1, cfg = null) {          // cfg: the board's settings, on a board
    const c = [...tr.cells], fields = [], acts = [];
    c.forEach((td, i) => {
      if (i === pi || H[i].chk || i === skip || (H[i].only && !H[i].only.includes(cfg ? 'board' : 'cards'))) return;
      if (!H[i].t && cfg?.move) return;
      if (!H[i].t) { if (td.textContent.trim()) acts.push(td.innerHTML); return; }
      const txt = td.textContent.trim(); if (!txt || txt === '—') return;
      fields.push(td.querySelector('.badge') ? `<div class="vf vb">${td.innerHTML}</div>` : `<div class="vf"><span class="vl">${esc(H[i].t)}</span><span class="vv">${td.innerHTML}</span></div>`);
    });
    const href = tr.dataset.href;
    return `<div class="vcard ${esc(tr.className)}" ${tr.dataset.letter ? `data-letter="${esc(tr.dataset.letter)}"` : ''} ${href ? `data-href="${esc(href)}" tabindex="0" role="link"` : ''} ${tr.dataset.id ? `data-id="${esc(tr.dataset.id)}"` : ''} ${tr.dataset.st ? `data-st="${esc(tr.dataset.st)}"` : ''} ${tr.dataset.s ? `data-s="${esc(tr.dataset.s)}"` : ''}><div class="vt">${c[pi].innerHTML}</div>${fields.join('')}${!acts.length ? '' : matchMedia('(max-width:700px)').matches ? `<details class="rowmenu vmore" data-shut><summary aria-label="Actions" title="Actions">⋯</summary><div class="pop" role="menu">${acts.join('').replace(/class="btn sm/g, 'role="menuitem" class="mi')}</div></details>` : `<div class="vact">${acts.join('')}</div>`}</div>`;
  }
  function toCards(tbl) {
    const H = heads(tbl), pi = H.findIndex(h => h.t && !h.chk);
    tbl.outerHTML = `<div class="vcards">${bodyRows(tbl).map(tr => window.cardFor?.(tr) || cardHtml(tr, H, pi)).join('')}</div>`;
  }
  function toBoard(tbl, cfg) {
    const H = heads(tbl), pi = H.findIndex(h => h.t && !h.chk), si = H.findIndex(h => h.t === 'Status');
    if (si < 0) return toCards(tbl);
    const cols = cfg.cols.map(([k, l]) => ({ k, l, h: [] })), edit = cfg.move && can('contacts', 'edit'), other = { k: 'other', l: 'Other', h: [] };
    for (const tr of bodyRows(tbl)) {
      const b = tr.cells[si].querySelector('.badge'), st = cfg.move ? tr.dataset.st : b ? (b.classList[1] || '') : '', key = cfg.map ? cfg.map(st) : st;
      (cols.find(c => c.k === key) || other).h.push(!cfg.move ? cardHtml(tr, H, pi, si) : cardHtml(tr, H, pi, si, cfg).replace('<div class="vcard', `<div ${edit ? 'draggable="true" ' : ''}class="vcard`).replace(/<\/div>$/, edit ? `<select class="mv" data-mv aria-label="Status">${cfg.cols.map(([k, l]) => `<option value="${k}" ${k === st ? 'selected' : ''}>${k === st ? '' : 'Move to '}${esc(l)}</option>`).join('')}</select></div>` : '</div>'));
    }
    const all = other.h.length ? [...cols, other] : cols;
    tbl.outerHTML = `<div class="board vb${cfg.move ? ' mvb' : ''}" style="--n:${all.length}">${all.map(c => `<section class="col" data-col="${esc(c.k)}" aria-label="${esc(c.l)}"><h3>${esc(c.l)} <span class="muted">${c.h.length}</span></h3>${c.h.join('') || '<p class="muted empty-col">Nothing here</p>'}</section>`).join('')}</div>${cfg.move ? edit ? '<p class="muted">Drag a card to another column, or use the menu on the card.</p>' : '' : '<p class="muted">Open an item to change its status.</p>'}`;
  }

  /* ---------- weekly timesheet ---------- */
  let wkStart = null;
  async function weekView(m, bar, key) {
    m.querySelector('#timeFilt')?.remove(); m.querySelector(':scope > p.muted')?.remove(); (m.querySelector(':scope > table') || m.querySelector(':scope > .empty'))?.remove();
    const box = document.createElement('div'); box.className = 'wkgrid'; m.append(box); box.innerHTML = '<p class="muted">Loading…</p>';
    wkStart ||= mondayOf(today());
    const [entries, projects] = await Promise.all([get('/time'), get('/projects')]);
    if (!box.isConnected) return;
    const edit = can('time', 'edit');
    const days = () => Array.from({ length: 7 }, (_, i) => plusDays(wkStart, i));
    const sum = (p, d) => +entries.filter(e => e.project_id === p && e.date === d).reduce((n, e) => n + e.hours, 0).toFixed(2);
    const fmt = n => n ? String(+n.toFixed(2)) : '';
    const draw = () => {
      const ds = days(), t = today();
      const rows = projects.filter(p => p.status === 'active' || ds.some(d => sum(p.id, d)));
      box.innerHTML = `<div class="wknav"><button class="btn sm" data-wk="-7" aria-label="Previous week">‹</button><b>${esc(fdate(ds[0], loc()))} – ${esc(fdate(ds[6], loc()))}</b><button class="btn sm" data-wk="7" aria-label="Next week">›</button><button class="btn sm" data-wk="0">This week</button></div>
      ${rows.length ? `<table class="wk"><thead><tr><th>Project</th>${ds.map(d => `<th class="${d === t ? 'today' : ''}">${esc(parseIso(d).toLocaleDateString(loc(), { weekday: 'short' }))}<br><span class="muted">${parseIso(d).getDate()}</span></th>`).join('')}<th>Total</th></tr></thead>
      <tbody>${rows.map(p => `<tr><td><b>${esc(p.name)}</b><br><span class="muted">${esc(name(p))}</span></td>${ds.map(d => {
        const here = entries.filter(e => e.project_id === p.id && e.date === d), ro = !edit || here.length > 1 || here.some(e => e.billed_invoice_id);
        return `<td class="${d === t ? 'today' : ''}"><input type="number" class="wkin" min="0" max="24" step="0.25" inputmode="decimal" data-p="${p.id}" data-d="${d}" value="${fmt(sum(p.id, d))}" ${ro ? `readonly tabindex="-1" title="${here.some(e => e.billed_invoice_id) ? 'Billed on an invoice' : here.length > 1 ? here.length + ' entries: edit them in the List view' : 'View only'}"` : ''} aria-label="${esc(p.name)}, ${esc(d)}, hours"></td>`;
      }).join('')}<td class="r" data-rt="${p.id}"></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>Total</td>${ds.map(d => `<td data-ct="${d}"></td>`).join('')}<td class="r" data-gt></td></tr></tfoot></table>${edit ? '<p class="muted">Type hours into a day and press Tab. Clear a box to remove that entry.</p>' : ''}` : '<div class="empty">No active projects yet. Create a project first, then log hours here.</div>'}`;
      totals();
    };
    const totals = () => {
      const ds = days(); let g = 0;
      box.querySelectorAll('[data-rt]').forEach(td => { const v = ds.reduce((n, d) => n + sum(+td.dataset.rt, d), 0); td.textContent = fmt(v); });
      box.querySelectorAll('[data-ct]').forEach(td => { const v = projects.reduce((n, p) => n + sum(p.id, td.dataset.ct), 0); td.textContent = fmt(v); g += v; });
      const gt = box.querySelector('[data-gt]'); if (gt) gt.textContent = fmt(g);
    };
    box.onclick = e => { const b = e.target.closest('[data-wk]'); if (!b) return; wkStart = +b.dataset.wk ? plusDays(wkStart, +b.dataset.wk) : mondayOf(today()); draw(); };
    box.onchange = guard(async e => {
      const i = e.target.closest('.wkin'); if (!i || i.readOnly) return;
      const p = +i.dataset.p, d = i.dataset.d, v = Math.min(24, Math.max(0, +i.value || 0)), cur = entries.filter(x => x.project_id === p && x.date === d), old = sum(p, d);
      if (v === old) { i.value = fmt(v); return; }
      try {
        if (!cur.length) { const r = await post('/time_entries', { project_id: p, date: d, hours: v, description: '' }); entries.push({ id: r.id, project_id: p, date: d, hours: v, billed_invoice_id: null }); }
        else if (v > 0) { await put('/time_entries/' + cur[0].id, { hours: v }); cur[0].hours = v; }
        else { await del('/time_entries/' + cur[0].id); entries.splice(entries.indexOf(cur[0]), 1); }
        i.value = fmt(v); totals(); i.classList.add('saved'); setTimeout(() => i.classList.remove('saved'), 900);
      } catch (err) { i.value = fmt(old); toast(err.message || 'Could not save', true); }
    });
    draw();
  }

  /* ---------- expenses by category ---------- */
  async function categoryView(m, bar, key) {
    (m.querySelector(':scope > table') || m.querySelector(':scope > .empty'))?.remove();
    const box = document.createElement('div'); box.className = 'catview'; m.append(box);
    const all = await get('/expenses'); if (!box.isConnected) return;
    const q = (qs().get('q') || '').toLowerCase(), yr = new Date().getFullYear();
    const draw = () => {
      const per = getPref('catPeriod', 'this'), from = per === 'this' ? yr + '-01-01' : per === 'last' ? (yr - 1) + '-01-01' : '', to = per === 'last' ? yr + '-01-01' : '9999';
      const rows = all.filter(e => (!q || [e.vendor, e.notes, e.category].some(v => String(v || '').toLowerCase().includes(q))) && e.date >= from && e.date < to);
      const byCur = {};
      for (const e of rows) { const c = (byCur[e.currency] ??= {}), k = e.category || 'Uncategorised'; (c[k] ??= { n: 0, t: 0 }); c[k].n++; c[k].t += e.amount; }
      box.innerHTML = `<div class="filt"><label>Period <select class="catper" aria-label="Period">${[['this', 'This year (' + yr + ')'], ['last', 'Last year (' + (yr - 1) + ')'], ['all', 'All time']].map(([k, l]) => `<option value="${k}" ${k === per ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
      ${Object.entries(byCur).map(([cur, cats]) => { const list = Object.entries(cats).sort((a, b) => b[1].t - a[1].t), tot = list.reduce((n, [, v]) => n + v.t, 0);
        return `<h2>${esc(cur)} <span class="muted">${money(tot, cur)}</span></h2><table class="cat"><thead><tr><th>Category</th><th class="r">Items</th><th class="r">Total</th><th>Share</th></tr></thead><tbody>${list.map(([k, v]) => `<tr ${k === 'Uncategorised' ? '' : `data-cat="${esc(k)}" class="clk"`}><td><b>${esc(k)}</b></td><td class="r">${v.n}</td><td class="r">${money(v.t, cur)}</td><td><span class="sbar" style="width:${Math.max(2, Math.round(v.t / tot * 100))}px"></span> ${Math.round(v.t / tot * 100)}%</td></tr>`).join('')}</tbody></table>`; }).join('') || '<div class="empty">No expenses in this period</div>'}
      ${Object.keys(byCur).length ? '<p class="muted">Choose a category to see its expenses.</p>' : ''}`;
    };
    box.onchange = e => { if (e.target.classList.contains('catper')) { setPref('catPeriod', e.target.value); draw(); } };
    box.onclick = e => { const tr = e.target.closest('[data-cat]'); if (tr) { setPref(prefName(PAGES.expenses, 'expenses'), 'list'); location.hash = '#/expenses?q=' + encodeURIComponent(tr.dataset.cat); } };
    draw();
  }

  /* ---------- follow-ups calendar ---------- */
  let calMonth = null;
  async function calendarView(m, bar) {
    let el = bar.nextElementSibling; while (el) { const nx = el.nextElementSibling; el.remove(); el = nx; }
    const box = document.createElement('div'); box.className = 'calview'; m.append(box);
    const r = await get('/tasks'); if (!box.isConnected) return;
    calMonth ||= today().slice(0, 7) + '-01';
    const draw = () => {
      const first = parseIso(calMonth), start = mondayOf(calMonth), t = today(), month = calMonth.slice(0, 7);
      const weeks = Math.ceil(((first.getDay() + 6) % 7 + new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()) / 7);
      const dated = r.rows.filter(x => x.due_date), undated = r.rows.filter(x => !x.due_date);
      const mon = mondayOf('2024-01-01');
      box.innerHTML = `<div class="wknav"><button class="btn sm" data-cal="-1" aria-label="Previous month">‹</button><b>${esc(first.toLocaleDateString(loc(), { month: 'long', year: 'numeric' }))}</b><button class="btn sm" data-cal="1" aria-label="Next month">›</button><button class="btn sm" data-cal="0">Today</button></div>
      <div class="cal" role="grid">${Array.from({ length: 7 }, (_, i) => `<div class="dh" role="columnheader">${esc(parseIso(plusDays(mon, i)).toLocaleDateString(loc(), { weekday: 'short' }))}</div>`).join('')}${Array.from({ length: weeks * 7 }, (_, i) => {
        const d = plusDays(start, i), ts = dated.filter(x => x.due_date === d);
        return `<div class="d ${d.slice(0, 7) !== month ? 'off' : ''} ${d === t ? 'today' : ''}" role="gridcell"><span class="n">${parseIso(d).getDate()}</span>${ts.map(x => `<a class="cchip ${x.bucket === 'overdue' ? 'overdue' : ''}" href="${esc(x.href)}" title="${esc(RT.plain(x.text))}">${esc(cutText(x.text, 40))}</a>`).join('')}</div>`;
      }).join('')}</div>
      ${undated.length ? `<h2>No date <span class="muted">${undated.length}</span></h2><div class="card">${undated.map(x => `<div class="task"><span><b>${esc(cutText(x.text, 90))}</b><br><a href="${esc(x.href)}">${esc(x.about)}</a></span></div>`).join('')}</div>` : ''}${!r.rows.length ? '<div class="empty">All clear. Nothing to follow up.</div>' : ''}`;
    };
    box.onclick = e => { const b = e.target.closest('[data-cal]'); if (!b) return; const n = +b.dataset.cal, d = parseIso(calMonth); calMonth = n ? iso(new Date(d.getFullYear(), d.getMonth() + n, 1)) : today().slice(0, 7) + '-01'; draw(); };
    draw();
  }

  /* ---------- wiring ---------- */
  function enhance() {
    const m = document.getElementById('main'); if (!m) return;
    const bar = m.querySelector('.bar'); if (!bar || bar.dataset.vw) return;
    const mm = location.hash.match(/^#\/(contacts|projects|invoices|quotes|time|expenses|tasks|products|prospects|credits|recurring|leads)(?:\?|$)/); if (!mm) return;
    const page = mm[1], P = PAGES[page];
    if (page === 'tasks' && qs().get('f') === 'done') return;
    bar.dataset.vw = '1';
    const pref = prefName(P, page), mode = modeOf(P, page), h1 = bar.querySelector('h1');
    const colKey = (P.key ? P.key() : page) + (page === 'contacts' && mode === 'grid' ? ':grid' : '');       // Grid keeps its own choice of columns
    window.vwCurrent = { page, key: colKey, pref, mode, modes: P.modes.map(x => x[0]), cols: JSON.stringify(P.hide?.[mode] || []) };    // read by saved views (listtools.js)
    if (!P.own && h1) {
      h1.insertAdjacentHTML('afterend', `<div class="seg" role="group" aria-label="View">${P.modes.map(([k, l]) => `<button type="button" data-v="${k}" class="${k === mode ? 'on' : ''}" aria-pressed="${k === mode}">${l}</button>`).join('')}</div>`);
      bar.querySelector('.seg[aria-label="View"]').onclick = e => { const b = e.target.closest('button[data-v]'); if (b && b.dataset.v !== mode) { setPref(pref, b.dataset.v); route(); } };
    }
    applyDensity();
    const tbl = m.querySelector(':scope > table'), key = P.key ? P.key() : page;
    if (mode === 'list' || mode === 'grid' || P.own) densityPicker(bar);
    const fail = err => { if (!(err && err.stale)) console.error('view', page, mode, err); };   // a newer screen replaced this one: nothing went wrong
    if (mode === 'week') weekView(m, bar, key).catch(fail);
    else if (mode === 'categories') categoryView(m, bar, key).catch(fail);
    else if (mode === 'calendar') calendarView(m, bar).catch(fail);
    else if (!tbl) return;
    else if (mode === 'cards') toCards(tbl);
    else if (mode === 'board' && P.board) toBoard(tbl, P.board);
    else if (mode === 'list') { wireSort(tbl, key); colPicker(bar, tbl, key, P.hide?.list); }
    else if (mode === 'grid') { wireSort(tbl, key); colPicker(bar, tbl, colKey); toGrid(tbl, key); }
    if (page === 'products' && mode === 'cards') m.querySelector('#pq')?.dispatchEvent(new Event('input'));   // keep the search box working on cards
  }
  applyDensity();                                    // the chosen density applies to every table in the app
  document.addEventListener('keydown', e => { const c = e.target.closest?.('.vcard[data-href]'); if (c && e.key === 'Enter' && e.target === c) location.hash = c.dataset.href; });
  const main = document.getElementById('main');
  if (main) new MutationObserver(() => { try { enhance(); } catch (err) { console.error('views', err); } }).observe(main, { childList: true });
})();
