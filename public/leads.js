/* Leads, notes & follow-ups, extra phones/emails and editable dropdown lists. Loaded after app.js and shares its helpers. */

/* ---------- editable dropdown lists ---------- */
let LISTS = {}, CFIELDS = [];
const tagList = o => String(o.tags || '').split(',').filter(Boolean);
const tagChips = o => tagList(o).map(t => `<span class="tag">${esc(t)}</span>`).join('');
const allTags = rows => [...new Set(rows.flatMap(tagList))].sort((x, y) => x.localeCompare(y));
const hasTag = (o, t) => !t || tagList(o).some(x => x.toLowerCase() === t.toLowerCase());
const cfData = o => { try { return JSON.parse(o.custom || '{}') || {}; } catch { return {}; } };
const cfFields = () => CFIELDS.map(f => ({ name: 'cf_' + f.key, label: f.label, type: f.type === 'date' ? 'date' : 'text' }));
const cfVals = o => Object.fromEntries(CFIELDS.map(f => ['cf_' + f.key, cfData(o)[f.key] || '']));
const cfPack = v => { v.custom = {}; for (const f of CFIELDS) { v.custom[f.key] = v['cf_' + f.key]; delete v['cf_' + f.key]; } return v; };
const cfText = o => Object.values(cfData(o)).join(' ');
const detailRows = o => `${tagList(o).length ? `<div>Tags</div><div>${tagChips(o)}</div>` : ''}${CFIELDS.filter(f => cfData(o)[f.key]).map(f => `<div>${esc(f.label)}</div><div>${esc(f.type === 'date' ? fdate(cfData(o)[f.key], S.default_locale) : cfData(o)[f.key])}</div>`).join('')}`;
const LIST_META = {
  lead_sources: ['Lead sources', 'Where leads come from'],
  lost_reasons: ['Reasons a lead is lost', 'Shown when you mark a lead as lost'],
  job_titles: ['Job titles', 'Suggested when you add a person'],
  expense_categories: ['Expense categories', 'Used on the Expenses page'],
  payment_methods: ['Payment methods', 'Offered when you record a payment'],
  tax_labels: ['Tax labels', 'Suggested on invoices and quotes'],
  phone_labels: ['Phone labels', 'Mobile, Work, Main…'],
  email_labels: ['Email labels', 'Work, Personal, Accounts…'],
  address_labels: ['Address labels', 'Billing, Office, Home…'],
  contact_statuses: ['Contact statuses', 'lead, client and inactive stay; add your own such as prospect, vendor or past client'],
};
async function loadLists() { try { const r = await get('/lists', true); LISTS = r.lists; CFIELDS = r.custom_fields || []; if (r.countries) COUNTRIES = r.countries; } catch { LISTS = LISTS || {}; } }
const listOf = (name, cur) => { const l = [...(LISTS[name] || [])]; if (cur && !l.some(x => x.toLowerCase() === String(cur).toLowerCase())) l.push(String(cur)); return l; };
const LIST_AREA = { expense_categories: 'expenses|settings', payment_methods: 'invoices|settings', tax_labels: 'invoices|quotes|settings' };       // who may add to a list; the server checks the same (RULES in lib/auth.js)
const upFirst = x => String(x).charAt(0).toUpperCase() + String(x).slice(1);      // shown with a capital, stored as it was typed
const managedOptions = (name, cur) => listOf(name, cur).map(x => `<option value="${esc(x)}" ${String(x) === String(cur ?? '') ? 'selected' : ''}>${esc(upFirst(x))}</option>`).join('') + (can(LIST_AREA[name] || 'contacts|settings', 'edit') ? '<option value="__add__">+ Add new…</option>' : '');
async function learnList(name, value) {        // a new word typed into a free-text box is remembered for next time
  value = String(value || '').trim();
  if (!value || (LISTS[name] || []).some(x => x.toLowerCase() === value.toLowerCase())) return;
  try { LISTS[name] = (await post(`/lists/${name}/add`, { value })).items; } catch { }
}
function wireManaged(form) {                   // "+ Add new…" inside a dropdown (also in rows added later), and the phone / email / address rows
  form.addEventListener('focusin', e => { const sel = e.target.closest('select[data-managed]'); if (sel && sel.value !== '__add__') sel.dataset.last = sel.value; });
  form.addEventListener('change', e => {
    const sel = e.target.closest('select[data-managed]'); if (!sel) return;
    if (sel.value !== '__add__') { sel.dataset.last = sel.value; return; }
    e.stopPropagation();
    const name = sel.dataset.managed, last = sel.dataset.last ?? '';
    const box = document.createElement('span'); box.className = 'addnew';
    box.innerHTML = '<input placeholder="Type the new choice" maxlength="60" aria-label="New choice"><button type="button" class="btn sm primary">Add</button><button type="button" class="btn sm">Cancel</button>';
    sel.hidden = true; sel.after(box); const inp = box.querySelector('input'); inp.focus();
    let busy = false;
    const finish = async ok => {
      if (busy) return; busy = true; const v = inp.value.trim();
      if (ok && v) {
        try { const r = await post(`/lists/${name}/add`, { value: v }); LISTS[name] = r.items; sel.innerHTML = managedOptions(name, r.value); sel.value = r.value; sel.dataset.last = r.value; }
        catch (err) { toast(err.message, true); sel.value = last; }
      } else sel.value = last;
      box.remove(); sel.hidden = false; sel.focus();
    };
    const [add, cancel] = box.querySelectorAll('button');
    add.onclick = () => finish(true); cancel.onclick = () => finish(false);
    inp.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); finish(true); } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
  }, true);
  form.addEventListener('click', e => {
    const add = e.target.closest('[data-addm]'), rm = e.target.closest('[data-rmm]'), ed = e.target.closest('[data-editlbl]');
    if (add) {
      const g = add.closest('.mgroup'), rows = g.querySelector('.mrows');
      rows.insertAdjacentHTML('beforeend', methodRow(add.dataset.addm, {}, g.dataset.prim === '1', !rows.children.length));
      rows.lastElementChild.querySelector('.mv, input').focus();
    }
    if (rm) { const g = rm.closest('.mgroup'), row = rm.closest('.mrow'), was = row.querySelector('.mprim input')?.checked; row.remove(); if (was) { const r = g.querySelector('.mprim input'); if (r) r.checked = true; } }
    if (ed) {
      const name = ed.dataset.editlbl, g = ed.closest('.mgroup'), open = g.querySelector('.lbledit');
      if (open) return open.remove();
      g.querySelector('.mhead').insertAdjacentHTML('afterend', `<div class="lbledit"><label for="le_${name}">One label per line. Removing a label here doesn't change entries that already use it.</label><textarea id="le_${name}" rows="5">${esc((LISTS[name] || []).join('\n'))}</textarea><div><button type="button" class="btn sm primary" data-lsave>Save labels</button> <button type="button" class="btn sm" data-lcancel>Cancel</button></div></div>`);
      g.querySelector('.lbledit textarea').focus();
    }
    const ls = e.target.closest('[data-lsave]'), lc = e.target.closest('[data-lcancel]');
    if (lc) lc.closest('.lbledit').remove();
    if (ls) (async () => {
      const box = ls.closest('.lbledit'), name = box.closest('.mgroup').querySelector('[data-editlbl]').dataset.editlbl;
      try { const r = await put('/lists/' + name, { items: box.querySelector('textarea').value.split('\n') }); LISTS[name] = r.items; }
      catch (err) { return toast(err.message, true); }
      form.querySelectorAll(`select[data-managed="${name}"]`).forEach(sel => { const v = sel.value; sel.innerHTML = managedOptions(name, v); sel.value = v; });
      box.remove(); toast('Labels saved');
    })();
  });
  form.addEventListener('change', e => { const r = e.target.closest('.mprim input'); if (r) r.closest('.mrows').querySelectorAll('.mprim input').forEach(x => { if (x !== r) x.checked = false; }); });
}

/* ---------- phones, emails and addresses: grouped rows with labels, like phone and email address books ---------- */
const LBL_LIST = { phone: 'phone_labels', email: 'email_labels', address: 'address_labels' };
const KIND_NAME = { phone: 'Phone', email: 'Email', address: 'Address' }, KIND_PLURAL = { phone: 'Phone numbers', email: 'Email addresses', address: 'Other addresses' };
const parseAddr = v => { if (v && typeof v === 'object') return v; try { return JSON.parse(v || '{}') || {}; } catch { return { street: String(v || '') }; } };
const addrText = (a, home) => [a.street, a.address2, [a.city, [a.region, a.postcode].filter(Boolean).join(' ')].filter(Boolean).join(', '), a.country && a.country !== 'other' && a.country !== home ? cname(a.country) : ''].filter(Boolean).join('\n');
const defLabel = k => listOf(LBL_LIST[k]).find(x => k !== 'address' || x !== 'Billing') || '';   // the main address is the billing one, so another address starts as something else
function methodRow(k, p = {}, prim = false, isPrim = false) {
  const lab = p.label || defLabel(k), sel = `<select class="ml" data-managed="${LBL_LIST[k]}" aria-label="Label">${managedOptions(LBL_LIST[k], lab)}</select>`, rm = `<button type="button" class="link mrm" data-rmm aria-label="Remove">✕</button>`;
  if (k === 'address') {
    const a = parseAddr(p.value);
    return `<div class="mrow addr" data-kind="address">${sel}<div class="maddr"><input class="ma" data-part="street" placeholder="Street address" value="${esc(a.street || '')}" aria-label="Street"><input class="ma" data-part="address2" placeholder="Apartment, suite, floor" value="${esc(a.address2 || '')}" aria-label="Address line 2"><input class="ma" data-part="city" placeholder="City" value="${esc(a.city || '')}" aria-label="City"><input class="ma" data-part="region" placeholder="State / county" value="${esc(a.region || '')}" aria-label="State or county"><input class="ma" data-part="postcode" placeholder="ZIP / postcode" value="${esc(a.postcode || '')}" aria-label="ZIP or postcode"><select class="ma" data-part="country" aria-label="Country"><option value="">Country</option>${COUNTRIES.map(([c, n]) => `<option value="${esc(c)}" ${c === a.country ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>${rm}</div>`;
  }
  return `<div class="mrow" data-kind="${k}">${sel}<input class="mv" type="${k === 'email' ? 'email' : 'tel'}" maxlength="200" placeholder="${k === 'email' ? 'name@example.com' : 'Phone number'}" value="${esc(p.value || '')}" aria-label="${KIND_NAME[k]}">${prim ? `<label class="mprim" title="The main ${k === 'email' ? 'email: invoices and messages go here' : 'number'}"><input type="radio" ${isPrim ? 'checked' : ''}> Main</label>` : ''}${rm}</div>`;
}
// f.kinds: which groups; f.primary: { phone: ['phone', 'phone_label'], … } the record's own main columns
function methodsInput(f, vals) {
  const pts = Array.isArray(vals.points) ? vals.points : [];
  return `<div class="methods">${f.kinds.map(k => {
    const pc = f.primary && f.primary[k], rows = [...(pc && vals[pc[0]] ? [{ kind: k, value: vals[pc[0]], label: vals[pc[1]] }] : []), ...pts.filter(p => p.kind === k)]; if (f.open && !rows.length) rows.push({});
    return `<div class="mgroup" data-kind="${k}" data-prim="${pc ? 1 : 0}"><div class="mhead"><span>${f.kinds.length === 1 && f.title ? esc(f.title) : KIND_PLURAL[k]}</span><button type="button" class="link" data-editlbl="${LBL_LIST[k]}">Edit labels</button></div>
      <div class="mrows">${rows.map((p, n) => methodRow(k, p, !!pc, !!pc && n === 0)).join('')}</div>
      <button type="button" class="btn sm" data-addm="${k}">+ Add ${k === 'address' ? 'an address' : k === 'email' ? 'an email' : 'a phone number'}</button></div>`;
  }).join('')}</div>`;
}
function methodsRead(f, form, out) {             // the main rows go to the record's own columns; the rest are extra points
  out.points = out.points || [];
  for (const k of f.kinds) {
    const g = form.querySelector(`.mgroup[data-kind="${k}"]`); if (!g) continue;
    const rows = [...g.querySelectorAll('.mrow')].map(r => {
      const label = r.querySelector('.ml').value === '__add__' ? '' : r.querySelector('.ml').value;
      if (k === 'address') { const v = {}; r.querySelectorAll('.ma').forEach(i => { if (i.value.trim()) v[i.dataset.part] = i.value.trim(); }); return Object.keys(v).some(x => x !== 'country') ? { kind: k, label, value: v } : null; }
      const v = r.querySelector('.mv').value.trim(); return v ? { kind: k, label, value: v, main: !!r.querySelector('.mprim input')?.checked } : null;
    }).filter(Boolean);
    const pc = f.primary && f.primary[k];
    if (pc) { const m = rows.find(r => r.main) || rows[0]; out[pc[0]] = m ? m.value : ''; out[pc[1]] = m ? m.label : ''; rows.splice(rows.indexOf(m), m ? 1 : 0); }
    out.points.push(...rows.map(({ kind, label, value }) => ({ kind, label, value })));
  }
}
// on a record's page: every phone, email and address with its label, the main one first
function methodRows(main, points, kinds = ['phone', 'email', 'address'], home = '') {
  const items = [...main.filter(m => m.value), ...(points || [])];
  return kinds.map(k => items.filter(i => i.kind === k).map((i, n) => {
    const lbl = i.label ? ` <span class="mlbl">${esc(i.label)}</span>` : '';
    const val = k === 'email' ? `<a href="mailto:${esc(i.value)}">${esc(i.value)}</a>` : k === 'phone' ? telA(i.value) : `<span style="white-space:pre-line">${esc(typeof i.value === 'string' && !i.value.startsWith('{') ? i.value : addrText(parseAddr(i.value), home))}</span>`;
    return `<div>${n ? '' : KIND_NAME[k]}</div><div class="mval">${val}${lbl}</div>`;
  }).join('')).join('');
}

/* ---------- stages ---------- */
const STAGES = [['new', 'New'], ['contacted', 'Contacted'], ['meeting', 'Meeting'], ['proposal', 'Proposal'], ['won', 'Won'], ['lost', 'Lost']];
const STAGE_OPEN = ['new', 'contacted', 'meeting', 'proposal'], STAGE_P = { new: 0.1, contacted: 0.2, meeting: 0.4, proposal: 0.6 };
const stageName = k => (STAGES.find(s => s[0] === k) || [k, k])[1];
const stageBadge = k => `<span class="stg stg-${esc(k)}">${esc(stageName(k))}</span>`;
const sumCur = (rows, f = d => d.value) => { const o = {}; for (const d of rows) o[d.currency] = (o[d.currency] || 0) + f(d); return o; };
const curTxt = o => Object.entries(o || {}).filter(([, v]) => v).map(([c, v]) => money(v, c)).join(' + ') || money(0, S.base_currency || 'USD');
async function refreshBadge() {
  const el = $('#leadBadge'); if (!el) return;
  if (!can('contacts')) return el.classList.add('hidden');
  try { const n = (await get('/deals/badge', true)).new; el.textContent = n; el.classList.toggle('hidden', !n); } catch { }
  try {
    const b = await get('/nav/badges', true), set = (id, n, what) => { const e = $(id); if (!e) return; e.textContent = n > 99 ? '99+' : n; e.title = n + ' ' + what; e.classList.toggle('hidden', !n); };
    if (b.used) { NAV_USED = b.used; applyNav(); } set('#taskBadge', b.tasks || 0, 'follow-ups due or late'); set('#invBadge', b.overdue || 0, 'overdue invoices');
  } catch { }
}

/* ---------- notes & follow-ups timeline ---------- */
const NOTE_TYPES = [['note', 'Note'], ['call', 'Call'], ['email', 'Email'], ['meeting', 'Meeting'], ['task', 'To-do']];
const NOTE_CACHE = {};
function noteItem(a, t, L, parent, o) {
  NOTE_CACHE[a.id] = a;
  const pk = Object.keys(parent)[0], about = o.showAbout && a.about && (a.deal_id ? true : String(a[pk]) !== String(parent[pk]))
    ? ` · <a href="${esc(a.href)}">${a.deal_id ? 'Lead: ' : ''}${esc(a.about)}</a>` : '';
  if (a.type === 'system') return `<div class="sys">${esc(a.text)} <span class="muted">· ${esc(fdate(a.date, L))}${about}</span></div>`;
  const hasDue = !!a.due_date, late = hasDue && !+a.done && a.due_date < t, isToday = hasDue && !+a.done && a.due_date === t;
  const due = hasDue ? `<span class="due ${+a.done ? 'ok' : late ? 'late' : isToday ? 'today' : ''}">${+a.done ? 'Done' : late ? 'Overdue ·' : isToday ? 'Today' : 'Follow up'}${isToday && !+a.done ? '' : ' ' + esc(fdate(a.due_date, L))}</span>` : '';
  const edit = can('contacts', 'edit');
  return `<div class="note ${+a.done ? 'done' : ''} ${+a.pinned ? 'pinned' : ''}">
    ${edit && (hasDue || a.type === 'task') ? `<input type="checkbox" class="ck" data-notedone="${a.id}" ${+a.done ? 'checked' : ''} aria-label="Mark done">` : '<span class="dot"></span>'}
    <div class="nb"><div class="nh"><span class="badge ty-${esc(a.type)}">${esc((NOTE_TYPES.find(x => x[0] === a.type) || [0, a.type])[1])}</span>${+a.pinned ? '<span class="pinmark">Pinned</span>' : ''}${due}</div>
    ${a.type === 'email' ? `<div class="nt">${esc(a.text)}</div>` : `<div class="nt rt">${RT.html(a.text)}</div>`}
    <div class="nm muted">${esc(fdate(a.date, L))}${a.by ? ' · ' + esc(a.by) : ''}${about}</div></div>
    ${edit ? `<div class="na"><span class="link" data-pin="${a.id}">${+a.pinned ? 'Unpin' : 'Pin'}</span><span class="link" data-editnote="${a.id}">Edit</span><span class="link" data-delnote="${a.id}" aria-label="Delete note">✕</span></div>` : ''}</div>`;
}
/* notes and, on a person, the money side of their history (invoices, payments, quotes, credit notes) in one timeline */
const TL_FILTERS = [['all', 'All'], ['notes', 'Notes'], ['email', 'Emails'], ['money', 'Money']];
const tlFilter = () => { const f = getPref('tlFilter', 'all'); return TL_FILTERS.some(x => x[0] === f) ? f : 'all'; };
const tlKind = a => a.type === 'email' ? 'email' : a.type === 'system' ? 'system' : 'notes';
function moneyItem(m, L) {
  return `<div class="note tlm ${m.good ? 'good' : ''}" data-kind="money"><span class="dot"></span><div class="nb"><div class="nh"><span class="badge ty-${esc(m.kind)}">${esc(m.label)}</span></div>
    <div class="nt"><a href="${esc(m.href)}">${esc(m.text)}</a></div><div class="nm muted">${esc(fdate(localDay(m.at), L))}${m.by ? ' · ' + esc(m.by) : ''}</div></div></div>`;
}
function timelineHtml(notes, money, t, L, parent, o) {
  const tag = (html, kind) => html.replace(/^<div /, `<div data-kind="${kind}" `);
  const pinned = notes.filter(a => +a.pinned), rest = notes.filter(a => !+a.pinned);
  const items = [...rest.map(a => ({ d: String(a.date || ''), html: tag(noteItem(a, t, L, parent, o), tlKind(a)) })), ...(money || []).map(m => ({ d: localDay(m.at), html: moneyItem(m, L), money: true }))];
  items.sort((x, y) => y.d.localeCompare(x.d) || (x.money === y.money ? 0 : x.money ? 1 : -1));
  return [...pinned.map(a => tag(noteItem(a, t, L, parent, o), tlKind(a))), ...items.map(x => x.html)].join('');
}
function notesCard(parent, notes, o = {}) {
  const t = today(), L = o.locale || (S && S.default_locale) || 'en-US', edit = can('contacts', 'edit');
  const composer = edit ? `<form class="composer" data-composer='${esc(JSON.stringify(parent))}'>
    <div class="ctype" role="radiogroup" aria-label="Type">${NOTE_TYPES.map(([v, l], i) => `<label class="chip"><input type="radio" name="ntype" value="${v}" ${i ? '' : 'checked'}><span>${l}</span></label>`).join('')}</div>
    <textarea data-fmt name="text" rows="2" placeholder="Write a note, log a call or set a follow-up…  (Ctrl/⌘+Enter to add)" aria-label="Note"></textarea>
    <div class="crow"><span class="muted">Follow up:</span><button type="button" class="btn sm" data-fu="1">Tomorrow</button><button type="button" class="btn sm" data-fu="7">In a week</button><button type="button" class="btn sm" data-fu="30">In a month</button><input type="date" name="due" aria-label="Follow-up date"><label class="pin"><input type="checkbox" name="pin"> Pin</label><button class="btn primary sm">Add</button></div></form>` : '';
  const mailable = edit && !o.mailAbove && (parent.contact_id || parent.deal_id);
  return `<div class="card notes"><div class="bar"><b class="grow">${o.money ? "Activity" : "Notes &amp; follow-ups"}</b>${mailable ? `<button type="button" class="btn sm" data-compose='${esc(JSON.stringify(parent))}'>Email</button>` : ''}${notes.filter(n => n.type !== 'system').length ? `<span class="muted">${notes.filter(n => n.type !== 'system').length}</span>` : ''}</div>${composer}
    ${o.money ? `<div class="seg tlf" role="group" aria-label="Show in timeline">${TL_FILTERS.map(([k, l]) => `<button type="button" data-tlf="${k}" class="${k === tlFilter() ? 'on' : ''}" aria-pressed="${k === tlFilter()}">${l}</button>`).join('')}</div>` : ''}
    <div class="tl2${o.short ? ' short' : ''}" data-f="${o.money ? tlFilter() : 'all'}">${timelineHtml(notes, o.money, t, L, parent, o) || '<div class="muted" style="padding:6px 0">Nothing here yet.</div>'}</div>${o.short ? '<button type="button" class="link tlmore" data-tlall hidden>Show earlier activity</button>' : ''}</div>`;
}
function wireNotes(reload) {
  document.querySelectorAll('#main .tl2.short').forEach(t => { if (t.children.length <= 8) return t.classList.remove('short'); const b = t.parentElement.querySelector('[data-tlall]'); b.hidden = false; b.textContent = `Show ${t.children.length - 8} earlier`; });      // the latest eight, so projects and invoices stay in reach
  const m = $('#main'), sig = { signal: viewAbort.signal };
  m.addEventListener('click', guard(async e => {
    const tf = e.target.closest('[data-tlf]');
    if (tf) { setPref('tlFilter', tf.dataset.tlf); const box = tf.closest('.notes'); box.querySelector('.tl2').dataset.f = tf.dataset.tlf; box.querySelectorAll('[data-tlf]').forEach(b => { b.classList.toggle('on', b === tf); b.setAttribute('aria-pressed', b === tf); }); return; }
    const ta = e.target.closest('[data-tlall]'); if (ta) { ta.closest('.notes').querySelector('.tl2').classList.remove('short'); ta.remove(); return; }
    const cb = e.target.closest('[data-compose]');
    if (cb) { if (await composeEmail(JSON.parse(cb.dataset.compose))) reload(); return; }
    const el = e.target.closest('[data-fu],[data-pin],[data-editnote],[data-delnote]'); if (!el) return;
    if (el.dataset.fu) {
      const f = el.closest('form'), d = f.elements.due, v = addDays(today(), +el.dataset.fu); d.value = d.value === v ? '' : v;
      f.querySelectorAll('[data-fu]').forEach(b => b.classList.toggle('on', addDays(today(), +b.dataset.fu) === d.value)); return;
    }
    if (el.dataset.pin) { const a = NOTE_CACHE[el.dataset.pin]; await put('/activities/' + a.id, { pinned: +a.pinned ? 0 : 1 }); return reload(); }
    if (el.dataset.delnote) { if (await confirmBox('Delete this note?', 'Delete')) { await del('/activities/' + el.dataset.delnote); reload(); } return; }
    if (el.dataset.editnote) {
      const a = NOTE_CACHE[el.dataset.editnote];
      const v = await modal('Edit note', [{ name: 'type', label: 'Type', type: 'select', options: NOTE_TYPES }, { name: 'text', label: 'Note', type: 'textarea', fmt: 1 }, { name: 'date', label: 'Date', type: 'date' }, { name: 'due_date', label: 'Follow-up date (optional)', type: 'date' }, { name: 'pinned', label: 'Pin to the top', type: 'checkbox' }], a);
      if (v && v.text.trim()) { await put('/activities/' + a.id, v); reload(); }
    }
  }), sig);
  m.addEventListener('change', guard(async e => { if (e.target.dataset.notedone) { await put('/activities/' + e.target.dataset.notedone, { done: e.target.checked ? 1 : 0 }); reload(); } }), sig);
  m.addEventListener('submit', guard(async e => {
    const f = e.target.closest('[data-composer]'); if (!f) return; e.preventDefault();
    const text = f.elements.text.value.trim(); if (!text) { toast('Write something first', true); return f.elements.text.focus(); }
    await post('/activities', { ...JSON.parse(f.dataset.composer), type: f.elements.ntype.value, text, date: today(), due_date: f.elements.due.value || '', pinned: f.elements.pin.checked ? 1 : 0 });
    toast(f.elements.due.value ? 'Added with a follow-up' : 'Note added'); reload();
  }), sig);
  m.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target.closest('[data-composer]')) { e.preventDefault(); e.target.closest('form').requestSubmit(); } }, sig);
}

/* ---------- follow-ups ---------- */
const bucketLabel = { overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', nodate: 'No date' };
const cutText = (t, n) => { const p = RT.plain(t); return p.length > n ? p.slice(0, n) + '…' : p; };     // the words of a note, without its formatting marks
// follow-ups are notes with a date, a lead's next step (id 'L' + the lead), or a project's task (id 'T' + project:task)
const saveFollow = (id, b) => /^T/.test(id) ? put(`/projects/${String(id).slice(1).replace(':', '/tasks/')}`, { ...('done' in b ? { done: b.done } : {}), ...('text' in b ? { title: RT.plain(b.text).replace(/\s+/g, ' ').slice(0, 300) } : {}), ...('due_date' in b ? { due_date: b.due_date } : {}) }) : !/^L/.test(id) ? put('/activities/' + id, b) : put('/deals/' + String(id).slice(1), b.done ? { next_step: '', next_step_date: '' } : { ...('text' in b ? { next_step: RT.plain(b.text).replace(/\s+/g, ' ').slice(0, 300) } : {}), ...('due_date' in b ? { next_step_date: b.due_date } : {}) });
function taskRow(t, L = 'en-US') {
  const cls = t.bucket === 'overdue' ? 'late' : t.bucket === 'today' ? 'today' : '';
  return `<div class="task ${+t.done ? 'done' : ''}"><input type="checkbox" data-done="${t.id}" ${+t.done ? 'checked' : ''} aria-label="Mark done"><span><b>${esc(cutText(t.text, 90))}</b><br><a href="${esc(t.href)}">${esc(t.about)}</a>${t.due_date ? ` · <span class="due ${cls}">${t.bucket === 'overdue' ? 'overdue ' : ''}${esc(fdate(t.due_date, L))}</span>` : ''}</span></div>`;
}
function followupsPanel(tasks) {
  if (!can('contacts')) return '';
  return `<div class="bar"><h2 class="grow">Follow-ups <small class="muted">next 7 days</small></h2><a href="#/tasks">All follow-ups</a></div>${tasks.length ? `<div class="card">${tasks.map(t => taskRow(t)).join('')}</div>` : '<div class="empty">Nothing due in the next 7 days. Lead next steps and notes with a follow-up date show here.</div>'}`;
}
// asks for a new follow-up and saves it; true when one was added (the Follow-ups and Week screens)
async function newFollowUp(due_date = addDays(today(), 1)) {
  const [people, deals] = await Promise.all([get('/contacts'), get('/deals')]);
  const v = await modal('New follow-up', [{ name: 'on', label: 'About', type: 'select', options: [...deals.filter(d => d.open).map(d => ['d' + d.id, `Lead: ${d.title}`]), ...people.map(c => ['c' + c.id, clientLabel(c)])] }, { name: 'text', label: 'What needs doing?', type: 'textarea' }, { name: 'due_date', label: 'When', type: 'date' }], { due_date });
  if (!v || !v.text.trim()) return false;
  await post('/activities', { text: v.text, type: 'task', due_date: v.due_date, date: today(), ...(v.on[0] === 'd' ? { deal_id: +v.on.slice(1) } : { contact_id: +v.on.slice(1) }) }); return true;
}
const FTABS = [['all', 'All open', () => true], ['overdue', 'Late'], ['today', 'Today'], ['week', 'Next 7 days'], ['later', 'Later'], ['nodate', 'No date']].map(([k, l, f]) => [k, l, f || (x => x.bucket === k)]);
async function tasksView() {
  const Q = qs(), done = Q.get('f') === 'done', q = Q.get('q') || '', r = await get('/tasks' + (done ? '?f=done' : '')), edit = can('contacts', 'edit'), tab = FTABS.find(t => t[0] === Q.get('tab')) || FTABS[0], L = S.default_locale;
  const base = r.rows.filter(x => [x.text, x.about, x.contact_name, x.contact_company, x.email].join(' ').toLowerCase().includes(q.toLowerCase())), rows = done ? base : base.filter(tab[2]);
  const groups = done ? [['done', rows]] : ['overdue', 'today', 'week', 'later', 'nodate'].map(b => [b, rows.filter(x => x.bucket === b)]).filter(g => g[1].length);
  const b = (a, l, c = 'btn sm') => `<button type="button" class="${c}" data-fa="${a}">${l}</button>`;
  const ok = x => x.task ? can('projects', 'edit') : edit;
  const row = x => `<div class="task fu ${+x.done ? 'done' : ''}" data-fid="${x.id}"><input type="checkbox" data-done="${x.id}" ${+x.done ? 'checked' : ''} ${ok(x) ? '' : 'disabled'} aria-label="Done: ${esc(cutText(x.text, 60))}"><span><b>${esc(cutText(x.text, 160))}</b><br><a href="${esc(x.href)}">${esc(x.about)}</a>${x.due_date ? ` · <span class="due ${x.bucket === 'overdue' ? 'late' : x.bucket === 'today' ? 'today' : ''}">${x.bucket === 'overdue' ? plural(-dayDiff(x.due_date), 'day') + ' late' : x.bucket === 'today' ? 'today' : esc(fdate(x.due_date, L))}</span>` : ''}</span>${done || !ok(x) ? '' : `<div class="fuact">${x.phone ? `<a class="btn sm" href="tel:${esc(telHref(x.phone))}">Call</a>` : ''}${x.email && (x.deal_id || x.client_id) ? b('email', 'Email') : ''}<details class="menu rowmenu"><summary class="btn sm" aria-label="More for ${esc(cutText(x.text, 40))}">⋯</summary><div class="pop" role="menu">${b('change', 'Change', 'mi')}${b('d1', 'Move to tomorrow', 'mi')}${b('d7', 'Move a week on', 'mi')}${b('del', 'Delete', 'mi danger')}</div></details></div>`}</div>`;
  const none = done ? (q ? 'Nothing done matches that search.' : 'Nothing completed yet.') : q ? 'No follow-ups match. <button type="button" class="btn sm" id="fClear">Show all follow-ups</button>' : tab[0] !== 'all' && r.rows.length ? 'Nothing here. <button type="button" class="btn sm" id="fClear">Show all follow-ups</button>' : 'All clear. Add a follow-up date to a note on any person, project or lead and it will appear here.';
  view(`<div class="bar"><h1 class="grow">Follow-ups</h1><div class="seg" role="group" aria-label="Open or done"><button data-f="" class="${done ? '' : 'on'}">Open</button><button data-f="done" class="${done ? 'on' : ''}">Done</button></div><input id="fq" placeholder="Search follow-ups…" aria-label="Search follow-ups" value="${esc(q)}">${edit ? '<button class="btn primary" id="newTask">+ Follow-up</button>' : ''}</div>
  ${done ? '' : listTabs(FTABS, base, tab[0])}
  ${groups.length && rows.length ? groups.map(([k, l]) => `<h2 class="${k === 'overdue' ? 'neg' : ''}">${done ? 'Recently done' : k === 'overdue' ? 'Late' : bucketLabel[k]} <span class="muted">${l.length}</span></h2><div class="card">${l.map(row).join('')}</div>`).join('') : `<div class="empty">${none}</div>`}`);
  if (!done) { const n = k => r.rows.filter(x => x.bucket === k).length; subline([plural(r.rows.length, 'open follow-up'), n('overdue') && n('overdue') + ' late', n('today') && n('today') + ' due today']); }
  const go = (t = tab[0], f = done) => { location.hash = listHash('tasks', { f: f ? 'done' : '', tab: f ? '' : t, q: $('#fq').value.trim() }); }, again = async () => { const y = scrollY; await tasksView(); refreshBadge(); requestAnimationFrame(() => scrollTo(0, y)); };
  $('#main').querySelectorAll('.seg button[data-f]').forEach(x => x.onclick = () => go('all', x.dataset.f === 'done'));
  $('#fq').onchange = () => go(); if ($('#fClear')) $('#fClear').onclick = () => { location.hash = '#/tasks'; };
  $('#main').onchange = guard(async e => { if (e.target.dataset.done) { const on = e.target.checked; await saveFollow(e.target.dataset.done, { done: on ? 1 : 0 }); toast(on ? 'Marked done' : 'Open again'); await again(); } });
  $('#main').onclick = guard(async e => {
    const tb = e.target.closest('.ptabs [data-tab]'); if (tb) return go(tb.dataset.tab);
    const x = e.target.closest('[data-fa]'); if (!x) return; const t = r.rows.find(y => y.id == x.closest('[data-fid]').dataset.fid), a = x.dataset.fa; if (x.closest('details')) x.closest('details').open = false;
    if (a === 'email') { if (await composeEmail(t.deal_id ? { deal_id: t.deal_id } : { contact_id: t.client_id })) await again(); return; }
    if (a === 'del') { if (!await confirmBox(t.lead ? 'Remove this next step from the lead?' : t.task ? 'Delete this task from the project?' : 'Delete this follow-up? If it is a note, the note goes too.', t.lead ? 'Remove' : 'Delete')) return; await (t.lead ? saveFollow(t.id, { done: 1 }) : del(t.task ? `/projects/${t.id.slice(1).replace(':', '/tasks/')}` : '/activities/' + t.id)); toast('Deleted'); return again(); }
    if (a === 'change') {
      const v = await modal('Change follow-up', [{ name: 'text', label: 'What needs doing?', type: 'textarea', fmt: 1 }, { name: 'due_date', label: 'When', type: 'date' }], { text: t.text, due_date: t.due_date }, { submit: 'Save' });
      if (!v) return; if (!v.text.trim()) return toast('Say what needs doing', true); await saveFollow(t.id, { text: v.text.trim(), due_date: v.due_date || '' }); toast('Saved'); return again();
    }
    const from = t.due_date && t.due_date > today() ? t.due_date : today(), to = a === 'd1' ? addDays(today(), 1) : addDays(from, 7); await saveFollow(t.id, { due_date: to }); toast('Moved to ' + fdate(to, L)); await again();
  });
  if ($('#newTask')) $('#newTask').onclick = guard(async () => { if (await newFollowUp()) tasksView(); });
}

/* ---------- leads ---------- */
function dealChips(d) {
  const t = [];
  if (+d.seen === 0) t.push('<span class="chipn new">New enquiry</span>');
  if (d.open) {
    if (d.overdue) t.push(`<span class="chipn late">Next step overdue</span>`);
    else if (d.no_next) t.push('<span class="chipn warn">No next step</span>');
  }
  return t.join('');
}
function dealCard(d, edit) {
  return `<a class="pcard lcard" ${edit ? 'draggable="true"' : ''} data-id="${d.id}" href="#/deal/${d.id}"><b>${esc(d.title)}</b>
    <span class="muted">${esc([d.who, d.org].filter(Boolean).join(' · '))}</span>
    ${tagList(d).length ? `<span class="tags">${tagChips(d)}</span>` : ''}${d.value ? `<span class="val">${money(d.value, d.currency)}</span>` : ''}
    ${d.next_step || d.next_step_date ? `<span class="nx ${d.overdue ? 'late' : ''}">${esc(d.next_step || 'Follow up')}${d.next_step_date ? ` · ${esc(fdate(d.next_step_date, S.default_locale))}` : ''}</span>` : ''}
    <span class="meta">${dealChips(d)}${d.source ? `<span class="muted">${esc(d.source)}</span>` : ''}<span class="muted">${d.days_in_stage}d</span></span>
    ${edit ? `<select class="mv" aria-label="Move to stage" data-mv="${d.id}">${STAGES.map(([k, l]) => `<option value="${k}" ${k === d.stage ? 'selected' : ''}>${k === d.stage ? 'Stage: ' : 'Move to '}${l}</option>`).join('')}</select>` : ''}</a>`;
}
async function askLost(d) {            // returns the reason, or null when cancelled
  const v = await modal(`Mark “${d.title}” as lost`, [{ name: 'lost_reason', label: 'Why was it lost?', type: 'select', managed: 'lost_reasons' }], { lost_reason: listOf('lost_reasons')[0] || '' }, { submit: 'Mark as lost' });
  return v ? v.lost_reason : null;
}
async function moveStage(d, to, before_id) {
  let lost_reason;
  if (to === 'lost' && d.stage !== 'lost') { lost_reason = await askLost(d); if (lost_reason === null) return false; }
  await post(`/deals/${d.id}/stage`, { stage: to, lost_reason, before_id: before_id || undefined });
  if (to !== d.stage) toast(to === 'won' ? 'Won — added to your contacts' : `Moved to ${stageName(to)}`);
  refreshBadge(); return true;
}
const addLead = guard(async () => { const id = await editDeal(); if (id) location.hash = '#/deal/' + id; });
async function editDeal(d = {}) {
  const fresh = !d.id, people = fresh ? await get('/contacts') : [];
  const v = await modal(fresh ? 'New lead' : 'Edit lead', [
    { name: 'title', label: 'What is it for? (optional, we will name it after the lead)' },
    ...(fresh ? [{ name: 'contact_id', label: 'Existing contact', type: 'select', options: [['', '— New person —'], ...people.map(c => [c.id, clientLabel(c)])] }] : []),
    ...NAME_FIELDS('lead_'), { name: 'lead_company', label: 'Company' }, ...(d.contact_id ? [{ name: 'lead_email', label: 'Email', type: 'email' }, { name: 'lead_phone', label: 'Phone' }] : [{ name: 'methods', label: 'Phone and email', type: 'methods', kinds: ['phone', 'email'], open: true, primary: { phone: ['lead_phone', 'phone_label'], email: ['lead_email', 'email_label'] } }]),
    { name: 'value', label: 'Estimated value', type: 'money' }, { name: 'currency', label: 'Currency', type: 'select', options: CURRENCIES },
    { name: 'source', label: 'Where did it come from?', type: 'select', managed: 'lead_sources' }, { name: 'stage', label: 'Stage', type: 'select', options: STAGES.map(([k, l]) => [k, l]) },
    { name: 'expected_close', label: 'Expected close date', type: 'date' }, { name: 'next_step', label: 'Next step' }, { name: 'next_step_date', label: 'Next step date', type: 'date' },
    { name: 'tags', label: 'Tags (separate with commas)' }, ...cfFields(),
    ...(fresh ? [{ name: 'note', label: 'What do they need? (saved as the first note)', type: 'textarea', fmt: 1 }] : []),
  ], { ...(fresh ? { currency: S.base_currency, stage: 'new', source: listOf('lead_sources')[0] || '', ...d } : d), ...cfVals(d) }, {
    onchange: (n, f) => { if (n !== 'contact_id') return; const c = people.find(x => x.id == f.elements.contact_id.value); if (!c) return; f.elements.lead_first_name.value = c.first_name || ''; f.elements.lead_last_name.value = c.last_name || ''; f.elements.lead_company.value = c.company || ''; for (const k of ['email', 'phone']) { const x = f.querySelector(`.mgroup[data-kind="${k}"] .mv`); if (x) x.value = c[k] || ''; } f.elements.currency.value = c.currency; },
  });
  if (!v) return;
  cfPack(v); v.contact_id = v.contact_id ? +v.contact_id : null; if (!fresh) delete v.contact_id;
  if (!v.title.trim() && !v.lead_first_name.trim() && !v.lead_last_name.trim() && !v.lead_company.trim()) return toast('Add a name, a company or a title', true);
  if (fresh) return (await post('/deals', v)).id;
  if (v.stage !== d.stage && v.stage === 'lost' && !d.lost_reason) { const r = await askLost({ ...d, title: v.title || d.title }); if (r === null) return; v.lost_reason = r; }
  await put('/deals/' + d.id, v); return d.id;
}
const LTABS = [['all', 'All', () => true], ['open', 'Open', d => d.open], ['due', 'Due now', d => d.open && !!d.next_step_date && d.next_step_date <= today()], ['none', 'No next step', d => d.no_next], ['won', 'Won', d => d.stage === 'won'], ['lost', 'Lost', d => d.stage === 'lost'],
  ['attn', '', d => d.open && (d.overdue || d.no_next)]];       // the last is the "Needs attention" box, not a tab
// column, what its cell holds, and its class; views.js says which ones List starts with
const LCOLS = L => [['Lead', d => `<b>${esc(d.title)}</b> ${dealChips(d)}${[d.who, d.org].some(x => x && x !== d.title) ? `<div class="muted pl">${esc([d.who, d.org].filter(x => x && x !== d.title).join(' · '))}</div>` : ''}`, 'pc-lead'],
  ['Contact', d => esc(d.who)], ['Company', d => esc(d.org)], ['Email', d => d.email ? `<a href="mailto:${esc(d.email)}">${esc(d.email)}</a>` : '', 'pc-email'], ['Phone', d => d.phone ? `<a href="tel:${esc(d.phone.replace(/[^\d+]/g, ''))}">${esc(d.phone)}</a>` : '', 'pc-phone'],
  ['Stage', d => stageBadge(d.stage)], ['Value', d => d.value ? money(d.value, d.currency) : '', 'r'], ['Source', d => esc(d.source)],
  ['Next step', d => `${esc(d.next_step)}${d.next_step_date ? ` <span class="${d.overdue ? 'neg' : 'muted'}">${esc(fdate(d.next_step_date, L))}</span>` : ''}`], ['Expected close', d => esc(fdate(d.expected_close, L))], ['Tags', d => tagChips(d)], ['In stage', d => `${d.days_in_stage}d`, 'r'], ['Added', d => esc(fdate(String(d.created_at || '').slice(0, 10), L))],
  ...CFIELDS.map(f => [f.label, d => esc(f.type === 'date' ? fdate(cfData(d)[f.key], L) : cfData(d)[f.key] ?? '')])];
// shared by the Prospects and Leads lists: show only the rows that fit. A ticked row that is filtered out is no longer ticked, so a bulk action only touches what you can see
function showOnly(ids, idOf) {
  let n = 0;
  document.querySelectorAll('#main table.flist tbody tr, #main .vcard').forEach(tr => { const out = !ids.has(idOf(tr)); tr.classList.toggle('hidden', out); if (!out) n++; const c = out && tr.querySelector('.cpick:checked'); if (c) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } });
  document.dispatchEvent(new CustomEvent('crm:filtered')); fitList(); return n;
}
function fitList() {             // a List with more columns than fit scrolls sideways instead of losing the last ones
  const t = document.querySelector('#main > table.flist'); if (!t) return; t.classList.remove('wide');
  const m = t.parentElement, r = m.getBoundingClientRect().right - parseFloat(getComputedStyle(m).paddingRight); t.classList.toggle('wide', t.getBoundingClientRect().right > r + 1);
}
const wireFit = () => { const sig = { signal: viewAbort.signal }; addEventListener('resize', fitList, sig); $('#main').addEventListener('change', e => { if (e.target.closest('.colpick')) fitList(); }, sig); $('#main').addEventListener('click', e => { if (e.target.closest('.colpick [data-reset]')) fitList(); }, sig); };
async function leadsView() {
  let deals = await get('/deals'); const edit = can('contacts', 'edit'), Q = qs();
  const mode = getPref('leadView', 'board'), list = mode === 'list' || mode === 'grid'; let showClosed = getPref('leadClosed', '1') === '1';
  const sources = () => [...new Set([...listOf('lead_sources'), ...deals.map(d => d.source).filter(Boolean)])];
  const F = { tab: LTABS.some(t => t[0] === Q.get('tab')) ? Q.get('tab') : 'all', q: Q.get('q') || '', src: Q.get('src') || '', tag: Q.get('tag') || '' };
  view(`<div class="bar"><h1 class="grow">Leads</h1>${leadPages('#/leads')}<input id="q" placeholder="Search leads…" aria-label="Search leads" value="${esc(F.q)}"><select id="src" aria-label="Source"><option value="">All sources</option>${sources().map(s => `<option>${esc(s)}</option>`).join('')}</select>${tagSelect(deals)}${edit ? '<button class="btn primary" id="newLead">+ New lead</button>' : ''}</div>
  <div id="strip"></div><div class="seg ptabs" role="group" aria-label="Show"></div><div id="leadBody"></div>`);
  $('#src').value = F.src; if ($('#src').value !== F.src) { $('#src').value = ''; F.src = ''; }
  if ($('#tagf')) $('#tagf').value = F.tag; if (F.tag && $('#tagf')?.value !== F.tag) { F.tag = ''; if ($('#tagf')) $('#tagf').value = ''; }
  if (list && deals.length) {
    const C = LCOLS(S.default_locale), at = d => STAGES.findIndex(s => s[0] === d.stage);
    $('#leadBody').insertAdjacentHTML('afterend', `<table id="lTable" class="flist"><thead><tr>${C.map(c => `<th${c[2] === 'r' ? ' class="r"' : ''}>${esc(c[0])}</th>`).join('')}</tr></thead><tbody>${[...deals].sort((a, b) => at(a) - at(b) || a.pos - b.pos).map(d => `<tr data-href="#/deal/${d.id}">${C.map(c => `<td${c[2] ? ` class="${c[2]}"` : ''}>${c[1](d)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
  }
  const text = d => [d.title, d.who, d.org, d.email, d.phone, d.source, d.next_step, d.tags, d.notes, cfText(d)].join(' ').toLowerCase();
  const paint = () => {
    const words = F.q.toLowerCase().split(/\s+/).filter(Boolean), tab = LTABS.find(t => t[0] === F.tab)[2];
    const vis = deals.filter(d => tab(d) && (!F.src || d.source === F.src) && hasTag(d, F.tag) && (!words.length || (t => words.every(w => t.includes(w)))(text(d))));
    const open = deals.filter(d => d.open), needs = open.filter(d => d.overdue || d.no_next), fresh = deals.filter(d => +d.seen === 0 && d.stage === 'new');
    $('#strip').innerHTML = deals.length ? `<div class="sumstrip leadstrip"><div><span>Open pipeline</span><b>${esc(curTxt(sumCur(open)))}</b><small>${open.length} lead${open.length === 1 ? '' : 's'}</small></div><div><span>Weighted forecast</span><b>${esc(curTxt(sumCur(open, d => Math.round(d.value * STAGE_P[d.stage]))))}</b><small>by stage odds</small></div>${fresh.length ? `<div><span>New enquiries</span><b>${fresh.length}</b><small>from your website</small></div>` : ''}<button class="strbtn ${F.tab === 'attn' ? 'on' : ''}" id="attn"><span>Needs attention</span><b>${needs.length}</b><small>${F.tab === 'attn' ? 'showing these · click to clear' : 'no next step, or overdue'}</small></button></div>` : '';
    document.querySelector('.ptabs').hidden = !deals.length;
    document.querySelector('.ptabs').innerHTML = LTABS.slice(0, -1).map(([k, l, f]) => `<button type="button" data-tab="${k}" class="${k === F.tab ? 'on' : ''}" aria-pressed="${k === F.tab}">${l} <span class="muted">${deals.filter(f).length}</span></button>`).join('');
    if (!deals.length) { $('#leadBody').innerHTML = `<div class="empty big"><h3>Track every enquiry in one place</h3><p>Add a lead when someone shows interest, set a next step, and move it along until it is won. Won leads become clients, with a quote or project in one click.</p>${edit ? '<p><button class="btn primary" id="newLead2">+ Add your first lead</button></p>' : ''}<p class="muted">Tip: turn on the website enquiry form in Settings and new leads will arrive here by themselves.</p></div>`; if ($('#newLead2')) $('#newLead2').onclick = addLead; if ($('#newLead')) $('#newLead').onclick = addLead; return; }
    if (list) {
      const n = showOnly(new Set(vis.map(d => '#/deal/' + d.id)), tr => tr.dataset.href);
      $('#leadBody').innerHTML = n ? '' : '<div class="empty">No leads match. <button type="button" class="btn sm" id="lClear">Clear filters</button></div>'; (document.querySelector('#main > .gridwrap') || $('#lTable')).classList.toggle('hidden', !n);
      return;
    }
    const col = ([k, label], closed) => { const rows = vis.filter(d => d.stage === k); const shown = closed ? rows.filter(d => Date.parse(today()) - Date.parse((d.closed_at || '').slice(0, 10) || today()) < 90 * 864e5) : rows;
      return `<section class="col" data-col="${k}" aria-label="${label}"><h3>${label} <span class="muted">${rows.length}${rows.length && sumCur(rows)[rows[0].currency] ? ' · ' + esc(curTxt(sumCur(rows))) : ''}</span></h3>${shown.map(d => dealCard(d, edit)).join('') || '<p class="muted empty-col">Nothing here</p>'}${closed && rows.length > shown.length ? `<p class="muted">${rows.length - shown.length} older, see the List view</p>` : ''}</section>`; };
    $('#leadBody').innerHTML = `<div class="leadboard"><div class="board">${STAGES.slice(0, 4).map(s => col(s)).join('')}</div>
      <div class="bar" style="margin-top:18px"><h2 class="grow">Closed</h2><button class="btn sm" id="togClosed">${showClosed ? 'Hide' : 'Show'}</button></div>
      ${showClosed ? `<div class="board two">${STAGES.slice(4).map(s => col(s, true)).join('')}</div>` : ''}</div>${edit ? '<p class="muted">Drag a card to another column, or use the menu on the card. Focus a card and press ← or → to move it.</p>' : ''}`;
    if ($('#togClosed')) $('#togClosed').onclick = () => { showClosed = !showClosed; setPref('leadClosed', showClosed ? '1' : '0'); paint(); };
  };
  const main = $('#main'), sig = { signal: viewAbort.signal };
  const set = o => {              // the filters live in the address, so Back, a refresh and saved views keep them
    Object.assign(F, o); const p = new URLSearchParams(); for (const [k, v] of Object.entries(F)) if (v && v !== 'all') p.set(k, v);
    const t = p.toString(); history.replaceState(null, '', '#/leads' + (t ? '?' + t : '')); paint();
  };
  paint(); wireFit(); setTimeout(() => { if (list && $('#lTable')) paint(); }, 0);          // again once the columns have been chosen
  const reload = async () => { deals = await get('/deals'); paint(); };
  $('#q').oninput = e => set({ q: e.target.value.trim() });
  $('#src').onchange = e => set({ src: e.target.value });
  if ($('#tagf')) $('#tagf').onchange = e => set({ tag: e.target.value });
  if ($('#newLead')) $('#newLead').onclick = addLead;
  main.addEventListener('click', e => {
    const t = e.target.closest('.ptabs [data-tab]'); if (t) { set({ tab: t.dataset.tab }); main.querySelector(`.ptabs [data-tab="${F.tab}"]`)?.focus(); }
    if (e.target.closest('#attn')) { set({ tab: F.tab === 'attn' ? 'all' : 'attn' }); $('#attn')?.focus(); }
    if (e.target.closest('#lClear')) { set({ tab: 'all', q: '', src: '', tag: '' }); $('#q').value = $('#src').value = ''; if ($('#tagf')) $('#tagf').value = ''; }
  }, sig);
  main.addEventListener('click', e => { if (e.target.closest('select.mv')) e.preventDefault(); }, sig);
  main.addEventListener('change', guard(async e => { const s = e.target.closest('select.mv'); if (!s) return; const d = deals.find(x => x.id == s.dataset.mv); if (!(await moveStage(d, s.value))) s.value = d.stage; else await reload(); }), sig);
  let dragId = null;
  main.addEventListener('dragstart', e => { const a = e.target.closest?.('.lcard'); if (a) { dragId = a.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); a.classList.add('drag'); } }, sig);
  main.addEventListener('dragend', e => { e.target.classList?.remove('drag'); main.querySelectorAll('.over').forEach(x => x.classList.remove('over')); dragId = null; }, sig);
  main.addEventListener('dragover', e => { const c = e.target.closest?.('.col'); if (c && dragId) { e.preventDefault(); main.querySelectorAll('.over').forEach(x => x !== c && x.classList.remove('over')); c.classList.add('over'); } }, sig);
  main.addEventListener('drop', guard(async e => {
    const c = e.target.closest?.('.col'); if (!c || !dragId) return; e.preventDefault();
    const id = dragId; dragId = null; const d = deals.find(x => x.id == id), onto = e.target.closest('.lcard');
    if (d && (c.dataset.col !== d.stage || (onto && onto.dataset.id !== id))) { await moveStage(d, c.dataset.col, onto && onto.dataset.id !== id ? onto.dataset.id : null); await reload(); }
  }), sig);
  main.addEventListener('keydown', guard(async e => {
    const a = e.target.closest?.('.lcard'); if (!a || !['ArrowLeft', 'ArrowRight'].includes(e.key) || !edit) return; e.preventDefault();
    const d = deals.find(x => x.id == a.dataset.id), i = STAGES.findIndex(s => s[0] === d.stage), j = i + (e.key === 'ArrowRight' ? 1 : -1);
    if (STAGES[j] && await moveStage(d, STAGES[j][0])) { await reload(); main.querySelector(`.lcard[data-id="${d.id}"]`)?.focus(); }
  }), sig);
}
function dealsBlock(deals, parent) {
  if (!can('contacts') || !deals || !deals.length) return '';
  return `<h2>Leads</h2><table><thead><tr><th>Lead</th><th>Stage</th><th class="r">Value</th><th>Next step</th></tr></thead><tbody>${deals.map(d => `<tr data-href="#/deal/${d.id}"><td><b>${esc(d.title)}</b></td><td>${stageBadge(d.stage)}</td><td class="r">${d.value ? money(d.value, d.currency) : ''}</td><td>${esc(d.next_step)}${d.next_step_date ? ` <span class="muted">${esc(fdate(d.next_step_date, S.default_locale))}</span>` : ''}</td></tr>`).join('')}</tbody></table>`;
}
const wireDeals = () => { };

async function dealView(id) {
  const d = await get('/deals/' + id), L = S.default_locale, edit = can('contacts', 'edit');
  refreshBadge();
  const stepIdx = STAGE_OPEN.indexOf(d.stage), reload = () => dealView(id);
  const steps = `<ol class="stepper deal" aria-label="Stage">${STAGES.slice(0, 5).map(([k, l], i) => { const cur = d.stage === k, past = d.stage === 'won' ? true : stepIdx > i; return `<li class="${cur ? 'cur' : past ? 'past' : ''}"><${edit ? `button type="button" data-stage="${k}"` : 'span'}>${l}</${edit ? 'button' : 'span'}></li>`; }).join('')}</ol>`;
  const quote = d.quote_id ? `<a class="btn" href="#/quote/${d.quote_id}">Quote ${esc(d.quote_number)} · ${esc(d.quote_status)}</a>` : '';
  const primary = !edit ? '' : d.open ? (d.quote_id ? quote : '<button class="btn primary" id="mkQuote">Create quote</button>') + '<button class="btn" id="won">Mark won</button><button class="btn" id="lost">Mark lost</button>'
    : d.stage === 'won' ? (d.project_id ? `<a class="btn" href="#/project/${d.project_id}">Project: ${esc(d.project_name)}</a>` : '<button class="btn primary" id="mkProject">Start project</button>') + (d.contact_id ? `<a class="btn" href="#/invoice/new?contact=${d.contact_id}">+ Invoice</a>` : '') + quote
      : '<button class="btn primary" id="reopen">Reopen</button>';
  view(`<div class="bar"><h1 class="grow">${esc(d.title)} ${stageBadge(d.stage)}</h1>${edit ? '<button class="btn" id="edit">Edit</button><button class="btn" id="share">Share contact</button>' : ''}${primary}${edit && (!d.contact_id || (d.open && !d.project_id)) ? `<details class="menu"><summary class="btn">More</summary><div class="pop">${d.contact_id ? '' : '<button type="button" id="convert">Add to contacts</button>'}${d.open && !d.project_id ? '<button type="button" id="mkProject2">Start a project</button>' : ''}</div></details>` : ''}</div>
  ${steps}
  <div class="sumstrip"><div><span>Value</span><b>${d.value ? money(d.value, d.currency) : '—'}</b></div><div><span>Expected close</span><b>${d.expected_close ? esc(fdate(d.expected_close, L)) : '—'}</b></div><div><span>Source</span><b>${esc(d.source || '—')}</b></div><div><span>${d.open ? 'In this stage' : d.stage === 'won' ? 'Won' : 'Lost'}</span><b>${d.open ? d.days_in_stage + (d.days_in_stage === 1 ? ' day' : ' days') : esc(fdate((d.closed_at || '').slice(0, 10), L))}</b></div></div>
  ${d.stage === 'lost' ? `<div class="card"><b>Lost</b>${d.lost_reason ? ' · ' + esc(d.lost_reason) : ''}</div>` : ''}
  <div class="two"><div class="card"><div class="kv"><div>Who</div><div>${d.contact_id ? `<a href="#/contact/${d.contact_id}">${esc(d.who)}</a>` : esc(d.lead_name) || '<span class="muted">—</span>'}</div><div>Company</div><div>${d.organization_id ? `<a href="#/organization/${d.organization_id}">${esc(d.org)}</a>` : esc(d.lead_company) || '<span class="muted">—</span>'}</div>${methodRows([{ kind: 'phone', value: d.lead_phone, label: d.phone_label }, { kind: 'email', value: d.email, label: d.email_label }], d.points) || '<div>Contact</div><div class="muted">No phone or email yet</div>'}${detailRows(d)}</div>${d.contact_id ? '' : '<p class="muted" style="margin:10px 0 0">Not in your contacts yet. It is added automatically when you win the lead or create a quote.</p>'}</div>
  <div class="card"><b>Next step</b>${d.open && edit ? `<form id="nextForm" class="nextform"><input name="next_step" value="${esc(d.next_step)}" placeholder="e.g. Send proposal, call back on Tuesday" maxlength="300" aria-label="Next step"><input type="date" name="next_step_date" value="${esc(d.next_step_date)}" aria-label="Next step date"><button class="btn sm primary">Save</button></form>${d.overdue ? '<p class="neg" style="margin:8px 0 0">This was due on ' + esc(fdate(d.next_step_date, L)) + '</p>' : d.no_next ? '<p class="muted" style="margin:8px 0 0">A lead without a next step tends to go cold.</p>' : ''}` : `<p>${esc(d.next_step) || '<span class="muted">—</span>'}</p>`}</div></div>
  ${notesCard({ deal_id: d.id }, d.activities, { locale: L })}${filesCard('deal', d.id)}
  ${edit ? '<p><button class="btn danger sm" id="del">Delete lead</button></p>' : ''}`);
  wireNotes(reload);
  const run = fn => guard(async () => { await fn(); reload(); });
  if ($('#nextForm')) $('#nextForm').onsubmit = guard(async e => { e.preventDefault(); const f = e.target; await put('/deals/' + id, { next_step: f.next_step.value, next_step_date: f.next_step_date.value }); toast('Saved'); reload(); });
  document.querySelectorAll('[data-stage]').forEach(b => b.onclick = run(async () => { if (b.dataset.stage !== d.stage) await moveStage(d, b.dataset.stage); }));
  if ($('#mkQuote')) $('#mkQuote').onclick = guard(async () => { const r = await post(`/deals/${id}/convert`); location.hash = `#/quote/new?contact=${r.contact_id}&deal=${id}`; });
  if ($('#won')) $('#won').onclick = run(() => moveStage(d, 'won'));
  if ($('#lost')) $('#lost').onclick = run(() => moveStage(d, 'lost'));
  if ($('#reopen')) $('#reopen').onclick = run(() => moveStage(d, d.quote_id ? 'proposal' : 'contacted'));
  for (const b of ['#mkProject', '#mkProject2']) if ($(b)) $(b).onclick = guard(async () => { const r = await post(`/deals/${id}/project`); toast('Project started'); location.hash = '#/project/' + r.id; });
  if ($('#convert')) $('#convert').onclick = run(async () => { await post(`/deals/${id}/convert`); toast('Added to your contacts'); });
  if ($('#share')) $('#share').onclick = guard(() => shareCard('deals', d.id, d.who || d.title));
  if ($('#edit')) $('#edit').onclick = guard(async () => { if (await editDeal(d)) reload(); });
  if ($('#del')) $('#del').onclick = guard(async () => { if (await confirmBox('Delete this lead and its notes? You can put it back for 30 days.', 'Delete')) { await del('/deals/' + id); location.hash = '#/leads'; } });
}

/* ---------- dashboard & reports ---------- */
function pipelineReport(r) {
  if (!r || (!r.open_count && !r.won && !r.lost && !r.by_source.length)) return '';
  const max = Math.max(1, ...r.months.map(m => m.leads));
  return `<h2>Lead pipeline</h2>
  <div class="sumstrip"><div><span>Open pipeline</span><b>${esc(curTxt(r.open_value))}</b><small>${r.open_count} open</small></div><div><span>Weighted forecast</span><b>${esc(curTxt(r.weighted))}</b><small>by stage odds</small></div><div><span>Win rate (12 months)</span><b>${r.win_rate === null ? '—' : Math.round(r.win_rate * 100) + '%'}</b><small>${r.won} won · ${r.lost} lost</small></div><div><span>Won (12 months)</span><b>${esc(curTxt(r.won_value))}</b><small>${r.avg_days_to_win === null ? '&nbsp;' : 'about ' + r.avg_days_to_win + ' days to win'}</small></div></div>
  <div class="two"><div><h3>By stage</h3><table><tbody>${r.funnel.map(f => `<tr><td>${esc(f.label)}</td><td class="r">${f.count}</td><td class="r">${f.count ? esc(curTxt(f.value)) : ''}</td></tr>`).join('')}</tbody></table></div>
  <div><h3>New leads by month</h3><div class="card"><div class="bars">${r.months.map(m => `<div title="${m.leads} new, ${m.won} won"><i style="height:${m.leads / max * 120}px"></i>${m.month.slice(5)}</div>`).join('')}</div></div></div></div>
  ${r.forecast ? `<div class="two"><div><h3>Expected to close</h3><table><thead><tr><th>When</th><th class="r">Leads</th><th class="r">Value</th><th class="r">Weighted</th></tr></thead><tbody>${r.forecast.map(f => `<tr class="${f.key === 'overdue' && f.count ? 'neg' : ''}"><td>${esc(/^\d{4}-\d{2}$/.test(f.key) ? new Date(f.key + '-01T00:00:00Z').toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }) : f.label)}</td><td class="r">${f.count}</td><td class="r">${f.count ? esc(curTxt(f.value)) : ''}</td><td class="r">${f.count ? esc(curTxt(f.weighted)) : ''}</td></tr>`).join('')}</tbody></table></div>
  <div><h3>Going quiet</h3>${r.stalled.length ? `<table><thead><tr><th>Lead</th><th>Stage</th><th class="r">Quiet for</th></tr></thead><tbody>${r.stalled.map(x => `<tr data-href="#/deal/${x.id}"><td><b>${esc(x.title)}</b>${x.value ? `<br><span class="muted">${esc(money(x.value, x.currency))}</span>` : ''}</td><td>${esc(x.stage_label)}</td><td class="r">${x.days === null ? 'never touched' : x.days + ' days'}</td></tr>`).join('')}</tbody></table><p class="muted">Open leads with no note, email or stage change for 14 days or more.</p>` : '<div class="empty">Every open lead has been touched in the last two weeks.</div>'}</div></div>` : ''}
  <div class="two"><div><h3>Where leads come from</h3>${r.by_source.length ? `<table><thead><tr><th>Source</th><th class="r">Leads</th><th class="r">Won</th><th class="r">Lost</th><th class="r">Won value</th></tr></thead><tbody>${r.by_source.map(s => `<tr><td>${esc(s.source)}</td><td class="r">${s.leads}</td><td class="r">${s.won}</td><td class="r">${s.lost}</td><td class="r">${s.won ? esc(curTxt(s.won_value)) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No data yet</div>'}</div>
  <div><h3>Why leads were lost</h3>${r.lost_reasons.length ? `<table><tbody>${r.lost_reasons.map(x => `<tr><td>${esc(x.reason)}</td><td class="r">${x.n}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing lost in the last 12 months</div>'}</div></div>`;
}

/* ---------- email a person or a lead ---------- */
async function composeEmail(parent) {
  const isDeal = !!parent.deal_id, [tp, rec] = await Promise.all([get('/email-templates'), get(isDeal ? '/deals/' + parent.deal_id : '/contacts/' + parent.contact_id)]), st = await get('/email/status?company_id=' + (rec.company_id || ''));
  if (!st.enabled) { toast('Email is not connected for this company yet. Connect it on the Companies page.', true); return false; }
  const name = isDeal ? (rec.who || '') : rec.name, first = rec.first_name || (name || '').trim().split(/\s+/)[0] || 'there';
  const addrs = [...new Set([isDeal ? rec.email : rec.email, ...(rec.points || []).filter(p => p.kind === 'email').map(p => p.value)].filter(Boolean))];
  const fill = t => String(t || '').replace(/\{first_name\}/g, first).replace(/\{my_company\}/g, (S.company_name || ME.company_name || '').trim() || 'Me');
  if (!addrs.length) { toast('Add an email address first', true); return false; }
  const v = await modal('Email ' + (name || 'lead'), [
    { name: 'to', label: 'To', list: addrs, default: addrs[0] },
    { name: 'tpl', label: 'Template', type: 'select', options: [['', 'No template'], ...tp.templates.map((t, i) => [String(i), t.name])] },
    { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message', type: 'textarea' },
    { type: 'note', html: `<span class="muted">Sent from ${esc(st.from)}${st.copy_me ? ', and a copy goes to you.' : '.'} A full copy is saved in the notes.</span>` }],
    { to: addrs[0] }, { submit: 'Send', onchange: (n, f) => { if (n === 'tpl' && f.elements.tpl.value !== '') { const t = tp.templates[+f.elements.tpl.value]; f.elements.subject.value = fill(t.subject); f.elements.body.value = fill(t.body); } } });
  if (!v) return false;
  await post((isDeal ? '/deals/' + parent.deal_id : '/contacts/' + parent.contact_id) + '/email', { to: v.to, subject: v.subject, body: v.body });
  toast('Email sent and saved to the notes'); return true;
}
function emailCard() {
  return `<div class="card" id="emailCard"><h3>Email to clients</h3><p class="muted">Applies to everything the CRM emails for you: invoices, quotes, reminders and personal emails.</p>
  <div class="field cb"><label><input type="checkbox" id="copyMe" ${S.mail_copy_me === '1' ? 'checked' : ''}> Send me a copy of every email (BCC)</label></div>
  <p class="muted">Mail sent through a Google or Microsoft sign-in is normally filed in that account’s Sent folder by the provider itself. Mail sent through a plain SMTP server may not be, and the BCC copy covers that. Every email is also saved in full in the person’s notes.</p>
  <details class="listed"><summary>Email templates <span class="muted">for personal emails. Use {first_name} and {my_company}</span></summary><div id="tplList"></div>
  <div class="row"><button type="button" class="btn sm" id="tplAdd">Add template</button><button type="button" class="btn sm primary" id="tplSave">Save templates</button><button type="button" class="btn sm" id="tplReset">Reset to the originals</button></div></details></div>`;
}
const tplRow = t => `<div class="tpl"><input class="tn" maxlength="60" placeholder="Template name" value="${esc(t.name)}"><input class="ts" maxlength="200" placeholder="Subject" value="${esc(t.subject)}"><textarea class="tb" rows="5" maxlength="5000" placeholder="Message">${esc(t.body)}</textarea><span class="link tdel">Remove</span></div>`;
async function loadTemplates() { const box = $('#tplList'); if (box) box.innerHTML = (await get('/email-templates')).templates.map(tplRow).join(''); }

/* ---------- a company's own mailbox (Companies page) ---------- */
async function companyMail(id) {
  const box = $('#cmail'); if (!box) return;
  const v = await get(`/companies/${id}/mail`, true), bad = v.status && !v.status.ok;
  let sel = v.mode || 'shared';
  const val = k => $('#cm_' + k).value.trim(), secretIn = (k, set) => `<input id="cm_${k}" type="password" autocomplete="new-password" placeholder="${set ? '•••••••• saved. Leave blank to keep' : ''}">`;
  const redirectOk = /^https:/.test(v.redirect_uri) || /^http:\/\/localhost/.test(v.redirect_uri);
  box.innerHTML = `<div class="card" id="cmCard"><h3>Email for this company</h3>
    <div class="mailstat ${v.ready ? (bad ? 'bad' : 'ok') : ''}" role="status">${v.ready ? `<b>${bad ? 'Last email failed' : 'Ready'}</b>. Sends as <b>${esc(v.from)}</b> ${v.own ? 'from this company’s own mailbox.' : 'through the shared connection in Settings.'}${bad ? `<div>${esc(v.status.message)}</div>` : ''}`
      : v.own ? 'This company’s mailbox is not finished yet. Complete the steps below.' : 'No email is connected, so invoices, quotes and emails for this company cannot be sent.'}</div>
    <p class="muted">Use a separate mailbox for this company, so its invoices, quotes, reminders and emails go out from its own address and are filed in its own Sent folder. Companies without one use the shared connection${v.shared_ready ? ' (' + esc(v.shared_from) + ')' : ' (not set up)'}.</p>
    <div class="seg wide" role="group" aria-label="Email for this company" id="cmSeg">${[['shared', 'Shared connection'], ['google', 'Google'], ['microsoft', 'Microsoft 365'], ['smtp', 'Other SMTP']].map(([k, l]) => `<button type="button" data-p="${k}" class="${sel === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div id="cmShared" class="hidden"><p class="muted">${v.own ? 'Switching back removes this company’s own mailbox and its saved passwords.' : 'This company is using the shared connection already.'}</p>${v.own ? '<button type="button" class="btn" id="cmUseShared">Use the shared connection</button>' : ''}</div>
    <div id="cmOauth" class="hidden"><ol class="steps" id="cmSteps"></ol>
      <div class="field"><label>Redirect address</label><div class="copyrow"><input readonly id="cm_redirect" value="${esc(v.redirect_uri)}"><button type="button" class="btn sm" id="cmCopy">Copy</button></div>${redirectOk ? '' : '<div class="muted">Enter your public https:// web address in Settings first. Google and Microsoft will not accept a plain http:// address.</div>'}</div>
      <div class="two"><div class="field"><label>Client ID</label><input id="cm_oauth_client_id" autocomplete="off" value="${esc(v.oauth_provider === sel ? v.oauth_client_id : '')}"></div><div class="field"><label>Client secret</label>${secretIn('oauth_client_secret', v.oauth_secret_set && v.oauth_provider === sel)}</div></div>
      <div class="field hidden" id="cmTenantF"><label>Directory (tenant) ID</label><input id="cm_oauth_tenant" autocomplete="off" value="${esc(v.oauth_tenant)}" placeholder="00000000-0000-0000-0000-000000000000"></div>
      <div class="field"><label>Send from <span class="muted">(optional; defaults to the account you sign in with)</span></label><input id="cm_o_from" value="${esc(v.smtp_from)}" placeholder="billing@yourdomain.com"></div>
      <div id="cmConn" class="muted"></div>
      <div class="actions-row"><button class="btn primary" id="cmConnect"></button><button class="btn" id="cmTestO">Send a test email</button><span class="link" id="cmOff">Disconnect</span></div></div>
    <div id="cmSmtp" class="hidden"><div class="field"><label>Provider</label><select id="cm_preset">${smtpPresetOptions(v.smtp_host)}</select><div class="muted" id="cm_tip">${esc(smtpPresetTip(v.smtp_host))}</div></div>
      <div class="two"><div class="field"><label>Mail server</label><input id="cm_smtp_host" value="${esc(v.smtp_host)}" placeholder="smtp.example.com"></div><div class="field"><label>Port</label><input id="cm_smtp_port" value="${esc(v.smtp_port || '587')}"></div></div>
      <div class="two"><div class="field"><label>Username</label><input id="cm_smtp_user" value="${esc(v.smtp_user)}" autocomplete="off"></div><div class="field"><label>Password</label>${secretIn('smtp_pass', v.smtp_pass_set)}</div></div>
      <div class="field"><label>Send from</label><input id="cm_smtp_from" value="${esc(v.smtp_from)}" placeholder="billing@yourdomain.com"></div>
      <div class="actions-row"><button class="btn primary" id="cmSaveSmtp">Save and send a test</button><button class="btn" id="cmTestS">Send a test email</button></div></div>
    <p class="muted">Set up SPF, DKIM and DMARC for this company’s domain so its email reaches the inbox.</p></div>`;
  const show = () => {
    for (const b of box.querySelectorAll('#cmSeg button')) b.classList.toggle('on', b.dataset.p === sel);
    $('#cmShared').classList.toggle('hidden', sel !== 'shared'); $('#cmOauth').classList.toggle('hidden', !(sel === 'google' || sel === 'microsoft')); $('#cmSmtp').classList.toggle('hidden', sel !== 'smtp');
    if (sel === 'google' || sel === 'microsoft') {
      $('#cmSteps').innerHTML = MAIL_STEPS[sel].map(t => `<li>${t}</li>`).join(''); $('#cmTenantF').classList.toggle('hidden', sel !== 'microsoft');
      const conn = v.oauth_connected && v.oauth_provider === sel; $('#cmConn').textContent = conn ? 'Signed in as ' + v.oauth_email + '.' : '';
      $('#cmConnect').textContent = conn ? 'Sign in again' : 'Save and sign in with ' + (sel === 'google' ? 'Google' : 'Microsoft'); $('#cmOff').classList.toggle('hidden', !conn); $('#cmTestO').classList.toggle('hidden', !conn);
    }
    if (sel === 'smtp') $('#cmTestS').classList.toggle('hidden', !(v.own && v.mode === 'smtp'));
  };
  const reload = async () => { await companyMail(id); };
  const askTo = async () => { const r = await modal('Send a test email', [{ name: 'to', label: 'Send the test to' }], { to: v.from || '' }, { submit: 'Send' }); return r && r.to.trim(); };
  const test = async to => { if (!to) return; try { await post(`/companies/${id}/mail/test`, { to }); toast('Test email sent to ' + to + '. Check the inbox (and spam).'); } catch { } await reload(); };
  box.onclick = guard(async e => {
    const pb = e.target.closest('#cmSeg [data-p]'); if (pb) { sel = pb.dataset.p; return show(); }
    if (e.target.closest('#cmCopy')) { try { await navigator.clipboard.writeText($('#cm_redirect').value); toast('Copied'); } catch { $('#cm_redirect').select(); } return; }
    if (e.target.closest('#cmUseShared')) { if (await confirmBox('Remove this company’s own mailbox and use the shared connection?')) { await put(`/companies/${id}/mail`, { use_shared: 1 }); toast('Using the shared connection'); await reload(); } return; }
    if (e.target.closest('#cmConnect')) {
      const b = { oauth_provider: sel, oauth_client_id: val('oauth_client_id'), oauth_tenant: sel === 'microsoft' ? val('oauth_tenant') : '', smtp_from: val('o_from'), smtp_host: '', smtp_user: '' };
      if (!b.oauth_client_id) return toast('Paste the client ID first', true);
      if ($('#cm_oauth_client_secret').value) b.oauth_client_secret = $('#cm_oauth_client_secret').value.trim(); else if (!(v.oauth_secret_set && v.oauth_provider === sel && v.oauth_client_id === b.oauth_client_id)) return toast('Paste the client secret first', true);
      if (sel === 'microsoft' && !b.oauth_tenant) return toast('Paste the directory (tenant) ID first', true);
      await put(`/companies/${id}/mail`, b); const r = await post(`/companies/${id}/mail/oauth/start`, { provider: sel }); location.href = r.url; return;
    }
    if (e.target.closest('#cmOff')) { if (await confirmBox('Disconnect this account? Email for this company stops until you connect another.')) { await post(`/companies/${id}/mail/oauth/disconnect`); toast('Disconnected'); await reload(); } return; }
    if (e.target.closest('#cmTestO') || e.target.closest('#cmTestS')) return test(await askTo());
    if (e.target.closest('#cmSaveSmtp')) {
      const b = { oauth_provider: '', oauth_client_id: '', oauth_tenant: '', smtp_host: val('smtp_host'), smtp_port: val('smtp_port'), smtp_user: val('smtp_user'), smtp_from: val('smtp_from') };
      if (!b.smtp_host) return toast('Enter the mail server first', true); if (!b.smtp_from) return toast('Enter the address to send from', true);
      if ($('#cm_smtp_pass').value) b.smtp_pass = $('#cm_smtp_pass').value;
      await put(`/companies/${id}/mail`, b); toast('Saved'); const to = await askTo(); if (to) return test(to); await reload();
    }
  });
  box.onchange = e => { if (e.target.id === 'cm_preset') smtpPresetPick(e.target.value, $('#cm_smtp_host'), $('#cm_smtp_port'), $('#cm_tip')); };
  box.addEventListener('input', e => { if (e.target.id === 'cm_smtp_host') { $('#cm_preset').value = smtpPresetKey(e.target.value); $('#cm_tip').textContent = smtpPresetTip(e.target.value); } });
  show();
  const q = qs();
  if (q.get('mail')) { history.replaceState(null, '', '#/company/' + id + '/email'); toast('Signed in as ' + q.get('mail')); test(q.get('mail')); }
  else if (q.get('mail_error')) { history.replaceState(null, '', '#/company/' + id + '/email'); toast(q.get('mail_error'), true); }
}

/* ---------- Google Drive backups (Settings → Data & backups) ---------- */
function driveCard() {
  return `<div class="card" id="driveCard"><h3>Google Drive backups</h3><p class="muted">Back up automatically to Google Drive, once a day. <b>Everything</b> is a full copy of the whole CRM that goes to your own Drive. Each company can also send a readable copy of <i>only its own</i> data (clients, projects, time, invoices, quotes, expenses, leads and notes) to that company’s Drive. A folder named “CRM Backups” is created for you, and the CRM can only see files it created itself. The newest copies are kept (see “Snapshots to keep” above).</p>
  <div id="driveRows" class="muted">Loading…</div>
  <details><summary class="muted">How to set up the Google app</summary><div class="muted"><ol class="steps"><li>In <b>Google Cloud Console</b> create a project (or use the one you use for email) and turn on the <b>Google Drive API</b> under APIs &amp; Services → Library.</li>
  <li>Under <b>OAuth consent screen</b>, choose <b>Internal</b> if the Drive belongs to your own Google Workspace. Otherwise choose External and publish it, so the sign-in does not expire after 7 days.</li>
  <li>Under <b>Credentials → Create credentials → OAuth client ID → Web application</b>, add the redirect address shown below, then copy the client ID and secret here.</li></ol>
  <div class="copyrow"><input readonly id="drRedirect" aria-label="Redirect address"><button type="button" class="btn sm" id="drCopy">Copy</button></div></div></details>
  <p class="muted">To restore the full backup, download the .db file from Drive and use “Move data from an older version” below. The per-company files are for reading and moving data, and contain that company only.</p></div>`;
}
async function loadDriveRows() {
  const box = $('#driveRows'); if (!box) return;
  const q = qs();
  if (q.get('drive')) { history.replaceState(null, '', '#/settings'); toast('Signed in to Google as ' + q.get('drive')); }
  else if (q.get('drive_error')) { history.replaceState(null, '', '#/settings'); toast(q.get('drive_error'), true); }
  const d = await get('/backups/drive', true); $('#drRedirect').value = d.redirect_uri;
  const withApp = d.targets.filter(t => t.secret_set);
  box.className = '';
  box.innerHTML = d.targets.map(t => {
    const when = t.last_at ? new Date(t.last_at).toLocaleString() : '';
    const stat = t.last_ok === null ? '' : t.last_ok ? `<div class="mailstat ok">Last backup ${esc(when)}: ${esc(t.last_msg)}</div>` : `<div class="mailstat bad">Last backup failed (${esc(when)}): ${esc(t.last_msg)}</div>`;
    const setup = `<div class="dsetup">${withApp.filter(x => x.id !== t.id).length ? `<div class="field"><label>Use the same Google app as</label><div class="actions-row"><select class="dreuse">${withApp.filter(x => x.id !== t.id).map(x => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('')}</select><button type="button" class="btn dreusego">Use it and sign in</button></div></div><p class="muted">Or use a different Google app:</p>` : ''}
      <div class="two"><div class="field"><label>Client ID</label><input class="dcid" autocomplete="off" value="${esc(t.client_id)}"></div><div class="field"><label>Client secret</label><input class="dsec" type="password" autocomplete="new-password" placeholder="${t.secret_set ? '•••••••• saved. Leave blank to keep' : ''}"></div></div>
      <button type="button" class="btn primary dsignin">Save and sign in with Google</button></div>`;
    return `<div class="drow" data-t="${esc(t.id)}"><div class="dhead"><b>${esc(t.name)}</b> <span class="muted">${t.connected ? 'Google account: ' + esc(t.email) : t.id === 'all' ? 'Your own Drive' : 'This company’s Drive'}</span></div>${stat}
      ${t.connected ? `<div class="field cb"><label><input type="checkbox" class="don" ${t.on ? 'checked' : ''}> Back up automatically every day</label></div>
        <div class="actions-row"><button type="button" class="btn dnow" ${t.busy ? 'disabled' : ''}>Back up now</button>${t.folder_url ? `<a class="btn" href="${esc(t.folder_url)}" target="_blank" rel="noopener">Open folder in Drive</a>` : ''}<span class="link ddiscon">Disconnect</span></div>
        <details><summary class="muted">Use a different Google account or app</summary>${setup}</details>`
      : `<details ${t.client_id ? 'open' : ''}><summary class="btnish">Set up</summary>${setup}</details>`}</div>`;
  }).join('');
}
/* ---------- settings: editable lists and the website enquiry form ---------- */
function listsCard() {
  return `<div class="card" id="listsCard"><h3>Dropdown lists</h3><p class="muted">The choices that appear in dropdowns across the CRM, one per line. Your priced services and products have their own page. Anyone can also pick “+ Add new…” in a dropdown to add a choice on the spot.</p>
  <div class="listed"><a href="#/products" class="prodlink"><b>Products &amp; services</b> <span class="muted">Services you bill often</span></a></div>
  ${Object.entries(LIST_META).map(([k, [label, hint]]) => `<details class="listed"><summary>${esc(label)} <span class="muted">${(LISTS[k] || []).length} choices · ${esc(hint)}</span></summary><textarea data-list="${k}" rows="7" aria-label="${esc(label)}">${esc((LISTS[k] || []).join('\n'))}</textarea><div class="row"><button type="button" class="btn sm primary" data-savelist="${k}">Save</button><button type="button" class="btn sm" data-resetlist="${k}">Reset to the original list</button></div></details>`).join('')}</div>`;
}
function cfRow(f = {}) {
  return `<div class="cfrow" data-key="${esc(f.key || '')}"><input class="cfl" maxlength="60" placeholder="Field name, e.g. Referred by" aria-label="Field name" value="${esc(f.label || '')}"><select class="cft" aria-label="Field type">${[['text', 'Text'], ['number', 'Number'], ['date', 'Date']].map(([k, n]) => `<option value="${k}" ${f.type === k ? 'selected' : ''}>${n}</option>`).join('')}</select><button type="button" class="btn sm cfx" aria-label="Remove field">Remove</button></div>`;
}
function cfCard() {
  return `<div class="card" id="cfCard"><h3>Tags and custom fields</h3><p class="muted">Tags are free-form labels you add on any person or lead (type them with commas), and then filter by on the Contacts and Leads pages. Custom fields add your own boxes to every person and lead form, such as “Referred by” or “Renewal date”. Removing a field hides it, and nothing already saved is lost if you add it back with the same name.</p>
  <div id="cfRows">${CFIELDS.map(cfRow).join('')}</div><div class="row"><button type="button" class="btn sm" id="cfAdd">+ Add a field</button><button type="button" class="btn sm primary" id="cfSave">Save fields</button></div></div>`;
}
function wireCustomFields() {
  const box = $('#cfRows'); if (!box) return;
  const sig = { signal: viewAbort.signal };
  $('#cfAdd').addEventListener('click', () => { box.insertAdjacentHTML('beforeend', cfRow()); box.lastElementChild.querySelector('input').focus(); }, sig);
  box.addEventListener('click', e => { const x = e.target.closest('.cfx'); if (x) x.closest('.cfrow').remove(); }, sig);
  $('#cfSave').addEventListener('click', guard(async () => {
    const fields = [...box.querySelectorAll('.cfrow')].map(r => ({ key: r.dataset.key || undefined, label: r.querySelector('.cfl').value.trim(), type: r.querySelector('.cft').value })).filter(f => f.label);
    const r = await put('/custom-fields', { fields }); CFIELDS = r.custom_fields; box.innerHTML = CFIELDS.map(cfRow).join(''); toast('Fields saved');
  }), sig);
}
function apiCard() {
  if (!ME.is_admin) return '';
  return `<div class="card" id="apiCard"><h3>Read-only API key</h3><p class="muted">Lets a report, spreadsheet or other tool read your clients, projects, invoices and reports without a password. It can only read. It cannot change anything or see settings, users or backups. Anyone with the key can read your business data, so keep it private. Making a new key replaces the old one.</p>
  <div id="apiState" class="muted">Loading…</div><div class="row"><button type="button" class="btn sm primary" id="apiMake">Make a key</button><button type="button" class="btn sm danger hidden" id="apiOff">Turn off</button></div>
  <div class="field" style="margin-top:14px"><label>Keep the activity log for (days, 30 to 3650)</label><input id="auditDays" type="number" min="30" max="3650" value="${esc(S.audit_keep_days || '400')}"></div></div>`;
}
async function wireApiCard() {
  const st = $('#apiState'); if (!st) return;
  const sig = { signal: viewAbort.signal };
  const paint = r => { st.textContent = r.on ? `A key is active (made ${r.created ? new Date(r.created).toLocaleDateString() : 'earlier'}). It is stored as a hash, so it cannot be shown again.` : 'No key. Nothing outside the app can read your data.'; $('#apiMake').textContent = r.on ? 'Replace the key' : 'Make a key'; $('#apiOff').classList.toggle('hidden', !r.on); };
  paint(await get('/api-key'));
  $('#apiMake').addEventListener('click', guard(async () => {
    if ($('#apiOff').classList.contains('hidden') ? false : !(await confirmBox('Replace the key? Anything using the old key stops working.'))) return;
    const r = await post('/api-key', {}); paint({ on: true, created: new Date().toISOString() });
    await modal('Your new API key', [{ type: 'note', html: `<p>Copy it now. It is not shown again.</p><input readonly id="apiKeyOut" value="${esc(r.key)}" style="width:100%" aria-label="API key"><p class="muted">Use it as a header: <code>Authorization: Bearer ${esc(r.key.slice(0, 12))}…</code>, for example <code>${esc(location.origin)}/api/invoices</code>.</p>` }], {}, { submit: 'Done' });
  }), sig);
  $('#apiOff').addEventListener('click', guard(async () => { if (await confirmBox('Turn the API key off? Anything using it stops working.')) { paint(await del('/api-key')); toast('Key turned off'); } }), sig);
  $('#auditDays').addEventListener('change', guard(async e => { await put('/settings', { audit_keep_days: +e.target.value || 400 }); S = await get('/settings'); toast('Saved'); }), sig);
}
function phoneSyncCard() {
  if (!ME.is_admin) return '';
  return `<div class="card" id="psCard"><h3>Sync contacts to your phone</h3><p class="muted">Adds your people and organizations to the Contacts app on an iPhone, iPad, Mac or Android phone, and keeps them up to date. It is one way only: changes made on the phone are not sent back. Anyone with the key can read all your contacts, so keep it private.</p>
  <div id="psState" class="muted">Loading…</div><div class="row"><button type="button" class="btn sm primary" id="psMake">Make a key</button><button type="button" class="btn sm danger hidden" id="psOff">Turn off</button></div></div>`;
}
async function wirePhoneSync() {
  const st = $('#psState'); if (!st) return;
  const sig = { signal: viewAbort.signal };
  const paint = r => { st.textContent = r.on ? `Phone sync is on (key made ${r.created ? new Date(r.created).toLocaleDateString() : 'earlier'}). The key is stored as a hash, so it cannot be shown again.` : 'Off. Nothing can read your contacts from a phone.'; $('#psMake').textContent = r.on ? 'Replace the key' : 'Make a key'; $('#psOff').classList.toggle('hidden', !r.on); };
  paint(await get('/phone-sync'));
  $('#psMake').addEventListener('click', guard(async () => {
    if (!$('#psOff').classList.contains('hidden') && !(await confirmBox('Replace the key? Phones using the old key stop syncing until you enter the new one.'))) return;
    const r = await post('/phone-sync', {}), host = new URL(r.server).host; paint({ on: true, created: new Date().toISOString() });
    await modal('Your phone sync key', [{ type: 'note', html: `<p>Copy the key now. It is not shown again.</p><input readonly value="${esc(r.key)}" style="width:100%" aria-label="Phone sync key">
      <p><b>iPhone / iPad:</b> Settings → Contacts → Accounts → Add Account → Other → Add CardDAV Account. Server: <code>${esc(host)}</code>. User name: <code>crm</code> (anything works). Password: the key above.</p>
      <p><b>Mac:</b> System Settings → Internet Accounts → Add Other Account → CardDAV, with the same details.</p>
      <p><b>Android:</b> install DAVx5, add an account with the base URL <code>${esc(r.server)}/dav/</code>, user name <code>crm</code> and the key as the password, then tick the CRM contacts address book.</p>` }], {}, { submit: 'Done' });
  }), sig);
  $('#psOff').addEventListener('click', guard(async () => { if (await confirmBox('Turn phone sync off? Phones stop updating (contacts already on a phone stay there).')) { paint(await del('/phone-sync')); toast('Phone sync turned off'); } }), sig);
}
function enquiryCard() {
  const url = location.origin + '/enquiry', on = S.enquiry_on === '1';
  return `<div class="card" id="enqCard"><h3>Website enquiry form</h3><p class="muted">A public page where visitors can send you a message. Each one arrives in Leads as a new enquiry (and by email, if email is connected). Spam is blocked automatically.</p>
  <div class="field cb"><label><input type="checkbox" id="enqOn" ${on ? 'checked' : ''}> Turn the form on</label></div>
  <div class="field"><label>Heading</label><input id="enqTitle" maxlength="120" value="${esc(S.enquiry_title || '')}" placeholder="Get in touch"></div>
  <div class="field"><label>Intro text</label><textarea id="enqIntro" maxlength="600" placeholder="Tell us a little about what you need and we'll reply soon.">${esc(S.enquiry_intro || '')}</textarea></div>
  <div class="field"><label>Message shown after sending</label><textarea id="enqThanks" maxlength="600" placeholder="We've got your message and will be in touch shortly.">${esc(S.enquiry_thanks || '')}</textarea></div>
  <button class="btn primary sm" id="enqSave">Save form</button>
  <div id="enqLinks" ${on ? '' : 'class="hidden"'} style="margin-top:14px"><div class="field"><label>Link to share</label><input readonly value="${esc(url)}" aria-label="Form link"> <a class="btn sm" href="/enquiry" target="_blank" rel="noopener">Preview</a></div>
  <div class="field"><label>Embed in your own website</label><textarea readonly rows="3" aria-label="Embed code">&lt;iframe src="${esc(url)}" title="Contact us" style="border:0;width:100%;max-width:600px;height:640px"&gt;&lt;/iframe&gt;</textarea></div>
  <p class="muted">The form is only as private as the address you give it, and anyone with the link can send you a message. ${S.base_url && !/^https:/.test(S.base_url) ? '<b>Your site is not on a public https address yet, so only people on this network can reach it.</b>' : ''}</p></div></div>`;
}
function calendarCard() {
  return `<div class="card" id="calCard"><h3>Calendar feeds</h3><p class="muted">Each company gets its own private calendar link, so you can put each one in a different calendar. It shows that company's follow-ups, lead next steps, invoice due dates and quote expiry dates. Read-only, refreshes about hourly.</p>
  <div id="calRows" class="muted">Loading…</div>
  <p class="muted"><b>Google Calendar:</b> Other calendars → + → From URL. <b>Apple Calendar:</b> File → New Calendar Subscription. <b>Outlook:</b> Add calendar → Subscribe from web. Anyone with a link can see those items, so keep it private; “New link” replaces it and the old one stops working.${S.base_url && !/^https:/.test(S.base_url) ? ' <b>Your site is not on a public https address yet, so Google and Outlook cannot reach these links.</b>' : ''}</p></div>`;
}
async function loadCalendarRows() {
  const box = $('#calRows'); if (!box) return;
  const r = await get('/calendar/links'), rows = [{ id: 'all', name: 'Everything (all companies)', url: r.all }, ...r.companies];
  box.className = '';
  box.innerHTML = rows.map(c => `<div class="calrow" data-cal="${esc(c.id)}"><label class="calhead"><input type="checkbox" class="calon" ${c.url ? 'checked' : ''}> <b>${esc(c.name)}</b></label>${c.url ? `<div class="callink"><input readonly value="${esc(c.url)}" aria-label="Calendar link for ${esc(c.name)}"> <button type="button" class="btn sm calcopy">Copy</button> <span class="link calnew">New link</span></div>` : ''}</div>`).join('');
}

/* ---------- CSV import (Settings → Data & backups) ---------- */
function parseCSV(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0], delim = [',', ';', '\t'].map(d => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && !cell) q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x.trim() !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x.trim() !== '')) rows.push(row);
  return rows;
}
const CSV_TARGETS = {
  contacts: [['first_name', 'First name', /^first|given|forename/], ['last_name', 'Last name', /^last|sur|family/], ['name', 'Full name (if not split)', /^(full )?name$|contact name/], ['company', 'Organization / company', /company|organi[sz]ation|business|employer/], ['email', 'Email', /e-?mail/], ['phone', 'Phone', /phone|mobile|tel|cell/], ['job_title', 'Job title', /title|position|role/], ['street', 'Street', /street|address ?1|^address$/], ['address2', 'Address line 2', /address ?2|suite|unit/], ['city', 'City', /city|town/], ['region', 'State / region', /state|region|county|province/], ['postcode', 'Postcode / ZIP', /zip|post ?code|postal/], ['country', 'Country', /country/], ['currency', 'Currency', /currency/], ['tax_id', 'Tax / VAT ID', /tax|vat/], ['notes', 'Notes', /note|comment/], ['status', 'Status (lead / client / inactive)', /status/]],
  leads: [['lead_first_name', 'First name', /^first|given/], ['lead_last_name', 'Last name', /^last|sur|family/], ['lead_name', 'Full name (if not split)', /^(full )?name$|contact/], ['lead_company', 'Company', /company|organi[sz]ation/], ['lead_email', 'Email', /e-?mail/], ['lead_phone', 'Phone', /phone|mobile|tel/], ['title', 'Lead title', /title|subject|deal/], ['source', 'Source', /source|channel/], ['value', 'Value', /value|amount|worth/], ['stage', 'Stage (new, contacted, meeting, proposal, won, lost)', /stage|status/], ['note', 'First note', /note|comment|message/]],
  prospects: [['org_name', 'Company', /company|organi[sz]ation|business|firm|practice|studio/], ['first_name', 'First name', /^first|given|forename/], ['last_name', 'Last name', /^last|sur|family/], ['name', 'Full name (if not split)', /^(full )?name$|contact name/], ['role', 'Role', /role|title|position/], ['email', 'Email', /e-?mail/], ['phone', 'Phone', /phone|mobile|tel|cell/], ['website', 'Website', /web|url|site/], ['city', 'City', /city|town|location/], ['country', 'Country', /country/], ['sector', 'Sector', /sector|industry/], ['size_note', 'Size', /size|employees|staff/], ['fit_reason', 'Why they might need IT help', /why|reason|fit/], ['source_url', 'Source link', /source|link/], ['notes', 'Notes', /note|comment/]],
  expenses: [['date', 'Date', /date/], ['vendor', 'Vendor', /vendor|payee|supplier|merchant|description/], ['category', 'Category', /categor|type/], ['amount', 'Amount', /amount|total|cost|price/], ['currency', 'Currency', /currency/], ['notes', 'Notes', /note|memo|comment/]],
};
function csvCard() {
  if (!can('contacts|expenses', 'edit')) return '';
  return `<div class="card" id="csvCard"><h3>Import from a spreadsheet (CSV)</h3><p class="muted">Bring in people, leads, prospects or expenses from FileMaker, Excel, Google Sheets or another CRM. Export them as CSV first. Nothing is saved until you have seen a check of every row, and anything already in the CRM (same email, or same date, vendor and amount for expenses) is skipped, so running it twice is safe.</p>
  <div class="two"><div class="field"><label>What are you importing?</label><select id="csvType">${can('contacts', 'edit') ? '<option value="contacts">People (and their organizations)</option><option value="leads">Leads</option><option value="prospects">Prospects (companies to approach)</option>' : ''}${can('expenses', 'edit') ? '<option value="expenses">Expenses</option>' : ''}</select></div>
  <div class="field"><label>CSV file</label><input type="file" id="csvFile" accept=".csv,.tsv,.txt,text/csv"></div></div>
  <div id="csvMap" class="hidden"></div><div id="csvOut"></div></div>`;
}
function wireCsvImport() {
  const card = $('#csvCard'); if (!card) return;
  let table = null;
  const want = sessionStorage.getItem('csvType'); sessionStorage.removeItem('csvType');   // the Prospects screen sends you here with its type already chosen
  if (want && $('#csvType').querySelector(`option[value="${want}"]`)) $('#csvType').value = want;
  const type = () => $('#csvType').value;
  // Each column of the file gets a dropdown above it, with the first rows shown underneath so you can see what you are matching.
  const EXTRA = { contacts: [['x_email', 'Another email'], ['x_phone', 'Another phone'], ['x_note', 'Add to notes (with the column name)']], leads: [['x_note', 'Add to the note (with the column name)']], prospects: [['x_email', 'Another email'], ['x_phone', 'Another phone'], ['x_note', 'Add to notes (with the column name)']], expenses: [['x_note', 'Add to notes (with the column name)']] };
  const MULTI = { email: 'x_email', phone: 'x_phone', lead_email: 'x_email', lead_phone: 'x_phone' };
  let colMap = [];
  const autoMap = head => {
    const used = new Set();
    return head.map(h => {
      const lh = String(h).toLowerCase();
      for (const [k, , re] of CSV_TARGETS[type()]) if (re.test(lh)) { if (!used.has(k)) { used.add(k); return k; } if (MULTI[k]) return MULTI[k]; }
      return '';
    });
  };
  const optsFor = sel => `<option value="">Don't import</option><optgroup label="Fields">${CSV_TARGETS[type()].map(([k, l]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup><optgroup label="Extras">${EXTRA[type()].map(([k, l]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`;
  const showMap = () => {
    if (!table) return;
    const head = table[0].map((h, i) => String(h).trim() || 'Column ' + (i + 1)), box = $('#csvMap'); box.classList.remove('hidden'); $('#csvOut').innerHTML = '';
    colMap = autoMap(head);
    const sample = table.slice(1, 6);
    box.innerHTML = `<h4>Match your columns <small class="muted">· ${table.length - 1} rows found. Pick what each column is. Several email or phone columns are all kept.</small></h4>
    <div class="csvwrap"><table class="csvprev"><thead><tr>${head.map((h, i) => `<th class="${colMap[i] ? '' : 'off'}" data-col="${i}"><div class="csvh">${esc(h)}</div><select data-col="${i}" aria-label="What is ${esc(h)}?">${optsFor(colMap[i])}</select></th>`).join('')}</tr></thead>
    <tbody>${sample.map(r => `<tr>${head.map((h, i) => `<td class="${colMap[i] ? '' : 'off'}" data-col="${i}">${esc(String(r[i] ?? '').slice(0, 60))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    ${type() === 'expenses' ? '<div class="field"><label>Dates in the file are written as</label><select id="csvDate"><option value="us">Month/Day/Year (US)</option><option value="uk">Day/Month/Year (UK)</option></select></div>' : ''}
    <p><button class="btn primary" id="csvCheck">Check the rows</button> <span class="muted" id="csvCount"></span></p>`;
    csvCount();
  };
  const csvCount = () => { const n = colMap.filter(Boolean).length, el = $('#csvCount'); if (el) el.textContent = n + ' of ' + colMap.length + ' columns will be imported'; };
  // one row of the file becomes one record; extra emails and phones become a list, other columns become labelled notes
  const splitVals = (v, kind) => String(v || '').split(kind === 'email' ? /[;,\s]+/ : /\s*(?:;|\n|\/|\|)\s*/).map(x => x.trim()).filter(Boolean);
  const build = () => {
    const head = table[0].map((h, i) => String(h).trim() || 'Column ' + (i + 1));
    return table.slice(1).map(r => {
      const o = {}, pts = [], notes = [];
      colMap.forEach((k, i) => {
        const v = String(r[i] ?? '').trim(); if (!k || !v) return;
        const label = head[i].replace(/e-?mail|phone|mobile|tel(ephone)?|cell|number|address|[:#\d]/gi, '').replace(/\s+/g, ' ').trim().slice(0, 30);
        if (k === 'x_email' || k === 'x_phone') { for (const x of splitVals(v, k === 'x_email' ? 'email' : 'phone')) pts.push({ kind: k === 'x_email' ? 'email' : 'phone', label, value: x }); }
        else if (k === 'x_note') notes.push(head[i] + ': ' + v);
        else if (k === 'email' || k === 'lead_email' || k === 'phone' || k === 'lead_phone') {
          const kind = /email/.test(k) ? 'email' : 'phone', vals = splitVals(v, kind);
          if (o[k] === undefined && vals.length) { o[k] = vals.shift(); for (const x of vals) pts.push({ kind, label: '', value: x }); } else for (const x of vals) pts.push({ kind, label, value: x });
        }
        else if (o[k] === undefined) o[k] = v;
      });
      if (pts.length) o.points = pts;
      if (notes.length) { const nk = type() === 'leads' ? 'note' : 'notes'; o[nk] = [o[nk], ...notes].filter(Boolean).join('\n'); }
      return o;
    });
  };
  const send = async dry => {
    const rows = build(), body = { type: type(), rows, dry_run: dry, date_format: $('#csvDate')?.value || 'us' };
    return post('/import/rows', body);
  };
  card.addEventListener('change', e => {
    if (e.target.id === 'csvType') showMap();
    if (e.target.matches('#csvMap select[data-col]')) { const i = +e.target.dataset.col; colMap[i] = e.target.value; card.querySelectorAll(`[data-col="${i}"]`).forEach(el => el.classList.toggle('off', !colMap[i])); csvCount(); }
    if (e.target.id === 'csvFile') {
      const f = e.target.files[0]; if (!f) { table = null; $('#csvMap').classList.add('hidden'); return; }
      if (f.size > 20 * 1024 * 1024) { e.target.value = ''; return toast('That file is over 20 MB', true); }
      const rd = new FileReader();
      rd.onload = () => { table = parseCSV(rd.result); if (table.length < 2) { table = null; $('#csvMap').classList.add('hidden'); return toast('That file has no data rows', true); } showMap(); };
      rd.onerror = () => toast('Could not read that file', true); rd.readAsText(f);
    }
  });
  card.addEventListener('click', guard(async e => {
    const out = $('#csvOut');
    if (e.target.id === 'csvCheck') {
      const r = await send(true);
      const what = type() === 'expenses' ? 'expenses' : type() === 'leads' ? 'leads' : type() === 'prospects' ? 'prospects' : 'people';
      out.innerHTML = `<div class="csvtiles"><div class="csvt ok"><b>${r.created}</b><span>will be added</span></div><div class="csvt"><b>${r.skipped.length}</b><span>already exist, skipped</span></div><div class="csvt ${r.errors.length ? 'bad' : ''}"><b>${r.errors.length}</b><span>${r.errors.length ? 'have a problem, left out' : 'problems'}</span></div></div>
        ${r.errors.length ? `<ul class="csverr">${r.errors.slice(0, 25).map(x => `<li>Row ${x.line}: ${esc(x.reason)}</li>`).join('')}${r.errors.length > 25 ? `<li>…and ${r.errors.length - 25} more</li>` : ''}</ul>` : ''}
        ${r.created ? `<p><button class="btn primary" id="csvGo">Import ${r.created} ${what}</button></p>` : '<p class="muted">Nothing new to import. Check the column matches above.</p>'}`;
    }
    if (e.target.id === 'csvGo') {
      e.target.disabled = true;
      const r = await send(false);
      toast(`Imported ${r.created}${r.skipped.length ? `, skipped ${r.skipped.length}` : ''}${r.errors.length ? `, ${r.errors.length} problems` : ''}`);
      out.innerHTML = `<div class="csvres">Done: <b>${r.created}</b> added. <a href="#/${type() === 'expenses' ? 'expenses' : type() === 'leads' ? 'leads' : type() === 'prospects' ? 'prospects' : 'contacts'}">View them</a></div>`;
      $('#csvFile').value = ''; table = null; $('#csvMap').classList.add('hidden');
    }
  }));
}
function wireSettingsExtras() {
  wireCsvImport(); wireCustomFields(); wireApiCard().catch(() => { }); wirePhoneSync().catch(() => { });
  const m = $('#main'), sig = { signal: viewAbort.signal };
  loadTemplates().catch(() => { }); loadCalendarRows().catch(() => { }); loadDriveRows().catch(() => { });
  m.addEventListener('change', guard(async e => { if (e.target.id === 'calOn') { await put('/settings', { cal_on: e.target.checked ? 1 : 0 }); S = await get('/settings'); $('#calLink').classList.toggle('hidden', !(S.cal_on === '1' && S.cal_url)); $('#calUrl').value = S.cal_url || ''; toast(e.target.checked ? 'Calendar feed on' : 'Calendar feed off'); }
    if (e.target.classList.contains('don')) { const dr = e.target.closest('.drow'); await put(`/backups/drive/${dr.dataset.t}`, { on: e.target.checked ? 1 : 0 }); toast(e.target.checked ? 'Daily backup on' : 'Daily backup off'); }
    if (e.target.classList.contains('calon')) { const cr = e.target.closest('[data-cal]'); await post('/calendar/set', { company_id: cr.dataset.cal, on: e.target.checked ? 1 : 0 }); await loadCalendarRows(); toast(e.target.checked ? 'Calendar link ready' : 'Calendar link turned off'); }
    if (e.target.id === 'copyMe') { await put('/settings', { mail_copy_me: e.target.checked ? 1 : 0 }); S = await get('/settings'); toast(e.target.checked ? 'You will be copied on client emails' : 'Copies turned off'); } }), sig);
  m.addEventListener('click', guard(async e => {
    const sv = e.target.closest('[data-savelist]'), rs = e.target.closest('[data-resetlist]');
    if (sv) { const k = sv.dataset.savelist, ta = m.querySelector(`textarea[data-list="${k}"]`); const r = await put('/lists/' + k, { items: ta.value.split('\n') }); LISTS[k] = r.items; ta.value = r.items.join('\n'); sv.closest('details').querySelector('summary .muted').textContent = `${r.items.length} choices · ${LIST_META[k][1]}`; toast('List saved'); }
    if (rs && await confirmBox('Put this list back to its original choices?')) { const k = rs.dataset.resetlist, r = await put('/lists/' + k, { reset: 1 }); LISTS[k] = r.items; m.querySelector(`textarea[data-list="${k}"]`).value = r.items.join('\n'); toast('List reset'); }
    const tl = $('#tplList');
    if (e.target.closest('#tplAdd')) tl.insertAdjacentHTML('beforeend', tplRow({ name: '', subject: '', body: '' }));
    if (e.target.closest('.tdel')) e.target.closest('.tpl').remove();
    if (e.target.closest('#tplSave')) { const r = await put('/email-templates', { templates: [...tl.querySelectorAll('.tpl')].map(r => ({ name: r.querySelector('.tn').value.trim(), subject: r.querySelector('.ts').value, body: r.querySelector('.tb').value })) }); tl.innerHTML = r.templates.map(tplRow).join(''); toast('Templates saved'); }
    if (e.target.closest('#tplReset') && await confirmBox('Put the email templates back to the originals?')) { const r = await put('/email-templates', { reset: 1 }); tl.innerHTML = r.templates.map(tplRow).join(''); toast('Templates reset'); }
    const dr = e.target.closest('.drow');
    if (e.target.closest('#drCopy')) { try { await navigator.clipboard.writeText($('#drRedirect').value); toast('Copied'); } catch { $('#drRedirect').select(); } return; }
    if (dr) {
      const t = dr.dataset.t, signin = async () => { const r = await post(`/backups/drive/${t}/oauth/start`); location.href = r.url; };
      if (e.target.closest('.dsignin')) { const b = { client_id: dr.querySelector('.dcid').value.trim() }; const sec = dr.querySelector('.dsec').value.trim(); if (sec) b.client_secret = sec; if (!b.client_id) return toast('Paste the client ID first', true); await put(`/backups/drive/${t}`, b); return signin(); }
      if (e.target.closest('.dreusego')) { await put(`/backups/drive/${t}`, { reuse_from: dr.querySelector('.dreuse').value }); return signin(); }
      if (e.target.closest('.dnow')) { const b = e.target.closest('.dnow'); b.disabled = true; b.textContent = 'Backing up…'; try { const r = await post(`/backups/drive/${t}/run`); toast('Backed up: ' + r.name); } catch { } return loadDriveRows(); }
      if (e.target.closest('.ddiscon')) { if (await confirmBox('Disconnect Google Drive for this backup? Automatic backups stop. Files already in Drive stay there.')) { await post(`/backups/drive/${t}/disconnect`); toast('Disconnected'); await loadDriveRows(); } return; }
    }
    const cr = e.target.closest('[data-cal]');
    if (cr && e.target.closest('.calcopy')) { const inp = cr.querySelector('.callink input'); try { await navigator.clipboard.writeText(inp.value); toast('Link copied'); } catch { inp.select(); toast('Press Ctrl/⌘+C to copy', true); } }
    if (cr && e.target.closest('.calnew') && await confirmBox('Make a new link? Calendars using the old one will stop updating.')) { await post('/calendar/set', { company_id: cr.dataset.cal, renew: 1 }); await loadCalendarRows(); toast('New link ready. Re-subscribe with it.'); }
    if (e.target.closest('#enqSave')) {
      await put('/settings', { enquiry_on: $('#enqOn').checked ? 1 : 0, enquiry_title: $('#enqTitle').value, enquiry_intro: $('#enqIntro').value, enquiry_thanks: $('#enqThanks').value });
      S = await get('/settings'); $('#enqLinks').classList.toggle('hidden', S.enquiry_on !== '1'); toast(S.enquiry_on === '1' ? 'Form saved and on' : 'Form saved (off)');
    }
  }), sig);
}

routes.push([/^\/leads$/, leadsView], [/^\/deal\/(\d+)$/, dealView], [/^\/tasks$/, tasksView]);
