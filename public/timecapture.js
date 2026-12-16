/* Time to log: meetings from your calendar and emails you sent to clients, offered as time entries.
   Tick what was billable, adjust the hours, log it. Dismissed items are not offered again.   #/time/capture */
(() => {
  'use strict';
  let ITEMS = [];
  const day = iso => { try { return new Date(iso + 'T12:00:00Z').toLocaleDateString(appLocale(), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }); } catch { return iso; } };
  const hrs = n => (Math.round(n * 100) / 100).toLocaleString(appLocale(), { maximumFractionDigits: 2 }) + ' h';

  async function captureView() {
    const r = await get('/time/suggestions'); ITEMS = r.items;
    const byDay = {}; for (const s of ITEMS) (byDay[s.date] ??= []).push(s);
    const row = s => `<div class="tcrow" data-key="${esc(s.key)}">
        <label class="tcpick"><input type="checkbox" class="tcchk" aria-label="Log this"></label>
        <div class="tcwhat"><span class="tckind ${s.kind}">${s.kind === 'meeting' ? 'Meeting' : 'Email'}</span><b>${esc(s.title)}</b>
          <div class="muted small"><a href="#/contact/${s.contact_id}">${esc(s.client)}</a>${s.organization ? ' · ' + esc(s.organization) : ''}${s.others.length ? ' · with ' + esc(s.others.join(', ')) : ''}</div>
          ${s.already ? `<div class="tcwarn small">${hrs(s.already)} already logged for this client that day</div>` : ''}</div>
        <label class="tcf"><span>Project</span><select class="tcproj">${s.projects.length ? s.projects.map(p => `<option value="${p.id}" ${p.id === s.project_id ? 'selected' : ''}>${esc(p.name)}${p.fixed ? ' (fixed fee)' : ''}</option>`).join('') + '<option value="new">General support (new project)</option>' : '<option value="new">General support (new project)</option>'}</select></label>
        <label class="tcf tch"><span>Hours</span><input class="tchrs" type="number" min="0.25" max="24" step="0.25" inputmode="decimal" value="${s.hours}"></label>
        <label class="tcf tcd"><span>Description</span><input class="tcdesc" value="${esc(s.description)}" maxlength="1000"></label>
        <button type="button" class="iconbtn tcx" data-dismiss aria-label="Dismiss: not billable" title="Not billable: dismiss">×</button></div>`;
    view(`<div id="tc"><nav class="crumbs" aria-label="Breadcrumb"><a href="#/time">Time</a></nav>
      <div class="bar"><h1 class="grow">Time to log</h1><button class="btn" type="button" id="tcDismiss" disabled>Dismiss selected</button><button class="btn primary" type="button" id="tcLog" disabled>Log selected</button></div>
      <p class="muted tcintro">Meetings from your calendar and emails you sent to clients in the last ${r.days} days. Tick what was billable, check the hours and project, then log it. Emails count ${r.email_minutes} minutes each, rounded up to the quarter hour.</p>
      ${ITEMS.length ? Object.entries(byDay).map(([d, list]) => `<section class="tcday" aria-label="${esc(day(d))}"><div class="tcdayh"><label><input type="checkbox" class="tcall" aria-label="Select all on ${esc(day(d))}"> <b>${esc(day(d))}</b></label><span class="muted small">${hrs(list.reduce((n, s) => n + s.hours, 0))} suggested</span></div><div class="card tclist">${list.map(row).join('')}</div></section>`).join('')
      : `<div class="empty">Nothing waiting to be logged.<br><span class="muted small">Meetings with your contacts and emails you send them show up here once calendar and email sync are on (Settings › Email &amp; payments).</span></div>`}</div>`);
    const main = $('#tc'), picked = () => [...main.querySelectorAll('.tcchk:checked')].map(c => c.closest('.tcrow'));
    const sync = () => {
      const p = picked(), total = p.reduce((n, r) => n + (+r.querySelector('.tchrs').value || 0), 0);
      $('#tcLog').disabled = !p.length; $('#tcDismiss').disabled = !p.length;
      $('#tcLog').textContent = p.length ? `Log ${p.length} (${hrs(total)})` : 'Log selected';
      main.querySelectorAll('.tcday').forEach(sec => { const all = sec.querySelectorAll('.tcchk'), on = sec.querySelectorAll('.tcchk:checked').length, box = sec.querySelector('.tcall'); box.checked = on && on === all.length; box.indeterminate = on > 0 && on < all.length; });
    };
    main.addEventListener('change', e => {
      if (e.target.classList.contains('tcall')) e.target.closest('.tcday').querySelectorAll('.tcchk').forEach(c => { c.checked = e.target.checked; });
      if (e.target.matches('.tchrs,.tcproj,.tcdesc')) { const c = e.target.closest('.tcrow').querySelector('.tcchk'); if (!c.checked) c.checked = true; }   // changing a row means you want it
      sync();
    });
    main.addEventListener('input', e => { if (e.target.classList.contains('tchrs')) sync(); });
    const gone = rows => { rows.forEach(r => { const sec = r.closest('.tcday'); r.remove(); if (!sec.querySelector('.tcrow')) sec.remove(); }); sync(); if (!main.querySelector('.tcrow')) captureView(); };
    main.addEventListener('click', e => { const b = e.target.closest('[data-dismiss]'); if (b) guard(async () => { const r = b.closest('.tcrow'); await post('/time/suggestions/dismiss', { keys: [r.dataset.key] }); gone([r]); })(); });
    $('#tcDismiss').onclick = guard(async () => { const p = picked(); await post('/time/suggestions/dismiss', { keys: p.map(r => r.dataset.key) }); toast(`Dismissed ${plural(p.length, 'item')}`); gone(p); });
    $('#tcLog').onclick = guard(async () => {
      const p = picked();
      const items = p.map(r => { const s = ITEMS.find(x => x.key === r.dataset.key); return { key: s.key, contact_id: s.contact_id, date: s.date, project_id: r.querySelector('.tcproj').value, hours: r.querySelector('.tchrs').value, description: r.querySelector('.tcdesc').value }; });
      const out = await post('/time/suggestions/log', { items });
      toast(`Logged ${hrs(out.hours || 0)}`); gone(p);
    });
    sync();
  }
  routes.push([/^\/time\/capture$/, captureView]);
})();
