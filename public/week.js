/* Week: meetings, follow-ups, project dates, invoices and quotes on one page, a column per day, with whatever is late above it.
   A click opens an item in place with the buttons to deal with it there.   #/week  or  #/week?d=2026-12-28 */
(() => {
  'use strict';
  const KIND = {
    meet: ['Meetings', 'contacts', 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4'], follow: ['Follow-ups', 'contacts', 'M4 4h16v16H4zM8.5 12.5l2.5 2.5 5-6'],
    project: ['Projects', 'projects', 'M3 6h6l2 3h10v10H3z'], money: ['Invoices and quotes', 'invoices|quotes', 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9.5 8h5M9.5 12h5'],
  };
  const LATE_MAX = 8;
  let open = '', allLate = false, last = null, shown = '';        // the item that is open, and how to undo the latest change
  const icon = (k, n = 17) => `<svg class="wki" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${KIND[k][2]}"/></svg>`;
  const day = (iso, o) => new Date(iso + 'T00:00:00Z').toLocaleDateString(appLocale(), { ...o, timeZone: 'UTC' });
  const hidden = () => new Set(getPref('weekHide', '').split(',').filter(Boolean));

  // where a change to an item's date or done state is saved
  const save = (i, b) => i.lead ? put('/deals/' + i.id, { next_step_date: b.due_date }) : i.kind === 'project' ? put(`/projects/${i.project_id}/tasks/${i.id}`, b) : put('/activities/' + i.id, b);
  const canEdit = i => can(i.quote ? 'quotes' : i.kind === 'money' ? 'invoices' : i.kind === 'project' ? 'projects' : 'contacts', 'edit');

  function buttons(i, now) {
    const go = (label, main) => `<a class="btn sm${main ? ' primary' : ''}" href="${esc(i.href)}">${label}</a>`, b = (act, label, main) => `<button type="button" class="btn sm${main ? ' primary' : ''}" data-wk="${act}">${label}</button>`;
    if (i.kind === 'meet') return (i.past && can('time', 'edit') ? '<a class="btn sm primary" href="#/time/capture">Log time</a>' : '') + go('Open contact');
    if (i.quote) return go('Open quote');
    if (!canEdit(i)) return go('Open');
    if (i.kind === 'money') return (i.late ? b('remind', 'Send reminder', true) : '') + b('pay', 'Record payment', !i.late) + go('Open invoice');
    if (i.whole) return go('Open project');
    if (i.done) return b('undone', 'Not done') + go('Open');
    const from = i.date < now ? now : i.date, next = i.date < now ? now : addDays(i.date, 1);
    return (i.lead ? '' : b('done', 'Done', true)) + go(i.lead ? 'Open lead' : 'Open') + b('to:' + next, next === now ? 'Today' : next === addDays(now, 1) ? 'Tomorrow' : 'Next day') + b('to:' + addDays(from, 7), i.date < now ? 'In a week' : 'Next week');
  }
  function card(i, r) {
    const late = i.late ? Math.max(1, Math.round((Date.parse(r.today) - Date.parse(i.date)) / 864e5)) : 0, on = open === i.key;
    const title = i.kind === 'money' ? (i.quote ? `Quote ${i.ended ? 'ended' : 'ends'}, ${money(i.amount, i.currency, i.locale)}` : `${money(i.amount, i.currency, i.locale)} due`) : i.title;
    const at = i.at ? new Date(i.at).toLocaleTimeString(appLocale(), { hour: 'numeric', minute: '2-digit', timeZone: r.timezone }) : '';
    return `<li class="wkc k-${i.kind}${i.done ? ' done' : ''}${on ? ' open' : ''}" data-key="${i.key}"><button type="button" class="wkb" aria-expanded="${on}">${icon(i.kind)}<span>${at ? `<b class="wkt">${esc(at)}</b>` : ''}<b>${esc(title)}</b>${i.done ? '<span class="sr">, done</span>' : ''}<small>${esc(i.who || '')}${i.number ? `, ${esc(i.number)}` : ''}</small>${late ? `<small class="bad">${plural(late, 'day')} late</small>` : ''}</span></button>
      <div class="wka"${on ? '' : ' hidden'}>${i.place ? `<small>${esc(i.place.split('\n')[0].slice(0, 120))}</small>` : ''}${buttons(i, r.today)}</div></li>`;
  }

  async function weekView() {
    const ask = qs().get('d') || '', r = await get('/week' + (ask ? '?d=' + encodeURIComponent(ask) : '')), off = hidden();
    if (shown !== r.from) { open = ''; allLate = false; last = null; shown = r.from; }
    const kinds = Object.keys(KIND).filter(k => can(KIND[k][1])), seen = r.items.filter(i => !off.has(i.kind));
    const inLate = i => r.current && i.late && i.kind !== 'meet', late = seen.filter(inLate), rest = seen.filter(i => !inLate(i));
    const list = a => `<ul>${a.map(i => card(i, r)).join('')}</ul>`;
    const cols = [0, 1, 2, 3, 4, 5].map(n => {
      const d = addDays(r.from, n), sun = addDays(d, 1), end = n === 5, on = r.today === d || (end && r.today === sun), here = rest.filter(i => i.date === d || (end && i.date === sun));
      const body = end && here.some(i => i.date === d) && here.some(i => i.date === sun) ? [d, sun].map(x => `<h3>${day(x, { weekday: 'long' })}</h3>${list(here.filter(i => i.date === x))}`).join('') : here.length ? (end ? `<h3>${day(here[0].date, { weekday: 'long' })}</h3>` : '') + list(here) : '<p>Nothing planned</p>';
      return `<section class="wkd${on ? ' now' : ''}${end ? ' end' : ''}${!on && (end ? sun : d) < r.today ? ' gone' : ''}" aria-label="${end ? 'Weekend' : esc(day(d, { weekday: 'long', month: 'long', day: 'numeric' }))}"><h2>${end ? 'Weekend' : day(d, { weekday: 'short' })} <b>${end ? day(d, { day: 'numeric' }) + '–' + day(sun, { day: 'numeric' }) : day(d, { day: 'numeric' })}</b>${on ? '<span class="wknow">Today</span>' : ''}</h2>${body}</section>`;
    });
    const mine = r.items.filter(i => i.date >= r.from && !i.done), n = f => mine.filter(f).length, owed = {};
    for (const i of mine) if (i.kind === 'money' && !i.quote) owed[i.currency] = (owed[i.currency] || 0) + i.amount;
    const sums = Object.entries(owed).sort((a, b) => b[1] - a[1]).map(([c, v]) => money(v, c));
    const sub = [can('contacts') && plural(n(i => i.kind === 'meet'), 'meeting'), can('contacts|projects') && plural(n(i => i.kind === 'follow' || i.kind === 'project'), 'thing') + ' to do', can('invoices') && (sums.length ? sums.join(' and ') : 'nothing') + ' due in'].filter(Boolean).join(', ');
    const same = r.from.slice(0, 7) === r.to.slice(0, 7), md = { month: 'long', day: 'numeric' };
    const range = same ? new Intl.DateTimeFormat(appLocale(), { ...md, timeZone: 'UTC' }).formatRange(new Date(r.from + 'T00:00:00Z'), new Date(r.to + 'T00:00:00Z')) : day(r.from, md) + ' to ' + day(r.to, md);
    const nav = (d, label, p) => `<a class="btn wksq" href="#/week?d=${d}" aria-label="${label}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${p}"/></svg></a>`;
    view(`<div class="bar wkbar"><div class="grow"><h1>${esc(range)}</h1><div class="psub">${esc(sub)}</div></div><div class="wkgo">${nav(addDays(r.from, -7), 'Previous week', 'M15 6l-6 6 6 6')}<a class="btn" href="#/week"${r.current ? ' aria-current="date"' : ''}>This week</a>${nav(addDays(r.from, 7), 'Next week', 'M9 6l6 6-6 6')}</div>${can('contacts', 'edit') ? '<button type="button" class="btn primary" id="wkNew">New follow-up</button>' : ''}</div>
    <div class="wkf"><div role="group" aria-label="Show">${kinds.map(k => `<button type="button" class="btn k-${k}" data-kind="${k}" aria-pressed="${!off.has(k)}">${icon(k, 18)}${KIND[k][0]}</button>`).join('')}</div><span role="status">${last ? `${esc(last.said)} <button type="button" class="linkbtn" id="wkUndo">Undo</button>` : ''}</span></div>
    <div class="card wkboard">${late.length ? `<section class="wkl" aria-label="Late"><h2>Late <b>${late.length}</b></h2>${list(allLate ? late : late.slice(0, LATE_MAX))}${late.length > LATE_MAX && !allLate ? `<button type="button" class="linkbtn" id="wkAll">Show all ${late.length}</button>` : ''}</section>` : ''}${cols.join('')}</div>`);

    const again = async () => { const y = scrollY; await weekView(); refreshBadge(); requestAnimationFrame(() => scrollTo(0, y)); };
    const change = async (i, body, back, said) => { await save(i, body); open = ''; last = { said, run: () => save(i, back) }; await again(); $('#wkUndo')?.focus({ preventScroll: true }); };
    $('.wkf').onclick = guard(async e => {
      const k = e.target.closest('[data-kind]');
      if (k) { const h = hidden(), x = k.dataset.kind; h[h.has(x) ? 'delete' : 'add'](x); setPref('weekHide', [...h].join(',')); await again(); $(`[data-kind="${x}"]`)?.focus({ preventScroll: true }); return; }
      if (e.target.closest('#wkUndo') && last) { const u = last; last = null; await u.run(); await again(); toast('Put back'); }
    });
    if ($('#wkNew')) $('#wkNew').onclick = guard(async () => { if (await newFollowUp()) { toast('Follow-up added'); await again(); } });
    $('.wkboard').onclick = guard(async e => {
      if (e.target.closest('#wkAll')) { allLate = true; return again(); }
      const li = e.target.closest('.wkc'); if (!li) return; const i = r.items.find(x => x.key === li.dataset.key);
      if (e.target.closest('.wkb')) {
        const on = open !== i.key; open = on ? i.key : '';
        $('.wkboard').querySelectorAll('.wkc').forEach(c => { const me = on && c === li; c.classList.toggle('open', me); c.querySelector('.wkb').setAttribute('aria-expanded', String(me)); c.querySelector('.wka').hidden = !me; });
        return;
      }
      const act = e.target.closest('[data-wk]')?.dataset.wk; if (!act) return;
      if (act === 'done') return change(i, { done: 1 }, { done: 0 }, 'Marked as done.');
      if (act === 'undone') return change(i, { done: 0 }, { done: 1 }, 'Opened again.');
      if (act.startsWith('to:')) return change(i, { due_date: act.slice(3) }, { due_date: i.date }, `Moved to ${day(act.slice(3), { weekday: 'long', month: 'short', day: 'numeric' })}.`);
      if (act === 'remind') { if (await mailInvoice(i.id, 'reminder')) { last = null; toast('Reminder sent'); await again(); } return; }
      if (act === 'pay') { const v = await get('/invoices/' + i.id, true); if (await receivePayment(v.contact_id, { invoiceId: v.id, currency: v.currency, receiptsOn: v.receipts_on })) { last = null; await again(); } }
    });
  }
  routes.push([/^\/week$/, weekView]);
})();
