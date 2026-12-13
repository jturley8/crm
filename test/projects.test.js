const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api, C;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); C = (await api.post('/contacts', { name: 'Pat Client', country: 'US', currency: 'USD', rate: 15000 })).data.id; });
after(() => T.close());
const project = async b => (await api.post('/projects', { contact_id: C, name: 'P', ...b })).data.id;
const get = async id => (await api.get('/projects/' + id)).data;
const iso = d => d.toISOString().slice(0, 10), addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

test('tasks: add one or several, tick off, reorder, edit and delete; time can be logged against a task', async () => {
  const p = await project({ name: 'Office move' });
  const one = (await api.post(`/projects/${p}/tasks`, { title: 'Survey the network', estimate_hours: 2 })).data.id;
  const many = (await api.post(`/projects/${p}/tasks`, { tasks: [{ title: 'Order switches' }, { title: 'Cable the new office', due_date: '2030-01-10' }] })).data.ids;
  assert.equal(many.length, 2);
  assert.equal((await api.post(`/projects/${p}/tasks`, { title: '  ' })).status, 400);
  assert.equal((await api.put(`/projects/${p}/tasks/${one}`, { done: 1 })).status, 200);
  let x = await get(p); assert.equal(x.tasks.length, 3); assert.equal(x.tasks.find(t => t.id === one).done, 1); assert.ok(x.tasks.find(t => t.id === one).done_at);
  assert.equal(x.progress.tasks_done, 1); assert.equal(x.progress.tasks_pct, 33); assert.equal(x.progress.estimate_hours, 2);
  await api.post(`/projects/${p}/tasks/order`, { ids: [many[1], many[0]] });
  x = await get(p); assert.deepEqual(x.tasks.filter(t => !t.done).map(t => t.id), [many[1], many[0]], 'open tasks in the new order');
  assert.equal((await api.post('/time_entries', { project_id: p, hours: 1.5, task_id: one })).status, 200);
  x = await get(p); assert.equal(x.tasks.find(t => t.id === one).hours, 1.5);
  const other = await project({ name: 'Other' }), ot = (await api.post(`/projects/${other}/tasks`, { title: 'X' })).data.id;
  assert.equal((await api.post('/time_entries', { project_id: p, hours: 1, task_id: ot })).status, 400, 'a task from another project is refused');
  assert.equal((await api.put(`/projects/${other}/tasks/${one}`, { done: 0 })).status, 404, 'a task is only reachable through its own project');
  await api.del(`/projects/${p}/tasks/${one}`);
  x = await get(p); assert.equal(x.tasks.length, 2); assert.equal(x.time[0].task_id, null, 'time stays, unlinked');
});

test('budget and progress: warns at 80% and 100% of hours or money', async () => {
  const p = await project({ name: 'Budgeted', budget_hours: 10, budget: 100000 });     // 10 hours, USD 1,000 at USD 150/h
  await api.post('/time_entries', { project_id: p, hours: 5 });
  let g = (await get(p)).progress; assert.equal(g.hours_pct, 50); assert.equal(g.money_pct, 75); assert.equal(g.used_pct, 75); assert.equal(g.budget_state, 'ok');
  await api.post('/time_entries', { project_id: p, hours: 1 });
  g = (await get(p)).progress; assert.equal(g.budget_state, 'warn'); assert.equal(g.money_pct, 90);
  assert.ok((await api.get('/dashboard')).data.over_budget.some(b => b.id === p && b.budget_state === 'warn'));
  await api.post('/time_entries', { project_id: p, hours: 2 });
  g = (await get(p)).progress; assert.equal(g.budget_state, 'over'); assert.equal(g.used_pct, 120);
  const list = (await api.get('/projects')).data.find(x => x.id === p); assert.equal(list.budget_state, 'over');
});

test('fixed fee: hours tracked but not billed; the fee is invoiced in full or in parts', async () => {
  const p = await project({ name: 'Website', billing: 'fixed', fixed_fee: 300000, budget_hours: 20 });
  await api.post('/time_entries', { project_id: p, hours: 4 });
  let x = await get(p); assert.equal(x.progress.unbilled_hours, 0); assert.equal(x.progress.effective_rate, 75000);
  assert.equal((await api.get('/projects')).data.find(y => y.id === p).unbilled_hours, 0);
  assert.equal((await api.post(`/projects/${p}/bill-time`)).status, 400, 'hours are not billed on a fixed fee');
  const part = await api.post(`/projects/${p}/bill-fixed`, { amount: 100000 }); assert.equal(part.status, 200, JSON.stringify(part.data));
  const inv = (await api.get('/invoices/' + part.data.id)).data; assert.equal(inv.total, 100000); assert.match(inv.items[0].description, /part of the fixed fee/);
  x = await get(p); assert.equal(x.progress.fixed_remaining, 200000);
  assert.equal((await api.post(`/projects/${p}/bill-fixed`, { amount: 250000 })).status, 400, 'no more than what is left');
  assert.equal((await api.post(`/projects/${p}/bill-fixed`, {})).status, 200);
  assert.equal((await get(p)).progress.fixed_remaining, 0);
  assert.equal((await api.post(`/projects/${p}/bill-fixed`, {})).status, 400, 'already invoiced in full');
  const hourly = await project({ name: 'Hourly' }); assert.equal((await api.post(`/projects/${hourly}/bill-fixed`, {})).status, 400);
});

test('templates: save a project as a template, start a new project from it with dated tasks', async () => {
  const p = await project({ name: 'M365 migration', start_date: '2030-03-01', budget_hours: 16 });
  await api.post(`/projects/${p}/tasks`, { tasks: [{ title: 'Audit mailboxes', estimate_hours: 2, due_date: '2030-03-03' }, { title: 'Set up MFA', estimate_hours: 1 }] });
  const tpl = (await api.post('/project-templates', { from_project_id: p, name: 'M365 migration' })).data.id;
  const t = (await api.get('/project-templates')).data.find(x => x.id === tpl);
  assert.deepEqual(t.tasks.map(k => [k.title, k.due_in_days]), [['Audit mailboxes', 2], ['Set up MFA', null]]); assert.equal(t.budget_hours, 16);
  const start = (await api.get('/project-tasks/due')).data.today, np = await project({ name: 'Client B migration', start_date: start, template_id: tpl });
  const x = await get(np);
  assert.deepEqual(x.tasks.map(k => [k.title, k.due_date, k.estimate_hours]), [['Audit mailboxes', addDays(start, 2), 2], ['Set up MFA', '', 1]]);
  assert.equal(x.budget_hours, 16);
  assert.equal((await api.put(`/project-templates/${tpl}`, { tasks: [{ title: 'Only task' }] })).status, 200);
  assert.equal((await api.get('/project-templates')).data.find(k => k.id === tpl).tasks.length, 1);
  assert.equal((await api.post('/project-templates', { name: '' })).status, 400);
  assert.equal((await api.post('/projects', { contact_id: C, name: 'Bad', template_id: 99999 })).status, 400);
  assert.ok(!(await api.get('/projects')).data.some(k => k.name === 'Bad'), 'nothing half-created');
  await api.del('/project-templates/' + tpl); assert.ok(!(await api.get('/project-templates')).data.some(k => k.id === tpl));
});

test('project tasks due today or late show in Follow-ups and the menu badge', async () => {
  const p = await project({ name: 'Due soon' });
  const t0 = (await api.get('/project-tasks/due')).data.today;      // the CRM's today (business timezone), not UTC
  await api.post(`/projects/${p}/tasks`, { tasks: [{ title: 'Late one', due_date: addDays(t0, -2) }, { title: 'Today one', due_date: t0 }, { title: 'Done late', due_date: addDays(t0, -3), done: 1 }] });
  const r = (await api.get('/project-tasks/due')).data.rows.filter(k => k.project_id === p);
  assert.deepEqual(r.map(k => [k.title, k.bucket]), [['Late one', 'overdue'], ['Today one', 'today']]);
  assert.ok((await api.get('/nav/badges')).data.tasks >= 2);
  assert.ok((await api.get('/dashboard')).data.project_tasks_due >= 2);
});

test('people without project access cannot reach tasks or templates', async () => {
  const admin = T.getCookie();
  await api.post('/groups', { name: 'No projects', perms: { contacts: 'view' } });
  const g = (await api.get('/groups')).data.groups.find(x => x.name === 'No projects');
  await api.post('/users', { email: 'np@example.com', name: 'N', password: 'a-long-test-password', group_id: g.id });
  const lg = await T.call('POST', '/api/login', { email: 'np@example.com', password: 'a-long-test-password' }, { auth: false }); T.setCookie(lg.headers.get('set-cookie').split(';')[0]);
  const p = 1;
  for (const [m, u, b] of [['get', `/projects/${p}/tasks`], ['post', `/projects/${p}/tasks`, { title: 'x' }], ['get', '/project-templates'], ['post', '/project-templates', { name: 'x' }], ['get', '/project-tasks/due'], ['post', `/projects/${p}/bill-fixed`, {}]])
    assert.equal((await api[m](u, b)).status, 403, `${m} ${u}`);
  T.setCookie(admin);
});

test('fixed fee with tax: the fee is measured before tax, so it can still be invoiced in full across parts', async () => {
  const uk = (await api.post('/contacts', { name: 'UK Client', country: 'GB', currency: 'GBP' })).data.id;
  const p = (await api.post('/projects', { contact_id: uk, name: 'VAT fixed', billing: 'fixed', fixed_fee: 100000 })).data.id;
  const a = await api.post(`/projects/${p}/bill-fixed`, { amount: 50000 }); assert.equal(a.status, 200, JSON.stringify(a.data));
  const inv = (await api.get('/invoices/' + a.data.id)).data; assert.ok(inv.tax > 0, 'the test needs an invoice with tax');
  let g = (await get(p)).progress; assert.equal(g.invoiced, 50000); assert.equal(g.fixed_remaining, 50000, 'tax is not part of the fee');
  assert.equal((await api.post(`/projects/${p}/bill-fixed`, {})).status, 200);
  g = (await get(p)).progress; assert.equal(g.invoiced, 100000); assert.equal(g.fixed_remaining, 0);
});

test('a project opened by someone without project access carries no tasks or progress figures', async () => {
  const admin = T.getCookie();
  const p = await project({ name: 'Private budget', budget: 500000, budget_hours: 40 });
  await api.post(`/projects/${p}/tasks`, { title: 'Secret step' }); await api.post('/time_entries', { project_id: p, hours: 3 });
  await api.post('/groups', { name: 'Quotes only', perms: { quotes: 'view' } });
  const g = (await api.get('/groups')).data.groups.find(x => x.name === 'Quotes only');
  await api.post('/users', { email: 'qo@example.com', name: 'Q', password: 'a-long-test-password', group_id: g.id });
  const lg = await T.call('POST', '/api/login', { email: 'qo@example.com', password: 'a-long-test-password' }, { auth: false }); T.setCookie(lg.headers.get('set-cookie').split(';')[0]);
  try {
    const x = (await api.get('/projects/' + p)).data;
    assert.deepEqual(x.time, []); assert.deepEqual(x.tasks, [], 'no tasks');
    assert.equal(x.progress.hours, 0, 'no hours'); assert.equal(x.progress.value, 0, 'no value of time'); assert.equal(x.progress.tasks_total, 0);
    const row = (await api.get('/projects')).data.find(k => k.id === p); assert.ok(row, 'the project can still be picked');
    assert.equal(row.used_pct, undefined, 'no budget use in the list'); assert.equal(row.tasks_total, undefined);
  } finally { T.setCookie(admin); }
});

test('time moved to another project drops the old project\'s task', async () => {
  const a = await project({ name: 'Move from' }), b = await project({ name: 'Move to' });
  const k = (await api.post(`/projects/${a}/tasks`, { title: 'Task on A' })).data.id;
  const te = (await api.post('/time_entries', { project_id: a, hours: 2, task_id: k })).data.id;
  assert.equal((await api.put('/time_entries/' + te, { project_id: b })).status, 200);
  assert.equal((await get(a)).tasks.find(t => t.id === k).hours, 0, 'the hours no longer count on project A\'s task');
  assert.equal((await get(b)).time.find(t => t.id === te).task_id, null);
});
