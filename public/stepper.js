/* Previous / next on a record page. When you open a person, project, invoice, lead or quote from a list, the order of that list
   (with its search, filter and sort) is remembered for this browser tab, and the record's header gets "‹ 3 of 40 ›".
   The keys [ and ] do the same. Opening a record some other way (search, a link) falls back to the plain list. */
(() => {
  'use strict';
  const KIND = /^#\/(contact|organization|project|invoice|quote|deal)\/(\d+)$/;
  const API = { contact: '/contacts', organization: '/organizations', project: '/projects', invoice: '/invoices', deal: '/deals', quote: '/quotes' };
  const KEY = 'crm.steplist';
  const typing = el => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  const load = () => { try { return JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { return null; } };
  const save = v => { try { sessionStorage.setItem(KEY, JSON.stringify(v)); } catch { /* storage blocked: the buttons just do not appear */ } };
  const idsOnPage = main => {
    const found = []; let kind = '';
    for (const el of main.querySelectorAll('[data-href]')) {
      const m = String(el.dataset.href).match(KIND); if (!m) continue;
      if (!kind) kind = m[1]; if (m[1] !== kind) continue;
      if (!found.includes(+m[2])) found.push(+m[2]);
    }
    return { kind, ids: found };
  };
  let seq = 0;
  async function placeStepper(main, kind, id) {
    const bar = main.querySelector('.bar'); if (!bar || bar.dataset.step) return;
    bar.dataset.step = '1';
    const mine = ++seq;
    let list = load(); let ids = list && list.kind === kind ? list.ids : [];
    if (!ids.includes(id) && API[kind] && typeof get === 'function') {      // came from search or a link: use the plain list instead
      try { const r = await get(API[kind]); const rows = Array.isArray(r) ? r : (r && r.rows) || []; ids = rows.map(x => +x.id).filter(Boolean); save({ kind, ids }); } catch { return; }
    }
    if (mine !== seq || !document.contains(bar)) return;
    const i = ids.indexOf(id); if (i < 0 || ids.length < 2) return;
    const go = j => { if (j >= 0 && j < ids.length) location.hash = `#/${kind}/${ids[j]}`; };
    const el = document.createElement('div'); el.className = 'stepper'; el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Previous and next');
    el.innerHTML = `<button type="button" class="btn sm" data-s="-1" aria-label="Previous (key: [)" title="Previous  [" ${i === 0 ? 'disabled' : ''}>‹</button><span class="muted">${i + 1} of ${ids.length}</span><button type="button" class="btn sm" data-s="1" aria-label="Next (key: ])" title="Next  ]" ${i === ids.length - 1 ? 'disabled' : ''}>›</button>`;
    el.onclick = e => { const b = e.target.closest('button[data-s]'); if (b) go(i + +b.dataset.s); };
    bar.insertBefore(el, bar.firstChild);
    window.__stepGo = d => go(i + d);
  }
  function scan() {
    const main = document.getElementById('main'); if (!main) return;
    const m = location.hash.match(KIND);
    if (m) { placeStepper(main, m[1], +m[2]).catch(() => { }); return; }
    window.__stepGo = null;
    const { kind, ids } = idsOnPage(main); if (kind && ids.length) save({ kind, ids });
  }
  const main = document.getElementById('main');
  if (main) new MutationObserver(() => { try { scan(); } catch (e) { console.error('stepper', e); } }).observe(main, { childList: true, subtree: false });
  // list views are re-drawn in place when you sort or switch view, so watch the table too
  document.addEventListener('click', e => { if (e.target.closest('th, .seg button')) setTimeout(() => { try { scan(); } catch { /* ignore */ } }, 60); });
  document.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement) || !window.__stepGo) return;
    if (e.key === '[') { e.preventDefault(); window.__stepGo(-1); } else if (e.key === ']') { e.preventDefault(); window.__stepGo(1); }
  });
})();
