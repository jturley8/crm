/* Prospects: researched companies to contact, follow up and turn into leads. Loaded after leads.js and shares its helpers. */
const PSTAT = [['new', 'New'], ['contacted', 'Contacted'], ['replied', 'Replied'], ['meeting', 'Meeting'], ['not_interested', 'Not interested'], ['do_not_contact', 'Do not contact']];
const pLabel = s => (PSTAT.find(x => x[0] === s) || [s, s])[1];
const pFields = () => [{ name: 'org_name', label: 'Company' }, { name: 'first_name', label: 'First name' }, { name: 'last_name', label: 'Last name' }, { name: 'role', label: 'Role' },
  { name: 'email', label: 'Email', type: 'email' }, { name: 'phone', label: 'Phone' }, { name: 'website', label: 'Website' }, { name: 'city', label: 'City' }, { name: 'country', label: 'Country' },
  { name: 'sector', label: 'Sector' }, { name: 'size_note', label: 'Size' }, { name: 'status', label: 'Status', type: 'select', options: PSTAT }, { name: 'next_follow_up', label: 'Next follow-up', type: 'date' },
  { name: 'fit_reason', label: 'Why they might need IT help', type: 'textarea' }, { name: 'source_url', label: 'Source link', wide: true }, { name: 'notes', label: 'Notes', type: 'textarea' }];
async function prospectsView() {
  let rows = await get('/prospects'), q = '', st = ''; const edit = can('contacts', 'edit');
  view(`<div class="bar"><h1 class="grow">Prospects</h1><input id="q" placeholder="Search prospects…" aria-label="Search prospects"><select id="st" aria-label="Status"><option value="">All statuses</option>${PSTAT.map(s => `<option value="${s[0]}">${s[1]}</option>`).join('')}</select>
    ${edit ? `${can('settings', 'edit') ? '<button class="btn" id="pSet">Settings</button>' : ''}<button class="btn" id="pImp">Import</button><button class="btn primary" id="pNew">Add prospect</button>` : ''}</div>`);
  const row = p => `<tr data-id="${p.id}" data-href="#/prospect/${p.id}" data-st="${esc(p.status)}" data-s="${esc([p.org_name, p.who, p.email, p.sector, p.city, p.fit_reason].join(' ').toLowerCase())}"><td><b>${esc(p.org_name || p.who)}</b>${p.org_name && p.who ? `<div class="muted">${esc(p.who)}${p.role ? ', ' + esc(p.role) : ''}</div>` : ''}${p.fit_reason ? `<div class="muted">${esc(p.fit_reason)}</div>` : ''}</td>
        <td>${esc([p.sector, p.city].filter(Boolean).join(' · '))}</td><td>${esc(pLabel(p.status))}${p.emails_sent ? `<div class="muted">${p.emails_sent} sent</div>` : ''}</td><td>${esc(fdate(p.last_contacted, S.default_locale))}</td>
        <td class="${p.overdue ? 'bad' : ''}">${esc(fdate(p.next_follow_up, S.default_locale))}${p.overdue ? ' · overdue' : ''}</td>
        <td class="r">${edit ? `${p.email && !p.blocked ? '<button class="btn sm" data-act="email">Email</button> ' : ''}${p.deal_id ? `<a class="btn sm" href="#/deal/${p.deal_id}">Lead</a> ` : p.blocked ? '' : '<button class="btn sm" data-act="promote">Make lead</button> '}<button class="btn sm" data-act="edit">Edit</button>` : ''}</td></tr>`;
  const paint = () => { document.getElementById('pTable')?.remove(); document.getElementById('pEmpty')?.remove(); document.querySelector('#main > .vcards')?.remove();
    $('#main').insertAdjacentHTML('beforeend', !rows.length ? `<div class="empty big" id="pEmpty"><h3>Find your next clients</h3><p>Add the companies you want to approach, or import a researched list. Email them from here with your booking link, set follow-ups, and turn a reply into a lead.</p></div>`
      : `<table id="pTable"><thead><tr><th>Prospect</th><th>Where</th><th>Status</th><th>Last contact</th><th>Follow up</th><th></th></tr></thead><tbody>${rows.map(row).join('')}</tbody></table>`);
    filt();
  };
  const filt = () => document.querySelectorAll('#pTable tbody tr, #main .vcard').forEach(tr => tr.classList.toggle('hidden', !!(st && tr.dataset.st !== st) || !!(q && !(tr.dataset.s || '').includes(q))));
  subline([plural(rows.length, 'prospect')]);
  paint(); const reload = async () => route(), sig = { signal: viewAbort.signal };
  $('#q').oninput = e => { q = e.target.value.trim().toLowerCase(); filt(); }; $('#st').onchange = e => { st = e.target.value; filt(); };
  if ($('#pNew')) $('#pNew').onclick = guard(async () => { const v = await modal('Add prospect', pFields(), { status: 'new' }); if (v) { await post('/prospects', v); toast('Prospect added'); await reload(); } });
  if ($('#pSet')) $('#pSet').onclick = guard(async () => {
    const s = await get('/prospects/settings');
    const v = await modal('Outreach settings', [{ name: 'booking_url', label: 'Booking link (https://…)', wide: true }, { name: 'follow_up_days', label: 'Follow up after (days)', type: 'number' }, { name: 'outreach_subject', label: 'Default subject', wide: true },
      { name: 'outreach_body', label: 'Default message', type: 'textarea' }, { type: 'note', html: 'You can use {first_name}, {company}, {my_company} and {booking_link}. Every email also gets your company address and an unsubscribe link.' }], s);
    if (v) { await put('/prospects/settings', v); toast('Saved'); }
  });
  if ($('#pImp')) $('#pImp').onclick = () => { try { sessionStorage.setItem('csvType', 'prospects'); } catch { } location.hash = '#/settings/data'; };
  $('#main').addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-act]'); if (!b) return; const p = rows.find(x => x.id == b.closest('[data-id]').dataset.id); if (!p) return;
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
  view(`<div class="bar"><h1 class="grow">${esc(p.org_name || p.who)} <span class="badge">${esc(pLabel(p.status))}</span></h1><a class="btn" href="#/prospects">Back to prospects</a>
    ${edit ? `${p.email && !p.blocked ? '<button class="btn primary" data-act="email">Email</button>' : ''}${p.deal_id ? `<a class="btn" href="#/deal/${p.deal_id}">Open lead</a>` : p.blocked ? '' : '<button class="btn" data-act="promote">Make lead</button>'}<details class="menu"><summary class="btn">More</summary><div class="pop"><button type="button" data-act="edit">Edit details</button><button type="button" class="danger" data-act="delete">Delete</button></div></details>` : ''}</div>
  ${p.blocked ? '<div class="card"><b>Do not contact.</b> This address has opted out, so the CRM will not email it.</div>' : ''}
  <div class="sumstrip"><div><span>Emails sent</span><b>${p.emails_sent || 0}</b></div><div><span>Last contact</span><b>${esc(fdate(p.last_contacted, L) || '—')}</b></div><div><span>Follow up</span><b class="${p.overdue ? 'bad' : ''}">${esc(fdate(p.next_follow_up, L) || '—')}${p.overdue ? ' · overdue' : ''}</b></div></div>
  <div class="two"><div class="card"><div class="kv">${kv('Contact', esc(p.who))}${kv('Role', esc(p.role))}${kv('Email', p.email ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : '')}${kv('Phone', esc(p.phone))}${kv('Website', link(p.website || ''))}${kv('Where', esc([p.city, p.country].filter(Boolean).join(', ')))}${kv('Sector', esc(p.sector))}${kv('Size', esc(p.size_note))}${kv('Source', link(p.source_url || ''))}</div></div>
    <div class="card"><b>Why they might need IT help</b><p>${p.fit_reason ? esc(p.fit_reason) : '<span class="muted">Not recorded.</span>'}</p>${p.notes ? `<b>Notes</b><p style="white-space:pre-wrap">${esc(p.notes)}</p>` : ''}</div></div>
  <div class="card"><b>Activity</b>${edit ? '<form id="pNote" class="nextform"><input name="text" placeholder="Log a call, a reply or a next step…" maxlength="5000" aria-label="Note"><button class="btn primary">Add note</button></form>' : ''}
    ${tl.length ? tl.map(a => `<div class="pnote"><div class="muted">${esc(fdate(a.date, L))} · ${a.type === 'email' ? 'Email sent' : 'Note'}${a.by ? ' · ' + esc(a.by) : ''}</div><div style="white-space:pre-wrap">${esc(a.text)}</div></div>`).join('') : '<p class="muted">Nothing logged yet. Emails you send from here appear in this list.</p>'}</div>`);
  subline([p.sector, [p.city, p.country].filter(Boolean).join(', ')].filter(Boolean));
  $('#main').onclick = guard(async e => { const b = e.target.closest('[data-act]'); if (!b) return; if (await prospectAct(b.dataset.act, p)) prospectView(id); });
  if ($('#pNote')) $('#pNote').onsubmit = guard(async e => { e.preventDefault(); const t = e.target.text.value.trim(); if (!t) return; await post(`/prospects/${id}/notes`, { text: t }); prospectView(id); });
}
routes.push([/^\/prospects$/, prospectsView], [/^\/prospect\/(\d+)$/, prospectView]);
