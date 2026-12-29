/* Long lists: show the first 100 rows, with "Show 100 more" and "Show all" under the table. Rows stay in the page (so search, sorting,
   previous/next and printing still see every row); only the ones past the limit are hidden. Re-sorting re-applies the limit by position. */
(() => {
  'use strict';
  const LIMIT = 100, main = document.getElementById('main'); if (!main) return;
  const rowsOf = t => [...(t.tBodies[0] ? t.tBodies[0].rows : [])];
  function setup(t) {
    if (t.dataset.pg || t.closest('#modalRoot')) return;
    const n = rowsOf(t).length; if (n <= LIMIT + 20) return;     // not worth hiding a handful
    t.dataset.pg = '1'; let shown = LIMIT;
    const bar = document.createElement('div'); bar.className = 'pgmore noprint';
    const paint = () => {
      const all = rowsOf(t), rows = all.filter(r => !r.classList.contains('hidden')); all.forEach(r => { r.hidden = false; }); rows.forEach((r, i) => { r.hidden = i >= shown; });      // rows a filter left out don't use up the limit
      const left = rows.length - shown; bar.hidden = left <= 0;
      bar.innerHTML = `<span class="muted">Showing ${Math.min(shown, rows.length)} of ${rows.length}</span><button type="button" class="btn sm" data-m="more">Show ${Math.min(LIMIT, Math.max(left, 0))} more</button><button type="button" class="btn sm" data-m="all">Show all</button>`;
    };
    bar.addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (!b) return; shown = b.dataset.m === 'all' ? Infinity : shown + LIMIT; paint(); });
    t.after(bar);
    if (t.tHead) t.tHead.addEventListener('click', () => setTimeout(paint, 0));      // a column sort moved the rows around
    t._pg = paint; paint();
  }
  document.addEventListener('crm:filtered', () => main.querySelectorAll('table').forEach(t => t._pg?.()));
  let queued = false;
  new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; main.querySelectorAll('table').forEach(setup); }); }).observe(main, { childList: true, subtree: true });
})();
