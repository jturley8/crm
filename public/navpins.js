/* Pinned pages: the pages you use most, at the top of the sidebar.
   Choose them with "Pin pages" (or Edit beside "Pinned"). Kept on this device, like the company you last picked. */
(() => {
  'use strict';
  const nav = document.getElementById('nav'); if (!nav) return;
  const KEY = 'navPins';
  const read = () => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.filter(h => typeof h === 'string') : []; } catch { return []; } };
  const write = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch { } };
  // every page in the sidebar, in sidebar order (not the pinned copies)
  const pages = () => [...nav.querySelectorAll('a[href^="#/"]:not(.pin)')];
  const label = a => [...a.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim();
  const box = document.createElement('div'); box.id = 'pinBox';
  const first = nav.querySelector('a[href="#/"]'); if (!first) return;
  nav.insertBefore(box, first);
  function draw() {
    const pins = read(), byHref = new Map(pages().map(a => [a.getAttribute('href'), a]));
    const shown = pins.filter(h => byHref.has(h));
    box.innerHTML = shown.length
      ? '<div class="pinhead"><span>Pinned</span><button type="button" class="pinedit" aria-label="Choose pinned pages">Edit</button></div>'
      : '<button type="button" class="pinadd pinedit">+ Pin pages</button>';
    for (const h of shown) {
      const src = byHref.get(h), a = document.createElement('a');
      a.href = h; a.className = 'pin'; a.textContent = label(src);
      a.classList.toggle('hidden', src.classList.contains('hidden'));   // follows permissions and the simple-menu setting
      a.classList.toggle('on', src.classList.contains('on'));
      box.append(a);
    }
    box.querySelector('.pinedit').onclick = edit;
  }
  async function edit() {
    if (typeof modal !== 'function') return;
    const list = pages().filter(a => !a.classList.contains('hidden')), pins = new Set(read());
    const fields = [{ type: 'note', html: 'Pinned pages sit at the top of the menu on this device.' }]
      .concat(list.map((a, i) => ({ name: 'p' + i, label: label(a), type: 'checkbox' })));
    const vals = Object.fromEntries(list.map((a, i) => ['p' + i, pins.has(a.getAttribute('href')) ? 1 : 0]));
    const v = await modal('Pinned pages', fields, vals, { submit: 'Save' });
    if (!v) return;
    write(list.filter((a, i) => +v['p' + i]).map(a => a.getAttribute('href')));
    draw();
  }
  draw();
  // keep the copies in step: the current page, and pages that permissions hide or show
  let q = 0; const soon = () => { if (!q) q = requestAnimationFrame(() => { q = 0; for (const p of box.querySelectorAll('a.pin')) { const s = nav.querySelector(`a[href="${p.getAttribute('href')}"]:not(.pin)`); if (s) { p.classList.toggle('on', s.classList.contains('on')); p.classList.toggle('hidden', s.classList.contains('hidden')); } } }); };
  new MutationObserver(soon).observe(nav, { subtree: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('storage', e => { if (e.key === KEY) draw(); });
})();
