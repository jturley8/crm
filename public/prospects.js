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
    ${edit ? '<button class="btn" id="pSet">Settings</button><button class="btn" id="pImp">Import</button><button class="btn primary" id="pNew">Add prospect</button>' : ''}</div>`);
  const row = p => `<tr data-id="${p.id}" data-st="${esc(p.status)}" data-s="${esc([p.org_name, p.who, p.email, p.sector, p.city, p.fit_reason].join(' ').toLowerCase())}"><td><b>${esc(p.org_name || p.who)}</b>${p.org_name && p.who ? `<div class="muted">${esc(p.who)}${p.role ? ', ' + esc(p.role) : ''}</div>` : ''}${p.fit_reason ? `<div class="muted">${esc(p.fit_reason)}</div>` : ''}</td>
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
    if (b.dataset.act === 'edit') {
      const v = await modal('Edit prospect', pFields(), p); if (!v) return; await put('/prospects/' + p.id, v); await reload();
    } else if (b.dataset.act === 'promote') { const r = await post(`/prospects/${p.id}/promote`); location.hash = '#/deal/' + r.id; }
    else if (b.dataset.act === 'email') {
      const s = await get('/prospects/settings');
      const v = await modal(`Email ${p.org_name || p.who}`, [{ type: 'note', html: `To ${esc(p.email)}. Placeholders are filled in when it sends, and an unsubscribe link is added.` }, { name: 'subject', label: 'Subject', wide: true }, { name: 'body', label: 'Message', type: 'textarea' }], { subject: s.outreach_subject, body: s.outreach_body }, { submit: 'Send' });
      if (!v) return; const r = await post(`/prospects/${p.id}/send`, v); toast('Sent. Follow-up set for ' + fdate(r.next_follow_up, S.default_locale)); await reload();
    }
  }), sig);
}
routes.push([/^\/prospects$/, prospectsView]);
