/* One tidy toolbar on every list (like HubSpot, Pipedrive and Attio):
     title row:   Page title  [pages] [Search] [filters] .... [secondary] [+ New]
     tab row:     [All 12 | Draft 3 | …] or a short summary . [View ▾] [More ▾]
   On a phone the title row keeps the title, + New and Search; one button opens the filters, View and More.
   View holds the layout (List / Grid / Cards / Board…), saved views, density and columns. More holds exports, duplicates,
   imports and other occasional actions. Runs after views.js and listtools.js have added their controls, and only moves
   elements (so every button keeps working). Also: columns that are empty in every row are hidden, and a row's text
   actions ("edit · files · ×") become one ⋯ menu. */
(() => {
  'use strict';
  const main = document.getElementById('main'); if (!main) return;
  const LISTS = /^#\/(contacts|projects|invoices|quotes|time|expenses|tasks|products|prospects|credits|recurring|leads|emails)(?:\?|$)/;
  const isPrimary = el => el.matches('.btn.primary, a.btn.primary, .mkbtns, [data-keep]');
  const menu = (cls, label) => {
    const d = document.createElement('details'); d.className = 'menu tbmenu ' + cls;
    d.innerHTML = `<summary class="btn">${label}</summary><div class="pop" role="menu"></div>`;
    d.dataset.shut = '';
    return d;
  };
  const keepOpen = det => { if (det.dataset.ko) return; det.dataset.ko = '1'; det.open = true; det.addEventListener('toggle', () => { if (!det.open && det.closest('.viewmenu')) det.open = true; }); };

  function tidy() {
    if (!LISTS.test(location.hash)) return;
    const bar = main.querySelector(':scope > .bar'); if (!bar) return;
    let T = bar._tb;
    if (!T) {                                         // first time: build the toolbar row and its two menus
      const row = document.createElement('div'); row.className = 'tbrow';
      const view = menu('viewmenu', 'View'), more = menu('moremenu', 'More'), spacer = document.createElement('span'); spacer.className = 'grow';
      const tabs = document.createElement('div'); tabs.className = 'tabrow'; const gap = document.createElement('span'); gap.className = 'grow'; tabs.append(gap, view, more);
      const opt = document.createElement('button'); opt.type = 'button'; opt.className = 'btn tbopt'; opt.setAttribute('aria-label', 'Filters and view'); opt.setAttribute('aria-expanded', 'false'); opt.title = 'Filters and view';
      opt.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/></svg>';
      opt.onclick = () => { const on = bar.classList.toggle('tbopen'); tabs.classList.toggle('tbopen', on); opt.setAttribute('aria-expanded', String(on)); };
      row.append(spacer); bar.querySelector('h1').after(row, opt); bar.after(tabs); bar.classList.add('tbtitle');
      T = bar._tb = { row, tabs, gap, opt, spacer, view, more, vpop: view.querySelector('.pop'), mpop: more.querySelector('.pop'), secs: {} };
    }
    const sec = (key, title, el) => {
      let s = T.secs[key];
      if (!s) { s = T.secs[key] = document.createElement('div'); s.className = 'vmsec'; s.dataset.k = key; s.innerHTML = `<div class="vmh">${title}</div>`; }
      s.append(el);
      const order = ['layout', 'saved', 'dens', 'cols'];   // keep the sections in the same order whenever they arrive
      T.vpop.append(...order.map(k => T.secs[k]).filter(Boolean));
    };
    const toMore = el => {
      if (el.matches('details.menu')) { [...el.querySelectorAll(':scope > .pop > *')].forEach(toMore); el.remove(); return; }
      el.classList.remove('btn', 'sm'); el.classList.add('mi'); el.setAttribute('role', 'menuitem'); T.mpop.append(el);
    };
    for (const el of bar.querySelectorAll(':scope > .mkbtns > .btn:not(.primary)')) { toMore(el); T.mpop.prepend(el); }      // one main button; the other way to add something is first under More
    for (const el of [...bar.children]) {        // also catches controls added later (saved views arrive after a fetch)
      if (el.tagName === 'H1' || el === T.row || el === T.opt || isPrimary(el)) continue;
      if (el.matches('.ptabs')) continue;
      if (el.matches('.seg[aria-label="View"]')) sec('layout', 'Layout', el);
      else if (el.matches('details.svmenu')) { keepOpen(el); sec('saved', 'Saved views', el); }
      else if (el.matches('details.denspick')) { keepOpen(el); sec('dens', 'Row density', el); }
      else if (el.matches('details.colpick')) { keepOpen(el); sec('cols', 'Columns', el); }
      else if (el.matches('details.menu, .btn, a.btn, button')) toMore(el);
      else T.row.insertBefore(el, T.spacer);           // search, filters, tabs, tick-box filters
    }
    T.view.hidden = !T.vpop.children.length; T.more.hidden = !T.mpop.children.length;
    // the list's tabs, wherever the page drew them; with no tabs, its one-line summary sits there instead
    const fresh = [...main.querySelectorAll('.ptabs')].find(x => !T.tabs.contains(x)); if (fresh) { T.tabs.querySelector(':scope > .ptabs')?.remove(); T.tabs.prepend(fresh); }
    const sub = main.querySelector(':scope > .psub'); if (sub) { T.tabs.querySelector(':scope > .psub')?.remove(); T.tabs.insertBefore(sub, T.gap); }
    const hasTabs = !!T.tabs.querySelector(':scope > .ptabs'), line = T.tabs.querySelector(':scope > .psub'); if (line) line.hidden = hasTabs;
    T.tabs.hidden = !hasTabs && !line && T.view.hidden && T.more.hidden;
    T.row.hidden = T.row.children.length <= 1;
    const extra = [...T.row.children].some(x => x !== T.spacer && !x.matches('.seg, input') && !x.matches('form')) || !T.view.hidden || !T.more.hidden || !!T.row.querySelector('form details, form select') || !!bar.querySelector(':scope > [data-keep]:not(.primary)');
    T.opt.hidden = !extra; T.opt.classList.toggle('on', [...T.row.querySelectorAll('select')].some(x => x.value) || !!T.row.querySelector('.fcount, .lfn'));
    for (const el of [...bar.children]) if (el.matches('.btn.primary, a.btn.primary, .mkbtns') && el !== bar.lastElementChild) bar.append(el);   // primary action last
  }

  // a column with nothing in any row (all blank or "—") is hidden; the column chooser can't bring back what has nothing to show
  function hideEmptyCols() {
    if (!LISTS.test(location.hash)) return;
    for (const t of main.querySelectorAll(':scope > table, #leadBody > table')) {      // not in Grid, where you fill cells in place
      if (t.classList.contains('sheetgrid') || t.dataset.ec || !t.tHead || !t.tBodies[0]) continue; t.dataset.ec = '1';
      const rows = [...t.tBodies[0].rows]; if (!rows.length) continue;
      [...t.tHead.rows[0].cells].forEach((th, i) => {
        if (i < 2 || !th.textContent.trim() || th.querySelector('input')) return;
        const empty = rows.every(r => { const c = r.cells[i]; const x = c ? c.textContent.trim() : ''; return !x || x === '—' || x === '-'; });
        if (empty) { th.classList.add('ecol'); rows.forEach(r => r.cells[i] && r.cells[i].classList.add('ecol')); }
      });
    }
  }

  // "edit · files · ×" in the last cell of a row becomes a ⋯ menu
  function rowMenus() {
    if (!LISTS.test(location.hash)) return;
    for (const t of main.querySelectorAll(':scope > table, :scope > .gridwrap > table')) {
      if (t.dataset.rowmenus || !t.tHead || !t.tBodies[0]) continue; t.dataset.rowmenus = '1';
      const heads = [...t.tHead.rows[0].cells];
      heads.forEach((th, i) => {
        if (th.textContent.trim() || th.querySelector('input')) return;
        for (const r of t.tBodies[0].rows) {
          const c = r.cells[i]; if (!c) continue;
          const acts = [...c.querySelectorAll(':scope > a, :scope > button, :scope > .link, :scope > span[role=button]')];
          if (acts.length < 2) continue;
          const d = document.createElement('details'); d.className = 'rowmenu';
          d.innerHTML = '<summary aria-label="Actions" title="Actions">⋯</summary><div class="pop" role="menu"></div>';
          const pop = d.querySelector('.pop');
          for (const a of acts) {
            const txt = a.textContent.trim();
            if (/^[×✕x]$/i.test(txt)) { a.textContent = 'Delete'; a.classList.add('danger'); }
            else if (txt) a.textContent = txt[0].toUpperCase() + txt.slice(1);
            a.classList.remove('btn', 'sm'); a.classList.add('mi'); a.setAttribute('role', 'menuitem'); pop.append(a);
          }
          c.textContent = ''; c.append(d); c.classList.add('rmcell');
          d.dataset.shut = ''; pop.addEventListener('click', e => { if (e.target.closest('.mi')) d.open = false; });      // choosing something closes the menu
        }
      });
    }
  }

  let q = 0;
  const run = () => { q = 0; try { tidy(); hideEmptyCols(); rowMenus(); } catch (err) { console.error('toolbar', err); } };
  new MutationObserver(() => { if (!q) q = setTimeout(run, 0); }).observe(main, { childList: true, subtree: true });
})();
