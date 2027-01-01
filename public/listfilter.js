/* Filter: a "Filter" button on Contacts (people and organizations), Invoices, Projects and Time. It opens conditions
   (field, condition, value; Match all / any; groups) that narrow the list itself, including on figures from linked
   records such as what a person owes or when a project last had time logged. The filter lives in the address
   (&f=…), so saved views keep it. The old Find page sends you to the matching list. */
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
  const main = document.getElementById('main'); if (!main) return;

  // which kind of record the open list shows
  const entityHere = () => {
    const h = location.hash, Q = new URLSearchParams(h.split('?')[1] || '');
    if (/^#\/contacts(\?|$)/.test(h)) { const tab = Q.get('tab') || getPref('contactsTab2', 'people'); return /^org/.test(tab) ? 'organizations' : tab === 'people' ? 'people' : null; }
    const m = h.match(/^#\/(invoices|projects|time)(\?|$)/); return m && can({ invoices: 'invoices', projects: 'projects', time: 'time' }[m[1]]) ? m[1] : null;
  };
  const current = () => { const f = qs().get('f'); if (!f) return null; try { const s = JSON.parse(f); return s && Array.isArray(s.rules) ? s : null; } catch { return null; } };
  const withF = s => { const [path, q] = location.hash.split('?'), p = new URLSearchParams(q || ''); if (s && s.rules.length) p.set('f', JSON.stringify(s)); else p.delete('f'); const t = p.toString(); return path + (t ? '?' + t : ''); };

  let META = null, metaAt = 0;
  const meta = async () => { if (!META || Date.now() - metaAt > 60e3) { META = await get('/find/fields', true); metaAt = Date.now(); } return META; };

  // the list screens call this with their rows: with a filter on for that kind of record, only matching rows stay
  window.LF = {
    async apply(entity, rows) {
      const s = current(); if (!s || s.e !== entity || !rows.length) return rows;
      try { const r = await get('/find/ids?d=' + encodeURIComponent(JSON.stringify({ entity, search: { match: s.match, rules: s.rules } })), true); const ids = new Set(r.ids); return rows.filter(x => ids.has(x.id)); }
      catch (e) { if (!e.stale) toast('The filter could not be applied: ' + (e.message || 'error'), true); return rows; }
    },
  };

  /* ---------- the conditions editor ---------- */
  function builder(el, E, M, start, onChange) {
    const ent = () => E, fieldOf = k => E.fields.find(f => f.key === k);
    const blank = () => { const f = E.fields[0]; return { field: f.key, op: M.ops[f.type][0], value: '' }; };
    const S = { match: start.match === 'any' ? 'any' : 'all', rules: JSON.parse(JSON.stringify(start.rules || [])) };
    if (!S.rules.length) S.rules = [blank()];
    const opts = (list, cur) => list.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(l)}</option>`).join('');
    const pickLabel = (f, v) => { const names = f.options.filter(o => (v || []).includes(o[0])).map(o => o[1]); return names.length ? esc(names.length > 2 ? names.slice(0, 2).join(', ') + ` +${names.length - 2}` : names.join(', ')) : '<span class="muted">Choose…</span>'; };
    const fieldSelect = r => { const g = {}; for (const f of ent().fields) (g[f.group] ??= []).push(f); return `<select data-k="field" aria-label="Field">${Object.entries(g).map(([n, fs]) => `<optgroup label="${esc(n)}">${opts(fs.map(f => [f.key, f.label]), r.field)}</optgroup>`).join('')}</select>`; };
    const valueHtml = (r, f) => {
      if (NOVAL.has(r.op)) return '';
      const v = r.value ?? '', v2 = r.value2 ?? '';
      if (f.type === 'enum') { const sel = Array.isArray(v) ? v : v ? [v] : []; return `<details class="menu fdpick"><summary class="btn">${pickLabel(f, sel)}</summary><div class="pop">${f.options.length ? f.options.map(o => `<label class="fdchk"><input type="checkbox" value="${esc(o[0])}" ${sel.includes(o[0]) ? 'checked' : ''}> ${esc(o[1])}</label>`).join('') : '<p class="muted small fdnone">Nothing to choose from yet.</p>'}</div></details>`; }
      if (f.type === 'date' && DAYS.has(r.op)) return `<input data-k="value" type="number" min="0" step="1" inputmode="numeric" value="${esc(v)}" aria-label="Number of days" class="fdnum"><span class="fdword">days${r.op === 'more_than_days_ago' ? ' ago' : ''}</span>`;
      const type = f.type === 'date' ? 'date' : 'text', mode = f.type === 'num' || f.type === 'money' ? ' inputmode="decimal"' : '', ph = f.type === 'money' ? ' placeholder="Amount"' : f.type === 'num' ? ' placeholder="Number"' : f.type === 'text' ? ' placeholder="Text"' : '';
      const one = `<input data-k="value" type="${type}"${mode}${ph} value="${esc(v)}" aria-label="Value">`;
      return r.op === 'between' ? `${one}<span class="fdword">and</span><input data-k="value2" type="${type}"${mode}${ph} value="${esc(v2)}" aria-label="Second value">` : one;
    };
    const ruleHtml = (r, path) => { const f = fieldOf(r.field) || E.fields[0]; return `<div class="fdrule" data-path="${path}">${fieldSelect(r)}<select data-k="op" aria-label="Condition">${opts(M.ops[f.type].map(o => [o, OP_LABEL[f.type][o]]), r.op)}</select><span class="fdval">${valueHtml(r, f)}</span><button type="button" class="iconbtn fdx" data-act="remove" aria-label="Remove this condition" title="Remove">×</button></div>`; };
    const groupHtml = (g, path, top) => `<div class="fdgroup${top ? ' top' : ''}" data-path="${path}">
      <div class="fdghead">${top ? `Show ${esc(NOUN[E.key][1])} that match` : 'Match'} <select data-k="match" aria-label="Match">${opts([['all', 'all'], ['any', 'any']], g.match)}</select> of these${top ? '' : '<button type="button" class="iconbtn fdx" data-act="remove" aria-label="Remove this group" title="Remove group">×</button>'}</div>
      <div class="fdrules">${g.rules.map((r, i) => (r.rules ? groupHtml(r, path + '.' + i, false) : ruleHtml(r, path + '.' + i))).join('') || '<p class="muted small fdnone">No conditions.</p>'}</div>
      <div class="fdadd"><button type="button" class="btn sm" data-act="add">+ Condition</button>${path.split('.').length < 3 ? '<button type="button" class="btn sm" data-act="addgroup">+ Group</button>' : ''}</div></div>`;
    const node = path => path.split('.').slice(1).reduce((n, i) => (n && n.rules ? n.rules[+i] : undefined), S);
    const parentOf = path => { const p = path.split('.'), i = +p.pop(); return [node(p.join('.')), i]; };
    const draw = () => { el.innerHTML = groupHtml(S, 'r', true); };
    const redrawRule = h => { const t = document.createElement('div'); t.innerHTML = ruleHtml(node(h.dataset.path), h.dataset.path); h.replaceWith(t.firstElementChild); };
    el.addEventListener('change', e => {
      const x = e.target, h = x.closest('[data-path]'); if (!h) return;
      if (x.type === 'checkbox') { const r = node(h.dataset.path); if (!r) return; r.value = [...h.querySelectorAll('.fdpick input:checked')].map(c => c.value); h.querySelector('.fdpick summary').innerHTML = pickLabel(fieldOf(r.field), r.value); return onChange(); }
      const k = x.dataset.k; if (!k) return;
      if (k === 'match') { node(h.dataset.path).match = x.value; return onChange(); }
      const r = node(h.dataset.path); if (!r) return;
      if (k === 'field') { const old = fieldOf(r.field), f = fieldOf(x.value); r.field = f.key; if (!old || old.type !== f.type || f.type === 'enum') { r.op = M.ops[f.type][0]; r.value = f.type === 'enum' ? [] : ''; delete r.value2; } redrawRule(h); }
      else if (k === 'op') { const was = r.op; r.op = x.value; if (DAYS.has(was) !== DAYS.has(r.op)) r.value = ''; if (r.op !== 'between') delete r.value2; redrawRule(h); }
      else r[k] = x.value;
      onChange();
    });
    el.addEventListener('input', e => { const x = e.target, h = x.closest('.fdrule'); if (!h || !/^value2?$/.test(x.dataset.k || '')) return; const r = node(h.dataset.path); if (r) { r[x.dataset.k] = x.value; onChange(400); } });
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const path = b.closest('[data-path]').dataset.path;
      if (b.dataset.act === 'remove') { const [p, i] = parentOf(path); p.rules.splice(i, 1); }
      else if (b.dataset.act === 'add') node(path).rules.push(blank());
      else if (b.dataset.act === 'addgroup') node(path).rules.push({ match: 'any', rules: [blank(), blank()] });
      draw(); onChange();
      if (b.dataset.act !== 'remove') { const g = el.querySelector(`[data-path="${path}"] > .fdrules`); g && g.lastElementChild && g.lastElementChild.querySelector('select')?.focus(); }
    });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('input[data-k]')) { e.preventDefault(); el.dispatchEvent(new CustomEvent('apply')); } });
    draw();
    return { search: () => ({ match: S.match, rules: S.rules }), clear: () => { S.match = 'all'; S.rules = [blank()]; draw(); onChange(); } };
  }

  // a condition that is still blank doesn't count
  const filled = s => (s ? s.rules : []).filter(r => r.rules ? filled(r).length : NOVAL.has(r.op) || (Array.isArray(r.value) ? r.value.length : String(r.value ?? '').trim() !== ''));
  const summary = (s, E) => filled(s).map(r => { if (r.rules) return '(' + filled(r).length + ' conditions)'; const f = E.fields.find(x => x.key === r.field); if (!f) return ''; const v = Array.isArray(r.value) ? r.value.map(x => (f.options.find(o => o[0] === x) || [x, x])[1]).join(', ') : r.value; return `${f.label} ${OP_LABEL[f.type][r.op]}${NOVAL.has(r.op) ? '' : ' ' + v}${r.op === 'between' ? ' and ' + r.value2 : ''}${DAYS.has(r.op) ? ' days' + (r.op === 'more_than_days_ago' ? ' ago' : '') : ''}`; }).filter(Boolean).join(s.match === 'any' ? ' or ' : ' · ');

  /* ---------- the button and the panel on each list ---------- */
  let openFor = '';                      // the panel stays open while you refine, until you close it
  async function mount() {
    const entity = entityHere(), bar = main.querySelector(':scope > .bar'), row = bar?.querySelector(':scope > .tbrow'), below = main.querySelector(':scope > .tabrow') || bar;
    if (!entity || !row || row.querySelector('.lfbtn')) return;
    const s = current(), on = s && s.e === entity && filled(s).length;
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn lfbtn' + (on ? ' on' : ''); btn.setAttribute('aria-expanded', 'false');
    btn.innerHTML = on ? `Filter <span class="lfn">${filled(s).length}</span>` : 'Filter';
    const quick = row.querySelector('.filtmenu');          // Invoices: one Filter menu, with the common choices first and this at the foot
    if (quick) { btn.textContent = on ? 'Change your conditions' : 'More conditions…'; quick.querySelector('.pop').append(btn); if (on) { const c = quick.querySelector('.fcount'), n = filled(s).length; if (c) c.textContent = +c.textContent + n; else quick.querySelector('summary').insertAdjacentHTML('beforeend', ` <span class="fcount">${n}</span>`); } }
    else row.insertBefore(btn, row.querySelector(':scope > .grow') || null);
    let chip = null;
    const M = await meta().catch(() => null); if (!M || !btn.isConnected) return;
    const E = M.entities.find(e => e.key === entity); if (!E) { btn.remove(); return; }
    if (on) { chip = document.createElement('div'); chip.className = 'lfchip'; chip.innerHTML = `<span class="lfsum">${esc(summary(s, E))}</span><button type="button" class="iconbtn" aria-label="Clear the filter" title="Clear filter">×</button>`; below.after(chip); chip.querySelector('button').onclick = () => { openFor = ''; location.hash = withF(null); }; chip.querySelector('.lfsum').onclick = () => toggle(true); }
    let panel = null, B = null, timer = 0, seq = 0;
    const count = async () => {
      const mine = ++seq, out = panel && panel.querySelector('.lfcount'); if (!out) return;
      const sr = B.search(); if (!filled(sr).length) { out.textContent = `All ${E.count.toLocaleString()} ${NOUN[entity][E.count === 1 ? 0 : 1]}`; return; }
      try { const r = await get('/find/count?d=' + encodeURIComponent(JSON.stringify({ entity, search: sr })), true); if (mine === seq) out.textContent = `${r.count.toLocaleString()} ${NOUN[entity][r.count === 1 ? 0 : 1]} match`; }
      catch (e) { if (mine === seq) out.textContent = e.message || ''; }
    };
    const apply = () => { const sr = B.search(); openFor = entity; location.hash = withF(filled(sr).length ? { e: entity, match: sr.match, rules: sr.rules } : null); };
    function toggle(force) {
      const show = force ?? !panel; btn.setAttribute('aria-expanded', String(show));
      if (!show) { if (panel) panel.remove(); panel = null; openFor = ''; return; }
      if (panel) return;
      panel = document.createElement('section'); panel.className = 'card lfpanel'; panel.setAttribute('aria-label', 'Filter conditions');
      panel.innerHTML = '<div class="lftree"></div><div class="lffoot"><span class="lfcount muted" aria-live="polite"></span><span class="grow"></span><button type="button" class="btn sm ghost" data-lf="clear">Clear</button><button type="button" class="btn sm" data-lf="close">Close</button><button type="button" class="btn sm primary" data-lf="apply">Apply</button></div>';
      (chip || below).after(panel);
      B = builder(panel.querySelector('.lftree'), E, M, s && s.e === entity ? s : { match: 'all', rules: [] }, (wait = 150) => { clearTimeout(timer); timer = setTimeout(count, wait); });
      panel.querySelector('.lftree').addEventListener('apply', apply);
      panel.querySelector('[data-lf=apply]').onclick = apply;
      panel.querySelector('[data-lf=close]').onclick = () => toggle(false);
      panel.querySelector('[data-lf=clear]').onclick = () => { if (on) { openFor = ''; location.hash = withF(null); } else B.clear(); };
      count();
      if (!on) panel.querySelector('select')?.focus();
    }
    btn.onclick = () => { if (quick) quick.open = false; toggle(quick ? true : undefined); };
    if (openFor === entity) toggle(true);
  }
  let q = 0;
  new MutationObserver(() => { if (!q) q = requestAnimationFrame(() => { q = 0; mount(); }); }).observe(main, { childList: true });
  window.addEventListener('hashchange', () => { if (!entityHere()) openFor = ''; });

  /* ---------- the old Find page and its saved searches ---------- */
  const PAGE = { people: ['#/contacts', 'tab=people&'], organizations: ['#/contacts', 'tab=orgs&'], invoices: ['#/invoices', ''], projects: ['#/projects', ''], time: ['#/time', ''] };
  const listHash = (entity, search) => { const [p, pre] = PAGE[entity] || PAGE.people; return search && search.rules && search.rules.length ? `${p}?${pre}f=${encodeURIComponent(JSON.stringify({ e: entity, match: search.match, rules: search.rules }))}` : p + (pre ? '?' + pre.slice(0, -1) : ''); };
  routes.push([/^\/find$/, async () => {
    const Q = qs(); let entity = Q.get('e') || 'people', search = null;
    if (Q.get('saved')) { const sv = (await get('/find/saved').catch(() => [])).find(x => x.id === +Q.get('saved')); if (sv) { entity = sv.entity; search = sv.def.search; } }
    else if (Q.get('s')) { try { search = JSON.parse(Q.get('s')); } catch { /* no filter */ } }
    location.replace(listHash(entity, search));
  }]);
})();
