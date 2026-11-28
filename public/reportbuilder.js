/* Invoice report builder (#/reports/builder): choose columns, filters and grouping, see totals and a chart, save the report by name.
   Totals are always per currency: amounts in different currencies are never added together. */
(() => {
  'use strict';
  const $$ = s => [...document.querySelectorAll(s)];
  const STATUSES = [['draft', 'Draft'], ['sent', 'Sent'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']];
  let meta, saved, def, current, last, curTab = '', timer;
  const qsid = () => new URLSearchParams(location.hash.split('?')[1] || '').get('id');
  const lab = k => (meta.fields.find(f => f.key === k) || {}).label || k;
  const isMoney = k => (meta.fields.find(f => f.key === k) || {}).money;

  async function reportBuilderView() {
    let scheds = [];
    [meta, saved, scheds] = await Promise.all([get('/reports/builder/fields'), get('/reports/saved'), get('/reports/schedules').catch(() => [])]);
    const people = can('contacts') ? await get('/contacts').catch(() => []) : [];
    current = null; def = JSON.parse(JSON.stringify(meta.defaults));
    const id = qsid(); if (id) { const r = saved.find(x => x.id == id); if (r) { current = r; def = JSON.parse(JSON.stringify(r.def)); } }
    const f = () => def.filters;
    view(`<div class="printhead"><b>${esc((COS.find(c => c.id == scopeId()) || COS[0] || {}).name || 'Report')}</b><span id="rbPrintTitle"></span></div>
    <div class="bar"><h1 class="grow">Invoice reports</h1><a class="btn" href="#/reports">Standard reports</a>
      <select id="rbLoad" aria-label="Saved reports"><option value="">Saved reports…</option>${saved.map(r => `<option value="${r.id}" ${current && current.id === r.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      <button class="btn" id="rbSave">Save</button><button class="btn" id="rbSaveAs">Save as new</button><button class="btn danger sm ${current ? '' : 'hidden'}" id="rbDel">Delete</button>
      <button class="btn" id="rbCsv">Download CSV</button><button class="btn primary" id="rbPrint">Print / save as PDF</button></div>
    <div class="rb"><div class="card rbside">
      <h3>Columns</h3><div class="rbcols" id="rbCols">${meta.fields.map(x => `<label class="chk"><input type="checkbox" data-col="${x.key}"> ${esc(x.label)}</label>`).join('')}</div>
      <h3>Group by</h3><select id="rbGroup"><option value="">No grouping (one row per invoice)</option>${meta.groups.map(g => `<option value="${g.key}">${esc(g.label)}</option>`).join('')}</select>
      <h3>Show</h3><div class="rbcols" id="rbStatus">${STATUSES.map(([k, l]) => `<label class="chk"><input type="checkbox" data-st="${k}"> ${l}</label>`).join('')}</div>
      <div class="rb2"><label>From<input type="date" id="rbFrom"></label><label>To<input type="date" id="rbTo"></label></div>
      ${people.length ? `<label>Client<select id="rbClient"><option value="">Everyone</option>${people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>` : ''}
      ${COS.length > 1 ? `<label>Issued by<select id="rbCo"><option value="">All companies</option>${COS.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>` : ''}
      <div class="rb2"><label>Currency<input id="rbCur" maxlength="3" placeholder="any" style="text-transform:uppercase"></label><label>Search<input id="rbQ" placeholder="number, client, item…"></label></div>
      <div class="rb2"><label>Total at least<input id="rbMin" inputmode="decimal"></label><label>Total at most<input id="rbMax" inputmode="decimal"></label></div>
      <div class="rb2" id="rbSortRow"><label>Sort by<select id="rbSort">${meta.fields.map(x => `<option value="${x.key}">${esc(x.label)}</option>`).join('')}</select></label><label>Order<select id="rbDir"><option value="desc">Newest / largest first</option><option value="asc">Oldest / smallest first</option></select></label></div>
    </div><div class="rbmain"><div id="rbSched"></div><div id="rbOut" aria-live="polite"></div></div></div>`);

    const set = () => {   // definition -> controls
      $$('#rbCols input').forEach(c => c.checked = def.columns.includes(c.dataset.col));
      $$('#rbStatus input').forEach(c => c.checked = f().status.includes(c.dataset.st));
      $('#rbGroup').value = def.group_by; $('#rbFrom').value = f().from; $('#rbTo').value = f().to; $('#rbCur').value = f().currency; $('#rbQ').value = f().q;
      $('#rbMin').value = f().min; $('#rbMax').value = f().max; $('#rbSort').value = def.sort.by; $('#rbDir').value = def.sort.dir;
      if ($('#rbClient')) $('#rbClient').value = f().contact_id;
      if ($('#rbCo')) $('#rbCo').value = f().company_id;
      $('.rbside').classList.toggle('grouped', !!def.group_by);
    };
    const read = () => {  // controls -> definition
      def.columns = $$('#rbCols input').filter(c => c.checked).map(c => c.dataset.col);
      f().status = $$('#rbStatus input').filter(c => c.checked).map(c => c.dataset.st);
      def.group_by = $('#rbGroup').value; f().from = $('#rbFrom').value; f().to = $('#rbTo').value; f().currency = $('#rbCur').value.trim().toUpperCase(); f().q = $('#rbQ').value;
      f().min = $('#rbMin').value; f().max = $('#rbMax').value; def.sort = { by: $('#rbSort').value, dir: $('#rbDir').value };
      if ($('#rbClient')) f().contact_id = $('#rbClient').value;
      if ($('#rbCo')) f().company_id = $('#rbCo').value;
      $('.rbside').classList.toggle('grouped', !!def.group_by);
    };
    const qsOf = () => encodeURIComponent(JSON.stringify(def));
    const m2 = (v, cur) => money(v, cur || 'USD');
    const MK = ['subtotal', 'tax', 'total', 'paid', 'balance'];
    const totalsHtml = t => t.length ? `<table class="rbtot"><thead><tr><th>Totals</th><th class="r">Invoices</th>${MK.map(k => `<th class="r">${esc(lab(k))}</th>`).join('')}</tr></thead><tbody>${t.map(x => `<tr><td><b>${esc(x.currency)}</b></td><td class="r">${x.count}</td>${MK.map(k => `<td class="r">${m2(x[k], x.currency)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '';
    const chartHtml = r => {
      if (def.chart === 'none' || !r.groups || !r.groups.length) return '';
      const curs = [...new Set(r.groups.map(g => g.currency))]; if (!curs.includes(curTab)) curTab = curs[0];
      const all = r.groups.filter(g => g.currency === curTab), rows = all.slice(0, 25), max = Math.max(1, ...rows.map(g => g.total));
      return `<div class="card rbchart"><div class="bar"><h3 class="grow">Total invoiced by ${esc(lab(def.group_by).toLowerCase())}</h3>${curs.length > 1 ? `<div class="seg" id="rbCurTabs">${curs.map(c => `<button data-c="${c}" class="${c === curTab ? 'on' : ''}">${c}</button>`).join('')}</div>` : `<span class="muted">${esc(curTab)}</span>`}</div>
        ${rows.map(g => `<div class="rbrow" title="${esc(g.name)}: ${m2(g.total, g.currency)}"><span class="rbl">${esc(g.name)}</span><span class="rbbar"><i style="width:${Math.max(1, g.total / max * 100)}%"></i></span><span class="rbv">${m2(g.total, g.currency)}</span></div>`).join('')}${all.length > 25 ? '<p class="muted">Showing the top 25. The table has everything.</p>' : ''}</div>`;
    };
    const tableHtml = r => {
      if (r.groups) return `<table><thead><tr><th>${esc(lab(def.group_by))}</th><th>Currency</th><th class="r">Invoices</th>${MK.map(k => `<th class="r">${esc(lab(k))}</th>`).join('')}</tr></thead><tbody>${r.groups.map(g => `<tr><td>${esc(g.name)}</td><td>${esc(g.currency)}</td><td class="r">${g.count}</td>${MK.map(k => `<td class="r">${m2(g[k], g.currency)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      const cell = (k, row) => isMoney(k) ? `<td class="r">${m2(row[k], row._cur)}</td>` : (k === 'issue_date' || k === 'due_date') ? `<td>${esc(fdate(row[k]))}</td>` : `<td>${esc(row[k])}</td>`;
      return `<table><thead><tr>${r.def.columns.map(k => `<th class="${isMoney(k) ? 'r' : ''}">${esc(lab(k))}</th>`).join('')}</tr></thead><tbody>${r.rows.map(row => `<tr>${r.def.columns.map(k => cell(k, row)).join('')}</tr>`).join('')}</tbody></table>${r.truncated ? '<p class="muted">Showing the first 5,000 invoices. Narrow the filters or download the CSV.</p>' : ''}`;
    };
    let seq = 0;
    const draw = () => {
      const r = last; if (!r) return;
      $('#rbPrintTitle').textContent = `${current ? current.name + ' · ' : ''}generated ${fdate(today())}`;
      $('#rbOut').innerHTML = `<p class="muted">${r.count} invoice${r.count === 1 ? '' : 's'}${current ? ` · <b>${esc(current.name)}</b>` : ''}</p>${r.count ? totalsHtml(r.totals) + chartHtml(r) + `<div class="card rbtable">${tableHtml(r)}</div>` : '<div class="card"><p>No invoices match. Loosen a filter or clear the dates.</p></div>'}`;
    };
    const run = async () => {
      read(); const my = ++seq;
      if (!def.columns.length) { $('#rbOut').innerHTML = '<div class="card"><p>Pick at least one column.</p></div>'; return; }
      try { const r = await get('/reports/builder/run?d=' + qsOf()); if (my === seq) { last = r; draw(); } }
      catch (e) { if (my === seq) $('#rbOut').innerHTML = `<div class="card"><p>${esc(e.message || 'Could not run that report')}</p></div>`; }
    };
    $('#rbOut').addEventListener('click', e => { const b = e.target.closest('#rbCurTabs [data-c]'); if (b) { curTab = b.dataset.c; draw(); } });
    const later = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
    $('.rbside').addEventListener('input', later); $('.rbside').addEventListener('change', later);
    $('#rbLoad').onchange = e => { location.hash = e.target.value ? '#/reports/builder?id=' + e.target.value : '#/reports/builder'; };
    const saveNamed = guard(async asNew => {
      read(); const v = await modal(asNew ? 'Save report' : 'Rename report', [{ name: 'name', label: 'Report name' }], { name: asNew ? '' : current.name }, { submit: 'Save' }); if (!v) return;
      const r = current && !asNew ? await put('/reports/saved/' + current.id, { name: v.name, def }) : await post('/reports/saved', { name: v.name, def });
      toast('Report saved'); location.hash = '#/reports/builder?id=' + r.id;
    });
    const update = guard(async () => { read(); await put('/reports/saved/' + current.id, { name: current.name, def }); toast('Report saved'); });
    $('#rbSave').onclick = () => current ? update() : saveNamed(true);
    $('#rbSaveAs').onclick = () => saveNamed(true);
    $('#rbDel').onclick = guard(async () => { if (current && await confirmBox(`Delete the report “${current.name}”?`)) { await del('/reports/saved/' + current.id); location.hash = '#/reports/builder'; } });
    $('#rbCsv').onclick = () => { read(); location.href = '/api/reports/builder/run.csv?d=' + qsOf(); };
    $('#rbPrint').onclick = () => window.print();

    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], HOURS = [...Array(24).keys()].map(h => [h, `${h % 12 || 12}:00 ${h < 12 ? 'am' : 'pm'}`]);
    const when = x => `${x.frequency === 'daily' ? 'Every day' : x.frequency === 'weekly' ? 'Every ' + DAYS[x.weekday] : 'Day ' + x.day + ' of each month'} at ${HOURS[x.hour][1]}`;
    const drawSched = () => {
      const box = $('#rbSched'); if (!box) return;
      if (!current) { box.innerHTML = '<p class="muted">Save this report to email it on a schedule.</p>'; return; }
      const mine = scheds.filter(x => x.report_id === current.id);
      box.innerHTML = `<div class="card"><div class="bar"><h3 class="grow">Email this report</h3><button class="btn sm" id="rbAddSched">Schedule an email</button></div>${mine.length ? mine.map(x => `<div class="rbs" data-id="${x.id}"><span><b>${esc(when(x))}</b> to ${esc(x.recipients)}${x.active ? '' : ' <span class="muted">(paused)</span>'}${x.last_error ? `<br><span class="neg">Last send failed: ${esc(x.last_error)}</span>` : x.last_sent ? `<br><span class="muted">Last sent ${esc(fdate(x.last_sent))}</span>` : ''}</span><span class="rbsb"><button class="btn sm" data-act="send">Send now</button><button class="btn sm" data-act="pause">${x.active ? 'Pause' : 'Resume'}</button><button class="btn sm danger" data-act="del">Remove</button></span></div>`).join('') : '<p class="muted">Not scheduled. Choose when and who receives it, with the full report attached as a spreadsheet.</p>'}</div>`;
    };
    $('#rbSched').addEventListener('click', guard(async e => {
      if (e.target.closest('#rbAddSched')) {
        const v = await modal('Schedule an email', [{ name: 'frequency', label: 'How often', type: 'select', options: [['daily', 'Every day'], ['weekly', 'Every week'], ['monthly', 'Every month']] }, { name: 'weekday', label: 'Day of the week (weekly)', type: 'select', options: DAYS.map((d, i) => [i, d]) }, { name: 'day', label: 'Day of the month (monthly, 1 to 28)', type: 'number' }, { name: 'hour', label: 'Time', type: 'select', options: HOURS }, { name: 'recipients', label: 'Send to (separate addresses with commas)' }], { frequency: 'weekly', weekday: 1, day: 1, hour: 8, recipients: ME.email && ME.email.includes('@') ? ME.email : '' }, { submit: 'Schedule' });
        if (!v) return; read(); await put('/reports/saved/' + current.id, { name: current.name, def });
        scheds.push(await post('/reports/schedules', { report_id: current.id, frequency: v.frequency, weekday: +v.weekday, day: +v.day || 1, hour: +v.hour, recipients: v.recipients })); toast('Scheduled'); drawSched(); return;
      }
      const row = e.target.closest('.rbs'), b = e.target.closest('[data-act]'); if (!row || !b) return;
      const x = scheds.find(y => y.id == row.dataset.id);
      if (b.dataset.act === 'send') { await post(`/reports/schedules/${x.id}/send`); toast('Sent. Check the inbox.'); }
      else if (b.dataset.act === 'pause') { Object.assign(x, await put('/reports/schedules/' + x.id, { recipients: x.recipients, active: !x.active })); drawSched(); }
      else if (await confirmBox('Stop emailing this report?')) { await del('/reports/schedules/' + x.id); scheds = scheds.filter(y => y !== x); drawSched(); }
    }));
    set(); run(); drawSched();
  }
  window.reportBuilderView = reportBuilderView;
  routes.push([/^\/reports\/builder$/, reportBuilderView]);
})();
