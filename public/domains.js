/* Domain health: each client domain's email set-up (SPF, DKIM, DMARC), website, HTTPS certificate and registration,
   checked daily. Worst first; click a row for what each check found and how to fix it.   #/domains */
(() => {
  'use strict';
  const COLS = ['mx', 'spf', 'dkim', 'dmarc', 'web', 'ssl', 'expiry'];
  const SHORT = { mx: 'Email', spf: 'SPF', dkim: 'DKIM', dmarc: 'DMARC', web: 'Website', ssl: 'HTTPS', expiry: 'Registration' };
  const RANK = { bad: 0, warn: 1, unknown: 2, ok: 3, none: 3 };
  const WORD = { ok: 'Good', warn: 'Needs attention', bad: 'Problem', unknown: 'Unknown', none: 'Not used' };
  let poll = 0, open = new Set();

  const pill = c => c ? `<span class="dhp ${c.status}" title="${esc(WORD[c.status] + (c.detail ? ': ' + c.detail : ''))}">${esc(c.text || '—')}</span>` : '<span class="dhp unknown">—</span>';
  const ago = s => { if (!s) return 'not yet'; const t = Date.parse(s.replace(' ', 'T') + 'Z'), m = Math.round((Date.now() - t) / 60e3); return m < 2 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };

  async function domainsView() {
    clearTimeout(poll);
    const r = await get('/domains'), list = r.domains.slice().sort((a, b) => (RANK[a.result ? a.result.status : 'unknown'] - RANK[b.result ? b.result.status : 'unknown']) || a.client.localeCompare(b.client) || a.domain.localeCompare(b.domain));
    const n = s => list.filter(d => d.result && d.result.status === s).length, edit = can('contacts', 'edit');
    const detail = d => `<tr class="dhdetail"><td colspan="${COLS.length + 3}"><dl class="dhdl">${COLS.map(k => { const c = d.result && d.result.checks[k]; return c ? `<dt>${esc(r.labels[k])}</dt><dd>${pill(c)}${c.detail ? `<span>${esc(c.detail)}</span>` : ''}${c.value ? `<code>${esc(c.value)}</code>` : ''}</dd>` : ''; }).join('')}</dl>
      <div class="dhacts">${edit ? `<button class="btn sm" type="button" data-check="${d.id}">Check now</button><button class="btn sm ghost" type="button" data-stop="${d.id}">Stop checking this domain</button>` : ''}<span class="muted small">Checked ${ago(d.checked_at)}${d.source === 'manual' ? ' · added by hand' : ' · found from the client’s email or website'}</span></div></td></tr>`;
    const row = d => `<tr class="dhrow${open.has(d.id) ? ' on' : ''}" data-id="${d.id}"><th scope="row"><span class="dhdot ${d.result ? d.result.status : 'unknown'}" aria-hidden="true"></span><button type="button" class="dhopen" aria-expanded="${open.has(d.id)}">${esc(d.domain)}</button></th>
      <td class="dhclient">${d.organization_id ? `<a href="#/organization/${d.organization_id}">${esc(d.client)}</a>` : d.contact_id ? `<a href="#/contact/${d.contact_id}">${esc(d.client)}</a>` : '<span class="muted">—</span>'}</td>
      ${d.result ? COLS.map(k => `<td data-l="${SHORT[k]}">${pill(d.result.checks[k])}</td>`).join('') : `<td colspan="${COLS.length}" class="muted">Not checked yet</td>`}</tr>${open.has(d.id) && d.result ? detail(d) : ''}`;
    view(`<div class="bar"><h1 class="grow">Domain health</h1>${edit ? `<button class="btn" type="button" id="dhAdd">+ Add domain</button><button class="btn primary" type="button" id="dhAll" ${r.running ? 'disabled' : ''}>${r.running ? 'Checking…' : 'Check all now'}</button>` : ''}</div>
      <p class="muted dhintro">Each client domain is checked once a day: who handles its email, SPF, DKIM and DMARC, whether the website answers, and when its HTTPS certificate and registration run out. You're emailed when something serious turns up.</p>
      ${list.length ? `<div class="sumstrip slim dhsum"><div><span>Domains</span><b>${list.length}</b></div><div class="${n('bad') ? 'due late' : ''}"><span>Problems</span><b>${n('bad')}</b></div><div><span>Need attention</span><b>${n('warn')}</b></div><div><span>All good</span><b>${n('ok')}</b></div></div>
      <div class="dhwrap"><table class="dhtab"><thead><tr><th>Domain</th><th>Client</th>${COLS.map(k => `<th>${SHORT[k]}</th>`).join('')}</tr></thead><tbody>${list.map(row).join('')}</tbody></table></div>`
      : `<div class="empty">No client domains yet.<br><span class="muted small">Domains are found from your clients' email addresses and organization websites (leads and Gmail-style addresses are left out). You can also add one by hand.</span></div>`}`);
    const main = $('#main');
    main.querySelectorAll('.dhrow').forEach(tr => {
      const toggle = () => { const id = +tr.dataset.id; open.has(id) ? open.delete(id) : open.add(id); Promise.resolve(domainsView()).then(() => document.querySelector(`.dhrow[data-id="${id}"] .dhopen`)?.focus({ preventScroll: true })); };
      tr.onclick = e => { if (!e.target.closest('a')) toggle(); };
    });
    main.querySelectorAll('[data-check]').forEach(b => b.onclick = guard(async () => { b.disabled = true; b.textContent = 'Checking…'; await post(`/domains/${b.dataset.check}/check`); toast('Checked'); domainsView(); }));
    main.querySelectorAll('[data-stop]').forEach(b => b.onclick = guard(async () => { if (!await confirmBox('Stop checking this domain? You can add it again later.', 'Stop checking')) return; await del('/domains/' + b.dataset.stop); open.delete(+b.dataset.stop); domainsView(); }));
    if ($('#dhAll')) $('#dhAll').onclick = guard(async () => { await post('/domains/check-all'); toast('Checking every domain. This takes a minute or two.'); domainsView(); });
    if ($('#dhAdd')) $('#dhAdd').onclick = guard(async () => {
      const people = await get('/contacts'), orgs = await get('/organizations');
      const opts = [['', 'No client'], ...orgs.map(o => ['o' + o.id, o.name]), ...people.filter(p => !p.organization_id && !p.archived).map(p => ['c' + p.id, p.name])];
      const v = await modal('Add a domain', [{ name: 'domain', label: 'Domain', placeholder: 'example.com' }, { name: 'client', label: 'Client', type: 'select', options: opts }], {}, { submit: 'Add and check', page: false });
      if (!v) return;
      await post('/domains', { domain: v.domain, organization_id: v.client[0] === 'o' ? +v.client.slice(1) : null, contact_id: v.client[0] === 'c' ? +v.client.slice(1) : null });
      toast('Added and checked'); domainsView();
    });
    if (r.running) poll = setTimeout(() => { if (location.hash.startsWith('#/domains')) domainsView(); }, 5000);   // refresh while a full check is under way
  }
  routes.push([/^\/domains$/, domainsView]);
})();
