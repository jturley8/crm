/* Record pages (person, organization, project, lead, prospect), laid out like HubSpot and Attio:
     ‹ Contacts › Acme ...................................... ‹ 3 of 40 ›
     Name  [Client]                                  [Edit] [More ▾] [+ Invoice]
   - one main action, Edit, and everything occasional in More (statement, share, portal…)
   - previous / next moves up beside the breadcrumb
   - details cards hide empty fields; "Add website · Add tax ID" links open Edit instead
   - the note box is one line until you click into it
   Like toolbar.js it only moves existing elements, so every button keeps its handler. */
(() => {
  'use strict';
  const main = document.getElementById('main'); if (!main) return;
  const PAGES = /^#\/(contact|organization|project|deal|prospect)\/\d+/;
  const menu = () => {
    const d = document.createElement('details'); d.className = 'menu tbmenu moremenu recmore';
    d.innerHTML = '<summary class="btn">More</summary><div class="pop" role="menu"></div>';
    d.dataset.shut = '';
    return d;
  };
  function header() {
    const bar = main.querySelector(':scope > .bar'); if (!bar || !bar.querySelector(':scope > h1')) return;
    let more = bar._more;
    for (const el of [...bar.children]) {
      if (el.tagName === 'H1' || el === more) continue;
      if (el.classList.contains('stepper')) {                     // previous / next goes beside the breadcrumb
        const cr = main.querySelector(':scope > .crumbs');
        if (cr) { cr.append(el); cr.classList.add('withstep'); } continue;
      }
      if (el.matches('.btn.primary, a.btn.primary, #edit, [data-keep]')) continue;
      if (el.matches('.btn, a.btn, button, details.menu')) {
        if (!more) { more = bar._more = menu(); bar.append(more); }
        const pop = more.querySelector('.pop');
        if (el.matches('details.menu')) { [...el.querySelectorAll(':scope > .pop > *')].forEach(x => { x.classList.remove('btn', 'sm'); x.classList.add('mi'); pop.append(x); }); el.remove(); }
        else { el.classList.remove('btn', 'sm'); el.classList.add('mi'); el.setAttribute('role', 'menuitem'); pop.append(el); }
      }
    }
    const edit = bar.querySelector(':scope > #edit'), prim = [...bar.querySelectorAll(':scope > .btn.primary, :scope > a.btn.primary')];
    // order: Edit, More, main action. Move them only when they are out of order: moving an element counts as a change,
    // and this runs on every change, so re-appending ones already in place looped forever (about 1,600 times a second)
    // and swapped the buttons out between a mouse press and its release, so clicks never landed.
    const want = (more ? [edit, more] : []).filter(Boolean).concat(prim), tail = [...bar.children].slice(-want.length);
    if (want.some((el, i) => tail[i] !== el)) for (const el of want) bar.append(el);
    if (!bar.classList.contains('rechead')) bar.classList.add('rechead');
  }
  // empty fields in a details card: hidden, with "Add …" links (open Edit) instead
  function details() {
    const edit = main.querySelector(':scope > .bar #edit');
    for (const kv of main.querySelectorAll('.kv')) {
      if (kv.dataset.ef || kv.closest('#modalRoot, form')) continue; kv.dataset.ef = '1';
      const kids = [...kv.children], missing = [];
      for (let i = 0; i + 1 < kids.length; i += 2) {
        const k = kids[i], v = kids[i + 1];
        if (!v.textContent.trim() && !v.querySelector('img,input,select,button')) {
          const label = k.textContent.trim(); if (!label) continue;
          if (v.classList.contains('ie')) { k.classList.add('iehide'); v.classList.add('iehide'); missing.push([label, v, k]); }   // edited in place: the link opens it right there
          else { missing.push([label]); k.remove(); v.remove(); }
        }
      }
      if (missing.length && (edit || missing.some(m => m[1])) && !kv.closest('.empty')) {
        const p = document.createElement('p'); p.className = 'addfields';
        p.innerHTML = missing.map(([l], i) => `<button type="button" class="link" data-addf="${i}">${esc('Add ' + (/^[A-Z]{2}/.test(l) ? l : l[0].toLowerCase() + l.slice(1)))}</button>`).join('<span aria-hidden="true"> · </span>');
        p.onclick = e => { const b = e.target.closest('[data-addf]'); if (!b) return; const m = missing[+b.dataset.addf];
          if (m[1]) { m[1].classList.remove('iehide'); m[2].classList.remove('iehide'); (b.nextElementSibling || b.previousElementSibling)?.remove(); b.remove(); if (!p.querySelector('[data-addf]')) p.remove(); window.ieOpen(m[1]); } else if (edit) edit.click(); };
        kv.after(p);
      }
    }
  }
  // the note box opens when you click into it, and closes again when left empty
  function composers() {
    for (const f of main.querySelectorAll('form.composer')) {
      if (f.dataset.cc) continue; f.dataset.cc = '1'; f.classList.add('collapsed');
      const ta = f.querySelector('textarea'); if (!ta) continue;
      ta.setAttribute('rows', '1'); ta.placeholder = 'Add a note, log a call or set a follow-up…';
      f.addEventListener('focusin', () => f.classList.remove('collapsed'));
      f.addEventListener('focusout', () => setTimeout(() => {
        if (!f.contains(document.activeElement) && !ta.value.trim() && !(f.elements.due && f.elements.due.value)) f.classList.add('collapsed');
      }, 150));
    }
  }
  // a sent invoice has its own buttons; only previous / next moves up beside the breadcrumb, as on the other pages
  function invoiceStep() { const st = main.querySelector(':scope > .bar.rechead > .stepper'), cr = main.querySelector(':scope > .crumbs'); if (st && cr) { cr.append(st); cr.classList.add('withstep'); } }
  let q = 0;
  const run = () => { q = 0; try { if (/^#\/(invoice|quote)\/\d+/.test(location.hash)) invoiceStep(); if (PAGES.test(location.hash)) { header(); details(); } composers(); } catch (err) { console.error('records', err); } };
  new MutationObserver(() => { if (!q) q = setTimeout(run, 0); }).observe(main, { childList: true, subtree: true });
})();
