/* Command palette (Cmd/Ctrl+K), "go to" shortcuts (G then a letter) and the ? help sheet.
   Reads the sidebar for places to go and the quick-add list in app.js for things to create, so it always matches what the signed-in person may do. */
(() => {
  'use strict';
  const typing = el => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
  const GO = { d: '#/', w: '#/week', c: '#/contacts', l: '#/leads', f: '#/tasks', e2: '#/emails', p: '#/projects', t: '#/time', q: '#/quotes', i: '#/invoices', r: '#/recurring', x: '#/expenses', o: '#/reports', s: '#/settings' };
  const GO_LABEL = { d: 'Dashboard', w: 'Week', c: 'Contacts', l: 'Leads', f: 'Follow-ups', p: 'Projects', t: 'Time', q: 'Quotes', i: 'Invoices', r: 'Recurring', x: 'Expenses', o: 'Reports', s: 'Settings' };
  const visibleLinks = () => [...document.querySelectorAll('#nav a[href^="#/"]:not(.pin)')].filter(a => !a.closest('.hidden') && (a.dataset.sub !== undefined || a.offsetParent !== null) || a.getClientRects().length).map(a => ({ label: a.textContent.replace(/\d+$/, '').trim(), href: a.getAttribute('href') }));
  const allowed = href => { const links = new Set(visibleLinks().map(l => l.href)); return links.has(href) || href === '#/settings' || href === '#/'; };

  function commands() {
    const out = [];
    if (typeof QUICK !== 'undefined' && typeof can === 'function') for (const q of QUICK) if (can(q[1], 'edit')) out.push({ group: 'Create', label: 'New ' + q[0].toLowerCase(), run: q[2], kw: 'add create ' + q[0] + (q[0] === 'Contact' ? ' person people client organization' : q[0] === 'Time entry' ? ' hours log timer' : '') });
    for (const l of visibleLinks()) out.push({ group: 'Go to', label: l.label, run: () => { location.hash = l.href; }, kw: 'open go ' + l.label });
    out.push({ group: 'Go to', label: 'My profile', run: () => { location.hash = '#/account'; }, kw: 'account profile name email phone password two-factor sessions' });
    out.push({ group: 'Do', label: 'Switch light / dark', run: () => { const dark = document.documentElement.dataset.theme === 'dark'; setPref('theme', dark ? 'light' : 'dark'); applyTheme(); }, kw: 'theme dark light appearance' });
    out.push({ group: 'Do', label: 'Make interface larger', run: () => applyZoom(Math.min(150, applyZoom() + 5)), kw: 'zoom text size bigger' });
    out.push({ group: 'Do', label: 'Make interface smaller', run: () => applyZoom(Math.max(75, applyZoom() - 5)), kw: 'zoom text size smaller' });
    out.push({ group: 'Do', label: 'Reset interface size', run: () => applyZoom(100), kw: 'zoom text size 100' });
    out.push({ group: 'Do', label: 'Print this page', run: () => setTimeout(() => window.print(), 50), kw: 'pdf report' });
    out.push({ group: 'Do', label: 'Keyboard shortcuts', run: help, kw: 'help keys' });
    if (window.crmHelp) { out.push({ group: 'Help', label: 'Open Help', run: () => window.crmHelp.open(), kw: 'help guide how to manual documentation support' }); for (const t of window.crmHelp.topics()) out.push({ group: 'Help', label: 'How to: ' + t.title, run: () => window.crmHelp.open(t.id), kw: 'help guide ' + t.kw }); }
    return out;
  }
  const score = (c, q) => { const t = (c.label + ' ' + (c.kw || '')).toLowerCase(); if (!q) return 1; let s = 0; for (const w of q.toLowerCase().split(/\s+/).filter(Boolean)) { if (c.label.toLowerCase().startsWith(w)) s += 3; else if (t.includes(w)) s += 1; else return 0; } return s; };

  let root, input, list, items = [], sel = 0, token = 0, opener = null;
  function build() {
    root = document.createElement('div'); root.id = 'cmdk'; root.className = 'cmdk hidden'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', 'Command palette');
    root.innerHTML = '<div class="cmdk-box"><input id="cmdkIn" type="text" role="combobox" aria-expanded="true" aria-controls="cmdkList" autocomplete="off" spellcheck="false" placeholder="Type a command, or search clients, invoices, projects…"><div id="cmdkList" role="listbox"></div><div class="cmdk-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div></div>';
    document.body.appendChild(root); input = root.querySelector('#cmdkIn'); list = root.querySelector('#cmdkList');
    root.addEventListener('mousedown', e => { if (e.target === root) close(); });
    list.addEventListener('click', e => { const li = e.target.closest('[data-i]'); if (li) choose(+li.dataset.i); });
    list.addEventListener('mousemove', e => { const li = e.target.closest('[data-i]'); if (li && +li.dataset.i !== sel) { sel = +li.dataset.i; mark(); } });
    input.addEventListener('input', refresh);
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
      else if (e.key === 'Tab') e.preventDefault();
    });
  }
  const esc2 = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function render() {
    let g = '', html = '';
    items.forEach((c, i) => { if (c.group !== g) { g = c.group; html += `<div class="cmdk-grp">${esc2(g)}</div>`; } html += `<div class="cmdk-it" role="option" id="cmdk-${i}" data-i="${i}" aria-selected="${i === sel}"><span>${esc2(c.label)}</span>${c.sub ? `<small>${esc2(c.sub)}</small>` : ''}</div>`; });
    list.innerHTML = html || '<div class="cmdk-empty">Nothing matches. Type at least 3 letters to search your records.</div>';
    mark();
  }
  function mark() { list.querySelectorAll('[data-i]').forEach(el => { const on = +el.dataset.i === sel; el.setAttribute('aria-selected', on); if (on) { el.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', el.id); } }); }
  async function refresh() {
    const q = input.value.trim(), my = ++token;
    const recent = (typeof window.recentItems === 'function' ? window.recentItems() : []).map(x => ({ group: 'Recent', label: x.label, sub: x.type, kw: x.type, run: () => { location.hash = x.href; } }));
    const base = [...recent.map(c => [score(c, q), c]).filter(x => x[0] > 0).map(x => x[1]).slice(0, q ? 3 : 5), ...commands().map(c => [score(c, q), c]).filter(x => x[0] > 0).sort((a, b) => b[0] - a[0]).map(x => x[1]).slice(0, q ? 8 : 12)];
    items = base; sel = 0; render();
    if (q.length >= 3 && typeof get === 'function') {
      try {
        const r = await get('/search?q=' + encodeURIComponent(q), true); if (my !== token) return;
        const found = r.slice(0, 10).map(x => ({ group: 'Records', label: x.label, sub: x.type + (x.sub ? ' · ' + x.sub : ''), run: () => { location.hash = x.href; } }));
        items = [...found, ...base]; sel = 0; render();
      } catch { }
    }
  }
  function choose(i) { const c = items[i]; if (!c) return; close(); setTimeout(() => { try { const r = c.run(); if (r && r.catch) r.catch(e => e && e.message && console.error(e)); } catch (e) { console.error(e); } }, 0); }
  function open() {
    if (document.querySelector('#modalRoot .back') || document.getElementById('shell')?.classList.contains('hidden')) return;
    if (!root) build();
    opener = document.activeElement; root.classList.remove('hidden'); input.value = ''; refresh(); input.focus();
  }
  function close() { if (!root) return; root.classList.add('hidden'); token++; if (opener && opener.focus) opener.focus(); }

  /* keyboard help */
  let helpEl; window.kbHelp = () => help();
  function help() {
    if (!helpEl) {
      helpEl = document.createElement('div'); helpEl.className = 'cmdk hidden'; helpEl.setAttribute('role', 'dialog'); helpEl.setAttribute('aria-modal', 'true'); helpEl.setAttribute('aria-label', 'Keyboard shortcuts');
      const row = (k, t) => `<div class="kb"><span>${t}</span><span>${k.map(x => `<kbd>${x}</kbd>`).join(' ')}</span></div>`;
      helpEl.innerHTML = `<div class="cmdk-box help"><h3>Keyboard shortcuts</h3>${row(['⌘/Ctrl', 'K'], 'Command palette: go anywhere, create anything, search records')}${row(['[', ']'], 'Previous / next record (when opened from a list)')}${row(['N'], 'New… menu')}${row(['/'], 'Search')}${row(['?'], 'This sheet')}${row(['Esc'], 'Close or cancel')}<h4>Go to</h4><div class="kbgrid">${Object.entries(GO_LABEL).map(([k, l]) => `<div class="kb"><span>${l}</span><span><kbd>G</kbd> <kbd>${k.toUpperCase()}</kbd></span></div>`).join('')}</div><p class="muted">Press <kbd>Esc</kbd> to close.</p></div>`;
      document.body.appendChild(helpEl);
      helpEl.addEventListener('mousedown', e => { if (e.target === helpEl) helpEl.classList.add('hidden'); });
    }
    helpEl.classList.remove('hidden');
  }

  let gAt = 0;
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (root && !root.classList.contains('hidden')) close(); else open(); return; }
    if (e.key === 'Escape') { if (helpEl && !helpEl.classList.contains('hidden')) { helpEl.classList.add('hidden'); e.stopPropagation(); } return; }
    if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || (root && !root.classList.contains('hidden')) || document.querySelector('#modalRoot .back')) return;
    if (document.getElementById('shell')?.classList.contains('hidden')) return;
    if (e.key === '?') { e.preventDefault(); help(); return; }
    const k = e.key.toLowerCase();
    if (gAt && Date.now() - gAt < 1200) { gAt = 0; const href = GO[k]; if (href && allowed(href)) { e.preventDefault(); location.hash = href; } return; }
    if (k === 'g') gAt = Date.now();
  });
  window.cmdkOpen = open;
  /* a visible way in, next to the sidebar search */
  const s = document.getElementById('search');
  if (s) {           // the box keeps a short hint that fits; the commands shortcut is its own small button underneath
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
    s.setAttribute('placeholder', 'Search…  ( / )');
    const b = document.createElement('button'); b.type = 'button'; b.id = 'cmdkHint'; b.className = 'cmdkhint';
    b.innerHTML = `<kbd>${mac ? '⌘' : 'Ctrl'} K</kbd><span>Commands</span>`; b.setAttribute('aria-label', 'Open commands');
    b.onclick = () => open(); s.after(b);
  }
})();
