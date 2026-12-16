/* Find: search People, Organizations, Invoices, Projects or Time by any field, with conditions combined as
   "all" or "any" and nested groups. Results update as you build the search; save it by name, or export it.
   #/find?e=people&s=<search as JSON>&saved=<id> */
(() => {
  'use strict';
  const OP_LABEL = {
    text: { contains: 'contains', not_contains: "doesn't contain", is: 'is', is_not: 'is not', starts: 'starts with', ends: 'ends with', empty: 'is empty', not_empty: 'has a value' },
    num: { eq: 'is', ne: 'is not', gt: 'is more than', gte: 'is at least', lt: 'is less than', lte: 'is at most', between: 'is between', empty: 'is empty', not_empty: 'has a value' },
    date: { on: 'is on', before: 'is before', after: 'is after', between: 'is between', last_days: 'is in the last', next_days: 'is in the next', more_than_days_ago: 'is more than', this_month: 'is this month', last_month: 'is last month', this_year: 'is this year', last_year: 'is last year', empty: 'is empty', not_empty: 'has a date' },
    enum: { in: 'is any of', not_in: 'is none of', empty: 'is empty', not_empty: 'has a value' },
    bool: { yes: 'is yes', no: 'is no' },
  };
  OP_LABEL.money = OP_LABEL.num;
  const NOVAL = new Set(['empty', 'not_empty', 'this_month', 'last_month', 'this_year', 'last_year', 'yes', 'no']);
  const DAYS = new Set(['last_days', 'next_days', 'more_than_days_ago']);
  const NOUN = { people: ['person', 'people'], organizations: ['organization', 'organizations'], invoices: ['invoice', 'invoices'], projects: ['project', 'projects'], time: ['time entry', 'time entries'] };
  let META = null, SAVED = [];

  // state of the screen: which records, the search, the columns and sort, and the saved search it came from
  let S = null, timer = 0, seq = 0, drawn = 0;
  const ent = () => META.entities.find(e => e.key === S.entity);
  const fieldOf = k => ent().fields.find(f => f.key === k);
  const blankRule = () => { const f = ent().fields[0]; return { field: f.key, op: META.ops[f.type][0], value: '' }; };
  const enc = () => { const p = new URLSearchParams({ e: S.entity }); if (S.search.rules.length) p.set('s', JSON.stringify(S.search)); if (S.columns) p.set('c', S.columns.join(',')); if (S.sort) p.set('o', S.sort.by + ':' + S.sort.dir); if (S.saved) p.set('saved', S.saved); return '#/find?' + p; };
  const def = () => ({ entity: S.entity, search: S.search, columns: S.columns || undefined, sort: S.sort || undefined });

  async function findView() {
    if (!META) [META, SAVED] = await Promise.all([get('/find/fields'), get('/find/saved')]);
    else SAVED = await get('/find/saved');
    if (!META.entities.length) return view('<div class="empty">You don\'t have access to any records to search.</div>');
    const Q = qs(), saved = SAVED.find(x => x.id === +Q.get('saved'));
    let entity = Q.get('e') || (saved && saved.entity) || getPref('find:entity', META.entities[0].key);
    if (!META.entities.some(e => e.key === entity)) entity = META.entities[0].key;
    S = { entity, search: { match: 'all', rules: [] }, columns: null, sort: null, saved: saved ? saved.id : 0 };
    if (Q.get('s')) { try { const s = JSON.parse(Q.get('s')); if (s && Array.isArray(s.rules)) S.search = s; } catch { /* starts empty */ } }
    else if (saved) { S.search = saved.def.search; S.columns = saved.def.columns && saved.def.columns.length ? saved.def.columns : null; S.sort = saved.def.sort || null; }
    if (Q.get('c')) S.columns = Q.get('c').split(',');
    if (Q.get('o')) { const [by, dir] = Q.get('o').split(':'); S.sort = { by, dir: dir === 'desc' ? 'desc' : 'asc' }; }
    if (!S.search.rules.length) S.search.rules = [blankRule()];
    setPref('find:entity', entity);
    draw();
  }

  function draw() {
    drawn++;
    const sv = SAVED.find(x => x.id === S.saved), mineHere = SAVED.filter(x => x.entity === S.entity), others = SAVED.filter(x => x.entity !== S.entity);
    const label = x => esc(x.name) + (x.entity !== S.entity ? ` <span class="muted small">${esc(META.entities.find(e => e.key === x.entity)?.label || '')}</span>` : '');
    view(`<div class="bar fdhead"><h1 class="grow">${sv ? esc(sv.name) : 'Find'}</h1>
        <details class="menu" id="fdSaved"><summary class="btn">Saved searches</summary><div class="pop">
          ${SAVED.length ? [...mineHere, ...others].map(x => `<a href="#/find?saved=${x.id}" ${x.id === S.saved ? 'aria-current="true"' : ''}>${label(x)}</a>`).join('') : '<p class="muted small fdnone">No saved searches yet. Build one, then choose Save.</p>'}
        </div></details>
        <details class="menu" id="fdSave"><summary class="btn primary">Save</summary><div class="pop">
          ${sv ? `<button type="button" data-save="update">Save changes to “${esc(sv.name)}”</button><button type="button" data-save="new">Save as a new search…</button><button type="button" data-save="rename">Rename…</button><button type="button" data-save="delete" class="dangerItem">Delete this saved search</button>` : '<button type="button" data-save="new">Save this search…</button>'}
        </div></details></div>
      <div class="seg fdents" role="tablist" aria-label="What to search">${META.entities.map(e => `<button type="button" role="tab" aria-selected="${e.key === S.entity}" class="${e.key === S.entity ? 'on' : ''}" data-ent="${e.key}">${esc(e.label)}</button>`).join('')}</div>
      <section class="card fdbuild" aria-label="Search conditions"><div id="fdTree"></div></section>
      <div class="bar fdresbar"><h2 class="grow" id="fdCount" aria-live="polite">&nbsp;</h2>
        <details class="menu" id="fdCols"><summary class="btn">Columns</summary><div class="pop fdcolpop"></div></details>
        <a class="btn" id="fdXlsx" download>Export to Excel</a><a class="btn" id="fdCsv" download>CSV</a></div>
      <div id="fdOut"><div class="muted">Searching…</div></div>`);
    drawTree(); wire(); refresh(0);
  }

  // ---------- the conditions ----------
  function opts(list, cur) { return list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join(''); }
  function fieldSelect(r) {
    const groups = {}; for (const f of ent().fields) (groups[f.group] ??= []).push(f);
    return `<select data-k="field" aria-label="Field">${Object.entries(groups).map(([g, fs]) => `<optgroup label="${esc(g)}">${opts(fs.map(f => [f.key, f.label]), r.field)}</optgroup>`).join('')}</select>`;
  }
  function valueHtml(r, f) {
    if (NOVAL.has(r.op)) return '';
    const v = r.value ?? '', v2 = r.value2 ?? '';
    if (f.type === 'enum') {
      const sel = Array.isArray(v) ? v : v ? [v] : [], names = f.options.filter(o => sel.includes(o[0])).map(o => o[1]);
      return `<details class="menu fdpick"><summary class="btn">${names.length ? esc(names.length > 2 ? names.slice(0, 2).join(', ') + ` +${names.length - 2}` : names.join(', ')) : '<span class="muted">Choose…</span>'}</summary><div class="pop">${f.options.length ? f.options.map(o => `<label class="fdchk"><input type="checkbox" value="${esc(o[0])}" ${sel.includes(o[0]) ? 'checked' : ''}> ${esc(o[1])}</label>`).join('') : '<p class="muted small fdnone">Nothing to choose from yet.</p>'}</div></details>`;
    }
    if (f.type === 'date' && DAYS.has(r.op)) return `<input data-k="value" type="number" min="0" step="1" inputmode="numeric" value="${esc(v)}" aria-label="Number of days" class="fdnum"><span class="fdword">days${r.op === 'more_than_days_ago' ? ' ago' : ''}</span>`;
    const type = f.type === 'date' ? 'date' : 'text', mode = f.type === 'num' || f.type === 'money' ? ' inputmode="decimal"' : '';
    const ph = f.type === 'money' ? ' placeholder="Amount"' : f.type === 'num' ? ' placeholder="Number"' : f.type === 'text' ? ' placeholder="Text"' : '';
    const one = `<input data-k="value" type="${type}"${mode}${ph} value="${esc(v)}" aria-label="Value">`;
    return r.op === 'between' ? `${one}<span class="fdword">and</span><input data-k="value2" type="${type}"${mode}${ph} value="${esc(v2)}" aria-label="Second value">` : one;
  }
  function ruleHtml(r, path) {
    const f = fieldOf(r.field) || ent().fields[0];
    return `<div class="fdrule" data-path="${path}">${fieldSelect(r)}<select data-k="op" aria-label="Condition">${opts(META.ops[f.type].map(o => [o, OP_LABEL[f.type][o]]), r.op)}</select><span class="fdval">${valueHtml(r, f)}</span>
      <button type="button" class="iconbtn fdx" data-act="remove" aria-label="Remove this condition" title="Remove">×</button></div>`;
  }
  function groupHtml(g, path, top) {
    const match = `<select data-k="match" aria-label="Match">${opts([['all', 'all'], ['any', 'any']], g.match)}</select>`;
    const kids = g.rules.map((r, i) => (r.rules ? groupHtml(r, path + '.' + i, false) : ruleHtml(r, path + '.' + i))).join('');
    return `<div class="fdgroup${top ? ' top' : ''}" data-path="${path}">
      <div class="fdghead">${top ? `Show ${esc(NOUN[S.entity][1])} that match ${match} of these` : `Match ${match} of these`}${top ? '' : '<button type="button" class="iconbtn fdx" data-act="remove" aria-label="Remove this group" title="Remove group">×</button>'}</div>
      <div class="fdrules">${kids || '<p class="muted small fdnone">No conditions: everything is shown.</p>'}</div>
      <div class="fdadd"><button type="button" class="btn sm" data-act="add">+ Condition</button>${path.split('.').length < 3 ? '<button type="button" class="btn sm" data-act="addgroup">+ Group</button>' : ''}${top && (g.rules.length > 1 || g.rules.some(r => r.rules || (r.value !== '' && r.value !== undefined) || NOVAL.has(r.op))) ? '<button type="button" class="btn sm ghost" data-act="clear">Clear all</button>' : ''}</div></div>`;
  }
  const node = path => path.split('.').slice(1).reduce((n, i) => (n && n.rules ? n.rules[+i] : undefined), S.search);
  const parentOf = path => { const p = path.split('.'); const i = +p.pop(); return [node(p.join('.')), i]; };
  function drawTree() { $('#fdTree').innerHTML = groupHtml(S.search, 'r', true); }

  function wire() {
    const tree = $('#fdTree'), main = $('#main'), me = drawn, live = () => me === drawn && tree.isConnected;   // a screen being replaced can still fire a change as it goes: ignore it
    main.querySelectorAll('[data-ent]').forEach(b => b.onclick = () => { if (b.dataset.ent !== S.entity) location.hash = '#/find?e=' + b.dataset.ent; });
    tree.addEventListener('change', e => {
      if (!live()) return;
      const el = e.target, holder = el.closest('[data-path]'); if (!holder) return;
      if (el.type === 'checkbox') { const r = node(holder.dataset.path); r.value = [...holder.querySelectorAll('.fdpick input:checked')].map(x => x.value); const sum = holder.querySelector('.fdpick summary'), f = fieldOf(r.field), names = f.options.filter(o => r.value.includes(o[0])).map(o => o[1]); sum.innerHTML = names.length ? esc(names.length > 2 ? names.slice(0, 2).join(', ') + ` +${names.length - 2}` : names.join(', ')) : '<span class="muted">Choose…</span>'; return changed(); }
      const k = el.dataset.k; if (!k) return;
      if (k === 'match') { node(holder.dataset.path).match = el.value; return changed(); }
      const r = node(holder.dataset.path); if (!r) return;
      if (k === 'field') { const old = fieldOf(r.field), f = fieldOf(el.value); r.field = f.key; if (!old || old.type !== f.type || f.type === 'enum') { r.op = META.ops[f.type][0]; r.value = f.type === 'enum' ? [] : ''; delete r.value2; } redrawRule(holder); }
      else if (k === 'op') { const was = r.op; r.op = el.value; if (DAYS.has(was) !== DAYS.has(r.op)) r.value = ''; if (r.op !== 'between') delete r.value2; redrawRule(holder); }
      else r[k] = el.value;
      changed();
    });
    tree.addEventListener('input', e => { if (!live()) return; const el = e.target, holder = el.closest('.fdrule'); if (!holder || !/^value2?$/.test(el.dataset.k || '')) return; node(holder.dataset.path)[el.dataset.k] = el.value; changed(400); });
    tree.addEventListener('click', e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const holder = b.closest('[data-path]'), path = holder.dataset.path;
      if (b.dataset.act === 'remove') { const [p, i] = parentOf(path); p.rules.splice(i, 1); }
      else if (b.dataset.act === 'add') node(path).rules.push(blankRule());
      else if (b.dataset.act === 'addgroup') node(path).rules.push({ match: 'any', rules: [blankRule(), blankRule()] });
      else if (b.dataset.act === 'clear') S.search = { match: 'all', rules: [blankRule()] };
      drawTree(); changed();
      if (b.dataset.act === 'add' || b.dataset.act === 'addgroup') { const g = tree.querySelector(`[data-path="${path}"] > .fdrules`); const last = g && g.lastElementChild; last && last.querySelector('select')?.focus(); }
    });
    $('#fdSave').addEventListener('click', e => { const b = e.target.closest('[data-save]'); if (b) { $('#fdSave').open = false; guard(save)(b.dataset.save); } });
    const cols = $('#fdCols');
    cols.addEventListener('toggle', () => { if (cols.open) drawCols(); });
    cols.addEventListener('change', e => { if (e.target.type !== 'checkbox') return; S.columns = [...cols.querySelectorAll('input:checked')].map(x => x.value); if (!S.columns.length) S.columns = null; changed(0); });
    $('#fdOut').addEventListener('keydown', e => { const th = e.target.closest('th[data-sort]'); if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); th.click(); } });
    $('#fdOut').addEventListener('click', e => {
      const th = e.target.closest('th[data-sort]'); if (th) { const by = th.dataset.sort; S.sort = { by, dir: S.sort && S.sort.by === by && S.sort.dir === 'asc' ? 'desc' : 'asc' }; return changed(0); }
      const tr = e.target.closest('tr[data-href]'); if (tr && !e.target.closest('a')) location.hash = tr.dataset.href;
    });
  }
  function redrawRule(holder) { const path = holder.dataset.path, tmp = document.createElement('div'); tmp.innerHTML = ruleHtml(node(path), path); holder.replaceWith(tmp.firstElementChild); }
  function drawCols() {
    const shown = new Set(LAST ? LAST.columns.map(c => c.key) : ent().columns), groups = {};
    for (const f of ent().fields) (groups[f.group] ??= []).push(f);
    $('#fdCols .pop').innerHTML = Object.entries(groups).map(([g, fs]) => `<div class="fdcolg"><b>${esc(g)}</b>${fs.map(f => `<label class="fdchk"><input type="checkbox" value="${f.key}" ${shown.has(f.key) ? 'checked' : ''}> ${esc(f.label)}</label>`).join('')}</div>`).join('') + (S.columns ? '<button type="button" class="btn sm ghost" id="fdColReset">Back to the usual columns</button>' : '');
    const rs = $('#fdColReset'); if (rs) rs.onclick = () => { S.columns = null; $('#fdCols').open = false; changed(0); };
  }

  // ---------- results ----------
  let LAST = null;
  function changed(wait = 150) { history.replaceState(null, '', enc()); clearTimeout(timer); timer = setTimeout(() => refresh(), wait); }
  async function refresh() {
    const mine = ++seq, d = encodeURIComponent(JSON.stringify(def()));
    const sv = SAVED.find(x => x.id === S.saved), nm = encodeURIComponent(sv ? sv.name : ent().label);
    $('#fdXlsx').href = `/api/find/export?d=${d}&format=xlsx&name=${nm}${scopeId() ? '&company=' + scopeId() : ''}`; $('#fdCsv').href = `/api/find/export?d=${d}&format=csv&name=${nm}${scopeId() ? '&company=' + scopeId() : ''}`;
    let r; try { r = await get('/find/run?d=' + d); } catch (e) { if (mine !== seq || e.stale) return; $('#fdCount').textContent = ''; $('#fdOut').innerHTML = `<div class="empty bad">${esc(e.message || 'That search could not be run')}</div>`; return; }
    if (mine !== seq || !$('#fdOut')) return;
    LAST = r; $('#fdCount').textContent = `${r.count.toLocaleString()} ${NOUN[S.entity][r.count === 1 ? 0 : 1]}${r.truncated ? ' (showing the first 1,000; export to see them all)' : ''}`;
    $('#fdOut').innerHTML = r.count ? table(r) : `<div class="empty">No ${NOUN[S.entity][1]} match. Try removing a condition, or choose “any” instead of “all”.</div>`;
  }
  function cell(v, c, cur) {
    if (v === '' || v === null || v === undefined) return '';
    if (c.type === 'money') return money(v, cur || 'USD', appLocale());
    if (c.type === 'date') return esc(fdate(v));
    if (c.type === 'bool') return v ? 'Yes' : 'No';
    if (c.type === 'num') return esc(typeof v === 'number' ? v.toLocaleString(appLocale(), { maximumFractionDigits: 2 }) : v);
    if (c.key === 'status') return badge(String(v)) || esc(v);
    return esc(v);
  }
  function table(r) {
    const right = c => (c.type === 'money' || c.type === 'num' ? ' class="r"' : '');
    const head = r.columns.map(c => { const on = S.sort && S.sort.by === c.key ? S.sort.dir : r.sort && r.sort.by === c.key && !S.sort ? r.sort.dir : ''; return `<th data-sort="${c.key}"${right(c)} aria-sort="${on ? (on === 'asc' ? 'ascending' : 'descending') : 'none'}" tabindex="0">${esc(c.label)}${on ? (on === 'asc' ? ' ↑' : ' ↓') : ''}</th>`; }).join('');
    const body = r.rows.map(x => `<tr data-href="${x.link}">${r.columns.map((c, i) => `<td${right(c)}>${i === 0 ? `<a href="${x.link}">${cell(x.values[c.key], c, x.cur) || '—'}</a>` : cell(x.values[c.key], c, x.cur)}</td>`).join('')}</tr>`).join('');
    const curs = Object.keys(r.totals);
    const foot = curs.length ? `<tfoot>${curs.map(cu => `<tr><th scope="row">Total${curs.length > 1 ? ' ' + esc(cu) : ''}</th>${r.columns.slice(1).map(c => `<td${right(c)}>${c.type === 'money' ? money(r.totals[cu][c.key] || 0, cu || 'USD', appLocale()) : ''}</td>`).join('')}</tr>`).join('')}</tfoot>` : '';
    return `<div class="fdtablewrap"><table class="rptab fdtab"><thead><tr>${head}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
  }

  // ---------- saving ----------
  async function save(kind) {
    const sv = SAVED.find(x => x.id === S.saved);
    if (kind === 'delete') { if (!await confirmBox(`Delete the saved search “${sv.name}”? Anyone else who uses it will lose it too.`, 'Delete')) return; await del('/find/saved/' + sv.id); toast('Saved search deleted'); S.saved = 0; SAVED = await get('/find/saved'); history.replaceState(null, '', enc()); return draw(); }
    if (kind === 'update') { await put('/find/saved/' + sv.id, { name: sv.name, def: def() }); toast('Saved'); SAVED = await get('/find/saved'); return; }
    const v = await modal(kind === 'rename' ? 'Rename saved search' : 'Save this search', [{ name: 'name', label: 'Name', placeholder: 'e.g. Clients owing more than 1,000' }], { name: kind === 'rename' ? sv.name : '' }, { submit: kind === 'rename' ? 'Rename' : 'Save', page: false });
    if (!v) return;
    const out = kind === 'rename' ? await put('/find/saved/' + sv.id, { name: v.name, def: def() }) : await post('/find/saved', { name: v.name, def: def() });
    toast(kind === 'rename' ? 'Renamed' : `Saved “${out.name}”. Everyone who can see ${ent().label.toLowerCase()} can use it.`);
    SAVED = await get('/find/saved'); S.saved = out.id; history.replaceState(null, '', enc()); draw();
  }

  routes.push([/^\/find$/, findView]);
})();
