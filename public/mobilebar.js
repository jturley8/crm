/* Phones, tablets and narrow windows (900px wide or less): one compact app bar (logo, page name, + New, your account) above a scrolling row of section links.
   On wider screens everything goes back to the sidebar layout. The + New menu then drops down from the app bar, which is not a
   scrolling strip, so it opens the same way in Safari as everywhere else. */
(() => {
  'use strict';
  const shell = document.getElementById('shell'), nav = document.getElementById('nav'), bar = document.getElementById('topbar');
  const brand = document.getElementById('brand'), quick = document.getElementById('quick'), user = document.getElementById('userMenu');
  const search = document.getElementById('search'), results = document.getElementById('results');
  if (!shell || !nav || !bar || !brand || !quick || !user) return;
  const mq = window.matchMedia('(max-width:900px)');
  const spot = el => { const m = document.createComment('mobilebar:' + el.id); el.parentNode.insertBefore(m, el); return m; };   // where each piece lives on a wide screen
  const home = { bar: spot(bar), brand: spot(brand), quick: spot(quick), search: search && spot(search), results: results && spot(results) };
  const measure = () => document.documentElement.style.setProperty('--tbh', bar.offsetHeight + 'px');
  function apply() {
    if (mq.matches) {
      shell.insertBefore(bar, nav); bar.insertBefore(brand, bar.firstChild); bar.insertBefore(quick, user);
      if (search && results) { const box = document.createElement('div'); box.className = 'mbsearch'; box.append(search, results); bar.insertBefore(box, quick); }   // shown when there is room (tablets)
      document.body.classList.add('mbar'); requestAnimationFrame(measure);
    } else {
      document.body.classList.remove('mbar');
      const box = bar.querySelector('.mbsearch');
      home.bar.after(bar); home.brand.after(brand); home.quick.after(quick);
      if (search && results) { home.search.after(search); home.results.after(results); } if (box) box.remove();
    }
  }
  apply();
  if (mq.addEventListener) mq.addEventListener('change', apply); else mq.addListener(apply);
  window.addEventListener('resize', () => { if (mq.matches) measure(); });
  if (window.ResizeObserver) new ResizeObserver(() => { if (mq.matches) measure(); }).observe(bar);   // also after sign-in, when the bar first gets a size
  // keep the current section's link in view in the scrolling row
  const showCurrent = () => { if (!mq.matches) return; const a = nav.querySelector('a.on'); if (!a) return; const l = a.offsetLeft - 12, r = a.offsetLeft + a.offsetWidth + 12; if (l < nav.scrollLeft || r > nav.scrollLeft + nav.clientWidth) nav.scrollTo({ left: Math.max(0, a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2), behavior: 'smooth' }); };
  window.addEventListener('hashchange', () => setTimeout(showCurrent, 120)); setTimeout(showCurrent, 400);
  // brand is a link home on phones (the company name is hidden there to save room)
  brand.addEventListener('click', () => { if (document.body.classList.contains('mbar')) location.hash = '#/'; });
  // phones: bottom tab bar; More opens every section as a sheet
  const TABS = [['#/', 'Home'], ['#/contacts', 'Contacts'], ['#/time', 'Time'], ['#/invoices', 'Invoices']];
  const tb = document.createElement('nav'); tb.id = 'tabbar'; tb.setAttribute('aria-label', 'Main');
  tb.innerHTML = TABS.map(([h, l]) => `<a href="${h}">${l}</a>`).join('') + '<button type="button" id="tbMore" aria-expanded="false" aria-controls="nav">More</button>';
  shell.append(tb);
  const sheet = on => { document.body.classList.toggle('navsheet', on); tb.querySelector('#tbMore').setAttribute('aria-expanded', String(on)); };
  tb.querySelector('#tbMore').onclick = e => { e.stopPropagation(); sheet(!document.body.classList.contains('navsheet')); };
  nav.addEventListener('click', e => { if (e.target.closest('a')) sheet(false); });
  document.addEventListener('click', e => { if (document.body.classList.contains('navsheet') && !nav.contains(e.target) && !tb.contains(e.target)) sheet(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') sheet(false); });
  const markTab = () => {
    const area = '#/' + (document.body.dataset.area === 'dashboard' ? '' : document.body.dataset.area || '');
    let hit = false; tb.querySelectorAll('a').forEach(a => { const on = a.getAttribute('href') === area; a.classList.toggle('on', on); hit = hit || on; });
    tb.querySelector('#tbMore').classList.toggle('on', !hit);
    const inv = document.getElementById('invBadge'), a = tb.querySelector('a[href="#/invoices"]'); let n = a.querySelector('.tb-n');
    if (inv && !inv.classList.contains('hidden') && inv.textContent.trim()) { if (!n) { n = document.createElement('span'); n.className = 'tb-n'; a.append(n); } n.textContent = inv.textContent.trim(); } else if (n) n.remove();
  };
  window.addEventListener('hashchange', () => { sheet(false); setTimeout(markTab, 150); }); setTimeout(markTab, 400); setInterval(markTab, 5000);
  // the sticky footer sits at the bottom of the screen; sticky save bars sit just above it instead of behind it
  const foot = document.getElementById('foot'), root = document.documentElement;
  if (foot && window.ResizeObserver) new ResizeObserver(() => root.style.setProperty('--footh', foot.offsetHeight + 'px')).observe(foot);
  // tables fill their space, and only become a sideways-scrolling box when they are too wide to fit
  const main = document.getElementById('main'); let fitQ = 0;
  // on a phone, a table that still doesn't fit turns each row into a small card, each value labelled with its column's name
  const label = t => { const heads = [...t.querySelectorAll('thead th')].map(h => h.textContent.trim());
    t.querySelectorAll('tbody tr').forEach(r => [...r.children].forEach((c, i) => { if (heads[i] && !c.dataset.label) c.dataset.label = heads[i]; })); };
  const fit = () => { fitQ = 0; const phone = innerWidth <= 600;
    main.querySelectorAll('table').forEach(t => { if (t.closest('.csvwrap,.rbtable')) return; t.classList.remove('tw', 'stack'); const w = t.parentElement.clientWidth;
      if (!w || t.offsetWidth <= w + 1) return;
      if (phone && !t.closest('form,.sheetgrid,.lines,.alloc') && !t.querySelector('[colspan],input,select,textarea')) { label(t); t.classList.add('stack'); } else t.classList.add('tw'); }); };
  const fitSoon = () => { if (!fitQ) fitQ = requestAnimationFrame(fit); };
  if (main) { new MutationObserver(fitSoon).observe(main, { childList: true, subtree: true }); window.addEventListener('resize', fitSoon); }
})();
