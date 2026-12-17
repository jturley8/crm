/* Labels that belong to their fields. Many screens put a <label> beside a field (in .field boxes) rather than around it,
   so screen readers didn't read it and clicking it didn't focus the field. Whenever a screen draws, each field with no
   name of its own is tied to the label beside it (or the heading just above it). */
(() => {
  'use strict';
  let n = 0, q = 0;
  const named = e => e.getAttribute('aria-label') || e.getAttribute('aria-labelledby') || e.closest('label') || (e.id && document.querySelector(`label[for="${CSS.escape(e.id)}"]`));
  const textOf = el => (el.firstChild && el.firstChild.nodeType === 3 ? el.firstChild.textContent : el.textContent).trim().replace(/\s*\(.*$/, '');
  function link(root) {
    root.querySelectorAll('input:not([type=hidden]),select,textarea').forEach(e => {
      if (named(e)) return;
      // a <label> just before the field, or just before the box the field sits in
      const lab = [e.previousElementSibling, e.parentElement && e.parentElement.previousElementSibling, e.parentElement && e.parentElement.querySelector(':scope > label:not([for])')].find(x => x && x.tagName === 'LABEL' && !x.htmlFor && !x.querySelector('input,select,textarea'));
      if (lab) { if (!e.id) e.id = 'fld' + (++n); lab.htmlFor = e.id; return; }
      const head = e.previousElementSibling && /^H[2-6]$/.test(e.previousElementSibling.tagName) ? e.previousElementSibling : null;
      if (head) { e.setAttribute('aria-label', textOf(head)); return; }
      if (e.tagName === 'SELECT' && e.options.length && !e.placeholder) { const t = e.options[0].textContent.trim(); if (t && !/^\d+$/.test(t)) e.setAttribute('aria-label', t.replace(/^(All|Any) /, '')); }
    });
  }
  const run = () => { q = 0; for (const id of ['main', 'modalRoot']) { const r = document.getElementById(id); if (r) link(r); } };
  new MutationObserver(() => { if (!q) q = requestAnimationFrame(run); }).observe(document.body, { childList: true, subtree: true });
})();
