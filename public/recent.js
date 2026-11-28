/* Recently viewed records: the people, organizations, leads, projects, invoices, quotes and credit notes you open are remembered
   (in this browser, per signed-in person) and offered in the command palette and when you click into the empty search box. */
(() => {
  'use strict';
  const main = document.getElementById('main'); if (!main) return;
  const KIND = { contact: 'Person', organization: 'Organization', deal: 'Lead', project: 'Project', invoice: 'Invoice', quote: 'Quote', credit: 'Credit note' };
  const RE = /^#\/(contact|organization|deal|project|invoice|quote|credit)\/(\d+)$/;
  const key = () => 'recent:' + ((typeof ME !== 'undefined' && ME && ME.id) || 0);
  const load = () => { try { const a = JSON.parse(localStorage.getItem(key()) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  const save = a => { try { localStorage.setItem(key(), JSON.stringify(a.slice(0, 12))); } catch { /* not kept */ } };
  window.recentItems = () => load().filter(x => x.href !== location.hash);
  function record() {
    const m = location.hash.match(RE); if (!m) return;
    const h1 = main.querySelector('.bar h1');
    if (!h1) { if (main.querySelector('.empty') && /not found/i.test(main.textContent)) save(load().filter(x => x.href !== location.hash)); return; }
    const c = h1.cloneNode(true); c.querySelectorAll('.badge, .stepper, button, small').forEach(x => x.remove());
    const label = c.textContent.replace(/\s+/g, ' ').trim().slice(0, 120); if (!label) return;
    save([{ href: location.hash, label, type: KIND[m[1]] }, ...load().filter(x => x.href !== location.hash)]);
  }
  let t; new MutationObserver(() => { clearTimeout(t); t = setTimeout(record, 150); }).observe(main, { childList: true });
  // the empty search box shows them
  const box = document.querySelector('#search'), out = document.querySelector('#results');
  if (box && out) box.addEventListener('focus', () => {
    if (box.value.trim()) return; const r = window.recentItems(); if (!r.length) return;
    out.innerHTML = `<div class="rhead muted">Recently viewed</div>` + r.slice(0, 8).map(x => `<a href="${esc(x.href)}"><b class="t">${esc(x.type)}</b>${esc(x.label)}</a>`).join('');
    out.classList.remove('hidden');
  });
})();
