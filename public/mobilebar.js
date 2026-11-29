/* Phones: one compact app bar (logo, page name, + New, your account) above a scrolling row of section links.
   On wider screens everything goes back to the sidebar layout. The + New menu then drops down from the app bar, which is not a
   scrolling strip, so it opens the same way in Safari as everywhere else. */
(() => {
  'use strict';
  const shell = document.getElementById('shell'), nav = document.getElementById('nav'), bar = document.getElementById('topbar');
  const brand = document.getElementById('brand'), quick = document.getElementById('quick'), user = document.getElementById('userMenu');
  if (!shell || !nav || !bar || !brand || !quick || !user) return;
  const mq = window.matchMedia('(max-width:700px)');
  const spot = el => { const m = document.createComment('mobilebar:' + el.id); el.parentNode.insertBefore(m, el); return m; };   // where each piece lives on a wide screen
  const home = { bar: spot(bar), brand: spot(brand), quick: spot(quick) };
  const measure = () => document.documentElement.style.setProperty('--tbh', bar.offsetHeight + 'px');
  function apply() {
    if (mq.matches) {
      shell.insertBefore(bar, nav); bar.insertBefore(brand, bar.firstChild); bar.insertBefore(quick, user);
      document.body.classList.add('mbar'); requestAnimationFrame(measure);
    } else {
      document.body.classList.remove('mbar');
      home.bar.after(bar); home.brand.after(brand); home.quick.after(quick);
    }
  }
  apply();
  if (mq.addEventListener) mq.addEventListener('change', apply); else mq.addListener(apply);
  window.addEventListener('resize', () => { if (mq.matches) measure(); });
  // keep the current section's link in view in the scrolling row
  const showCurrent = () => { if (!mq.matches) return; const a = nav.querySelector('a.on'); if (!a) return; const l = a.offsetLeft - 12, r = a.offsetLeft + a.offsetWidth + 12; if (l < nav.scrollLeft || r > nav.scrollLeft + nav.clientWidth) nav.scrollTo({ left: Math.max(0, a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2), behavior: 'smooth' }); };
  window.addEventListener('hashchange', () => setTimeout(showCurrent, 120)); setTimeout(showCurrent, 400);
  // brand is a link home on phones (the company name is hidden there to save room)
  brand.addEventListener('click', () => { if (document.body.classList.contains('mbar')) location.hash = '#/'; });
})();
