/* Project management: tasks inside a project, budget and progress, fixed-fee billing, and project templates.
   Used by the project page (app.js), Follow-ups (leads.js) and its own Templates page. */

const pmPct = n => Math.max(0, Math.min(100, n || 0));
const pmBar = (pct, state, label) => `<span class="pmbar ${state || ''}" role="progressbar" aria-label="${esc(label || 'Progress')}" aria-valuenow="${pmPct(pct)}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pmPct(pct)}%"></i></span>`;
const pmHours = h => (Math.round((+h || 0) * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 });
const pmState = pct => pct == null ? '' : pct >= 100 ? 'over' : pct >= 80 ? 'warn' : '';

// one line per measure: tasks done, hours against the hours budget, money against the money budget, fixed fee invoiced
function pmProgressCard(p) {
  const g = p.progress, L = p.locale, rows = [];
  if (g.tasks_total) rows.push(['Tasks', pmBar(g.tasks_pct, '', 'Tasks done'), `${g.tasks_done} of ${g.tasks_total} done${g.estimate_hours ? ` · ${pmHours(g.estimate_hours)} h estimated` : ''}`]);
  if (g.budget_hours) rows.push(['Hours', pmBar(g.hours_pct, pmState(g.hours_pct), 'Hours used'), `${pmHours(g.hours)} of ${pmHours(g.budget_hours)} h (${g.hours_pct}%)`]);
  else if (g.hours) rows.push(['Hours', '', `${pmHours(g.hours)} h logged`]);
  if (g.budget) rows.push(['Budget', pmBar(g.money_pct, pmState(g.money_pct), 'Budget used'), `${money(g.value, p.currency, L)} of ${money(g.budget, p.currency, L)} (${g.money_pct}%)`]);
  if (p.billing === 'fixed') {
    rows.push(['Fixed fee', pmBar(g.fixed_fee ? g.invoiced / g.fixed_fee * 100 : 0), g.fixed_fee ? `${money(g.invoiced, p.currency, L)} of ${money(g.fixed_fee, p.currency, L)} invoiced` : 'Set the fee under Edit']);
    if (g.effective_rate) rows.push(['Earning', '', `${money(g.effective_rate, p.currency, L)} per hour so far`]);
  }
  if (!rows.length) return '';
  const warn = g.budget_state === 'over' ? `<p class="pmwarn over" role="status">Over budget: ${g.used_pct}% used.</p>` : g.budget_state === 'warn' ? `<p class="pmwarn" role="status">${g.used_pct}% of the budget used.</p>` : '';
  return `<div class="card pmprog"><h3>Progress</h3>${warn}${rows.map(([k, bar, txt]) => `<div class="pmrow"><span class="pml">${k}</span>${bar || '<span class="pmbar none"></span>'}<span class="pmv">${txt}</span></div>`).join('')}</div>`;
}

function pmTaskLi(t, L, edit, first, last) {
  const late = !+t.done && t.due_date && t.due_date < today(), meta = [
    t.due_date && `<span class="${late ? 'neg' : ''}">${late ? 'Late · ' : ''}${esc(fdate(t.due_date, L))}</span>`,
    (+t.estimate_hours || +t.hours) && `${pmHours(t.hours)}${+t.estimate_hours ? ' / ' + pmHours(t.estimate_hours) : ''} h`
  ].filter(Boolean).join(' · ');
  return `<li class="pmtask ${+t.done ? 'done' : ''}" data-tid="${t.id}"><input type="checkbox" data-tdone="${t.id}" ${+t.done ? 'checked' : ''} ${edit ? '' : 'disabled'} aria-label="Done: ${esc(t.title)}">
    <span class="pmt"><span class="pmtt">${esc(t.title)}</span>${meta ? `<small class="muted">${meta}</small>` : ''}${t.notes ? `<small class="muted pmnote rt">${RT.html(t.notes)}</small>` : ''}</span>
    ${edit ? `<span class="pmact">${+t.done ? '' : `<button type="button" class="btn sm ghost" data-tmove="-1" ${first ? 'disabled' : ''} aria-label="Move up">↑</button><button type="button" class="btn sm ghost" data-tmove="1" ${last ? 'disabled' : ''} aria-label="Move down">↓</button>`}<button type="button" class="btn sm ghost" data-tedit="${t.id}" aria-label="Edit task">Edit</button></span>` : ''}</li>`;
}
function pmTasksCard(p) {
  const edit = can('projects', 'edit'), open = p.tasks.filter(t => !+t.done), done = p.tasks.filter(t => +t.done), L = p.locale;
  return `<div class="card pmtasks"><div class="pmhead"><h3>Tasks${p.tasks.length ? ` <span class="muted">${done.length}/${p.tasks.length}</span>` : ''}</h3>${edit ? `<button type="button" class="btn sm" id="pmMany">Add several</button>${p.tasks.length ? '<button type="button" class="btn sm" id="pmTpl">Save as template</button>' : ''}` : ''}</div>
    ${edit ? `<form id="pmAdd" class="pmadd"><input name="title" placeholder="Add a task…" aria-label="New task" autocomplete="off"><input name="due_date" type="date" aria-label="Due date"><input name="estimate_hours" type="number" step="0.25" min="0" placeholder="Est. hours" aria-label="Estimated hours"><button class="btn primary">Add</button></form>` : ''}
    ${open.length ? `<ul class="pmlist">${open.map((t, i) => pmTaskLi(t, L, edit, i === 0, i === open.length - 1)).join('')}</ul>` : p.tasks.length ? '<p class="muted">All tasks done.</p>' : '<p class="muted">No tasks yet. Add the steps for this project to track progress, or start from a template.</p>'}
    ${done.length ? `<details class="pmdone"><summary>${done.length} done</summary><ul class="pmlist">${done.map(t => pmTaskLi(t, L, edit)).join('')}</ul></details>` : ''}</div>`;
}
function wirePm(p, again) {
  const card = $('.pmtasks'); if (!card) return;
  const id = p.id, open = p.tasks.filter(t => !+t.done);
  const add = $('#pmAdd');
  if (add) add.onsubmit = guard(async e => {
    e.preventDefault(); const f = new FormData(add), title = String(f.get('title') || '').trim(); if (!title) return add.title.focus();
    await post(`/projects/${id}/tasks`, { title, due_date: f.get('due_date') || '', estimate_hours: f.get('estimate_hours') || 0 });
    await again(); const a = $('#pmAdd'); if (a) a.title.focus();
  });
  card.onchange = guard(async e => { const tid = e.target.dataset.tdone; if (!tid) return; await put(`/projects/${id}/tasks/${tid}`, { done: e.target.checked ? 1 : 0 }); await again(); refreshBadge(); });
  card.onclick = guard(async e => {
    const mv = e.target.closest('[data-tmove]'), ed = e.target.closest('[data-tedit]');
    if (mv) {
      const li = mv.closest('[data-tid]'), ids = open.map(t => t.id), i = ids.indexOf(+li.dataset.tid), j = i + +mv.dataset.tmove;
      if (j < 0 || j >= ids.length) return; [ids[i], ids[j]] = [ids[j], ids[i]];
      await post(`/projects/${id}/tasks/order`, { ids }); await again();
      const b = document.querySelector(`[data-tid="${ids[j]}"] [data-tmove="${mv.dataset.tmove}"]`); if (b && !b.disabled) b.focus();
    }
    if (ed) {
      const t = p.tasks.find(x => x.id == ed.dataset.tedit);
      const v = await modal('Edit task', [{ name: 'title', label: 'Task' }, { name: 'due_date', label: 'Due', type: 'date' }, { name: 'estimate_hours', label: 'Estimated hours', type: 'number', step: '0.25' }, { name: 'notes', label: 'Notes', type: 'textarea', fmt: 1 }, { name: 'remove', label: 'Delete this task (time logged against it is kept)', type: 'checkbox' }], t);
      if (!v) return;
      if (v.remove) { if (await confirmBox(`Delete the task "${t.title}"?`)) { await del(`/projects/${id}/tasks/${t.id}`); toast('Task deleted'); await again(); } return; }
      const { remove, ...body } = v; void remove; await put(`/projects/${id}/tasks/${t.id}`, body); await again();
    }
  });
  if ($('#pmMany')) $('#pmMany').onclick = guard(async () => {
    const v = await modal('Add several tasks', [{ name: 'lines', label: 'One task per line', type: 'textarea' }, { type: 'note', html: '<span class="muted">Optional: add estimated hours after a bar, e.g. <code>Set up MFA | 1.5h</code></span>' }], {});
    if (!v) return; const tasks = pmParseLines(v.lines).map(({ due_in_days, ...t }) => (void due_in_days, t)); if (!tasks.length) return;
    await post(`/projects/${id}/tasks`, { tasks }); toast(plural(tasks.length, 'task') + ' added'); await again();
  });
  if ($('#pmTpl')) $('#pmTpl').onclick = guard(async () => {
    const v = await modal('Save as template', [{ name: 'name', label: 'Template name' }, { type: 'note', html: `<span class="muted">Saves this project's ${plural(p.tasks.length, 'task')}, estimates and due dates (counted from the start date) so new projects can start from them.</span>` }], { name: p.name }, { submit: 'Save template' });
    if (v && v.name.trim()) { await post('/project-templates', { from_project_id: id, name: v.name.trim() }); toast('Template saved'); }
  });
}
// "Title | 2h | day 3" → { title, estimate_hours, due_in_days }
function pmParseLines(text) {
  return String(text || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const [title, ...rest] = l.split('|').map(x => x.trim()), r = rest.join(' ');
    const h = r.match(/(\d+(?:\.\d+)?)\s*h/i), d = r.match(/day\s*(\d+)/i);
    return { title: title.slice(0, 300), estimate_hours: h ? +h[1] : 0, due_in_days: d ? +d[1] : null };
  }).filter(t => t.title);
}
const pmLines = tasks => tasks.map(t => [t.title, +t.estimate_hours ? `${+t.estimate_hours}h` : '', t.due_in_days != null ? `day ${t.due_in_days}` : ''].filter(Boolean).join(' | ')).join('\n');

// ---------- Templates page ----------
async function projectTemplatesView() {
  const list = await get('/project-templates'), edit = can('projects', 'edit');
  view(`<div class="bar"><h1 class="grow">Project templates</h1>${edit ? '<button class="btn primary" id="tplNew">+ New template</button>' : ''}</div>
    <p class="muted">Start new projects with a ready-made task list. Save one from any project (Tasks → Save as template), or write one here.</p>
    ${list.length ? `<div class="pmtpls">${list.map(t => `<div class="card pmtpl"><div class="pmhead"><h3>${esc(t.name)}</h3>${edit ? `<button class="btn sm" data-tpledit="${t.id}">Edit</button><button class="btn sm danger" data-tpldel="${t.id}">Delete</button>` : ''}</div>
      <p class="muted">${plural(t.tasks.length, 'task')}${t.billing === 'fixed' ? ' · fixed fee' : ''}${+t.budget_hours ? ` · ${pmHours(t.budget_hours)} h budget` : ''}${t.description ? ' · ' + esc(t.description) : ''}</p>
      <ol class="pmtplt">${t.tasks.slice(0, 8).map(k => `<li>${esc(k.title)}</li>`).join('')}${t.tasks.length > 8 ? `<li class="muted">and ${t.tasks.length - 8} more</li>` : ''}</ol></div>`).join('')}</div>`
      : '<div class="empty">No templates yet.</div>'}`);
  subline([plural(list.length, 'template')]);
  const form = async t => {
    const v = await modal(t ? 'Edit template' : 'New template', [{ name: 'name', label: 'Name' }, { name: 'description', label: 'Description (optional)' }, { name: 'billing', label: 'Billing', type: 'select', options: [['hourly', 'Hourly'], ['fixed', 'Fixed fee']] }, { name: 'budget_hours', label: 'Hours budget (optional)', type: 'number', step: '0.5' },
      { name: 'lines', label: 'Tasks, one per line', type: 'textarea' }, { type: 'note', html: '<span class="muted">Optional after a bar: estimated hours and when it is due, counted from the project start. For example <code>Audit mailboxes | 2h | day 3</code></span>' }],
      t ? { ...t, lines: pmLines(t.tasks) } : { billing: 'hourly' }, { submit: 'Save template' });
    if (!v) return;
    const body = { name: v.name, description: v.description, billing: v.billing, budget_hours: v.budget_hours || 0, tasks: pmParseLines(v.lines) };
    if (t) await put('/project-templates/' + t.id, body); else await post('/project-templates', body);
    toast('Template saved'); projectTemplatesView();
  };
  if ($('#tplNew')) $('#tplNew').onclick = guard(() => form());
  $('#main').onclick = guard(async e => {
    const ed = e.target.closest('[data-tpledit]'), dl = e.target.closest('[data-tpldel]');
    if (ed) await form(list.find(t => t.id == ed.dataset.tpledit));
    if (dl) { const t = list.find(x => x.id == dl.dataset.tpldel); if (await confirmBox(`Delete the template "${t.name}"? Projects started from it are not affected.`)) { await del('/project-templates/' + t.id); projectTemplatesView(); } }
  });
}
routes.push([/^\/project-templates$/, projectTemplatesView]);
PATH_AREA['project-templates'] = 'projects';

// ---------- Follow-ups: project tasks due today, late, or this week ----------
async function pmFollowups(el, keep = () => true) {
  if (!el || !can('projects')) return;
  const r = await get('/project-tasks/due'), edit = can('projects', 'edit'), L = S.default_locale;
  r.rows = r.rows.filter(keep); if (!r.rows.length) { el.innerHTML = ''; return; }
  const lab = { overdue: 'Late', today: 'Today', week: 'This week' };
  el.innerHTML = `<h2>Project tasks <span class="muted">${r.rows.length}</span></h2><div class="card">${r.rows.map(t => `<div class="task"><input type="checkbox" data-ptdone="${t.project_id}:${t.id}" ${edit ? '' : 'disabled'} aria-label="Done: ${esc(t.title)}"><span><b>${esc(t.title)}</b><br><a href="${t.href}">${esc(t.project_name)} · ${esc(t.contact_company || t.contact_name)}</a> · <span class="${t.bucket === 'overdue' ? 'neg' : ''}">${lab[t.bucket]} · ${esc(fdate(t.due_date, L))}</span></span></div>`).join('')}</div>`;
  el.onchange = guard(async e => { const v = e.target.dataset.ptdone; if (!v) return; const [pid, tid] = v.split(':'); await put(`/projects/${pid}/tasks/${tid}`, { done: e.target.checked ? 1 : 0 }); toast('Task done'); refreshBadge(); pmFollowups(el, keep); });
}

/* ---------- prepaid hour blocks (contact and project pages) ---------- */
function blocksCard(blocks, L, edit) {
  const live = (blocks || []).filter(b => b.status === 'active');
  if (!live.length) return '';
  const row = b => `<div class="pmrow"><span class="pml">${esc(b.project_name || 'All hourly work')}</span>${pmBar(b.pct * 100, b.used_up ? 'over' : b.low ? 'warn' : '', 'Prepaid hours used')}<span class="pmv">${pmHours(b.used)} of ${pmHours(b.hours)} h used · <b>${pmHours(b.remaining)} h left</b></span></div>
    <p class="muted blkmeta">From ${esc(fdate(b.start_date, L))}${b.invoice_id ? ` · <a href="#/invoice/${b.invoice_id}">${esc(b.invoice_number)}</a> ${esc(b.invoice_status)}` : ''}${edit && b.low ? ` · <span class="link" role="button" tabindex="0" data-topup="${b.id}">Top up</span>` : ''}${edit && b.invoice_status === 'draft' ? ` · <span class="link" role="button" tabindex="0" data-delblock="${b.id}">Remove</span>` : ''}</p>`;
  const low = live.filter(b => b.low);
  return `<div class="card pmprog"><h3>Prepaid hours</h3>${low.length ? `<p class="pmwarn ${low.some(b => b.used_up) ? 'over' : ''}" role="status">${low.some(b => b.used_up) ? 'A block is used up: new time is billed normally until you top it up.' : 'Running low: 80% or more used.'}</p>` : ''}${live.map(row).join('')}</div>`;
}
async function newBlock(c, projects, from) {
  const hourly = projects.filter(p => p.billing !== 'fixed');
  const v = await modal(from ? 'Top up prepaid hours' : 'Sell a block of prepaid hours', [
    { type: 'note', html: 'Creates a draft invoice for the block. Hourly time you log for this client from the start date counts down the block instead of being billed again.' },
    { name: 'project_id', label: 'Covers', type: 'select', options: [['', 'All hourly work for this client'], ...hourly.map(p => [p.id, p.name])] },
    { name: 'hours', label: 'Hours in the block', type: 'number', step: '0.5' }, { name: 'rate', label: `Price per hour (${c.currency})`, type: 'money' },
    { name: 'start_date', label: 'Counts time from', type: 'date' }, { name: 'note', label: 'Label (optional, shown on the invoice)' }],
    { project_id: from?.project_id || '', hours: from?.hours || 10, rate: from?.rate ?? c.rate ?? 0, start_date: today() }, { submit: 'Create block and draft invoice' });
  if (!v) return null;
  const b = await post('/hour-blocks', { ...v, contact_id: c.id });
  toast(`Block of ${pmHours(b.hours)} hours added${b.used ? `, ${pmHours(b.used)} already used` : ''}. Its invoice is a draft.`);
  return b;
}
function wireBlocks(c, projects, after) {
  const addB = document.getElementById('addBlock');
  if (addB) addB.onclick = guard(async () => { const b = await newBlock(c, projects); if (b) location.hash = '#/invoice/' + b.invoice_id; });
  document.querySelectorAll('[data-topup]').forEach(el => el.onclick = guard(async () => { const old = (await get('/hour-blocks?contact_id=' + c.id)).find(b => b.id === +el.dataset.topup); const b = await newBlock(c, projects, old); if (b) location.hash = '#/invoice/' + b.invoice_id; }));
  document.querySelectorAll('[data-delblock]').forEach(el => el.onclick = guard(async () => { if (await confirmBox('Remove this block and its draft invoice? Time it covered goes back to unbilled.')) { await del('/hour-blocks/' + el.dataset.delblock); toast('Block removed'); after(); } }));
}
