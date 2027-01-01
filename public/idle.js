/* Signs people out after a spell of no activity (Settings › General › Signing out). One minute before, it asks if they are still there.
   All open tabs share one clock, so working in one keeps the others signed in. The server keeps its own count and has the last word. */
(() => {
  'use strict';
  const WARN = 60e3, PING = 60e3, KEY = 'lastActive';
  let limit = 0, last = 0, pinged = 0, tick = 0, trail = 0, wrote = 0, typed = '';
  const latest = () => { try { return Math.max(last, Math.min(Date.now(), +localStorage.getItem(KEY) || 0)); } catch { return last; } };
  const where = () => routeSeq + location.hash;
  const lengthOf = m => (m < 60 ? m + ' minutes' : plural(m / 60, 'hour'));
  const note = m => `You were signed out after ${lengthOf(m)} without activity.`;

  const box = document.createElement('dialog'); box.className = 'idlebox'; box.setAttribute('aria-labelledby', 'idleT'); box.setAttribute('aria-describedby', 'idleD');
  box.innerHTML = '<h2 id="idleT">Are you still there?</h2><p id="idleD">You will be signed out in less than a minute because nothing has happened for a while. If that happens, anything you were typing is kept if you sign back in on this page.</p><p aria-hidden="true" class="idlen"></p><div class="idleb"><button type="button" class="btn" data-out>Sign out now</button><button type="button" class="btn primary" data-stay autofocus>Stay signed in</button></div>';
  document.body.append(box);
  const hide = () => { if (box.open) box.close(); };
  box.addEventListener('cancel', e => { e.preventDefault(); active(true); });          // Escape means "I'm here"
  box.querySelector('[data-stay]').onclick = () => active(true);
  box.querySelector('[data-out]').onclick = () => { hide(); $('#logout').click(); };

  async function tell() {              // lets the server know someone is working, at most once a minute
    clearTimeout(trail); trail = 0; pinged = Date.now();
    try { const r = await fetch('/api/account/active'); if (!limit) return; if (r.status === 401) return out(false); const j = await r.json(); if (r.ok && j.idle * 60e3 !== limit) start(j.idle); } catch { /* offline: the next one will do */ }
  }
  function active(sure) {
    const now = Date.now(); if (!limit || (!sure && now - last < 1000)) return;
    if (now - latest() >= limit) return out(true);        // back at a computer that slept: too late to count as activity
    if (box.open && !sure) return;                       // while it asks, only an answer counts
    last = now; if (sure || now - wrote > 2000) { wrote = now; try { localStorage.setItem(KEY, String(now)); } catch { /* this tab only */ } }
    if (sure) hide();
    if (sure || now - pinged >= PING) tell(); else if (!trail) trail = setTimeout(tell, pinged + PING - now);
  }
  function check() {
    if (!limit) return;
    const left = limit - (Date.now() - latest());
    if (left <= 0) return out(true);
    if (left > WARN) return hide();
    box.querySelector('.idlen').textContent = plural(Math.ceil(left / 1000), 'second');
    if (!box.open) box.showModal();
  }
  function out(tellServer) {
    const m = limit / 60e3; stop();
    if (tellServer) api$.leaving = fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"idle":true}', signal: AbortSignal.timeout(5000) }).catch(() => { });
    showLogin(note(m));
  }
  function stop() { limit = 0; clearInterval(tick); clearTimeout(trail); trail = 0; hide(); }
  function start(minutes) {
    stop(); if (!(minutes > 0)) return;
    limit = minutes * 60e3; last = pinged = wrote = Date.now(); try { localStorage.setItem(KEY, String(last)); } catch { /* this tab only */ }
    tick = setInterval(check, 1000);
  }
  for (const ev of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) document.addEventListener(ev, () => active(false), { passive: true, capture: true });
  document.addEventListener('visibilitychange', check);
  document.addEventListener('input', e => { if (e.target.closest('#main,#modalRoot')) typed = where(); }, true);
  const api$ = window.idle = { start, stop, note, lengthOf, leaving: null, typing: () => typed === where() };
})();
