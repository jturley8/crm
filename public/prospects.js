/* Prospects: researched companies to contact, follow up and turn into leads. Loaded after leads.js and shares its helpers. */
const PSTAT = [['new', 'New'], ['contacted', 'Contacted'], ['replied', 'Replied'], ['meeting', 'Meeting'], ['not_interested', 'Not interested'], ['do_not_contact', 'Do not contact']];
const pLabel = s => (PSTAT.find(x => x[0] === s) || [s, s])[1];
const pFields = () => [{ name: 'org_name', label: 'Company' }, { name: 'first_name', label: 'First name' }, { name: 'last_name', label: 'Last name' }, { name: 'role', label: 'Role' },
  { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone' }, { name: 'website', label: 'Website' }, { name: 'city', label: 'City' }, { name: 'country', label: 'Country' },
  { name: 'sector', label: 'Sector' }, { name: 'size_note', label: 'Size' }, { name: 'status', label: 'Status', type: 'select', options: PSTAT }, { name: 'next_follow_up', label: 'Next follow-up', type: 'date' },
  { name: 'fit_reason', label: 'Why they might need IT help', type: 'textarea' }, { name: 'source_url', label: 'Source link', wide: true }, { name: 'notes', label: 'Notes', type: 'textarea' }];
const PTABS = [['all', 'All', () => true], ['due', 'Due now', p => !!p.next_follow_up && p.next_follow_up <= today() && !p.blocked && !['not_interested', 'do_not_contact'].includes(p.status)],
  ['new', 'New', p => p.status === 'new'], ['waiting', 'Waiting for a reply', p => p.status === 'contacted'], ['replied', 'Replied', p => p.status === 'replied']];
// column, what its cell holds, and which of Cards and Board also show it (List and Grid can show them all)
const PCOLS = L => {
  const web = u => { const t = String(u || '').trim(), h = /^https?:\/\//i.test(t) ? t : /^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(t) ? 'https://' + t : ''; return h ? `<a href="${esc(h)}" target="_blank" rel="noopener noreferrer">${esc(t.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/[/?#].*$/, ''))}</a>` : esc(t); };
  return [['Prospect', p => `<b>${esc(p.org_name || p.who)}</b>${p.org_name && p.who ? `<div class="muted pl">${esc(p.who)}${p.role ? ', ' + esc(p.role) : ''}</div>` : ''}${p.fit_reason ? `<div class="muted pl why">${esc(p.fit_reason)}</div>` : ''}`],
    ['Contact', p => esc(p.who), '-'], ['Role', p => esc(p.role), '-'],
    ['Email', p => p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : '', 'cards'], ['Phone', p => p.phone ? `<a href="tel:${esc(p.phone.replace(/[^\d+]/g, ''))}">${esc(p.phone)}</a>` : '', 'cards'], ['Website', p => web(p.website), 'cards'],
    ['Sector', p => esc(p.sector), 'cards board'], ['City', p => esc(p.city), 'cards board'], ['Country', p => esc(p.country), '-'], ['Size', p => esc(p.size_note), 'cards'],
    ['Status', p => `${esc(pLabel(p.status))}${p.emails_sent ? `<div class="muted pl">${p.emails_sent} sent</div>` : ''}`, 'cards board'], ['Emails sent', p => p.emails_sent || '', '-'], ['Last contact', p => esc(fdate(p.last_contacted, L)), 'cards'],
    ['Follow up', p => `<span class="${p.overdue ? 'bad' : ''}">${esc(fdate(p.next_follow_up, L))}${p.overdue ? '<span class="pl"> overdue</span>' : ''}</span>`, 'cards board'],
    ['Why', p => esc(p.fit_reason), '-'], ['Source', p => web(p.source_url), '-'], ['Added', p => esc(fdate(String(p.created_at || '').slice(0, 10), L)), '-']];
};
async function prospectsView() {
  const rows = await get('/prospects'), edit = can('contacts', 'edit'), Q = qs(), C = PCOLS(S.default_locale), norm = v => String(v || '').trim().toLowerCase();
  const F = { q: Q.get('q') || '', tab: PTABS.some(t => t[0] === Q.get('tab')) ? Q.get('tab') : 'all', st: PSTAT.some(s => s[0] === Q.get('st')) ? Q.get('st') : '', sector: norm(Q.get('sector')), city: norm(Q.get('city')) };
  const pick = (k, one, many) => {          // a menu of the values in use, most common first
    const n = new Map(); for (const p of rows) { const t = String(p[k] || '').trim(); if (t) { const e = n.get(norm(t)) || [t, 0]; e[1]++; n.set(norm(t), e); } }
    if (F[k] && !n.has(F[k])) F[k] = ''; if (n.size < 2) { F[k] = ''; return ''; }
    return `<select data-f="${k}" aria-label="${one}"><option value="">${many}</option>${[...n].sort((a, b) => b[1][1] - a[1][1] || a[1][0].localeCompare(b[1][0])).map(([v, [t, c]]) => `<option value="${esc(v)}" ${v === F[k] ? 'selected' : ''}>${esc(t)} (${c})</option>`).join('')}</select>`;
  };
  view(`<div class="bar"><h1 class="grow">Prospects</h1><input id="q" placeholder="Search prospects…" aria-label="Search prospects" value="${esc(F.q)}">${pick('sector', 'Sector', 'All sectors')}${pick('city', 'City', 'All cities')}<select id="st" data-f="st" aria-label="Status"><option value="">All statuses</option>${PSTAT.map(s => `<option value="${s[0]}" ${s[0] === F.st ? 'selected' : ''}>${s[1]}</option>`).join('')}</select>
    ${edit ? `${can('settings', 'edit') ? '<button class="btn" id="pSet">Settings</button>' : ''}<button class="btn" id="pImp">Import</button><button class="btn primary" id="pNew">Add prospect</button>` : ''}</div>
    ${rows.length ? `<div class="seg ptabs" role="group" aria-label="Show">${PTABS.map(([k, l, f]) => `<button type="button" data-tab="${k}" aria-pressed="false">${l} <span class="muted">${rows.filter(f).length}</span></button>`).join('')}</div>` : ''}`);
  const row = p => `<tr data-id="${p.id}" data-href="#/prospect/${p.id}" data-st="${esc(p.status)}">${C.map(c => `<td class="pc-${c[0].toLowerCase().replace(' ', '')}">${c[1](p)}</td>`).join('')}
        <td class="r">${edit ? `${p.email && !p.blocked ? '<button class="btn sm" data-act="email">Email</button> ' : ''}${p.deal_id ? `<a class="btn sm" href="#/deal/${p.deal_id}">Lead</a> ` : p.blocked ? '' : '<button class="btn sm" data-act="promote">Make lead</button> '}<button class="btn sm" data-act="edit">Edit</button>` : ''}</td></tr>`;
  $('#main').insertAdjacentHTML('beforeend', !rows.length ? `<div class="empty big" id="pEmpty"><h3>Find your next clients</h3><p>Add the companies you want to approach, or import a researched list. Email them from here with your booking link, set follow-ups, and turn a reply into a lead.</p></div>`
    : `<table id="pTable"><thead><tr>${C.map(c => `<th ${c[2] ? `data-only="${c[2]}"` : ''}>${c[0]}</th>`).join('')}<th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table><div class="empty hidden" id="pNone">No prospects match. <button type="button" class="btn sm" id="pClear">Clear filters</button></div>`);
  const byId = new Map(rows.map(p => [String(p.id), p])), text = new Map(rows.map(p => [p.id, [p.org_name, p.who, p.role, p.email, p.phone, p.website, p.sector, p.city, p.fit_reason, p.notes].join(' ').toLowerCase()]));
  const filt = () => {
    const words = norm(F.q).split(/\s+/).filter(Boolean), tab = PTABS.find(t => t[0] === F.tab)[2]; let n = 0;
    const fits = new Set(rows.filter(p => tab(p) && (!F.st || p.status === F.st) && (!F.sector || norm(p.sector) === F.sector) && (!F.city || norm(p.city) === F.city) && words.every(w => text.get(p.id).includes(w))).map(p => String(p.id)));
    document.querySelectorAll('#pTable tbody tr, #main .vcard').forEach(tr => { const out = !fits.has(tr.dataset.id); tr.classList.toggle('hidden', out); if (!out) n++; const c = out && tr.querySelector('.cpick:checked'); if (c) { c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); } });      // a ticked row that is filtered out is no longer ticked, so a bulk action only touches what you can see
    document.querySelectorAll('#main .board .col').forEach(c => { const k = c.querySelectorAll('.vcard:not(.hidden)').length; c.querySelector('h3 .muted').textContent = k; });
    document.querySelectorAll('.ptabs button').forEach(b => { const on = b.dataset.tab === F.tab; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    $('#pNone')?.classList.toggle('hidden', !!n); document.querySelector('#main table#pTable, #main .vcards, #main .board')?.classList.toggle('hidden', !n);
    subline([n === rows.length ? plural(n, 'prospect') : `${n} of ${plural(rows.length, 'prospect')}`]);
    document.dispatchEvent(new CustomEvent('crm:filtered')); fit();
  };
  const fit = () => {             // List with more columns than fit scrolls sideways instead of losing the last ones
    const t = document.querySelector('#main > #pTable'); if (!t) return; t.classList.remove('wide');
    const m = t.parentElement, r = m.getBoundingClientRect().right - parseFloat(getComputedStyle(m).paddingRight); t.classList.toggle('wide', t.getBoundingClientRect().right > r + 1);
  };
  addEventListener('resize', fit, { signal: viewAbort.signal });
  const set = o => {              // the filters live in the address, so Back, a refresh and saved views keep them
    Object.assign(F, o); const p = new URLSearchParams(); for (const [k, v] of Object.entries(F)) if (v && v !== 'all') p.set(k, v);
    const t = p.toString(); history.replaceState(null, '', '#/prospects' + (t ? '?' + t : '')); filt();
  };
  filt(); setTimeout(() => { if ($('#q') && (rows.length === 0 || document.querySelector('.ptabs'))) filt(); }, 0);          // again once Cards or Board has been laid out
  const reload = async () => route(), sig = { signal: viewAbort.signal }, main = $('#main');
  $('#q').oninput = e => set({ q: e.target.value.trim() });
  main.addEventListener('change', guard(async e => {
    const f = e.target.dataset.f; if (f) return set({ [f]: e.target.value }); if (e.target.closest('.colpick')) return fit();
    if (e.target.matches('[data-mv]')) { const p = byId.get(e.target.closest('.vcard').dataset.id), to = e.target.value; e.target.value = p.status; await move(p, to); }
  }), sig);
  main.addEventListener('click', e => { const t = e.target.closest('.ptabs [data-tab]'); if (t) set({ tab: t.dataset.tab }); if (e.target.closest('.colpick [data-reset]')) fit(); if (e.target.closest('#pClear')) { set({ q: '', tab: 'all', st: '', sector: '', city: '' }); $('#q').value = ''; main.querySelectorAll('select[data-f]').forEach(x => { x.value = ''; }); } }, sig);
  // Board: drag a card, or use the menu on it
  const move = async (p, to) => {
    if (!edit || !p || p.status === to) return;
    if (to === 'do_not_contact' && !(await confirmBox(`Mark ${p.org_name || p.who} as do not contact?${p.email ? ` The CRM will never email ${p.email} from Prospects again.` : ''}`))) return;
    await put('/prospects/' + p.id, { status: to }); toast(`${p.org_name || p.who}: ${pLabel(to)}`); const y = scrollY; await prospectsView(); requestAnimationFrame(() => scrollTo(0, y));
  };
  let drag = null; const over = c => main.querySelectorAll('.board .over').forEach(x => x !== c && x.classList.remove('over'));
  main.addEventListener('dragstart', e => { const c = e.target.closest?.('.board .vcard'); if (c) { drag = c.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag); } }, sig);
  main.addEventListener('dragover', e => { const c = e.target.closest?.('.board .col'); if (c && drag) { e.preventDefault(); over(c); c.classList.add('over'); } }, sig);
  main.addEventListener('dragend', () => { drag = null; over(); }, sig);
  main.addEventListener('drop', guard(async e => { const c = e.target.closest?.('.board .col'); if (!c || !drag) return; e.preventDefault(); const id = drag; drag = null; over(); await move(byId.get(id), c.dataset.col); }), sig);
  if ($('#pNew')) $('#pNew').onclick = guard(async () => { const v = await modal('Add prospect', pFields(), { status: 'new' }); if (v) { await post('/prospects', v); toast('Prospect added'); await reload(); } });
  if ($('#pSet')) $('#pSet').onclick = guard(async () => {
    const s = await get('/prospects/settings');
    const v = await modal('Outreach settings', [{ name: 'booking_url', label: 'Booking link (https://…)', wide: true }, { name: 'follow_up_days', label: 'Follow up after (days)', type: 'number' }, { name: 'outreach_subject', label: 'Default subject', wide: true },
      { name: 'outreach_body', label: 'Default message', type: 'textarea' }, { type: 'note', html: 'You can use {first_name}, {company}, {my_company} and {booking_link}. Every email also gets your company address and an unsubscribe link.' }], s);
    if (v) { await put('/prospects/settings', v); toast('Saved'); }
  });
  if ($('#pImp')) $('#pImp').onclick = () => { try { sessionStorage.setItem('csvType', 'prospects'); } catch { } location.hash = '#/settings/data'; };
  $('#main').addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-act]'); if (!b) return; const p = byId.get(b.closest('[data-id]')?.dataset.id); if (!p) return;
    e.stopPropagation(); if (await prospectAct(b.dataset.act, p)) route();
  }), sig);
}
/* the row and page buttons share these; each returns true when something changed */
async function prospectAct(act, p, draft) {   // draft: { subject, body } to start the email from (e.g. from the assistant)
  if (act === 'edit') { const v = await modal('Edit prospect', pFields(), p); if (!v) return false; await put('/prospects/' + p.id, v); return true; }
  if (act === 'promote') { const r = await post(`/prospects/${p.id}/promote`); location.hash = '#/deal/' + r.id; return false; }
  if (act === 'delete') { if (!(await confirmBox('Delete this prospect and its notes? This cannot be undone.'))) return false; await del('/prospects/' + p.id); location.hash = '#/prospects'; return false; }
  if (act === 'email') {
    const s = await get('/prospects/settings');
    const v = await modal(`Email ${p.org_name || p.who}`, [{ type: 'note', html: `To ${esc(p.email)}. Placeholders are filled in when it sends, and an unsubscribe link is added.` }, { name: 'subject', label: 'Subject', wide: true }, { name: 'body', label: 'Message', type: 'textarea' }], { subject: (draft && draft.subject) || s.outreach_subject, body: (draft && draft.body) || s.outreach_body }, { submit: 'Send' });
    if (!v) return false; const r = await post(`/prospects/${p.id}/send`, v); toast('Sent. Follow-up set for ' + fdate(r.next_follow_up, S.default_locale)); return true;
  }
  return false;
}
async function prospectView(id) {
  const [p, tl] = await Promise.all([get('/prospects/' + id), get(`/prospects/${id}/timeline`)]), L = S.default_locale, edit = can('contacts', 'edit');
  const kv = (k, v) => v ? `<div>${k}</div><div>${v}</div>` : '';
  const link = u => /^https?:\/\//i.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>` : esc(u);
  view(`<div class="bar"><h1 class="grow">${esc(p.org_name || p.who)} <span class="badge">${esc(pLabel(p.status))}</span></h1>
    ${edit ? `<button class="btn" data-act="edit">Edit</button>${p.email && !p.blocked ? '<button class="btn primary" data-act="email">Email</button>' : ''}${p.deal_id ? `<a class="btn" href="#/deal/${p.deal_id}">Open lead</a>` : p.blocked ? '' : '<button class="btn" data-act="promote">Make lead</button>'}` : ''}</div>
  ${p.blocked ? '<div class="card"><b>Do not contact.</b> This address has opted out, so the CRM will not email it.</div>' : ''}
  <div class="sumstrip"><div><span>Emails sent</span><b>${p.emails_sent || 0}</b></div><div><span>Last contact</span><b>${esc(fdate(p.last_contacted, L) || '—')}</b></div><div><span>Follow up</span><b class="${p.overdue ? 'bad' : ''}">${esc(fdate(p.next_follow_up, L) || '—')}${p.overdue ? ' · overdue' : ''}</b></div></div>
  <div class="two"><div class="card"><div class="kv">${kv('Contact', esc(p.who))}${kv('Role', esc(p.role))}${kv('Email', p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : '')}${kv('Phone', esc(p.phone))}${kv('Website', link(p.website || ''))}${kv('Where', esc([p.city, p.country].filter(Boolean).join(', ')))}${kv('Sector', esc(p.sector))}${kv('Size', esc(p.size_note))}${kv('Source', link(p.source_url || ''))}</div></div>
    <div class="card"><b>Why they might need IT help</b><p>${p.fit_reason ? esc(p.fit_reason) : '<span class="muted">Not recorded.</span>'}</p>${p.notes ? `<b>Notes</b><p style="white-space:pre-wrap">${esc(p.notes)}</p>` : ''}</div></div>
  <div class="card"><b>Activity</b>${edit ? '<form id="pNote" class="nextform"><input name="text" placeholder="Log a call, a reply or a next step…" maxlength="5000" aria-label="Note"><button class="btn primary">Add note</button></form>' : ''}
    ${tl.length ? tl.map(a => `<div class="pnote"><div class="muted">${esc(fdate(a.date, L))} · ${a.type === 'email' ? 'Email sent' : 'Note'}${a.by ? ' · ' + esc(a.by) : ''}</div><div style="white-space:pre-wrap">${esc(a.text)}</div></div>`).join('') : '<p class="muted">Nothing logged yet. Emails you send from here appear in this list.</p>'}</div>
  ${edit ? '<p><button class="btn danger sm" data-act="delete">Delete prospect</button></p>' : ''}`);
  subline([p.sector, [p.city, p.country].filter(Boolean).join(', ')].filter(Boolean));
  $('#main').onclick = guard(async e => { const b = e.target.closest('[data-act]'); if (!b) return; if (await prospectAct(b.dataset.act, p)) prospectView(id); });
  if ($('#pNote')) $('#pNote').onsubmit = guard(async e => { e.preventDefault(); const t = e.target.text.value.trim(); if (!t) return; await post(`/prospects/${id}/notes`, { text: t }); prospectView(id); });
}
routes.push([/^\/prospects$/, prospectsView], [/^\/prospect\/(\d+)$/, prospectView]);
