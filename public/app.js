/* global layoutCard, layoutWire, layoutRead */   // defined in layout.js
/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (m, cur = 'USD', loc = 'en-US') => { try { return new Intl.NumberFormat(loc, { style: 'currency', currency: cur }).format((m || 0) / 100); } catch { return ((m || 0) / 100).toFixed(2) + ' ' + cur; } };
const rnd = x => { x = Math.round(x * 1e6) / 1e6; return Math.sign(x) * Math.round(Math.abs(x)); };   // same rounding as the server: half away from zero
const lineAmt = (q, p) => rnd(q * p);
const appLocale = () => (typeof S !== 'undefined' && S.default_locale) || 'en-US';
const fdate = iso => { if (!iso) return ''; try { return new Intl.DateTimeFormat(appLocale(), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso + 'T00:00:00Z')); } catch { return String(iso); } };
const today = () => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: (typeof S !== 'undefined' && S.timezone) || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch { return new Date().toISOString().slice(0, 10); } };   // business timezone, not UTC
const addDays = (iso, d) => { const t = new Date(iso + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() + d); return t.toISOString().slice(0, 10); };
const toMinor = v => Math.round(parseFloat(String(v).replace(/[^0-9.\-]/g, '')) * 100) || 0;
const major = m => ((m || 0) / 100).toFixed(2);
const name = c => c.contact_company || c.company || c.contact_name || c.name || '';
const badge = s => s === null || s === undefined || s === '' ? '' : `<span class="badge ${esc(s)}">${esc(String(s).replace(/_/g, ' '))}</span>`;
const curMap = (o, loc) => Object.entries(o || {}).map(([c, v]) => money(v, c, loc)).join(' · ') || '—';
const CURRENCIES = ['USD', 'GBP', 'EUR'];
const ACCENTS = [['#0a7f55', 'Green'], ['#2f62e8', 'Blue'], ['#5b4de0', 'Indigo'], ['#0a7f72', 'Teal'], ['#b85208', 'Orange'], ['#c2255c', 'Rose'], ['#475569', 'Slate']];
const getPref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch { } };
function applyTheme() {
  const m = getPref('theme', 'system'), dark = m === 'dark' || (m === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.style.setProperty('--accent', getPref('accent', '#0a7f55'));
  document.documentElement.dataset.contrast = ['soft', 'strong'].includes(getPref('contrast', '')) ? getPref('contrast', '') : 'standard';
  document.querySelectorAll('#userPop [data-theme]').forEach(b => { b.classList.toggle('on', b.dataset.theme === m); b.setAttribute('aria-pressed', b.dataset.theme === m); });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
document.querySelector('#userPop').addEventListener('click', e => { const b = e.target.closest('button[data-theme]'); if (!b) return; setPref('theme', b.dataset.theme); applyTheme(); if (location.hash.startsWith('#/settings')) settingsView(); });
applyTheme();
function applyZoom(z) {
  if (z != null) setPref('zoom', String(z));
  const v = Math.min(150, Math.max(75, parseInt(getPref('zoom', '100'), 10) || 100));
  document.documentElement.style.zoom = v === 100 ? '' : String(v / 100);
  const r = $('#zoomRange'); if (r) r.value = v;
  const o = $('#zoomVal'); if (o) o.textContent = v + '%';
  return v;
}
{ const step = d => applyZoom(Math.min(150, Math.max(75, applyZoom() + d)));
  $('#zoomDn').onclick = () => step(-5); $('#zoomUp').onclick = () => step(5);
  $('#zoomReset').onclick = () => applyZoom(100);
  $('#zoomRange').oninput = e => applyZoom(+e.target.value); }
applyZoom();
let S = {}, COS = [];
const scopeId = () => { try { return +localStorage.getItem('co') || 0; } catch { return 0; } };
const coOf = id => COS.find(c => c.id == id) || COS[0] || {};

// after something is deleted, the message offers to put it back (routes/trash.js keeps it for 30 days)
let undoIds = [], undoTimer = 0;
function toast(msg, bad) {
  const t = $('#toast'), ids = bad ? [] : undoIds; t.textContent = msg; t.className = 'show' + (bad ? ' bad' : ''); clearTimeout(toast.t); toast.t = setTimeout(() => t.className = '', ids.length ? 9000 : 3000); if (!ids.length) return;
  undoIds = []; clearTimeout(undoTimer); const b = document.createElement('button'); b.type = 'button'; b.className = 'undo'; b.textContent = 'Undo'; t.append(b);
  b.onclick = guard(async () => { let r; for (const id of ids.reverse()) r = await post(`/deleted/${id}/restore`); toast('Put back'); if (r.href && location.hash !== r.href) location.hash = r.href; else route(); });
}
const undoable = id => { undoIds.push(id); clearTimeout(undoTimer); undoTimer = setTimeout(() => { if (undoIds.length) toast('Deleted'); }, 500); };
let routeSeq = 0;
async function api(method, url, body, keepAlive) {
  if (method === 'GET' && scopeId() && !/[?&]company=/.test(url)) url += (url.includes('?') ? '&' : '?') + 'company=' + scopeId();
  const seq = routeSeq, startHash = location.hash;
  const r = await fetch('/api' + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) { showLogin(); throw new Error('Signed out'); }
  const j = await r.json().catch(() => ({}));
  if (method === 'GET' && !keepAlive && seq !== routeSeq && location.hash !== startHash) throw Object.assign(new Error(''), { stale: true });   // the user has gone to another page: drop this stale response silently (the same page being redrawn, say after a form closes, is not a reason)
  if (!r.ok) { toast(j.error || r.statusText, true); throw Object.assign(new Error(j.error || r.statusText), { shown: true, status: r.status }); }
  return j;
}
const get = (u, keepAlive) => api('GET', u, undefined, keepAlive), post = (u, b) => api('POST', u, b || {}), put = (u, b) => api('PUT', u, b), del = async u => { const r = await api('DELETE', u); if (r.undo) undoable(r.undo); return r; };
const guard = fn => {                    // swallow expected errors; a button or form being clicked twice runs once (no double-created invoices)
  let busy = 0;                          // when it started; a stuck one (a dialog that was replaced) frees itself after 20 s
  return async (...a) => {
    const t = a[0] && a[0].type, once = t === 'click' || t === 'submit';
    if (once) { if (busy && Date.now() - busy < 20000) return; busy = Date.now(); }
    try { await fn(...a); } catch (e) { if (e.message) console.error(e); if (e.message && !e.shown && !e.stale && e.message !== 'Signed out') toast('Something went wrong: ' + e.message + '. Reload the page and try again; if it keeps happening, tell your administrator.', true); } finally { if (once) busy = 0; }   // never fail silently
  };
};
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const x = document.querySelector('#modalRoot [data-x]') || document.querySelector('#main form.formpage [data-x]'); if (x) x.click(); } });   // Esc closes any dialog or the setup guide


/* quick add: "+ New" menu and the N key */
const QUICK = [['Contact', 'contacts', () => editContact()], ['Lead', 'contacts', () => editDeal()], ['Project', 'contacts', () => newProject()], ['Time entry', 'time', () => logAny()], ['Quote', 'quotes', () => { location.hash = '#/quote/new'; }], ['Invoice', 'invoices', () => quickInvoice()], ['Expense', 'invoices', () => expenseForm()]];
function buildQuick() {
  const box = $('#quick'), pop = $('#quickPop'); if (!box || !ME) return;
  const items = QUICK.filter(q => can(q[1], 'edit'));
  box.classList.toggle('hidden', !items.length);
  pop.innerHTML = items.map((q, i) => `<button type="button" data-q="${i}">${q[0]}</button>`).join('');
  pop.onclick = guard(async e => { const b = e.target.closest('[data-q]'); if (!b) return; box.open = false; await items[+b.dataset.q][2](); });
}
$('#quick')?.addEventListener('toggle', e => { const n = $('#nav'); if (e.target.open && n) e.target.style.setProperty('--quick-top', Math.round(n.getBoundingClientRect().bottom + 6) + 'px'); });   // phone: the menu is fixed below the nav strip
document.addEventListener('keydown', e => {
  if (e.key !== 'n' || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable || document.querySelector('#modalRoot .back')) return;
  const box = $('#quick'); if (!box || box.classList.contains('hidden') || $('#shell').classList.contains('hidden')) return;
  e.preventDefault(); box.open = true; box.querySelector('button')?.focus();
});
// every menu marked data-shut closes on a click elsewhere: one listener for the whole app, not one per menu left behind on each page change
document.addEventListener('click', e => { for (const d of document.querySelectorAll('details[data-shut][open]')) if (!d.contains(e.target)) d.open = false; });
document.addEventListener('click', e => { const box = $('#quick'); if (box && box.open && !box.contains(e.target)) box.open = false; });
window.addEventListener('hashchange', () => { const box = $('#quick'); if (box) box.open = false; });
document.addEventListener('keydown', e => { const box = $('#quick'); if (e.key === 'Escape' && box?.open) { box.open = false; box.querySelector('summary')?.focus(); } });
document.addEventListener('click', e => { const m = $('#userMenu'); if (m && m.open && (!m.contains(e.target) || e.target.closest('#userPop a'))) m.open = false; });
document.addEventListener('keydown', e => { const m = $('#userMenu'); if (e.key === 'Escape' && m?.open) { m.open = false; $('#userBtn').focus(); } });

let COUNTRIES = [['US', 'United States'], ['GB', 'United Kingdom'], ['other', 'Other']];
const cname = c => !c ? '' : c === 'other' ? 'Other' : (COUNTRIES.find(x => x[0] === c) || [c, c])[1];
const telHref = v => { const s = String(v || ''), m = /ext\.?\s*(\d+)/i.exec(s); return esc(s.replace(/ext\.?.*$/i, '').replace(/[^\d+]/g, '') + (m ? ';ext=' + m[1] : '')); };
const telA = v => v ? `<a href="tel:${telHref(v)}">${esc(v)}</a>` : '';
const countryFor = c => c === 'GB' ? { currency: 'GBP', locale: 'en-GB' } : c === 'US' ? { currency: 'USD', locale: 'en-US' } : { currency: S.default_currency, locale: S.default_locale };

/* ---------- modal form ---------- */
/* Big forms open as a full page; everything else (confirmations, quick actions) stays a pop-up. Pass page:true/false to override. */
// record forms open as full pages (like Contacts); short confirmations and one-off actions stay as small pop-ups
const PAGE_FORMS = /^(New|Edit|Add) (person|organization|project|lead|expense|product|user|group|recurring|prospect|task|note|template|follow-up)|^New invoice|^Add several tasks|^(Log|Save) time$|^Outreach settings$/;
function modal(title, fields, vals = {}, { onchange, submit = 'Save', page } = {}) {
  page = page ?? PAGE_FORMS.test(title);
  return new Promise(resolve => {
    const root = $('#modalRoot');
    const input = f => {
      const v = vals[f.name] ?? f.default ?? '';
      if (f.type === 'rates') return `<div class="rates" data-rates>${(Array.isArray(vals[f.name]) ? vals[f.name] : []).map(rateRow).join('')}<button type="button" class="btn sm" data-addrate>+ Add a rate</button></div>`;
      if (f.type === 'methods') return methodsInput(f, vals);
      if (f.type === 'files') return `<input name="${f.name}" type="file" multiple accept="${f.accept || 'image/*,application/pdf'}">`;
      if (f.type === 'newpassword') return pwPairHtml(f.name, { optional: f.optional });
      if (f.type === 'select' && f.managed) return `<select name="${f.name}" data-managed="${f.managed}">${managedOptions(f.managed, v)}</select>`;
      if (f.type === 'select') return `<select name="${f.name}">${f.options.map(o => { const [val, lab] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select>`;
      if (f.type === 'textarea') return `<textarea name="${f.name}"${f.fmt ? ' data-fmt' : ''}>${esc(v)}</textarea>`;
      if (f.type === 'checkbox') return `<input type="checkbox" name="${f.name}" ${+v ? 'checked' : ''}>`;
      if (f.type === 'money') return `<input name="${f.name}" inputmode="decimal" value="${v === '' ? '' : major(v)}">`;
      return `<input name="${f.name}" type="${f.type || 'text'}" ${f.step ? `step="${f.step}"` : ''} ${f.list ? `list="dl_${f.name}" autocomplete="off"` : ''} value="${esc(v)}">${f.list ? `<datalist id="dl_${f.name}">${f.list.map(x => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}`;
    };
    const fieldHtml = f => f.type === 'section' ? `<h2 class="fsec">${esc(f.label)}</h2>` : f.type === 'note' ? `<div class="field note" ${f.when ? 'data-note="' + esc(f.name) + '"' : ''}>${f.html}</div>` : f.type === 'checkbox'
      ? `<div class="field cb"><label>${input(f)} ${esc(f.label)}</label></div>`
      : `<div class="field ${f.type === 'textarea' || f.type === 'methods' || f.type === 'rates' || f.wide ? 'wide' : ''}"><label>${esc(f.label)}</label>${input(f)}</div>`;
    let form, dirty = false;
    if (page) {
      const acts = `<div class="actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary">${submit}</button></div>`;
      view(`<form class="formpage"><div class="fp-head"><h1>${esc(title)}</h1>${acts}</div><div class="fp-grid">${fields.map(fieldHtml).join('')}</div>${acts}</form>`);
      form = $('#main form.formpage');
      form.addEventListener('input', () => { dirty = true; });
      form.addEventListener('change', () => { dirty = true; });
    } else {
      root.innerHTML = `<div class="back"><form class="modal"><h3>${esc(title)}</h3>${fields.map(fieldHtml).join('')}
      <div class="actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary">${submit}</button></div></form></div>`;
      form = root.querySelector('form');
    }
    const close = v => { if (page) setTimeout(() => { if (document.contains(form)) route(); }, 0); else root.innerHTML = ''; resolve(v); };
    form.querySelectorAll('[data-x]').forEach(b => b.onclick = async () => { if (page && dirty && !await confirmBox('Discard your changes?')) return; close(null); });
    if (!page) root.querySelector('.back').onmousedown = e => { if (e.target.classList.contains('back')) close(null); };
    wireManaged(form);
    form.addEventListener('change', async e => {         // tidy phone numbers as soon as they are typed
      const el = e.target, isPhone = el.closest('.mrow[data-kind="phone"]') ? el.classList.contains('mv') : /phone$/.test(el.name || '');
      if (!isPhone || !el.value.trim()) return;
      try { const r = await get(`/phone/format?number=${encodeURIComponent(el.value)}&country=${encodeURIComponent(form.elements.country?.value || '')}`); el.value = r.value; el.classList.toggle('bad', !r.valid); el.title = r.valid ? '' : 'This number looks incomplete. Add the area code, or the country code starting with +'; } catch { }
    });
    const only = fields.filter(f => f.when), fit = () => only.forEach(f => { const box = f.type === 'note' ? form.querySelector(`[data-note="${f.name}"]`) : form.elements[f.name]?.closest?.('.field') || form.querySelector(`[name="${f.name}"]`)?.closest('.field'); if (box) box.classList.toggle('hidden', !f.when.slice(1).includes(form.elements[f.when[0]].value)); });      // when: ['mode', 'amount'] shows a field only for that choice
    if (only.length) { fit(); form.addEventListener('change', fit); }
    if (onchange) form.addEventListener('change', e => onchange(e.target.name, form));
    form.onsubmit = e => {
      e.preventDefault();
      const out = {};
      for (const f of fields) {
        if (f.type === 'note' || f.type === 'section') continue;
        if (f.type === 'rates') { out[f.name] = [...form.querySelectorAll('[data-rates] .rt')].map(r => ({ label: r.querySelector('.rtl').value.trim(), currency: r.querySelector('select').value, unit_price: toMinor(r.querySelector('.rtp').value) })).filter(x => x.label); continue; }
        if (f.type === 'methods') { methodsRead(f, form, out); continue; }
        if (f.type === 'newpassword') { const bad = pwPairCheck(form, f.name, f.optional); if (bad) { toast(bad, true); form.querySelector(`[name="${f.name}"]`).focus(); return; } out[f.name] = form.elements[f.name].value; continue; }
        const el = form.elements[f.name];
        if (f.managed && el.value === '__add__') { out[f.name] = ''; continue; }
        out[f.name] = f.type === 'files' ? [...el.files] : f.type === 'checkbox' ? (el.checked ? 1 : 0) : f.type === 'money' ? toMinor(el.value) : f.type === 'number' ? (el.value === '' ? 0 : +el.value) : el.value;
      }
      close(out);
    };
    form.addEventListener('click', e => {                     // rates editor: add and remove rows
      const add = e.target.closest('[data-addrate]'), rm = e.target.closest('[data-rmrate]');
      if (add) { add.insertAdjacentHTML('beforebegin', rateRow()); add.previousElementSibling.querySelector('.rtl').focus(); }
      if (rm) rm.closest('.rt').remove();
    });
    fields.filter(f => f.type === 'newpassword').forEach(f => pwPairCheck(form, f.name, f.optional));
    form.querySelector('input,select,textarea')?.focus();
  });
}
const rateRow = (r = {}) => `<div class="rt"><input class="rtl" maxlength="60" placeholder="Rate name (Standard, After hours, UK…)" value="${esc(r.label || '')}" aria-label="Rate name"><select aria-label="Currency"><option value="">Any currency</option>${CURRENCIES.map(c => `<option ${c === r.currency ? 'selected' : ''}>${c}</option>`).join('')}</select><input class="rtp" inputmode="decimal" placeholder="Price" value="${r.unit_price == null ? '' : major(r.unit_price)}" aria-label="Price"><button type="button" class="btn sm" data-rmrate aria-label="Remove this rate">×</button></div>`;
const rateSummary = r => {                                    // "3 rates · $150–$225 · £120"
  if (!r.rates || !r.rates.length) return money(r.unit_price, S.default_currency);
  const by = {}; for (const x of r.rates) (by[x.currency || S.default_currency] ??= []).push(x.unit_price);
  return `${r.rates.length} rates · ` + Object.entries(by).map(([c, ps]) => { const lo = Math.min(...ps), hi = Math.max(...ps); return lo === hi ? money(lo, c) : `${money(lo, c)}–${money(hi, c)}`; }).join(' · ');
};
const clientLabel = c => c.company && c.company !== c.name ? `${c.company} — ${c.name}` : (c.company || c.name);
const confirmBox = (msg, ok = 'Confirm') => modal(msg, [], {}, { submit: ok, page: false });

/* ---------- auth & routing ---------- */
// a new password typed twice, with a live check that they match; used on the reset page and in forms
const pwPairHtml = (name, { login = false, optional = false } = {}) => login
  ? `<label class="login-field"><span>New password</span><div class="pw-wrap"><input type="password" name="${name}" autocomplete="new-password" placeholder="At least 10 characters"><button type="button" class="pw-toggle" data-pwshow tabindex="-1">Show</button></div></label>
     <label class="login-field" style="margin-top:12px"><span>Type it again</span><div class="pw-wrap"><input type="password" name="${name}__2" autocomplete="new-password" placeholder="The same password"></div></label><div class="pwhint" data-pwhint></div>`
  : `<div class="npw"><div class="npwrow"><input type="password" name="${name}" autocomplete="new-password" placeholder="${optional ? 'Leave blank to keep the current one' : 'At least 10 characters'}"><button type="button" class="npwshow" data-pwshow>Show</button></div>
     <div class="npwrow"><input type="password" name="${name}__2" autocomplete="new-password" placeholder="Type it again" aria-label="Type the new password again"></div><div class="pwhint" data-pwhint></div></div>`;
function pwPairCheck(root, name, optional = false) {     // → '' when fine, otherwise what's wrong; also paints the hint
  const a = root.querySelector(`[name="${name}"]`), b = root.querySelector(`[name="${name}__2"]`), hint = root.querySelector('[data-pwhint]');
  const msg = () => !a.value && !b.value ? (optional ? '' : 'Choose a new password') : a.value.length < 10 ? 'Use at least 10 characters' : a.value !== b.value ? 'The two passwords don\'t match' : '';
  const paint = () => { if (!hint) return; const m = msg(); hint.className = 'pwhint ' + (!a.value ? '' : m ? (b.value || a.value.length < 10 ? 'bad' : '') : 'ok');
    hint.textContent = !a.value ? (optional ? '' : 'At least 10 characters') : a.value.length < 10 ? `${a.value.length} of 10 characters` : !b.value ? 'Now type it again' : m ? 'Doesn\'t match yet' : '✓ Passwords match'; };
  if (!a.dataset.wired) { a.dataset.wired = 1; a.addEventListener('input', paint); b.addEventListener('input', paint);
    root.querySelector('[data-pwshow]')?.addEventListener('click', e => { const show = a.type === 'password'; a.type = b.type = show ? 'text' : 'password'; e.target.textContent = show ? 'Hide' : 'Show'; }); paint(); }
  return msg();
}
async function loginOptions() {
  try { const m = await (await fetch('/api/me')).json(), s = m.sso || {};
    LOGIN_RESET = !!m.reset; $('#ssoGoogle').classList.toggle('hidden', !s.google); $('#ssoMicrosoft').classList.toggle('hidden', !s.microsoft); $('#ssoRow').classList.toggle('hidden', !(s.google || s.microsoft)); } catch { }
  const e = new URLSearchParams(location.search).get('sso_error');
  if (e) { $('#loginErr').textContent = e; history.replaceState(null, '', location.pathname + location.hash); }
}
let held = null;        // the page someone was typing on when they were signed out: shown again, as it was, if they sign straight back in
function showLogin(note = '', wipe = false) {
  if (ME) { held = !wipe && window.idle?.typing() ? { id: ME.id, hash: location.hash } : null; if (!held) { $('#main').innerHTML = ''; $('#modalRoot').innerHTML = ''; } }      // otherwise nothing is left behind the sign-in screen
  if (note || ME) { $('#loginNote').textContent = note; $('#loginNote').classList.toggle('hidden', !note); }
  window.idle?.stop(); document.body.classList.add('signedout');
  loginOptions(); ME = null; $('#shell').classList.add('hidden'); $('#login').classList.remove('hidden'); try { $('#email').value ||= localStorage.getItem('lastUser') || ''; } catch { } ($('#email').value ? $('#pw') : $('#email')).focus(); }
$('#pwToggle').onclick = () => { const p = $('#pw'), show = p.type === 'password'; p.type = show ? 'text' : 'password'; $('#pwToggle').textContent = show ? 'Hide' : 'Show'; $('#pwToggle').setAttribute('aria-label', show ? 'Hide password' : 'Show password'); p.focus(); };
$('#loginForm').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#loginBtn'), err = $('#loginErr'), card = $('#loginForm');
  if (!$('#pw').value) { err.textContent = 'Enter your password.'; return $('#pw').focus(); }
  btn.disabled = true; btn.textContent = 'Signing in…'; err.textContent = '';
  try {
    await window.idle?.leaving;
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('#email').value, password: $('#pw').value, code: $('#code').value.trim() || undefined }) });
    if (r.ok) {
      try { localStorage.setItem('lastUser', $('#email').value.trim()); } catch { } $('#pw').value = ''; $('#code').value = ''; $('#codeRow').classList.add('hidden'); $('#pw').type = 'password'; $('#pwToggle').textContent = 'Show'; boot(); }
    else { const j = await r.json().catch(() => ({})); if (j.needs_code) { $('#codeRow').classList.remove('hidden'); $('#code').focus(); err.textContent = ''; } else if ($('#codeRow').classList.contains('hidden') === false && j.error) err.textContent = j.error; else err.textContent = j.error || 'Sign in failed.'; card.classList.remove('shake'); void card.offsetWidth; if (!j.needs_code) { card.classList.add('shake'); ($('#codeRow').classList.contains('hidden') ? $('#pw') : $('#code')).select(); } }
  } catch { err.textContent = 'Could not reach the server. Check your connection.'; }
  btn.disabled = false; btn.textContent = 'Sign in';
};
$('#logout').onclick = async e => { e.preventDefault(); if (!await docSave.signOut()) return; await post('/logout'); showLogin('', true); };
// round initials badge with a colour taken from the name, so people and companies are quick to tell apart
const avatar = (n, cls = '') => { const t = String(n || '?').trim(), w = t.split(/\s+/).filter(Boolean); let h = 0; for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) % 360; return `<i class="av2 ${cls}" style="--h:${h}" aria-hidden="true">${esc(((w[0] || '?')[0] + (w.length > 1 ? w[w.length - 1][0] : '')).toUpperCase())}</i>`; };
// a one-line summary under a page title, e.g. "12 clients · 3 overdue"
function subline(parts) {
  const bar = $('#main .bar'); if (!bar) return; bar.parentNode.querySelectorAll(':scope > .psub, :scope > .tabrow > .psub').forEach(x => x.remove());
  const t = parts.filter(Boolean).join(' · '); if (!t) return;
  const p = document.createElement('p'); p.className = 'psub'; p.textContent = t; bar.after(p);
}
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);
let NAV_USED = {};      // Simple mode still shows a page once something is on it
const SIMPLE_HIDE = ['#/quotes', '#/expenses', '#/recurring', '#/reports'];
function applyNav() {
  const simple = S && S.simple_mode === '1';
  document.querySelectorAll('#nav a[href^="#/"]').forEach(a => { const h = a.getAttribute('href'), ar = NAV_AREA[h]; a.classList.toggle('hidden', (!!ar && !can(ar)) || (simple && SIMPLE_HIDE.includes(h) && !NAV_USED[h])); });
  document.querySelectorAll('#nav .navgrp').forEach(g => { let n = g.nextElementSibling, any = false; while (n && !n.classList.contains('navgrp') && !n.classList.contains('spacer')) { if (n.tagName === 'A' && !n.classList.contains('hidden')) any = true; n = n.nextElementSibling; } g.classList.toggle('hidden', !any); });      // hide a group's label when none of its links show
}
function paintMe() {      // your name and initials in the account menu at the top right
  const ini = esc(ME.name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase());
  $('#userBtn').innerHTML = `<i class="av">${ini}</i><span class="un">${esc(ME.name)}</span><span class="car" aria-hidden="true">▾</span>`;
  $('#userBtn').setAttribute('aria-label', 'Account menu for ' + ME.name);
  $('#userWho').innerHTML = `<b>${esc(ME.name)}</b><span>${esc(ME.email || '')}</span><span>${esc(ME.group || '')}</span>`;
}

/* ---------- forgot password, choose a new password, confirm email (signed out) ---------- */
let LOGIN_RESET = false;
const pwCard = (title, sub, body, btn, onsubmit) => {
  $('#loginForm').classList.add('hidden'); const c = $('#pwCard'); c.classList.remove('hidden');
  $('#pwcTitle').textContent = title; $('#pwcSub').textContent = sub; $('#pwcBody').innerHTML = body; $('#pwcErr').textContent = '';
  $('#pwcBtn').textContent = btn || ''; $('#pwcBtn').classList.toggle('hidden', !btn); $('#pwcBtn').disabled = false; $('#pwcBack').parentNode.classList.toggle('hidden', btn === 'Back to sign in');
  c.onsubmit = async e => { e.preventDefault(); if (!onsubmit) return backToLogin(); $('#pwcErr').textContent = ''; $('#pwcBtn').disabled = true;
    try { await onsubmit(); } catch (x) { $('#pwcErr').textContent = x.message || 'Something went wrong. Try again.'; const k = $('#pwCard'); k.classList.remove('shake'); void k.offsetWidth; k.classList.add('shake'); }
    $('#pwcBtn').disabled = false; };
  ($('#pwcBody input') || $('#pwcBtn')).focus();
};
const pubPost = async (url, body) => { const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Something went wrong. Try again.'); return j; };
function backToLogin(note = '') {
  $('#pwCard').classList.add('hidden'); $('#loginForm').classList.remove('hidden');
  $('#loginNote').textContent = note; $('#loginNote').classList.toggle('hidden', !note); $('#loginErr').textContent = '';
  if (/^#(reset|verify)=/.test(location.hash)) history.replaceState(null, '', location.pathname);
  ($('#email').value ? $('#pw') : $('#email')).focus();
}
$('#pwcBack').onclick = e => { e.preventDefault(); backToLogin(); };
$('#forgotLink').onclick = e => {
  e.preventDefault();
  if (!LOGIN_RESET) return pwCard('Forgot your password?', '', '<p class="pwc-done">Password reset emails aren\'t set up for this CRM yet. Ask your administrator to set a new password for you in Users.</p><p class="pwc-done muted">If you are the administrator, set it up in Settings → Email &amp; payments once you\'re signed in. Until then, the owner\'s password can be reset on the server with the CRM_PASSWORD setting.</p>', '', null);
  const guess = /@/.test($('#email').value) ? $('#email').value.trim() : '';
  pwCard('Reset your password', 'Enter the email you sign in with and we\'ll send you a link to choose a new password.',
    `<label class="login-field"><span>Email</span><input type="email" id="fpEmail" class="login-input" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="you@example.com" value="${esc(guess)}"></label>`, 'Send reset link', async () => {
      const em = $('#fpEmail').value.trim(); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) throw new Error('Enter the email address you sign in with');
      await pubPost('/api/password/forgot', { email: em });
      pwCard('Check your email', '', `<p class="pwc-done">If <b>${esc(em)}</b> has an account here, a link to reset the password is on its way. It works once and expires in 1 hour.</p><p class="pwc-done muted">Nothing there after a few minutes? Check your junk folder, or ask your administrator.</p>`, 'Back to sign in', null);
    });
};
async function linkLanding() {      // opened from an emailed link: #reset=… (reset or invitation) or #verify=…
  const m = location.hash.match(/^#(reset|verify)=([\w-]+)$/); if (!m) return false;
  $('#shell').classList.add('hidden'); $('#login').classList.remove('hidden'); loginOptions();
  if (m[1] === 'verify') {
    try { const r = await pubPost('/api/verify-email', { token: m[2] }); history.replaceState(null, '', location.pathname);
      const me = await (await fetch('/api/me')).json();
      if (me.authed) { $('#login').classList.add('hidden'); await boot(); location.hash = '#/account'; toast(r.email + ' is confirmed'); return true; }
      $('#email').value = r.email; pwCard('Email confirmed', '', `<p class="pwc-done">✓ <b>${esc(r.email)}</b> is confirmed. Password reset links will be sent here.</p>`, 'Sign in', null);
    } catch (x) { pwCard('This link didn\'t work', '', `<p class="pwc-done">${esc(x.message)}</p>`, 'Back to sign in', null); }
    return true;
  }
  const info = await pubPost('/api/password/check', { token: m[2] }).catch(() => ({ ok: false }));
  if (!info.ok) { pwCard('This link has expired', '', '<p class="pwc-done">Password links work once and expire after a while. Ask for a new one and use the latest email.</p>', 'Send a new link', async () => { $('#forgotLink').click(); }); return true; }
  pwCard(info.invite ? 'Set your password' : 'Choose a new password', '', `<p class="pwc-who">For <b>${esc(info.email)}</b></p>` + pwPairHtml('np', { login: true }), info.invite ? 'Set password' : 'Save new password', async () => {
    const bad = pwPairCheck($('#pwCard'), 'np'); if (bad) throw new Error(bad);
    const v = $('#pwCard [name=np]').value, r = await pubPost('/api/password/reset', { token: m[2], password: v, confirm: $('#pwCard [name=np__2]').value });
    $('#email').value = r.email; try { localStorage.setItem('lastUser', r.email); } catch { }
    backToLogin(`Your password is ${info.invite ? 'set' : 'changed'}. Sign in with it now${r.two_factor ? ', then enter the code from your authenticator app' : ''}.`);
  });
  pwPairCheck($('#pwCard'), 'np');
  return true;
}
window.addEventListener('hashchange', () => { if (/^#(reset|verify)=/.test(location.hash)) linkLanding(); });
async function boot() {
  if (/^#(reset|verify)=/.test(location.hash) && await linkLanding()) return;
  const me = await (await fetch('/api/me')).json();
  if (!me.authed) return showLogin(me.idled ? window.idle.note(me.idle) : '');
  const back = held && held.id === me.user.id && held.hash === location.hash; held = null;
  ME = me.user; window.idle?.start(ME.idle); buildQuick(); { const h = location.hostname, tag = $('#envTag'); if (tag && /staging/.test(h)) { tag.textContent = 'Staging'; tag.className = ''; } } if (me.version) { VERSION = me.version; $('#ver').textContent = `v${VERSION.version} · build ${VERSION.build}`; }
  paintMe(); if (window.aiInit) aiInit();
  $('#userUsers').classList.toggle('hidden', !can('users'));
  S = await get('/settings', true); applyNav(); await refreshCompanies(); timerUi(); await loadLists(); refreshBadge();
  const btz = Intl.DateTimeFormat().resolvedOptions().timeZone;       // first run: adopt this browser's timezone as the business timezone
  if ((!S.timezone || S.timezone === 'UTC') && btz && btz !== 'UTC' && !getPref('tzAsked', '')) { setPref('tzAsked', '1'); try { await put('/settings', { timezone: btz }); S = await get('/settings', true); } catch { } }
  $('#login').classList.add('hidden'); $('#shell').classList.remove('hidden'); document.body.classList.remove('signedout'); $('#loginNote').classList.add('hidden');
  if (back) return;
  $('#modalRoot').innerHTML = ''; route();
}
async function refreshCompanies() {
  COS = await (await fetch('/api/companies')).json();
  if (scopeId() && !COS.some(c => c.id === scopeId())) try { localStorage.removeItem('co'); } catch { }
  const sw = $('#coSwitch');
  sw.classList.toggle('hidden', COS.length < 2);
  sw.innerHTML = `<option value="0">All companies</option>` + COS.map(c => `<option value="${c.id}" ${c.id === scopeId() ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  { const co = scopeId() ? coOf(scopeId()) : COS[0] || {}, nm = co.name || 'CRM'; $('#brand').innerHTML = `${co.has_logo ? `<img class="mk mkimg" src="/logo/${co.id}?v=${esc(String(co.logo_v || ''))}" alt="${esc(nm)}">` : `<i class="mk">${esc((nm.trim()[0] || 'C').toUpperCase())}</i>`}<span>${esc(nm)}</span>`; }
  { const im = $('#brand .mkimg'); if (im) { const fit = () => { const wide = im.naturalWidth > im.naturalHeight * 1.6; im.classList.toggle('wide', wide); $('#brand').classList.toggle('haswide', wide); }; im.complete && im.naturalWidth ? fit() : im.addEventListener('load', fit, { once: true }); } else $('#brand').classList.remove('haswide'); }
}
$('#coSwitch').onchange = async e => { const to = e.target.value; if (!await docSave.away(true)) { e.target.value = String(scopeId()); return; } try { localStorage.setItem('co', to); } catch { } await refreshCompanies(); route(); };
window.onhashchange = () => { if (!$('#shell').classList.contains('hidden')) route(); };
document.addEventListener('click', e => {
  const tr = e.target.closest('[data-href]');
  if (tr && !e.target.closest('a,button,input,select,details,label') && !window.peek?.open(tr.dataset.href, e)) location.hash = tr.dataset.href;      // preview.js: a panel beside the list
});

const routes = [
  [/^\/?$/, dashboard], [/^\/contacts$/, contactsView], [/^\/contact\/(\d+)$/, contactView], [/^\/organization\/(\d+)$/, organizationView],
  [/^\/projects$/, projectsView], [/^\/project\/(\d+)$/, projectView], [/^\/time$/, timeView],
  [/^\/invoices$/, invoicesView], [/^\/expenses$/, expensesView], [/^\/products$/, productsView], [/^\/credit\/(\d+)$/, creditView], [/^\/credits$/, creditsView], [/^\/month-end$/, monthEndView], [/^\/statement\/(\d+)$/, statementView], [/^\/duplicates$/, duplicatesView], [/^\/emails$/, emailsView], [/^\/invoice\/(new|\d+)$/, invoiceEditor], [/^\/recurring$/, recurringView], [/^\/recurring\/(new|\d+)$/, recurringEditor], [/^\/deleted$/, deletedView],
  [/^\/quotes$/, quotesView], [/^\/quote\/(new|\d+)$/, quoteEditor], [/^\/reports$/, reportsView], [/^\/users$/, usersView], [/^\/account$/, accountView], [/^\/companies$/, companiesView], [/^\/company\/(new|\d+)(?:\/(\w+))?$/, companyView], [/^\/settings(?:\/(\w+))?$/, settingsView],
];   // leads.js adds the leads, lead and follow-up screens
function route() {
  routeSeq++; crumbMore = '';
  if (ME && typeof refreshBadge === 'function') refreshBadge();
  const path = location.hash.slice(1).split('?')[0] || '/';
  const base = '/' + path.split('/')[1], alias = { '/contact': '/contacts', '/organization': '/contacts', '/deal': '/leads', '/prospect': '/leads', '/project': '/projects', '/invoice': '/invoices', '/credit': '/invoices', '/credits': '/invoices', '/recurring': '/invoices', '/prospects': '/leads', '/month-end': '/invoices', '/statement': '/contacts', '/duplicates': '/contacts', '/quote': '/quotes', '/company': '/companies', '/users': '/settings', '/deleted': '/settings', '/account': '/settings' };
  const area = PATH_AREA[path.split('/')[1] || ''];
  if (area && !can(area) && !(area === 'companies' || area === 'settings')) {      // not allowed here: go to the first screen this person can use
    const first = Object.entries(NAV_AREA).find(([, a]) => can(a));
    if (first && location.hash !== first[0]) { location.hash = first[0]; return; }
    return view('<div class="empty">You don\'t have access to any screens yet. Ask an administrator to add you to a group.</div>');
  }
  document.body.dataset.area = (alias[base] || base).slice(1) || 'dashboard';
  { const nm = { dashboard: 'Dashboard', week: 'Week', find: 'Find', domains: 'Domain health', contacts: 'Contacts', leads: 'Leads', prospects: 'Prospects', tasks: 'Follow-ups', emails: 'Sent emails', projects: 'Projects', time: 'Time', quotes: 'Quotes', invoices: 'Invoices', products: 'Products & services', recurring: 'Recurring', expenses: 'Expenses', reports: 'Reports', companies: 'Companies', settings: 'Settings', help: 'Help' }[document.body.dataset.area];
    const an = $('#areaName'); if (an) an.textContent = nm || ''; }         // each part of the app has its own colour
  document.body.classList.toggle('readonly', !!area && !can(area, 'edit'));         // hides save/create buttons on view-only screens
  document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#' + (path === '/' ? '/' : alias[base] || base)));
  for (const [re, fn] of routes) { const m = path.match(re); if (m) { guard(fn)(...m.slice(1)); return; } }
  $('#main').innerHTML = '<div class="empty">Not found</div>';
}
const qs = () => new URLSearchParams(location.hash.split('?')[1] || '');
const listFilter = (entity, rows) => (window.LF ? window.LF.apply(entity, rows) : rows);   // listfilter.js narrows a list to its Filter conditions
let ITEMS = [], viewAbort = null, ME = null, setTab = 'general', VERSION = null;
const SET_TABS = () => [['general', 'General'], ['business', 'Business defaults'], ['email', 'Email & payments'], ...(ME.is_admin ? [['website', 'Website form']] : []), ['data', 'Data & backups'], ...(can('users') ? [['users', 'Users & groups']] : [])];
const tabsHtml = (list, active, label, pre = 's') => `<div class="setnav" role="tablist" aria-label="${label}">${list.map(([k, l]) => `<button type="button" role="tab" id="t-${k}" ${k === 'users' ? '' : `aria-controls="${pre}-${k}"`} data-tab="${k}" aria-selected="${k === active}" tabindex="${k === active ? 0 : -1}">${l}<i class="tdot" hidden></i></button>`).join('')}</div>`;
const settingsTabs = active => tabsHtml(SET_TABS(), active, 'Settings sections');
// arrow-key and click handling shared by every tab strip
const wireTabNav = show => { const nav = $('#main').querySelector('.setnav'); nav.onclick = e => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); }; nav.onkeydown = e => { const bs = [...nav.querySelectorAll('[data-tab]')], i = bs.indexOf(document.activeElement); if (i < 0 || !/^Arrow(Left|Right)$|^(Home|End)$/.test(e.key)) return; e.preventDefault(); const n = e.key === 'Home' ? 0 : e.key === 'End' ? bs.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + bs.length) % bs.length; bs[n].focus(); show(bs[n].dataset.tab); }; };
const showCoTab = (id, k) => { coTab = k; history.replaceState(null, '', '#/company/' + id + '/' + k); $('#main').querySelectorAll('.setnav [data-tab]').forEach(b => { const on = b.dataset.tab === k; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; }); $('#main').querySelectorAll('.sset').forEach(x => x.hidden = x.id !== 'c-' + k); };
const can = (area, level = 'view') => !!ME && area.split('|').some(a => ({ none: 0, view: 1, edit: 2 })[ME.perms[a] || 'none'] >= ({ view: 1, edit: 2 })[level]);
const NAV_AREA = { '#/': 'invoices|reports|projects|expenses', '#/domains': 'contacts', '#/contacts': 'contacts', '#/leads': 'contacts', '#/prospects': 'contacts', '#/tasks': 'contacts', '#/emails': 'contacts', '#/projects': 'projects', '#/time': 'time', '#/quotes': 'quotes', '#/invoices': 'invoices', '#/expenses': 'expenses', '#/products': 'invoices|quotes', '#/credits': 'invoices', '#/recurring': 'recurring', '#/reports': 'reports', '#/users': 'users', '#/week': 'contacts|projects|invoices|quotes' };
const PATH_AREA = { week: 'contacts|projects|invoices|quotes', domains: 'contacts', find: 'contacts|invoices|projects|time', leads: 'contacts', prospects: 'contacts', prospect: 'contacts', deal: 'contacts', tasks: 'contacts', emails: 'contacts', organization: 'contacts', contact: 'contacts', contacts: 'contacts', project: 'projects', projects: 'projects', time: 'time', quote: 'quotes', quotes: 'quotes', invoice: 'invoices', invoices: 'invoices', expenses: 'expenses', products: 'invoices|quotes', credit: 'invoices', credits: 'invoices', 'month-end': 'time', statement: 'invoices', duplicates: 'contacts', recurring: 'recurring', reports: 'reports', company: 'companies', companies: 'companies', settings: 'settings', users: 'users', '': 'invoices|reports|projects|expenses' };
const loadItems = async cid => { try { ITEMS = await get('/item-suggestions?contact_id=' + (cid || 0), true); } catch { ITEMS = []; } };
// a screen still loading when you move on gets its late answer dropped (see api); that is expected, not an error
window.addEventListener('unhandledrejection', e => { if (e.reason && e.reason.stale) e.preventDefault(); });
let crumbMore = '';                      // extra trail pieces a screen may add, e.g. the organization above a person
const CRUMB_ROOT = { deal: ['Leads', '#/leads'], contact: ['Contacts', '#/contacts?tab=people'], organization: ['Contacts', '#/contacts?tab=orgs'], project: ['Projects', '#/projects'], invoice: ['Invoices', '#/invoices'], quote: ['Quotes', '#/quotes'], company: ['Companies', '#/companies'], prospect: ['Prospects', '#/prospects'], credit: ['Credit notes', '#/credits'] };
const crumbs = () => {                   // "Contacts › Acme › Pat": always a way back from a detail or editor screen
  const m = location.hash.match(/^#\/(contact|organization|project|invoice|quote|company|deal|prospect|credit)\/(\w+)/), r = m && CRUMB_ROOT[m[1]];
  return r ? `<nav class="crumbs" aria-label="Breadcrumb"><a href="${r[1]}">${r[0]}</a>${crumbMore}<span aria-current="page">${m[2] === 'new' ? 'New' : ''}</span></nav>` : '';
};

/* ---------- file attachments ---------- */
const fsize = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const filesCard = (type, id, o = {}) => can(({ contact: 'contacts', organization: 'contacts', deal: 'contacts', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' })[type]) ? `<div class="card filesCard" data-ft="${type}" data-fid="${id}" data-mail="${o.mail ? 1 : 0}"><h3>Files</h3><div class="flist muted">Loading…</div><div class="fadd"><label class="btn sm">+ Add files<input type="file" multiple hidden></label> <span class="muted">Up to 15 MB each. ${o.mail ? 'Tick "Email" to attach a file whenever this is emailed.' : ''}</span></div></div>` : '';
async function loadFiles(card) {
  const list = card.querySelector('.flist'), mail = card.dataset.mail === '1', can2 = can(({ contact: 'contacts', organization: 'contacts', deal: 'contacts', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' })[card.dataset.ft], 'edit');
  try {
    const rows = await get(`/files?type=${card.dataset.ft}&id=${card.dataset.fid}`, true);
    list.className = 'flist'; card.querySelector('.fadd').classList.toggle('hidden', !can2);
    list.innerHTML = rows.length ? rows.map(f => `<div class="frow" data-f="${f.id}"><a href="/api/files/${f.id}" download>${esc(f.name)}</a><span class="muted">${fsize(f.size)} · ${esc(fdate(localDay(f.created_at)))}${f.by ? ' · ' + esc(f.by) : ''}</span>${mail && can2 ? `<label class="muted"><input type="checkbox" data-mail ${f.attach_to_email ? 'checked' : ''}> Email</label>` : ''}${can2 ? '<span class="link" data-delf>Remove</span>' : ''}</div>`).join('') : '<span class="muted">No files yet.</span>';
  } catch (e) { list.textContent = 'Could not load files.'; }
}
async function uploadFiles(type, id, files) {          // how many went up; says which did not
  let ok = 0;
  for (const f of files) {
    if (f.size > 15 * 1048576) { toast(`${f.name} is over 15 MB`, true); continue; }
    try {
      const r = await fetch(`/api/files?type=${type}&id=${id}&name=${encodeURIComponent(f.name)}&mime=${encodeURIComponent(f.type || '')}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-CRM-Import': '1' }, body: f });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Upload failed'); ok++;
    } catch (er) { toast(`${f.name}: ${er.message}`, true); }
  }
  return ok;
}
function mountFiles(root = document) {
  root.querySelectorAll('.filesCard:not([data-ready])').forEach(card => {
    card.dataset.ready = '1'; loadFiles(card);
    card.addEventListener('change', guard(async e => {
      if (e.target.matches('input[type=file]')) {
        const files = [...e.target.files]; e.target.value = ''; const ok = await uploadFiles(card.dataset.ft, card.dataset.fid, files);
        if (ok) toast(ok === 1 ? 'File added' : ok + ' files added'); loadFiles(card);
      }
      if (e.target.matches('[data-mail]')) { await put('/files/' + e.target.closest('.frow').dataset.f, { attach_to_email: e.target.checked ? 1 : 0 }); toast(e.target.checked ? 'Will be attached to emails' : 'Will not be attached'); }
    }));
    card.addEventListener('click', guard(async e => {
      if (e.target.matches('[data-delf]') && await confirmBox('Remove this file?')) { await del('/files/' + e.target.closest('.frow').dataset.f); loadFiles(card); }
    }));
  });
}
const view = html => {
  const m = $('#main'); m.onclick = m.onchange = m.oninput = null; m.innerHTML = crumbs() + html;   // drop the previous screen's handlers
  viewAbort?.abort(); viewAbort = new AbortController(); mountFiles(m);
  if (!can('data')) { m.querySelectorAll('a[href^="/api/export"]').forEach(a => a.remove()); m.querySelectorAll('.card').forEach(c => { if (c.querySelector('#bnow') || c.querySelector('h3')?.textContent.startsWith('Export data')) c.remove(); }); }
  if (!can('invoices|quotes')) m.querySelectorAll('.listed').forEach(c => { if (c.querySelector('.prodlink')) c.remove(); });
  if (m.querySelector('.d')) {                                                          // line-item screens: smart suggestions
    const cur = () => (document.querySelector('#f_cur') || {}).value || 'USD';
    const fits = x => (x.rates || []).filter(r => !r.currency || r.currency === cur());        // rates that suit this document's currency
    const opts = () => ITEMS.flatMap(x => {
      const rs = fits(x), star = x.source === 'saved' ? ' ★' : '';
      if (!x.rates) return [`<option value="${esc(x.description)}" label="${esc(money(x.unit_price, cur()))}${star}"></option>`];
      const base = `<option value="${esc(x.description)}" label="${esc(rs.length === 1 ? `${rs[0].label} · ${money(rs[0].unit_price, cur())}` : rs.length ? `${rs.length} rates: pick one below` : money(x.unit_price, cur()))}${star}"></option>`;
      return [base, ...(rs.length > 1 ? rs.map(r => `<option value="${esc(x.description + ' — ' + r.label)}" label="${esc(money(r.unit_price, cur()))}${star}"></option>`) : [])];
    }).join('');
    m.insertAdjacentHTML('beforeend', `<datalist id="itemList">${opts()}</datalist>`);
    m.querySelectorAll('input.d:not(.hd)').forEach(i => i.setAttribute('list', 'itemList'));
    m.addEventListener('change', e => {                                                 // currency changed: offer that currency's rates
      if (e.target.id === 'f_cur' && $('#itemList')) $('#itemList').innerHTML = opts();
    }, { signal: viewAbort.signal });
    const useRate = (tr, x, r) => {                                                     // a rate was chosen: name stays the item's, price is the rate's
      const d = tr.querySelector('input.d'), p = tr.querySelector('input.p'), n = tr.querySelector('textarea.n');
      d.value = x.description; if (p) { p.value = major(r.unit_price); p.dispatchEvent(new Event('input', { bubbles: true })); }
      if (n && +(x.show_rate ?? 1)) { const cur0 = n.value.trim(); if (!cur0.split('\n')[0].startsWith(r.label)) { n.value = cur0 ? r.label + '\n' + cur0 : r.label; n.dispatchEvent(new Event('input', { bubbles: true })); } }
    };
    m.addEventListener('change', e => {                                                 // picking a known item fills the price (and a rate, when it has them)
      if (!e.target.matches('input.d:not(.hd)')) return;
      const v = e.target.value.trim().toLowerCase(), tr = e.target.closest('tr'), p = tr.querySelector('input.p');
      const hit = ITEMS.find(x => x.description.toLowerCase() === v);
      if (hit && hit.rates) { const rs = fits(hit); if (rs.length === 1) return useRate(tr, hit, rs[0]); if (rs.length > 1) return toast(`${hit.description} has ${rs.length} rates. Pick one from the list.`); }
      if (!hit) { for (const x of ITEMS) for (const r of fits(x)) if ((x.description + ' — ' + r.label).toLowerCase() === v) return useRate(tr, x, r); }
      if (hit && p && !(toMinor(p.value) > 0)) { p.value = major(hit.unit_price); p.dispatchEvent(new Event('input', { bubbles: true })); }
    }, { signal: viewAbort.signal });
    m.addEventListener('click', async e => {                                            // ★ saves a line to your saved items
      const star = e.target.closest('[data-star]'); if (!star) return;
      const tr = star.closest('tr'), description = tr.querySelector('input.d').value.trim();
      if (!description) return toast('Type a description first', true);
      try { await post('/catalog', { description, unit_price: toMinor(tr.querySelector('input.p').value) }); await loadItems(); toast('Saved to your items — it will now be suggested everywhere'); } catch (er) { toast(er.message, true); }
    }, { signal: viewAbort.signal });
  }
};

/* ---------- guided setup ---------- */
async function setupWizard() {
  const root = $('#modalRoot'), co = COS[0];
  let cur = {}; try { cur = (await get('/companies')).find(x => x.id === co.id) || co; } catch { cur = co; }
  const st = await get('/setup-status', true), ok = k => st.steps.find(x => x.key === k)?.done;
  let mail = {}; try { mail = await get('/integrations', true); } catch { }
  let i = 0, made = null;
  const field = (n, label, v = '', t = 'input') => `<div class="field"><label>${label}</label>${t === 'textarea' ? `<textarea name="${n}">${esc(v)}</textarea>` : `<input name="${n}" value="${esc(v)}">`}</div>`;
  const STEPS = [
    { t: 'Your business', sub: 'This appears on every invoice and quote.', html: () => field('name', 'Business name', cur.name === 'My Company' ? '' : cur.name) + field('email', 'Email for replies', cur.email) + field('address', 'Address', cur.address, 'textarea') + field('default_terms_days', 'Days clients have to pay', cur.default_terms_days ?? 30) + field('invoice_prefix', 'Invoice number prefix', cur.invoice_prefix || 'INV-'),
      save: async f => { if (!f.name.trim()) throw new Error('Enter your business name'); const d = { name: f.name.trim(), email: f.email.trim(), address: f.address, default_terms_days: Math.max(0, +f.default_terms_days || 0), invoice_prefix: f.invoice_prefix.trim() || 'INV-' }; await put('/companies/' + co.id, d); Object.assign(cur, d); Object.assign(co, d); } },
    { t: 'Getting paid', sub: 'Bank details print on invoices in each currency. Leave blank what you do not use.', html: () => field('bank_USD', 'Bank details for US dollar invoices', cur.bank_USD, 'textarea') + field('bank_GBP', 'Bank details for pound invoices', cur.bank_GBP, 'textarea') + field('payment_url', 'Payment link (optional)', cur.payment_url) + '<p class="muted">Card payments with Stripe are set up under Settings → Online payments.</p>',
      save: async f => { const d = { bank_USD: f.bank_USD, bank_GBP: f.bank_GBP, payment_url: f.payment_url.trim() }; await put('/companies/' + co.id, d); Object.assign(cur, d); } },
    { t: 'Send email from the app', sub: 'Invoices, quotes and reminders go out from your own mailbox.', html: () => mail.mail_mode ? `<div class="mailstat ok"><b>Ready</b> — sending as <b>${esc(mail.mail_from)}</b></div><p class="muted">Nothing more to do here.</p>` : '<p>Choose where your email lives. You will sign in once with that account; no password is stored.</p><div class="wizpick"><button type="button" class="btn" data-go="settings">Google Workspace</button><button type="button" class="btn" data-go="settings">Microsoft 365</button><button type="button" class="btn" data-go="settings">Other email (SMTP)</button></div><p class="muted">Each opens Settings → Email, where you pick the provider. You can also skip this and do it later.</p>',
      save: null },
    { t: 'Your first client', sub: 'An organization and one person at it. You can add more later.', html: () => ok('client') ? '<p>You already have clients. Continue to finish.</p>' : field('org', 'Organization (the company you work for)') + field('first', 'First name') + field('last', 'Last name') + field('email', 'Their email'),
      save: async f => { if (ok('client') || !(f.org.trim() || f.first.trim() || f.last.trim())) return; made = (await post('/contacts', { ...(f.first.trim() || f.last.trim() ? { first_name: f.first.trim(), last_name: f.last.trim() } : { name: f.org.trim() }), company: f.org.trim(), email: f.email.trim(), company_id: co.id, country: S.default_country, currency: S.default_currency, locale: S.default_locale, rate: Math.round(+S.default_rate || 0), status: 'client' })).id; } },
    { t: 'All set', sub: '', html: () => '<div id="wizSum">Checking…</div>', save: null, last: true },
  ];
  const paint = async () => {
    const S_ = STEPS[i];
    root.innerHTML = `<div class="back"><form class="modal wiz" aria-label="Guided setup"><div class="wizhead"><span class="wizdots" aria-label="Step ${i + 1} of ${STEPS.length}">${STEPS.map((_, k) => `<i class="${k < i ? 'done' : k === i ? 'on' : ''}"></i>`).join('')}</span><button type="button" class="btn sm" data-x>Close</button></div><h3>${esc(S_.t)}</h3>${S_.sub ? `<p class="muted">${esc(S_.sub)}</p>` : ''}${S_.html()}<div class="actions">${i > 0 && !S_.last ? '<button type="button" class="btn" data-back>Back</button>' : ''}${S_.last ? '' : '<button type="button" class="btn" data-skip>Skip</button>'}<button class="btn primary">${S_.last ? 'Done' : 'Save and continue'}</button></div></form></div>`;
    const form = root.querySelector('form'); form.querySelector('input,textarea')?.focus();
    form.querySelector('[data-x]').onclick = () => { root.innerHTML = ''; guard(dashboard)(); };
    form.querySelector('[data-back]') && (form.querySelector('[data-back]').onclick = () => { i--; paint(); });
    form.querySelector('[data-skip]') && (form.querySelector('[data-skip]').onclick = () => { i++; paint(); });
    form.querySelectorAll('[data-go]').forEach(b => b.onclick = () => { root.innerHTML = ''; toast('Pick your email provider in the Email card'); location.hash = '#/' + b.dataset.go; });
    if (S_.last) { try { const n = await get('/setup-status', true); form.querySelector('#wizSum').innerHTML = n.steps.map(x => `<div class="step ${x.done ? 'done' : ''}"><span class="tick">${x.done ? '✓' : ''}</span><span>${esc(x.label)}</span></div>`).join('') + (made || n.steps.find(x => x.key === 'client').done ? '<p><a class="btn primary" id="wizInv" href="#/invoice/new' + (made ? '?contact=' + made : '') + '">Create your first invoice</a></p>' : ''); form.querySelector('#wizInv') && (form.querySelector('#wizInv').onclick = () => { root.innerHTML = ''; }); } catch { } }
    form.onsubmit = guard(async e => {
      e.preventDefault(); if (S_.last) { root.innerHTML = ''; return dashboard(); }
      const f = Object.fromEntries(new FormData(form).entries());
      try { if (S_.save) await S_.save(f); } catch (err) { return toast(err.message, true); }
      if (i === 1 || i === 0 || i === 3) { try { const n = await get('/setup-status', true); st.steps = n.steps; } catch { } }
      i++; paint();
    });
  };
  paint();
}
/* ---------- dashboard ---------- */
// once setup has started: one quiet line instead of the whole checklist
const setupLine = t => { const next = t.steps.find(x => !x.done); return `<div class="setupline"><span class="sl-ring" style="--p:${Math.round(t.steps.filter(x => x.done).length / t.steps.length * 100)}"></span><span class="grow"><b>Finish setting up</b> <span class="muted">${t.steps.filter(x => x.done).length} of ${t.steps.length} done · next: <a href="${next.href}">${esc(next.label)}</a></span></span><button class="btn sm" id="setupGo">Continue</button><span class="link" id="setupX">Hide</span></div>`; };
// the latest notes, calls, emails and meetings across everyone
function recentPanel(rows) {
  if (!can('contacts')) return '';
  const icon = { call: 'Call', email: 'Email', meeting: 'Meeting', note: 'Note' };
  return `<div class="bar"><h2 class="grow">Recent activity</h2></div>${rows.length ? `<div class="card recent">${rows.slice(0, 8).map(a => `<a class="ritem" href="${esc(a.href)}"><span class="rtype t-${esc(a.type)}">${icon[a.type] || 'Note'}</span><span class="rbody"><b>${esc(a.about || '')}</b><span>${esc(RT.plain(a.text).replace(/\s+/g, ' ').slice(0, 110))}</span></span><span class="rwhen">${esc(fdate(a.date))}</span></a>`).join('')}</div>` : '<div class="empty">Notes, calls and emails you log show up here.</div>'}`;
}
// the reminder or invoice email, ready to check: nothing goes out until Send (used by the dashboard and the side preview)
async function mailInvoice(id, kind) {
  if (!S.smtp_enabled) { toast('Email isn\'t set up yet. Connect an account under Settings, Email.', true); return false; }
  const v = await modal(kind === 'reminder' ? 'Send payment reminder' : 'Email invoice', [{ name: 'to', label: 'To (comma-separate for several)' }, { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message (sent as a styled email with the PDF attached)', type: 'textarea', fmt: 1 }], await get(`/invoices/${id}/email-draft?kind=${kind}`, true), { submit: 'Send' });
  if (!v) return false;
  await post(`/invoices/${id}/email`, { to: v.to, subject: v.subject, body: v.body, kind }); return true;
}
// Today rows that open in place: each lists what it counts, with the buttons to deal with it there
const todayOpen = new Set();
const TODAY = {
  late: { area: 'invoices', all: '#/invoices?status=overdue', async rows(d) {
    const full = await Promise.all(d.overdue_invoices.map(i => get('/invoices/' + i.id, true)));
    return full.map(i => { const L = i.locale, rem = (i.events || []).filter(x => x.type === 'auto_reminder' || (x.type === 'emailed' && /^reminder/.test(x.detail))).map(x => x.at).sort().at(-1), days = Math.max(1, Math.round((Date.parse(today()) - Date.parse(i.due_date)) / 864e5));
      return tdRow(`<a href="#/invoice/${i.id}">${esc(name(i))}</a> owes ${money(i.balance, i.currency, L)}`, `${esc(i.number)}, ${plural(days, 'day')} late, ${rem ? 'last reminded ' + esc(fdate(rem.slice(0, 10), L)) : 'no reminder yet'}${i.reminders_paused ? ', reminders paused' : ''}`,
        `<button type="button" class="btn sm" data-tdpay="${i.id}">Record payment</button><button type="button" class="btn sm primary" data-tdremind="${i.id}">Send reminder</button>`); });
  } },
  fu: { area: 'contacts', all: '#/tasks', async rows(d) {
    return d.tasks.filter(t => t.bucket === 'overdue' || t.bucket === 'today').map(t => tdRow(esc(RT.first(t.text).slice(0, 160)), `${t.about ? `<a href="${esc(t.href)}">${esc(t.about)}</a>, ` : ''}<span class="${t.bucket === 'overdue' ? 'bad' : ''}">${t.bucket === 'today' ? 'today' : 'due ' + esc(fdate(t.due_date, appLocale()))}</span>`,
      `<button type="button" class="btn sm" data-tdmove="a:${t.id}:1">Tomorrow</button><button type="button" class="btn sm" data-tdmove="a:${t.id}:7">Next week</button><button type="button" class="btn sm primary" data-tddone="a:${t.id}">Done</button>`));
  } },
  pt: { area: 'projects', all: '#/tasks', async rows() {
    const r = await get('/project-tasks/due', true);
    return r.rows.filter(t => t.bucket === 'overdue' || t.bucket === 'today').slice(0, 8).map(t => tdRow(esc(t.title), `<a href="${esc(t.href)}">${esc(t.project_name)}</a>, <span class="${t.bucket === 'overdue' ? 'bad' : ''}">${t.bucket === 'today' ? 'today' : 'due ' + esc(fdate(t.due_date, appLocale()))}</span>`,
      `<button type="button" class="btn sm" data-tdmove="p:${t.id}:1:${t.project_id}">Tomorrow</button><button type="button" class="btn sm" data-tdmove="p:${t.id}:7:${t.project_id}">Next week</button><button type="button" class="btn sm primary" data-tddone="p:${t.id}:${t.project_id}">Done</button>`));
  } },
  draft: { area: 'invoices', all: '#/invoices?status=draft', async rows() {
    return (await get('/invoices', true)).filter(i => i.status === 'draft').sort((a, b) => a.issue_date.localeCompare(b.issue_date)).slice(0, 8).map(i => tdRow(`<a href="#/invoice/${i.id}">${esc(name(i))}</a>, ${money(i.total, i.currency, i.locale)}`, `${esc(i.number)}, dated ${esc(fdate(i.issue_date, i.locale))}${i.send_on ? `, sends by itself on ${esc(fdate(i.send_on, i.locale))}` : ''}`,
      `<a class="btn sm" href="#/invoice/${i.id}">Review</a>${i.total > 0 && !i.send_on ? `<button type="button" class="btn sm primary" data-tdsend="${i.id}">Send</button>` : ''}`));
  } },
};
const tdRow = (what, more, acts) => `<div class="tdr"><span class="tdw"><b>${what}</b><small>${more}</small></span><span class="tda">${acts}</span></div>`;
async function dashboard() {
  const seq = routeSeq;
  const [d, setup, recent] = await Promise.all([get('/dashboard'), ME.is_admin ? get('/setup-status', true).catch(() => null) : null, can('contacts') ? get('/activities?recent=1', true).catch(() => []) : []]);
  if (seq !== routeSeq && !/^#?\/?(\?|$)/.test(location.hash)) return;                 // they have moved on to another page while this loaded: don't draw over it
  const todo = setup && !setup.dismissed && setup.steps.some(x => !x.done) ? setup : null;
  const hr = new Date().getHours(), hi = (hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening') + (ME.first_name ? ', ' + esc(ME.first_name) : '');
  const items = todayItems(d);
  const urgent = items.filter(i => i[0] !== 'mute').length;
  const dsub = urgent ? plural(urgent, 'thing needs', 'things need') + ' you today.' : 'Nothing needs you today.';
  view(`<div class="dash">
  <div class="bar"><div class="grow"><h1>${hi}</h1><div class="psub">${dsub}</div></div></div>
  ${todo && todo.steps.some(x => x.done) ? setupLine(todo) : todo ? `<div class="card setup"><div class="bar"><h3 class="grow">Get set up <small class="muted">${todo.steps.filter(x => x.done).length} of ${todo.steps.length} done</small></h3><button class="btn sm primary" id="setupGo">Start guided setup</button> <span class="link" id="setupX">Hide</span></div>${todo.steps.map(x => `<div class="step ${x.done ? 'done' : ''}"><span class="tick">${x.done ? '✓' : ''}</span>${x.done ? `<span>${esc(x.label)}</span>` : `<a href="${x.href}">${esc(x.label)}</a>`}</div>`).join('')}</div>` : ''}
  <div class="dtop">${moneyPanel(d)}${todayPanel(items)}</div>
  <div class="dlower"><div>${followupsPanel(d.tasks)}</div><div>${recentPanel(recent)}</div></div>
  </div>`);
  if ($('#setupGo')) { $('#setupGo').onclick = guard(setupWizard); if (!todo.steps.some(x => x.done) && !getPref('wizardSeen', '')) { setPref('wizardSeen', '1'); guard(setupWizard)(); } }
  if ($('#setupX')) $('#setupX').onclick = guard(async () => { await post('/setup-status/dismiss'); dashboard(); });
  $('#main').onchange = guard(async e => { if (e.target.dataset.done) { await saveFollow(e.target.dataset.done, { done: e.target.checked ? 1 : 0 }); dashboard(); } });
  refreshBadge();
  const again = async msg => { if (msg) toast(msg); const y = scrollY; await dashboard(); requestAnimationFrame(() => scrollTo(0, y)); };
  const expand = async (key, on) => {
    const b = $(`[data-tdopen="${key}"]`), box = $('#td-' + key); if (!b) return todayOpen.delete(key);
    todayOpen[on ? 'add' : 'delete'](key); b.setAttribute('aria-expanded', String(on)); box.hidden = !on; b.closest('li').classList.toggle('open', on); if (!on) return;
    if (!box.innerHTML) box.innerHTML = '<p class="muted">Loading…</p>';
    const rows = await TODAY[key].rows(d); if (!box.isConnected) return;
    box.innerHTML = rows.join('') + (+b.dataset.n > rows.length || !rows.length ? `<p><a href="${TODAY[key].all}">See all ${b.dataset.n}</a></p>` : '');
  };
  const list = $('.todaylist'); if (list) list.onclick = guard(async e => {
    const t = e.target.closest('button'); if (!t) return; const k = t.dataset;
    if (k.tdopen) return expand(k.tdopen, t.getAttribute('aria-expanded') !== 'true');
    if (k.tdremind) { if (await mailInvoice(k.tdremind, 'reminder')) await again('Reminder sent'); return; }
    if (k.tdsend) { if (await mailInvoice(k.tdsend, 'invoice')) await again('Invoice sent'); return; }
    if (k.tdpay) { const i = await get('/invoices/' + k.tdpay, true); if (await receivePayment(i.contact_id, { invoiceId: i.id, currency: i.currency, receiptsOn: i.receipts_on })) await again(); return; }
    if (k.tddone) { const [w, id, pid] = k.tddone.split(':'); await (w === 'a' ? saveFollow(id, { done: 1 }) : put(`/projects/${pid}/tasks/${id}`, { done: 1 })); return again('Done'); }
    if (k.tdmove) { const [w, id, n, pid] = k.tdmove.split(':'), due_date = addDays(today(), +n); await (w === 'a' ? saveFollow(id, { due_date }) : put(`/projects/${pid}/tasks/${id}`, { due_date })); return again('Moved to ' + fdate(due_date, appLocale())); }
  });
  await Promise.all([...todayOpen].map(k => expand(k, true)));       // what was open stays open after an action
}
// money at a glance: owed, overdue, received this month. Each currency on its own line, the biggest first, with one line of context
function moneyPanel(d) {
  if (!d.outstanding) return '';
  const curs = o => Object.entries(o || {}).filter(([, v]) => v).sort((a, b) => b[1] - a[1]);
  const L = appLocale(), short = iso => new Date(iso + 'T00:00:00').toLocaleDateString(L, { month: 'short', day: 'numeric' });
  const tile = (label, o, href, note, bad) => { const l = curs(o); return `<a class="dmt" href="${href}"><span class="dml">${label}</span>${l.length ? l.map(([c, v], k) => `<b class="${k ? 'sub' : ''}${bad ? ' bad' : ''}">${money(v, c)}</b>`).join('') : `<b class="zero">${label === 'Owed to you' ? 'Nothing' : label === 'Overdue' ? 'Nothing' : 'Nothing yet'}</b>`}<span class="dmn">${esc(note)}</span></a>`; };
  const oc = d.open_count || 0, od = d.overdue_count || 0;
  const owedNote = !oc ? 'No unpaid invoices' : plural(oc, 'invoice') + (d.next_due ? ', next due ' + short(d.next_due) : od === oc ? ', all late' : '');
  const lateNote = !od ? 'All invoices on time' : plural(od, 'invoice') + ' late' + (d.oldest_late_days ? `, oldest ${plural(d.oldest_late_days, 'day')}` : '');
  const mon = new Date().toLocaleDateString(L, { month: 'long' });
  const paidNote = curs(d.paid_this_month).length ? 'Payments since ' + mon + ' 1' : 'Payments show here when they arrive';
  return `<section class="dmoney" aria-labelledby="dmH"><div class="bar"><h2 class="grow" id="dmH">Money</h2>${can('invoices') ? '<a href="#/invoices">All invoices</a>' : ''}</div>
    <div class="card dmtiles">${tile('Owed to you', d.outstanding, '#/invoices', owedNote)}${tile('Overdue', d.overdue, '#/invoices?status=overdue', lateNote, true)}${tile('Received in ' + mon, d.paid_this_month, '#/reports', paidNote)}</div></section>`;
}
// everything that needs you, most urgent first: what it is, why it matters, and one button to deal with it
function todayItems(d) {
  const od = d.overdue_invoices.length ? (d.overdue_count || d.overdue_invoices.length) : 0, fu = d.followups_due || 0, ub = +(d.unbilled_hours || 0).toFixed(1), dr = d.drafts || 0, p = d.pipeline || {};
  const items = [
    od && ['bad', plural(od, 'invoice is', 'invoices are') + ' overdue', d.oldest_late_days ? `The oldest is ${plural(d.oldest_late_days, 'day')} late` : 'Past their due date', '#/invoices?status=overdue', 'Chase payment', 'late', od],
    (d.backup_problems || []).length > 0 && ['bad', d.backup_problems.length === 1 ? `${d.backup_problems[0].name} isn't working` : plural(d.backup_problems.length, 'backup isn\'t', 'backups aren\'t') + ' working', d.backup_problems[0].why, '#/settings/data', 'Check backups'],
    (d.domain_problems || 0) > 0 && ['bad', plural(d.domain_problems, 'client domain has', 'client domains have') + ' a serious problem', 'Found in the latest domain check', '#/domains', 'Review domains'],
    (d.low_blocks || []).length > 0 && [d.low_blocks.some(b => b.used_up) ? 'bad' : 'warn', d.low_blocks.length === 1 ? `${d.low_blocks[0].client}: prepaid hours ${d.low_blocks[0].used_up ? 'used up' : 'running low'}` : plural(d.low_blocks.length, 'block') + ' of prepaid hours running low', 'Top up before more work is done', '#/contact/' + d.low_blocks[0].contact_id, 'Top up'],
    (d.over_budget || []).length > 0 && [d.over_budget.some(b => b.budget_state === 'over') ? 'bad' : 'warn', plural(d.over_budget.length, 'project is', 'projects are') + ' near or over budget', 'Time logged against the agreed budget', '#/projects?budget=1', 'Review'],
    fu && ['warn', plural(fu, 'follow-up', 'follow-ups') + ' due today or overdue', 'Calls, emails and next steps you planned', '#/tasks', 'Open follow-ups', 'fu', fu],
    (d.project_tasks_due || 0) > 0 && ['warn', plural(d.project_tasks_due, 'project task') + ' due today or overdue', 'On your active projects', '#/tasks', 'Open tasks', 'pt', d.project_tasks_due],
    (d.quotes_to_invoice || 0) > 0 && ['warn', plural(d.quotes_to_invoice, 'quote') + ' accepted', 'Ready to turn into ' + (d.quotes_to_invoice === 1 ? 'an invoice' : 'invoices'), d.quotes_to_invoice === 1 && d.quote_to_invoice ? '#/quote/' + d.quote_to_invoice : '#/quotes?tab=toinvoice', d.quotes_to_invoice === 1 ? 'Open quote' : 'Open quotes'],
    (p.no_next_step || 0) > 0 && ['warn', plural(p.no_next_step, 'lead has', 'leads have') + ' no next step', 'Add a follow-up so it doesn\'t go cold', '#/leads?tab=none', 'Open leads'],
    d.secure_signin === false && ['warn', 'Your sign-in has no second step', 'A passkey keeps your account safe if your password leaks', '#/account', 'Add a passkey'],
    (p.new_unseen || 0) > 0 && ['info', plural(p.new_unseen, 'new lead'), 'Not looked at yet', '#/leads', 'Open leads'],
    (d.time_to_log || 0) > 0 && ['info', plural(d.time_to_log, 'meeting or email', 'meetings and emails') + ' to log as time', 'From your calendar and email', '#/time/capture', 'Review'],
    ub > 0 && ['info', ub + ' unbilled hours', 'Ready to go on invoices', can('invoices', 'edit') ? '#/month-end' : '#/projects?unbilled=1', 'Bill them'],
    dr && ['mute', plural(dr, 'draft invoice', 'draft invoices'), 'Not sent yet', '#/invoices?status=draft', 'Review and send', 'draft', dr]
  ].filter(Boolean);
  const rank = { bad: 0, warn: 1, info: 2, mute: 3 };
  return items.sort((a, b) => rank[a[0]] - rank[b[0]]);
}
function todayPanel(items) {
  return `<section class="dtoday" aria-labelledby="dtH"><div class="bar"><h2 class="grow" id="dtH">Today</h2></div>${items.length
    ? `<ul class="card attnlist todaylist">${items.map(i => `<li class="${i[0]}"><i class="tdot" aria-hidden="true"></i><span class="tw"><span class="tt">${esc(i[1])}</span><span class="td">${esc(i[2])}</span></span>${TODAY[i[5]] && can(TODAY[i[5]].area, 'edit') ? `<button type="button" class="btn sm" data-tdopen="${i[5]}" data-n="${i[6]}" aria-expanded="false" aria-controls="td-${i[5]}">${esc(i[4])}</button><div class="tmore" id="td-${i[5]}" hidden></div>` : `<a class="btn sm" href="${i[3]}">${esc(i[4])}</a>`}</li>`).join('')}</ul>`
    : '<div class="card attnlist todaylist"><p class="muted" style="margin:0;padding:16px 20px">All caught up. Nothing overdue, unbilled or waiting on you.</p></div>'}</section>`;
}
const invBadge = i => i.display_status === 'sent' && i.paid > 0 && i.balance > 0 ? '<span class="badge partpaid">Part paid</span>' : badge(i.display_status);
// under a due date: how late it is, or that it is due within a week
const dueNote = i => { const n = i.status === 'sent' && i.balance > 0 ? dayDiff(i.due_date) : 99; return n > 7 ? '' : `<div class="pl ${n < 0 ? 'bad' : 'muted'}">${n < 0 ? plural(-n, 'day') + ' late' : n ? `in ${plural(n, 'day')}` : 'today'}</div>`; };
// what the ⋯ menu beside an invoice offers (toolbar.js gathers these into the menu)
const invActs = i => {
  const b = (a, l) => `<button type="button" class="btn sm" data-ia="${a}">${l}</button> `, open = i.status === 'sent' && i.balance > 0;
  return i.status === 'void' ? '' : i.status === 'draft' ? `<a class="btn sm" href="#/invoice/${i.id}?send=1">Send invoice</a> <a class="btn sm" href="#/invoice/${i.id}">Edit</a> ` + b('copy', 'Duplicate')
    : (open ? b('pay', 'Record payment') + b('remind', 'Send reminder') : '') + b('link', open ? 'Copy pay link' : 'Copy client link') + `<a class="btn sm" href="/api/invoices/${i.id}/pdf" target="_blank">Download PDF</a> ` + b('copy', 'Duplicate');
};
function invTable(rows, emptyMsg = 'No invoices yet', pick = false) {
  if (!rows.length) return `<div class="empty">${emptyMsg}</div>`;
  return `<table><thead><tr>${pick ? '<th style="width:34px"><input type="checkbox" id="pickAll" aria-label="Select all"></th>' : ''}<th>Number</th><th>Client</th><th>Issued</th><th>Due</th><th>Status</th><th class="r">Total</th><th class="r">Balance</th>${pick ? '<th></th>' : ''}</tr></thead><tbody>${rows.map(i =>
    `<tr data-href="#/invoice/${i.id}">${pick ? `<td><input type="checkbox" class="pick" value="${i.id}" aria-label="Select ${esc(i.number)}"></td>` : ''}<td><b>${esc(i.number)}</b>${i.match ? `<div class="smatch">${esc(i.match)}</div>` : ''}</td><td>${esc(name(i))}</td><td data-sort="${esc(i.issue_date)}">${esc(fdate(i.issue_date, i.locale))}</td><td data-sort="${esc(i.due_date)}">${esc(fdate(i.due_date, i.locale))}${dueNote(i)}</td><td>${invBadge(i)}${i.status === "draft" && i.send_on ? `<br><small class="muted">Sends ${esc(fdate(i.send_on, i.locale))}</small>` : ""}</td><td class="r">${money(i.total, i.currency, i.locale)}</td><td class="r">${money(i.balance, i.currency, i.locale)}</td>${pick ? `<td class="r">${invActs(i)}</td>` : ''}</tr>`).join('')}</tbody></table>`;
}

/* ---------- contacts ---------- */
const ADDR_FIELDS = [{ name: 'street', label: 'Street address' }, { name: 'address2', label: 'Apartment, suite, etc.' }, { name: 'city', label: 'City / town' }, { name: 'region', label: 'State / county' }, { name: 'postcode', label: 'ZIP / postcode' }];
// every person in the CRM (contacts, leads, staff) is entered as first name + last name
const NAME_FIELDS = (p = '') => [{ name: p + 'first_name', label: 'First name' }, { name: p + 'last_name', label: 'Last name' }];
const ADDR_KEYS = ['street', 'address2', 'city', 'region', 'postcode'];
const contactFields = (orgs = [], titles = [], termsNow = 0) => { const terms = [[0, 'Use the system default'], ...[7, 14, 30, 45, 60, 90].map(d => [d, `${d} days`])]; if (termsNow && !terms.some(t => t[0] == termsNow)) terms.push([termsNow, `${termsNow} days`]); return [
  { type: 'section', label: 'Who' },
  ...(COS.length > 1 ? [{ name: 'company_id', label: 'Billed by (your company)', type: 'select', options: COS.map(c => [c.id, c.name]) }] : []),
  ...NAME_FIELDS(), { name: 'job_title', label: 'Job title', list: titles },
  { name: 'organization_id', label: 'Organization', type: 'select', options: [['', '— None —'], ...orgs.map(o => [o.id, o.name])] },
  { name: 'new_org', label: '…or add a new organization (type its name)' },
  { type: 'section', label: 'Phone and email' }, { name: 'methods', label: '', type: 'methods', kinds: ['phone', 'email'], primary: { phone: ['phone', 'phone_label'], email: ['email', 'email_label'] } },
  { type: 'section', label: 'Billing defaults' }, { name: 'country', label: 'Country', type: 'select', get options() { return COUNTRIES; } },
  { name: 'currency', label: 'Invoice currency', type: 'select', options: CURRENCIES },
  { name: 'locale', label: 'Date format', type: 'select', options: [['en-US', 'MM/DD/YYYY (US)'], ['en-GB', 'DD/MM/YYYY (UK)']] },
  { name: 'rate', label: 'Default hourly rate (client currency)', type: 'money' }, { name: 'terms_days', label: 'Payment terms', type: 'select', options: terms },
  { name: 'tax_id', label: 'Tax / VAT ID' }, { name: 'status', label: 'Status', type: 'select', managed: 'contact_statuses' },
  { type: 'section', label: 'Billing address (shown on invoices)' }, ...ADDR_FIELDS, { name: 'xaddr', label: '', type: 'methods', kinds: ['address'] }, { type: 'section', label: 'Tags, custom fields and notes' }, { name: 'tags', label: 'Tags (separate with commas)' }, ...cfFields(), { name: 'notes', label: 'Notes', type: 'textarea', fmt: 1 },
]; };
const countryDefaults = (n, f) => { if (n !== 'country') return; const v = f.elements.country.value; const d = countryFor(v); f.elements.currency.value = d.currency; f.elements.locale.value = d.locale; };
async function editContact(c = {}) {
  const orgs = can('contacts') ? await get('/organizations') : [];
  const fresh = !c.id, titles = can('contacts') ? [...new Set([...(LISTS.job_titles || []), ...(await get('/contacts').catch(() => [])).map(x => x.job_title).filter(Boolean)])].sort() : [];
  const v = await modal(c.id ? 'Edit person' : 'New person', contactFields(orgs, titles, c.terms_days), { ...(c.id ? c : { company_id: scopeId() || COS[0].id, country: S.default_country, currency: S.default_currency, locale: S.default_locale, rate: Math.round(+S.default_rate || 0), status: 'client', ...c }), ...cfVals(c) },
    { onchange: (n, f) => {
      countryDefaults(n, f);
      if (n === 'new_org') { const m = orgs.find(o => o.name.toLowerCase() === f.elements.new_org.value.trim().toLowerCase()); if (m) { f.elements.organization_id.value = m.id; f.elements.new_org.value = ''; toast('That organization already exists, so it was selected'); f.elements.organization_id.dispatchEvent(new Event('change', { bubbles: true })); } }
      if (n === 'organization_id' && fresh) {          // a new person joining an organization starts with its address and tax ID
        const o = orgs.find(x => x.id == f.elements.organization_id.value); if (!o) return;
        if (!ADDR_KEYS.some(k => f.elements[k].value)) for (const k of ADDR_KEYS) f.elements[k].value = o[k] || '';
        if (!f.elements.tax_id.value && o.tax_id) f.elements.tax_id.value = o.tax_id;
        const g = f.querySelector('.mgroup[data-kind="phone"]');
        if (o.phone && g && !g.querySelector('.mrow')) { g.querySelector('[data-addm]').click(); g.querySelector('.mv').value = o.phone; const sel = g.querySelector('.ml'); if (listOf('phone_labels').includes('Main')) sel.value = 'Main'; }
        if (o.country && o.country !== 'other') { f.elements.country.value = o.country; countryDefaults('country', f); }
      }
    } });
  if (!v) return;
  cfPack(v); v.terms_days = +v.terms_days > 0 ? +v.terms_days : null;
  if (!v.company_id) v.company_id = scopeId() || COS[0].id;
  const newOrg = (v.new_org || '').trim(); delete v.new_org;
  if (newOrg) { v.company = newOrg; delete v.organization_id; } else v.organization_id = v.organization_id ? +v.organization_id : null;
  if (!v.first_name.trim() && !v.last_name.trim()) { const fallback = newOrg || orgs.find(o => o.id == v.organization_id)?.name; if (!fallback) return toast('Add a name or an organization', true); v.first_name = fallback; }
  if (!c.id) {          // someone with the same email, phone or name already here? say so before adding a second copy
    const pts = Array.isArray(v.points) ? v.points : [], em = v.email || pts.find(p => p.kind === 'email')?.value || '', ph = v.phone || pts.find(p => p.kind === 'phone')?.value || '';
    const same = await get(`/contacts/similar?name=${encodeURIComponent([v.first_name, v.last_name].filter(Boolean).join(' '))}&company=${encodeURIComponent(newOrg || orgs.find(o => o.id == v.organization_id)?.name || '')}&email=${encodeURIComponent(em)}&phone=${encodeURIComponent(ph)}`).catch(() => []);
    if (same.length) {
      const pending = modal('This person may already be here', [{ type: 'note', html: `<ul class="simlist">${same.map(x => `<li><a href="#/contact/${x.id}" data-sim="${x.id}"><b>${esc(x.name)}</b></a>${x.company ? ' · ' + esc(x.company) : ''}${x.email ? ' · ' + esc(x.email) : ''}${x.archived ? ' <span class="badge">archived</span>' : ''}<br><small class="muted">${esc(x.why.join(', '))}</small></li>`).join('')}</ul><p class="muted">Open the existing person, or add this one anyway.</p>` }], {}, { submit: 'Add anyway', page: false });
      $('#modalRoot').querySelectorAll('[data-sim]').forEach(el => el.onclick = e => { e.preventDefault(); $('#modalRoot [data-x]').click(); location.hash = el.getAttribute('href'); });
      if (!await pending) return null;
    }
  }
  if (c.id) await put('/contacts/' + c.id, v); else c.id = (await post('/contacts', v)).id;
  learnList('job_titles', v.job_title);
  return c.id;
}
const orgFields = () => [
  { type: 'section', label: 'Organization' }, { name: 'name', label: 'Organization name' }, { name: 'website', label: 'Website' },
  { name: 'country', label: 'Country', type: 'select', get options() { return COUNTRIES; } },
  { name: 'tax_id', label: 'Tax / VAT ID' },
  { type: 'section', label: 'Phone and email' }, { name: 'methods', label: '', type: 'methods', kinds: ['phone', 'email'], primary: { phone: ['phone', 'phone_label'] } },
  { type: 'section', label: 'Main address' }, ...ADDR_FIELDS, { name: 'xaddr', label: '', type: 'methods', kinds: ['address'] }, { type: 'section', label: 'Notes' }, { name: 'notes', label: 'Notes', type: 'textarea', fmt: 1 },
];
async function editOrg(o = {}) {
  const v = await modal(o.id ? 'Edit organization' : 'New organization', orgFields(), o.id ? o : { country: S.default_country });
  if (!v) return;
  if (!v.name.trim()) return toast('Organization name is required', true);
  if (o.id) await put('/organizations/' + o.id, v); else o.id = (await post('/organizations', v)).id;
  return o.id;
}
const tagSelect = rows => allTags(rows).length ? `<select id="tagf" aria-label="Tag"><option value="">All tags</option>${allTags(rows).map(t => `<option>${esc(t)}</option>`).join('')}</select>` : '';
/* people sort by last name (then first), shown First Last, like Apple and Google Contacts */
const nameParts = c => { const f = (c.first_name || '').trim(), l = (c.last_name || '').trim(); if (f || l) return [f, l]; const w = String(c.name || '').trim().split(/\s+/); return w.length > 1 ? [w.slice(0, -1).join(' '), w.at(-1)] : [w[0] || '', '']; };
const lastFirst = c => { const [f, l] = nameParts(c); return (l ? l + ' ' : '') + f; };
const byLastName = (a, b) => lastFirst(a).localeCompare(lastFirst(b), undefined, { sensitivity: 'base', numeric: true });
const personLetter = c => { const ch = lastFirst(c).normalize('NFD').replace(/[̀-ͯ]/g, '').charAt(0).toUpperCase(); return /[A-Z]/.test(ch) ? ch : '#'; };
// A–Z down the side of a long list: jumps to the first person under that letter (letters with nobody are greyed out)
function azBar(letters) {
  const have = new Set(letters), nav = document.createElement('nav');
  nav.className = 'azbar'; nav.setAttribute('aria-label', 'Jump to letter');
  nav.innerHTML = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '#'].map(l => `<button type="button" data-az="${l}" ${have.has(l) ? '' : 'disabled'} aria-label="${l === '#' ? 'Other' : l}">${l}</button>`).join('');
  nav.onclick = e => {
    const b = e.target.closest('[data-az]'); if (!b) return;
    const el = document.querySelector(`#main [data-letter="${b.dataset.az}"]`); if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.classList.add('azhit'); setTimeout(() => el.classList.remove('azhit'), 1200);
  };
  $('#main').append(nav);
  const sync = () => { const th = document.querySelector('#main thead th[aria-sort=ascending], #main thead th[aria-sort=descending]'); nav.hidden = !!th && !(th.textContent.trim() === 'Name' && th.getAttribute('aria-sort') === 'ascending'); };   // only makes sense in name order
  document.addEventListener('crm:sorted', sync, { signal: viewAbort.signal }); setTimeout(sync, 0);
}
// Contacts: quick tabs, chosen by what needs doing (r: the record, g: its line from /contacts/glance)
const quietSince = () => addDays(today(), -60);
const isQuiet = (r, g) => (g.last ? g.last.date : String(r.created_at || '').slice(0, 10) || today()) < quietSince();
const CTABS = {
  people: [['all', 'All', () => true], ['clients', 'Clients', c => c.status === 'client'], ['leads', 'Leads', c => c.status === 'lead'],
    ['due', 'Due now', (c, g) => !!g.next && g.next.date <= today()], ['owes', 'Owes you', (c, g) => Object.values(g.owes).some(v => v > 0), 'invoices'],
    ['nonext', 'No next step', (c, g) => !g.next && ['client', 'lead'].includes(c.status)], ['quiet', 'Quiet', (c, g) => c.status === 'client' && isQuiet(c, g)]],
  orgs: [['all', 'All', () => true], ['due', 'Due now', (o, g) => !!g.next && g.next.date <= today()], ['owes', 'Owes you', (o, g) => Object.values(g.owes).some(v => v > 0), 'invoices'], ['quiet', 'Quiet', (o, g) => +o.clients > 0 && isQuiet(o, g)]],
};
const TAB_HINT = { due: 'A next step is due today or late', nonext: 'Clients and leads with nothing planned', quiet: 'Clients you have not called, emailed or met in the last 60 days' };
const NO_GLANCE = Object.freeze({ owes: {}, overdue: {}, hours: 0, unbilled: {}, last: null, next: null });
const curSum = o => Object.entries(o).filter(([, v]) => v).map(([c, v]) => money(v, c)).join(' + ');
// the columns both lists share
const glanceCols = (g, L) => ({
  owes: `<td class="r cx-owes" data-sort="${Object.values(g.owes).reduce((n, v) => n + v, 0) / 100 || ''}">${curSum(g.owes)}${curSum(g.overdue) ? `<div class="bad pl">${curSum(g.overdue) === curSum(g.owes) ? 'overdue' : curSum(g.overdue) + ' overdue'}</div>` : ''}</td>`,
  unbilled: `<td class="r" data-sort="${Object.values(g.unbilled).reduce((n, v) => n + v, 0) / 100 || g.hours || ''}">${g.hours ? curSum(g.unbilled) || pmHours(g.hours) + ' h' : ''}${g.hours && curSum(g.unbilled) ? `<div class="muted pl">${pmHours(g.hours)} h</div>` : ''}</td>`,
  last: `<td class="cx-last" data-sort="${g.last ? esc(g.last.date) : ''}">${g.last ? `${esc(agoDay(g.last.date))}<div class="muted pl">${esc(g.last.type[0].toUpperCase() + g.last.type.slice(1))}</div>` : ''}</td>`,
  next: `<td class="cx-next" data-sort="${g.next ? esc(g.next.date) : ''}">${g.next ? `<span class="${g.next.date < today() ? 'bad' : ''}">${g.next.date === today() ? 'Today' : esc(fdate(g.next.date, L))}${g.next.date < today() ? '<span class="pl"> late</span>' : ''}</span><div class="muted pl cx-what">${esc(g.next.text)}</div>` : ''}</td>`,
});
async function contactsView() {
  const [rows0, orgs0, gl] = await Promise.all([get('/contacts'), get('/organizations'), can('contacts') ? get('/contacts/glance') : { people: {}, orgs: {} }]);
  const [rows, orgs] = await Promise.all([listFilter('people', rows0), listFilter('organizations', orgs0)]);   // the Filter button's conditions, if any
  const q = qs().get('q') || '', st = qs().get('status') || '', tg = qs().get('tag') || '', tab = (qs().get('tab') || getPref('contactsTab2', 'people')).replace('organizations', 'orgs'), has = (...t) => t.join(' ').toLowerCase().includes(q.toLowerCase());
  setPref('contactsTab2', tab); if (!getPref('cols:v2:contacts', '')) { setPref('cols:v2:contacts', '1'); for (const k of ['people', 'orgs']) setPref('cols:contacts:' + k, ''); }   // new columns arrived in Dec 2026: start again from the new choice
  const orgTab = tab === 'orgs', L = S.default_locale, edit = can('contacts', 'edit'), G = id => (orgTab ? gl.orgs : gl.people)[id] || NO_GLANCE, pg = id => gl.people[id] || NO_GLANCE;
  const TABS = can('contacts') ? CTABS[orgTab ? 'orgs' : 'people'].filter(t => !t[3] || can(t[3])) : [], show = TABS.some(t => t[0] === qs().get('show')) ? qs().get('show') : 'all', keep = (TABS.find(t => t[0] === show) || [0, 0, () => true])[2];
  const showArch = qs().get('archived') === '1', nArch = rows.filter(c => +c.archived).length;
  const base = rows.filter(c => (showArch ? +c.archived : !+c.archived) && (!st || c.status === st) && hasTag(c, tg) && has(c.name, c.company, c.email, c.phone, c.job_title, c.city, c.tags, cfText(c))), baseO = orgs.filter(o => has(o.name, o.people_names, o.phone, o.website, o.city));
  const f = base.filter(c => keep(c, pg(c.id))), fo = baseO.filter(o => keep(o, G(o.id)));
  const seg = `<div class="seg" role="group" aria-label="Show">${[['people', 'People'], ['orgs', 'Organizations']].map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}" aria-pressed="${k === tab}">${l}</button>`).join('')}</div>`;
  const inv = can('invoices'), time = can('time') && can('projects|invoices'), billed = COS.length > 1;
  const acts = (r, org) => edit ? `<td class="r">${org ? '' : `${r.email ? `<button type="button" class="btn sm" data-ca="email">Email</button> ` : ''}`}<button type="button" class="btn sm" data-ca="call">Log a call</button> <button type="button" class="btn sm" data-ca="next">Set next step</button>${!org && can('invoices', 'edit') ? ` <a class="btn sm" href="#/invoice/new?contact=${r.id}">New invoice</a>` : ''}</td>` : '<td></td>';
  // Cards: the same three answers in the same places on every card, whether or not they are filled in
  const fact = (k, v, sub = '', cls = '') => `<div><dt>${k}</dt><dd class="${cls}">${v}${sub ? ` <span>${sub}</span>` : ''}</dd></div>`, nil = t => `<span class="muted">${t}</span>`;
  const card = (r, org) => {
    const g = G(r.id), late = curSum(g.overdue), nx = g.next, sub = org ? [r.people ? plural(r.people, 'person', 'people') : 'No people yet', r.city].filter(Boolean) : [r.job_title, r.company].filter(Boolean);
    const lines = org ? [r.phone && telA(r.phone), r.website && esc(r.website.replace(/^https?:\/\//i, '').replace(/\/$/, ''))] : [r.phone && telA(r.phone), r.email && esc(r.email)];
    const mail = !org && r.email, inve = !org && can('invoices', 'edit'), nextB = '<button type="button" class="btn sm" data-ca="next">Set next step</button>';
    return `<div class="vcard cc" data-href="#/${org ? 'organization' : 'contact'}/${r.id}" ${org ? '' : `data-letter="${personLetter(r)}"`} tabindex="0" role="link"><div class="cc-h">${avatar(r.name, org ? 'sq' : '')}<div><b>${esc(r.name)}</b>${sub.map(x => `<span class="muted">${esc(x)}</span>`).join('')}</div>${org ? '' : badge(r.status)}</div>
    <div class="cc-c">${lines.filter(Boolean).map(x => `<div>${x}</div>`).join('') || nil(org ? 'No phone or website' : 'No phone or email')}</div>
    ${can('contacts') ? `<dl>${inv ? fact('Owes you', curSum(g.owes) || nil('Nothing'), late ? late === curSum(g.owes) ? 'overdue' : late + ' overdue' : '', late ? 'late' : '') : ''}${fact('Last contact', g.last ? esc(agoDay(g.last.date)) : nil('None yet'), g.last ? esc(g.last.type) : '')}${fact('Next step', nx ? nx.date === today() ? 'Today' : esc(fdate(nx.date, L)) : nil('Not set'), nx ? esc(nx.text) : '', nx && nx.date < today() ? 'late' : '')}</dl>` : ''}
    ${!org && tagList(r).length ? `<div class="cc-t">${tagChips(r)}</div>` : ''}
    ${edit ? `<div class="vact">${mail ? '<button type="button" class="btn sm" data-ca="email">Email</button>' : ''}<button type="button" class="btn sm" data-ca="call">Log a call</button>${mail ? '' : nextB}${mail || inve ? `<details class="menu rowmenu"><summary class="btn sm" aria-label="More for ${esc(r.name)}">⋯</summary><div class="pop" role="menu">${mail ? nextB.replace('btn sm', 'mi') : ''}${inve ? `<a class="mi" href="#/invoice/new?contact=${r.id}">New invoice</a>` : ''}</div></details>` : ''}</div>` : ''}</div>`;
  };
  const byRow = new Map((orgTab ? fo : f).map(r => [`#/${orgTab ? 'organization' : 'contact'}/${r.id}`, r])); window.cardFor = tr => { const r = /^#\/contacts(\?|$)/.test(location.hash) && byRow.get(tr.dataset.href); return r ? card(r, orgTab) : ''; };
  const none = `<div class="empty">${q || st || tg || show !== 'all' ? `${show === 'due' ? 'Nothing is due. ' : show === 'owes' ? 'Nobody here owes you anything. ' : show === 'quiet' ? 'You have been in touch with everyone in the last 60 days. ' : 'No matches. '}<button type="button" class="btn sm" id="cClear">Show everyone</button>` : orgTab ? 'No organizations yet. Add the companies you work for, then the people at each.' : 'No people yet. Add your first person to get started.'}</div>`;
  const body = orgTab
    ? (fo.length ? `<table class="flist cx"><thead><tr><th>Organization</th><th>People</th><th>Phone</th>${inv ? '<th class="r">Owes you</th>' : ''}<th>Last contact</th><th>Next step</th>${time ? '<th class="r">Unbilled</th>' : ''}<th data-only="cards">Website</th><th>City</th><th>Country</th><th class="r">Open projects</th><th></th></tr></thead><tbody>${fo.map(o => { const x = glanceCols(G(o.id), L); return `<tr data-href="#/organization/${o.id}"><td><div class="nmc">${avatar(o.name, 'sq')}<span><b>${esc(o.name)}</b></span></div></td><td>${o.people ? `${o.people} · <span class="muted">${esc(o.people_names)}${o.people > 3 ? '…' : ''}</span>` : '<span class="muted">nobody yet</span>'}</td><td>${telA(o.phone)}</td>${inv ? x.owes : ''}${x.last}${x.next}${time ? x.unbilled : ''}<td>${o.website ? `<a href="${/^https?:\/\//i.test(o.website) ? esc(o.website) : 'https://' + esc(o.website)}" target="_blank" rel="noopener noreferrer">${esc(o.website.replace(/^https?:\/\//i, '').replace(/\/$/, ''))}</a>` : ''}</td><td>${esc(o.city || '')}</td><td>${esc(cname(o.country))}</td><td class="r">${o.open_projects}</td>${acts(o, true)}</tr>`; }).join('')}</tbody></table>` : none)
    : (f.length ? `<table class="flist cx"><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Status</th>${inv ? '<th class="r">Owes you</th>' : ''}<th>Last contact</th><th>Next step</th>${billed ? '<th>Billed by</th>' : ''}${time ? '<th class="r" data-only="-">Unbilled</th>' : ''}<th data-only="-">City</th><th data-only="-">Tags</th><th data-only="-">Country</th><th class="r" data-only="-">Open projects</th><th></th></tr></thead><tbody>${f.sort(byLastName).map(c => { const x = glanceCols(pg(c.id), L); return `<tr data-href="#/contact/${c.id}" data-letter="${personLetter(c)}"><td data-sort="${esc(lastFirst(c))}"><div class="nmc">${avatar(c.name)}<span><b>${esc(c.name)}</b>${c.company || c.job_title ? `<br><span class="muted">${esc([c.job_title, c.company].filter(Boolean).join(' · '))}</span>` : ''}${tagList(c).length ? `<br>${tagChips(c)}` : ''}</span></div></td><td class="cx-mail">${esc(c.email)}</td><td>${telA(c.phone)}</td><td>${badge(c.status)}</td>${inv ? x.owes : ''}${x.last}${x.next}${billed ? `<td>${esc(coOf(c.company_id).name)}</td>` : ''}${time ? x.unbilled : ''}<td>${esc(c.city || '')}</td><td>${tagChips(c)}</td><td>${esc([c.country && c.country !== 'other' ? cname(c.country) : '', c.currency].filter(Boolean).join(' · '))}</td><td class="r">${c.open_projects}</td>${acts(c)}</tr>`; }).join('')}</tbody></table>` : none);
  view(`<div class="bar"><h1 class="grow">Contacts</h1>${seg}<input id="q" placeholder="Search…" aria-label="Search contacts" value="${esc(q)}">${tab === 'people' ? `<select id="st" aria-label="Status"><option value="">All</option>${[...new Set([...(LISTS.contact_statuses || ['lead', 'client', 'inactive']), ...rows.map(c => c.status).filter(Boolean)])].map(s => `<option ${s === st ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>${tagSelect(rows).replace(`<option>${esc(tg)}</option>`, `<option selected>${esc(tg)}</option>`)}<a class="btn" href="#/duplicates">Find duplicates</a><a class="btn" href="/api/export/contacts.csv">Export CSV</a><a class="btn" href="/api/contacts/vcards.vcf${st ? '?status=' + encodeURIComponent(st) : ''}" title="Contact cards for your phone or address book">Export vCard</a>` : '<a class="btn" href="/api/export/organizations.csv">Export CSV</a>'}<span class="mkbtns"><button class="btn ${tab === 'orgs' ? '' : 'primary'}" id="new">+ New person</button><button class="btn ${tab === 'orgs' ? 'primary' : ''}" id="newOrg">+ New organization</button></span></div>
  ${TABS.length && !showArch && (orgTab ? orgs : rows).length ? `<div class="seg ptabs" role="group" aria-label="Quick list">${TABS.map(([k, l, t]) => `<button type="button" data-show="${k}" class="${k === show ? 'on' : ''}" aria-pressed="${k === show}"${TAB_HINT[k] ? ` title="${TAB_HINT[k]}"` : ''}>${l} <span class="muted">${(orgTab ? baseO : base).filter(r => t(r, orgTab ? G(r.id) : pg(r.id))).length}</span></button>`).join('')}</div>` : ''}${body}`);
  subline([plural(orgs.length, 'organization'), plural(rows.length - nArch, 'person', 'people'), nArch && (showArch ? 'showing ' + plural(nArch, 'archived person', 'archived people') : plural(nArch, 'archived')), rows.filter(c => c.status === 'lead').length && plural(rows.filter(c => c.status === 'lead').length, 'lead')]);
  const go = (t = tab, arch = showArch, sh = t === tab && !arch ? show : 'all') => location.hash = `#/contacts?tab=${t}${sh === 'all' ? '' : '&show=' + sh}&q=${encodeURIComponent($('#q').value)}&status=${$('#st')?.value || ''}&tag=${encodeURIComponent($('#tagf')?.value || '')}${arch ? '&archived=1' : ''}`;
  if (tab === 'people' && (nArch || showArch)) { const b = document.createElement('button'); b.className = 'btn sm' + (showArch ? ' on' : ''); b.id = 'archT'; b.textContent = showArch ? 'Back to current people' : `Archived (${nArch})`; b.dataset.keep = '1'; b.onclick = () => go(tab, !showArch); $('#main .bar').append(b); }
  $('#q').onchange = () => go(); $('#st') && ($('#st').onchange = () => go()); $('#tagf') && ($('#tagf').onchange = () => go());
  document.querySelectorAll('#main .seg button[data-tab]').forEach(b => b.onclick = () => { setPref('contactsTab2', b.dataset.tab); go(b.dataset.tab); });
  document.querySelectorAll('#main .seg button[data-show]').forEach(b => b.onclick = () => go(tab, false, b.dataset.show));
  if ($('#cClear')) $('#cClear').onclick = () => { location.hash = '#/contacts?tab=' + tab + (showArch ? '&archived=1' : ''); };
  wireFit();
  $('#main').addEventListener('click', guard(async e => {
    const b = e.target.closest('[data-ca]'); if (!b) return; const id = +b.closest('[data-href]').dataset.href.split('/').pop(), r = (orgTab ? orgs : rows).find(x => x.id === id), on = orgTab ? { organization_id: id } : { contact_id: id }, a = b.dataset.ca, y = scrollY;
    const done = a === 'email' ? await composeEmail(on) : a === 'call' ? await logCall(r.name, on) : await setNextStep(r.name, on, G(id).next);
    if (done) { await contactsView(); refreshBadge(); requestAnimationFrame(() => scrollTo(0, y)); }
  }), { signal: viewAbort.signal });
  if (tab === 'people' && f.length > 12) azBar(f.map(personLetter));
  $('#new').onclick = guard(async () => { const id = await editContact(); if (id) location.hash = '#/contact/' + id; });
  $('#newOrg') && ($('#newOrg').onclick = guard(async () => { const id = await editOrg(); if (id) location.hash = '#/organization/' + id; }));
}
// from a row in Contacts: a call you just had, and what happens next. Both are ordinary notes, so they show on the record and in Follow-ups
async function logCall(who, on) {
  const v = await modal('Log a call with ' + who, [{ name: 'text', label: 'What was said?', type: 'textarea', fmt: 1 }, { name: 'date', label: 'Date', type: 'date' }, { name: 'due_date', label: 'Follow up on (optional)', type: 'date' }], { date: today() }, { submit: 'Log call' });
  if (!v) return false; if (!v.text.trim()) { toast('Write a line about the call first', true); return false; }
  await post('/activities', { ...on, type: 'call', text: v.text.trim(), date: v.date || today(), due_date: v.due_date || '' }); toast(v.due_date ? 'Call logged with a follow-up' : 'Call logged'); return true;
}
async function setNextStep(who, on, now) {        // now: the next step already there, which is changed rather than added to
  const v = await modal('Next step for ' + who, [{ name: 'text', label: 'What needs doing?' }, { name: 'due_date', label: 'When', type: 'date' }], { text: now ? now.text : '', due_date: now && now.date >= today() ? now.date : addDays(today(), 1) }, { submit: now ? 'Save' : 'Set next step' });
  if (!v) return false; const text = v.text.trim(); if (!text || !v.due_date) { toast('Say what needs doing and when', true); return false; }
  if (now) await put('/activities/' + now.id, { due_date: v.due_date, ...(text === now.text ? {} : { text }) }); else await post('/activities', { ...on, type: 'task', text, date: today(), due_date: v.due_date });
  toast('Next step set'); return true;
}
async function organizationView(id) {
  const o = await get('/organizations/' + id);
  const [acts, gl] = can('contacts') ? await Promise.all([get('/activities?organization_id=' + id), get('/contacts/glance?company=0')]) : [[], { orgs: {} }], L = S.default_locale;
  o.activities = acts;
  view(`<div class="bar">${whoTitle(o.name, '', true)}${o.phone ? `<a class="btn" data-keep href="tel:${esc(telHref(o.phone))}">Call</a>` : ''}${can('contacts', 'edit') ? '<button class="btn" id="edit">Edit</button>' : ''}<button class="btn" id="share">Share contact</button>${can('contacts', 'edit') ? '<button class="btn" id="newDeal">+ Lead</button><button class="btn danger" id="delo">Delete organization</button><button class="btn primary" id="addPerson">+ Person</button>' : ''}</div>
  ${recSub([o.people.length ? plural(o.people.length, 'person', 'people') : 'No people yet', o.city && esc(o.city)], [])}
  ${orgGlance(o, gl.orgs[o.id] || NO_GLANCE)}
  <div class="cpage idp"><aside class="cside"><section class="card cinfo"><h3>Details</h3><div class="kv"${can('contacts', 'edit') ? ` data-ie-url="/organizations/${o.id}"` : ''}>${methodRows([{ kind: 'phone', value: o.phone, label: o.phone_label }, { kind: 'address', value: o.address, label: 'Main' }], o.points, undefined, o.country)}<div>Website</div>${ie('website', o.website, { show: o.website ? `<a href="${/^https?:\/\//i.test(o.website) ? esc(o.website) : 'https://' + esc(o.website)}" target="_blank" rel="noopener">${esc(o.website)}</a>` : '', reload: true })}<div>Country</div><div>${esc(cname(o.country))}</div><div>Tax ID</div>${ie('tax_id', o.tax_id, { show: esc(o.tax_id || ''), label: 'tax ID' })}<div>Notes</div>${ie('notes', o.notes, { type: 'textarea', show: o.notes ? `<div class="rt">${RT.html(o.notes)}</div>` : '', label: 'notes' })}</div></section>
  ${filesCard('organization', o.id)}</aside><div class="cmain">
  <section class="card cppl"><div class="bar"><h3 class="grow">People</h3></div>${o.people.length ? `<table><thead><tr><th>Name</th><th>Email</th><th>Phone</th><th>Status</th></tr></thead><tbody>${o.people.map(p => `<tr data-href="#/contact/${p.id}"><td><div class="nmc">${avatar(p.name)}<span><b>${esc(p.name)}</b>${p.job_title ? `<br><span class="muted">${esc(p.job_title)}</span>` : ''}</span></div></td><td class="cx-mail">${esc(p.email)}</td><td>${telA(p.phone)}</td><td>${badge(p.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No people yet. Add the first one with “+ Person”.</p>'}</section>
  ${notesCard({ organization_id: o.id }, o.activities, { showAbout: true, short: true })}
  ${can('projects') ? `<section class="card cproj"><div class="bar"><h3 class="grow">Projects</h3></div>${o.projects.length ? projRows(o.projects, L, '', true) : '<p class="muted">No projects yet.</p>'}</section>` : ''}
  ${can('invoices') ? clientInvoices(o) : ''}
  ${dealsBlock(o.deals, { organization_id: o.id })}
  </div></div>`);
  wireGlance(() => organizationView(id));
  wireNotes(() => organizationView(id)); wireDeals(() => organizationView(id));
  $('#newDeal') && ($('#newDeal').onclick = guard(async () => { const d = await editDeal({ organization_id: o.id, lead_company: o.name }); if (d) location.hash = '#/deal/' + d; }));
  $('#edit') && ($('#edit').onclick = guard(async () => { if (await editOrg(o)) organizationView(id); }));
  $('#share').onclick = guard(() => shareCard('organizations', o.id, o.name));
  $('#addPerson') && ($('#addPerson').onclick = guard(async () => { const cid = await editContact({ organization_id: o.id, company: o.name, ...Object.fromEntries(ADDR_KEYS.map(k => [k, o[k] || ''])), tax_id: o.tax_id, phone: o.phone, ...(o.country && o.country !== 'other' ? { country: o.country, ...countryFor(o.country) } : {}) }); if (cid) organizationView(id); }));
  $('#delo') && ($('#delo').onclick = guard(async () => { if (await confirmBox('Delete this organization? (Only possible when it has no people.)', 'Delete')) { await del('/organizations/' + id); location.hash = '#/contacts?tab=orgs'; } }));
}
async function shareCard(kind, id, name) {       // kind: 'contacts' | 'organizations'
  const v = await modal('Share ' + name, [{ type: 'note', html: 'Sends or saves a contact card (.vcf) that opens in Apple Contacts, Google Contacts and Outlook.' }, { name: 'act', label: 'What next?', type: 'select', options: [['email', 'Email it to someone'], ['download', 'Download the card']] }, { name: 'to', label: 'Send to (email)', placeholder: 'only for “Email it”' }, { name: 'message', label: 'Message (optional)', type: 'textarea' }], { act: 'email' }, { submit: 'Continue' });
  if (!v) return;
  if (v.act === 'download') { location.href = `/api/${kind}/${id}/vcard.vcf`; return; }
  await post(`/${kind}/${id}/vcard/email`, { to: v.to, message: v.message }); toast('Contact card sent');
}
// under a record's name: what it is, then one-tap call / email with a copy button (like HubSpot's record header)
function recSub(facts, links) {
  const f = facts.filter(Boolean), l = links.filter(Boolean); if (!f.length && !l.length) return '';
  return `<div class="recsub">${f.length ? `<span class="rsfacts">${f.join('<span aria-hidden="true"> · </span>')}</span>` : ''}${l.map(([k, v]) => `<span class="rslink"><a class="rs-${k}" href="${k === 'tel' ? 'tel:' + esc(telHref(v)) : k === 'web' ? esc(/^https?:/i.test(v) ? v : 'https://' + v) : 'mailto:' + esc(v)}" ${k === 'web' ? 'target="_blank" rel="noopener"' : ''}>${esc(v)}</a><button type="button" class="rscopy" data-copy="${esc(v)}" aria-label="Copy ${esc(v)}" title="Copy">⧉</button></span>`).join('')}</div>`;
}
document.addEventListener('click', e => { const b = e.target.closest('.rscopy'); if (!b) return; navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'), () => toast('Could not copy', true)); });
// "Mozilla/5.0 (Macintosh; …) Chrome/131…" → "Chrome on Mac"
const uaName = ua => {
  const u = String(ua || ''); if (!u) return 'Unknown device';
  const b = /Edg\//.test(u) ? 'Edge' : /OPR\/|Opera/.test(u) ? 'Opera' : /Firefox\//.test(u) ? 'Firefox' : /CriOS|Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : /curl|node|python/i.test(u) ? 'A script' : 'A browser';
  const os = /iPhone/.test(u) ? 'iPhone' : /iPad/.test(u) ? 'iPad' : /Android/.test(u) ? 'Android' : /Mac OS X|Macintosh/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows' : /CrOS/.test(u) ? 'Chromebook' : /Linux/.test(u) ? 'Linux' : '';
  return os ? `${b} on ${os}` : b;
};
// where things stand with a client: what they owe, what isn't billed, the last contact and the next step, each with the one thing to do about it
function clientGlance(c) {
  const g = c.summary || {}, L = c.locale, tiles = [], many = (g.money || []).filter(m => m.outstanding).sort((a, b) => b.outstanding - a.outstanding);
  const list = k => many.filter(m => m[k]).map(m => money(m[k], m.currency, L)).join(' + '), credit = (g.credit || []).map(k => money(k.amount, k.currency, L)).join(' + ');
  if (can('invoices')) {
    const late = c.invoices.filter(i => i.display_status === 'overdue').sort((a, b) => a.due_date.localeCompare(b.due_date)), old = late[0];
    const days = old ? Math.max(1, Math.round((Date.parse(today()) - Date.parse(old.due_date)) / 864e5)) : 0, draft = c.invoices.find(i => i.status === 'draft');
    tiles.push(['Owes you', many.length ? list('outstanding') : 'Nothing', old ? `<span class="bad">${list('overdue')} is ${plural(days, 'day')} late</span>` : many.length ? 'Not due yet' : draft ? 'A draft is waiting to be sent' : c.invoices.length ? 'All paid up' : 'No invoices yet',
      old ? `<a href="#/invoice/${old.id}${can('invoices', 'edit') ? '?remind=1' : ''}">Chase ${esc(old.number)}</a>` : !many.length && draft ? `<a href="#/invoice/${draft.id}">Open ${esc(draft.number)}</a>` : '', old ? 'warn big' : 'big', credit && `${credit} of credit to use`]);
  }
  if (g.unbilled) { const u = g.unbilled, bill = can('invoices', 'edit') && can('time', 'edit');
    tiles.push(['Not billed yet', u.value ? money(u.value, u.currency, L) : pmHours(u.hours) + ' h', `${pmHours(u.hours)} hours on ${u.project_name ? esc(u.project_name) : plural(u.projects, 'project')}`, `<a href="${u.project_id ? '#/project/' + u.project_id : bill ? '#/month-end' : '#/projects?unbilled=1'}">${bill ? 'Bill it' : 'See the time'}</a>`]); }
  if (can('contacts')) {
    const lc = g.last_contact, nx = g.next_follow_up, kind = lc && lc.type[0].toUpperCase() + lc.type.slice(1);
    tiles.push(['Last contact', lc ? esc(agoDay(lc.date)) : 'None yet', lc ? esc(kind + (lc.text ? ': ' + lc.text : '')) : 'Log a call or send an email']);
    tiles.push(['Next step', nx ? esc(fdate(nx.due_date, L)) : 'Not set', nx ? esc(nx.text) : 'Add one so this doesn\'t go cold', can('contacts', 'edit') ? nx ? `<button type="button" class="link" data-gdone="${nx.id}">Mark done</button>` : '<button type="button" class="link" data-gnext>Add a next step</button>' : '', nx && nx.due_date < today() ? 'warn' : '']);
  }
  if (!tiles.length) return '';
  return glanceHtml(tiles);
}
// the strip at the top of an organization: the same four answers, added up for everyone who works there
function orgGlance(o, g) {
  const L = S.default_locale, tiles = [];
  if (can('invoices')) {
    const late = o.invoices.filter(i => i.display_status === 'overdue').sort((a, b) => a.due_date.localeCompare(b.due_date)), old = late[0], owes = {}, over = {};
    for (const i of o.invoices) if (i.status === 'sent' && i.balance > 0) { owes[i.currency] = (owes[i.currency] || 0) + i.balance; if (i.display_status === 'overdue') over[i.currency] = (over[i.currency] || 0) + i.balance; }
    const days = old ? Math.max(1, Math.round((Date.parse(today()) - Date.parse(old.due_date)) / 864e5)) : 0;
    tiles.push(['Owes you', curSum(owes) || 'Nothing', old ? `<span class="bad">${curSum(over)} is ${plural(days, 'day')} late</span>` : curSum(owes) ? 'Not due yet' : o.invoices.length ? 'All paid up' : 'No invoices yet', old ? `<a href="#/invoice/${old.id}${can('invoices', 'edit') ? '?remind=1' : ''}">Chase ${esc(old.number)}</a>` : '', old ? 'warn big' : 'big']);
  }
  if (g.hours) tiles.push(['Not billed yet', curSum(g.unbilled) || pmHours(g.hours) + ' h', `${pmHours(g.hours)} hours logged`, can('projects') ? '<a href="#/projects?unbilled=1">See the time</a>' : '']);
  if (can('contacts')) {
    const lc = g.last, nx = g.next;
    tiles.push(['Last contact', lc ? esc(agoDay(lc.date)) : 'None yet', lc ? esc(lc.type[0].toUpperCase() + lc.type.slice(1) + (lc.text ? ': ' + lc.text : '')) : 'Log a call or send an email']);
    tiles.push(['Next step', nx ? esc(fdate(nx.date, L)) : 'Not set', nx ? esc(nx.text) : 'Add one so this doesn\'t go cold', can('contacts', 'edit') ? nx ? `<button type="button" class="link" data-gdone="${nx.id}">Mark done</button>` : '<button type="button" class="link" data-gnext>Add a next step</button>' : '', nx && nx.date < today() ? 'warn' : '']);
  }
  return tiles.length ? glanceHtml(tiles) : '';
}
const glanceHtml = tiles => `<section class="sumstrip glance" aria-label="Where things stand">${tiles.map(([k, v, sub, act, cls, extra]) => `<div class="${cls || ''}"><span>${k}</span><b>${v}</b><small>${sub}</small>${extra ? `<small>${extra}</small>` : ''}${act ? `<p>${act}</p>` : ''}</div>`).join('')}</section>`;
function wireGlance(reload) {
  const gl = $('#main .glance'); if (gl) gl.onclick = guard(async e => {
    const d = e.target.closest('[data-gdone]'); if (d) { await put('/activities/' + d.dataset.gdone, { done: 1 }); toast('Done'); refreshBadge(); return reload(); }
    if (e.target.closest('[data-gnext]')) { const f = $('#main form.composer'); if (!f) return; f.scrollIntoView({ block: 'center' }); f.elements.text.focus(); f.querySelector('[data-fu="7"]').click(); }
  });
}
// the title of a person or organization, with their picture beside it (drawn by the style sheet, so the title stays plain text)
const whoTitle = (n, extra = '', org = false) => { const a = document.createElement('i'); a.innerHTML = avatar(n); const i = a.firstElementChild; return `<h1 class="grow idh${org ? ' sq' : ''}" data-i="${esc(i.textContent)}" style="${esc(i.getAttribute('style'))}">${esc(n)}${extra ? ' ' + extra : ''}</h1>`; };
// projects of a person or an organization
const projRows = (rows, L, cur, who) => `<table><thead><tr><th>Project</th>${who ? '<th>Person</th>' : ''}<th>Due</th><th>Status</th></tr></thead><tbody>${[...rows].sort((a, b) => (b.status === 'active') - (a.status === 'active')).map(p => { const sub = [p.tasks_total && `${p.tasks_done} of ${plural(p.tasks_total, 'task')} done`, !who && p.rate && p.billing !== 'fixed' && money(p.rate, cur, L) + '/h'].filter(Boolean).join(', '); return `<tr data-href="#/project/${p.id}"><td><a href="#/project/${p.id}"><b>${esc(p.name)}</b></a>${sub ? `<div class="muted small">${sub}</div>` : ''}</td>${who ? `<td>${esc(p.contact_name)}</td>` : ''}<td data-sort="${esc(p.due_date || '')}">${p.due_date ? esc(fdate(p.due_date, L)) : ''}</td><td>${badge(p.status)}</td></tr>`; }).join('')}</tbody></table>`;
// the invoices of one client: no client column, and what they have paid so far in a line above
function clientInvoices(c) {
  const g = c.summary || {}, L = c.locale, tot = k => (g.money || []).filter(m => m[k]).map(m => money(m[k], m.currency, L)).join(' + ');
  const line = [tot('billed') && `Billed ${tot('billed')}`, tot('received') && `received ${tot('received')}`, g.avg_days_to_pay != null && `usually pays in ${plural(g.avg_days_to_pay, 'day')}`].filter(Boolean).join(', ');
  const who = c.people && c.people.length > 1;                       // an organization: say whose invoice it is
  return `<section class="card cinv"><div class="bar"><h3 class="grow">Invoices</h3>${c.people ? '' : `<a href="#/statement/${c.id}">Statement</a>`}</div>${line ? `<p class="muted">${line}</p>` : ''}
  ${c.invoices.length ? `<table><thead><tr><th>Number</th>${who ? '<th>Person</th>' : ''}<th>Due</th><th>Status</th><th class="r">Total</th><th class="r">Left to pay</th></tr></thead><tbody>${c.invoices.map(i => `<tr data-href="#/invoice/${i.id}"><td><a href="#/invoice/${i.id}"><b>${esc(i.number)}</b></a></td>${who ? `<td>${esc(i.contact_name || '')}</td>` : ''}<td data-sort="${esc(i.due_date)}">${esc(fdate(i.due_date, L))}</td><td>${badge(i.display_status)}</td><td class="r">${money(i.total, i.currency, L)}</td><td class="r">${i.status === 'draft' ? '' : money(i.balance, i.currency, L)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No invoices yet.</p>'}</section>`;
}
// a stored time (UTC) as the day it was where you are; a plain date stays as it is
const localDay = t => { t = String(t || ''); if (t.length <= 10) return t; const d = new Date(t.replace(' ', 'T') + (/Z$|[+-]\d\d:?\d\d$/.test(t) ? '' : 'Z')); if (isNaN(d)) return t.slice(0, 10); try { return new Intl.DateTimeFormat('en-CA', { timeZone: S.timezone || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); } catch { return t.slice(0, 10); } };
const agoDay = d => { d = localDay(d); const n = Math.round((Date.parse(today()) - Date.parse(String(d).slice(0, 10))) / 864e5); return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : n < 30 ? `${n} days ago` : fdate(String(d).slice(0, 10)); };
async function contactView(id) {
  const c = await get('/contacts/' + id), L = c.locale, blocks = can('projects') || can('time') || can('invoices') ? await get('/hour-blocks?contact_id=' + id).catch(() => []) : [];
  crumbMore = c.organization_id ? `<a href="#/organization/${c.organization_id}">${esc(c.company)}</a>` : '';
  view(`<div class="bar">${whoTitle(c.name, badge(c.status))}${c.phone ? `<a class="btn" data-keep href="tel:${esc(telHref(c.phone))}">Call</a>` : ''}${can('contacts', 'edit') && c.email ? `<button type="button" class="btn" data-keep data-compose='${esc(JSON.stringify({ contact_id: c.id }))}'>Email</button>` : ''}${can('contacts', 'edit') ? '<button class="btn" id="edit">Edit</button>' : ''}${can('invoices') ? `<a class="btn" href="#/statement/${c.id}">Statement</a>` : ''}<button class="btn" id="share">Share contact</button>${can('contacts', 'edit') ? '<button class="btn" id="portal">Client portal</button>' : ''}${can('invoices', 'edit') ? '<button class="btn" id="quickC">Quick invoice</button><button class="btn" id="recvPay">Receive payment</button>' : ''}${can('contacts', 'edit') ? '<button class="btn" id="newDeal">+ Lead</button>' : ''}${can('contacts', 'edit') ? `<button class="btn" id="arch">${+c.archived ? 'Unarchive' : 'Archive'}</button><button class="btn danger" id="delc">Delete person</button>` : ''}${can('invoices', 'edit') ? `<a class="btn primary" href="#/invoice/new?contact=${c.id}">+ Invoice</a>` : ''}</div>
  ${+c.archived ? `<div class="archnote">Archived: hidden from your contact lists. Invoices and history are kept.${can('contacts', 'edit') ? ' <button class="btn sm" id="unarch">Unarchive</button>' : ''}</div>` : ''}
  ${recSub([c.job_title && esc(c.job_title), c.organization_id && `<a href="#/organization/${c.organization_id}">${esc(c.company)}</a>`], [])}
  ${meetingsStrip(c.meetings)}
  ${clientGlance(c)}
  <div class="cpage idp"><aside class="cside">
  <section class="card cinfo"><h3>Contact</h3><div class="kv"${can('contacts', 'edit') ? ` data-ie-url="/contacts/${c.id}"` : ''}>${methodRows([{ kind: 'phone', value: c.phone, label: c.phone_label }, { kind: 'email', value: c.email, label: c.email_label }, { kind: 'address', value: c.address, label: 'Billing' }], c.points, undefined, c.country)}<div>Job title</div>${ie('job_title', c.job_title, { show: esc(c.job_title || ''), label: 'job title' })}<div>Organization</div><div>${c.organization_id ? `<a href="#/organization/${c.organization_id}">${esc(c.company)}</a>` : ''}</div>${detailRows(c)}<div>Notes</div>${ie('notes', c.notes, { type: 'textarea', show: c.notes ? `<div class="rt">${RT.html(c.notes)}</div>` : '', label: 'notes' })}</div></section>
  <section class="card cbill"><h3>Billing</h3><div class="kv"${can('contacts', 'edit') ? ` data-ie-url="/contacts/${c.id}"` : ''}><div>Hourly rate</div>${ie('rate', c.rate || '', { type: 'money', cur: c.currency, show: c.rate ? money(c.rate, c.currency, L) + '/h' : '', label: 'hourly rate' })}
  <div>Payment terms</div>${ie('terms_days', c.terms_days ?? '', { type: 'days', show: `${termsFor(c)} days${c.terms_days ? '' : ' <span class="muted">(company default)</span>'}`, label: 'payment terms in days', reload: true })}
  <div>Currency</div>${ie('currency', c.currency, { type: 'select', opts: CURRENCIES.map(x => [x, x]), show: esc(c.currency), reload: true })}
  <div>Date format</div>${ie('locale', c.locale, { type: 'select', opts: [['en-US', 'MM/DD/YYYY (US)'], ['en-GB', 'DD/MM/YYYY (UK)']], show: L === 'en-GB' ? 'DD/MM/YYYY (UK)' : 'MM/DD/YYYY (US)', label: 'date format', reload: true })}
  <div>Tax ID</div>${ie('tax_id', c.tax_id, { show: esc(c.tax_id || ''), label: 'tax ID' })}</div></section>
  ${blocksCard(blocks, L, can('invoices', 'edit'))}
  ${filesCard('contact', c.id)}
  </aside><div class="cmain">
  ${notesCard({ contact_id: c.id }, c.activities, { showAbout: true, locale: L, money: c.money, mailAbove: !!c.email, short: true })}
  ${can('projects') ? `<section class="card cproj"><div class="bar"><h3 class="grow">Projects</h3>${can('invoices', 'edit') && c.projects.some(p => p.billing !== 'fixed') ? '<button class="btn sm" id="addBlock">+ Prepaid hours</button>' : ''}<button class="btn sm" id="addProj">+ Project</button></div>${c.projects.length ? projRows(c.projects, L, c.currency) : '<p class="muted">No projects yet.</p>'}</section>` : ''}
  ${can('invoices') ? clientInvoices(c) : ''}
  ${c.recurring.length ? `<h2>Recurring billing</h2><table><tbody>${c.recurring.map(r => `<tr><td>${esc(r.description)}</td><td>${money(r.amount, c.currency, L)} ${esc(r.interval)}</td><td>next ${esc(fdate(r.next_date, L))}</td><td>${r.active ? badge('active') : badge('inactive')}</td></tr>`).join('')}</tbody></table>` : ''}
  ${dealsBlock(c.deals, { contact_id: c.id })}
  </div></div>`);
  $('#quickC') && ($('#quickC').onclick = guard(() => quickInvoice(c.id)));
  $('#recvPay') && ($('#recvPay').onclick = guard(async () => { if (await receivePayment(c.id, { currency: c.currency, email: c.email || '', receiptsOn: !!+(coOf(c.company_id)?.receipts_on ?? 1) })) contactView(id); }));
  const archive = guard(async () => { const on = !+c.archived; if (on && !await confirmBox(`Archive ${c.name}? They'll be hidden from your contact lists. Invoices, projects and history are kept, and you can unarchive any time.`, 'Archive')) return;
    await put('/contacts/' + c.id, { archived: on ? 1 : 0 }); toast(on ? 'Archived' : 'Back in your contacts'); contactView(id); });
  $('#arch') && ($('#arch').onclick = archive); $('#unarch') && ($('#unarch').onclick = archive);
  $('#edit') && ($('#edit').onclick = guard(async () => { if (await editContact(c)) contactView(id); }));
  $('#addProj') && ($('#addProj').onclick = guard(async () => { await newProject(c); contactView(id); }));
  wireGlance(() => contactView(id));
  wireBlocks(c, c.projects, () => contactView(id));
  $('#share').onclick = guard(() => shareCard('contacts', id, c.name));
  $('#portal') && ($('#portal').onclick = guard(async () => {
    let p = await get(`/contacts/${id}/portal`);
    if (!p.enabled) { if (!await modal('Turn on the client portal?', [{ type: 'note', html: 'Gives this client one private link where they can see their open and paid invoices, quotes and statement, and pay online. Anyone with the link can view it.' }], {}, { submit: 'Turn on' })) return; p = await post(`/contacts/${id}/portal`); }
    const v = await modal('Client portal', [{ type: 'note', html: `<input readonly value="${esc(p.url)}" style="width:100%">` }, { name: 'act', label: 'What next?', type: 'select', options: [['copy', 'Copy the link'], ['reset', 'Create a new link (the old one stops working)'], ['off', 'Turn the portal off']] }], { act: 'copy' }, { submit: 'Go' });
    if (!v) return;
    if (v.act === 'copy') { await navigator.clipboard.writeText(p.url).catch(() => { }); toast('Portal link copied'); }
    else if (v.act === 'reset') { p = await post(`/contacts/${id}/portal/reset`); await navigator.clipboard.writeText(p.url).catch(() => { }); toast('New link created and copied'); }
    else { await del(`/contacts/${id}/portal`); toast('Portal turned off'); }
  }));
  wireNotes(() => contactView(id)); wireDeals(() => contactView(id));
  $('#newDeal') && ($('#newDeal').onclick = guard(async () => { const d = await editDeal({ contact_id: c.id }); if (d) location.hash = '#/deal/' + d; }));
  $('#delc') && ($('#delc').onclick = guard(async () => { if (await confirmBox('Delete this person and all their projects, time and notes? You can put them back for 30 days.', 'Delete')) { await del('/contacts/' + id); location.hash = '#/contacts'; } }));
}

/* ---------- projects & time ---------- */
async function newProject(contact) {
  let contacts = contact ? [contact] : await get('/contacts');
  if (!contacts.length) { toast('Add the client first, then the project'); if (!await editContact()) return; contacts = await get('/contacts'); }
  const tpls = can('projects', 'edit') ? await get('/project-templates').catch(() => []) : [];
  const v = await modal('New project', [
    { name: 'contact_id', label: 'Client', type: 'select', options: contacts.map(c => [c.id, clientLabel(c)]) },
    ...(tpls.length ? [{ name: 'template_id', label: 'Start from a template', type: 'select', options: [['', 'No template'], ...tpls.map(t => [t.id, `${t.name} (${plural(t.tasks.length, 'task')})`])] }] : []),
    { name: 'name', label: 'Project name' }, { name: 'status', label: 'Status', type: 'select', options: ['proposed', 'active', 'on_hold', 'done'] },
    ...PM_BILLING_FIELDS('Hourly rate (defaults to the client rate)'),
    { name: 'start_date', label: 'Start', type: 'date' }, { name: 'due_date', label: 'Due', type: 'date' }, { name: 'notes', label: 'Notes', type: 'textarea', fmt: 1 }],
    { status: 'active', start_date: today(), rate: contacts[0]?.rate || 0 },
    { onchange: (n, f) => { if (n === 'contact_id') f.elements.rate.value = major(contacts.find(c => c.id == f.elements.contact_id.value)?.rate); } });
  if (v && v.name) { if (!v.template_id) delete v.template_id; return (await post('/projects', v)).id; }
}
// how a project is billed, and its budget in money and/or hours
const PM_BILLING_FIELDS = rateLabel => [
  { name: 'billing', label: 'Billing', type: 'select', options: [['hourly', 'Hourly (bill the time logged)'], ['fixed', 'Fixed fee (time is tracked, not billed)']] },
  { name: 'rate', label: rateLabel, type: 'money' }, { name: 'fixed_fee', label: 'Fixed fee (if fixed)', type: 'money' },
  { name: 'budget', label: 'Budget in money (optional)', type: 'money' }, { name: 'budget_hours', label: 'Budget in hours (optional)', type: 'number', step: '0.5' }];
// tabs with a count each, used by Projects, Expenses and Follow-ups: [key, label, test, hint]
// pages that belong together share one place in the menu and a switch beside the title
const pageSeg = (on, label, pages) => { const l = pages.filter(([h, , area]) => can(area) && (h === on || !(S.simple_mode === '1' && SIMPLE_HIDE.includes(h) && !NAV_USED[h]))); return l.length < 2 ? '' : `<div class="seg pageseg" role="group" aria-label="${label}">${l.map(([h, t]) => `<a href="${h}" class="${h === on ? 'on' : ''}" ${h === on ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</div>`; };
const invPages = on => pageSeg(on, 'Invoices, recurring and credit notes', [['#/invoices', 'Invoices', 'invoices'], ['#/recurring', 'Recurring', 'recurring'], ['#/credits', 'Credit notes', 'invoices']]);
const leadPages = on => pageSeg(on, 'Leads and prospects', [['#/leads', 'Leads', 'contacts'], ['#/prospects', 'Prospects', 'contacts']]);
const listTabs = (tabs, rows, on) => `<div class="seg ptabs" role="group" aria-label="Show">${tabs.map(([k, l, f, hint]) => `<button type="button" data-tab="${k}" class="${k === on ? 'on' : ''}" aria-pressed="${k === on}"${hint ? ` title="${hint}"` : ''}>${l} <span class="muted">${rows.filter(f).length}</span></button>`).join('')}</div>`;
const listHash = (page, o) => { const p = new URLSearchParams(Object.entries(o).filter(([, v]) => v && v !== 'all')).toString(); return `#/${page}${p ? '?' + p : ''}`; };
const dayDiff = d => Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
const pLive = p => p.status !== 'done', pToBill = p => p.unbilled_hours > 0 || (p.status === 'done' && p.fixed_remaining > 0);
const PROJTABS = [['all', 'All', () => true], ['active', 'Active', p => p.status === 'active'], ['bill', 'To bill', pToBill, 'Time not on an invoice yet, or finished with part of the fee still to invoice'],
  ['due', 'Due soon or late', p => pLive(p) && p.due_date && dayDiff(p.due_date) <= 7, 'Not finished, and due within a week or already late'], ['budget', 'Near or over budget', p => pLive(p) && ['warn', 'over'].includes(p.budget_state), 'Not finished, with 80% or more of the budget used']];
async function projectsView() {
  const Q = qs(), all = await listFilter('projects', await get('/projects')), pq = Q.get('q') || '', pst = Q.get('status') || '', want = Q.get('tab') || (Q.get('unbilled') === '1' ? 'bill' : Q.get('budget') === '1' ? 'budget' : 'all');       // unbilled and budget: links and saved views from before the tabs
  const tab = PROJTABS.find(t => t[0] === want) || PROJTABS[0], edit = can('projects', 'edit'), time = can('time', 'edit'), bill = edit && can('invoices', 'edit');
  const base = all.filter(p => (!pst || p.status === pst) && [p.name, name(p), p.contact_name, p.notes].join(' ').toLowerCase().includes(pq.toLowerCase())), rows = base.filter(tab[2]);
  const due = p => { if (!p.due_date) return ''; const n = dayDiff(p.due_date); return esc(fdate(p.due_date, p.locale)) + (!pLive(p) || n > 7 ? '' : `<div class="pl ${n < 0 ? 'bad' : 'muted'}">${n < 0 ? plural(-n, 'day') + ' late' : n === 0 ? 'due today' : 'in ' + plural(n, 'day')}</div>`); };
  const unb = p => p.billing === 'fixed' ? (p.fixed_remaining > 0 ? `${money(p.fixed_remaining, p.currency, p.locale)}<div class="pl muted">of the fixed fee</div>` : '<span class="muted">fixed</span>') : !p.unbilled_hours ? '' : p.unbilled_amount ? `${money(p.unbilled_amount, p.currency, p.locale)}<div class="pl muted">${pmHours(p.unbilled_hours)} h</div>` : pmHours(p.unbilled_hours) + ' h';
  const b = (a, l) => `<button type="button" class="btn sm" data-pa="${a}">${l}</button> `;
  const acts = p => (time && pLive(p) ? b('log', 'Log time') : '') + (bill && p.unbilled_hours > 0 ? b('bill', `Invoice ${pmHours(p.unbilled_hours)} h`) : bill && p.fixed_remaining > 0 ? b('fee', 'Invoice the fee') : '')
    + (edit ? COLS.filter(c => c[0] !== p.status && c[0] !== 'proposed').map(([k]) => b(k, { active: p.status === 'done' ? 'Reopen' : 'Make active', on_hold: 'Put on hold', done: 'Mark done' }[k])).join('') : '');
  view(`<div class="bar"><h1 class="grow">Projects</h1><input id="pq" placeholder="Search projects…" aria-label="Search projects" value="${esc(pq)}"><select id="pst" aria-label="Status"><option value="">All statuses</option>${COLS.map(([k, l]) => `<option value="${k}" ${k === pst ? 'selected' : ''}>${l}</option>`).join('')}</select><a class="btn" href="#/project-templates">Templates</a><a class="btn" href="/api/export/projects.csv">Export CSV</a>${edit ? '<button class="btn primary" id="new">+ New project</button>' : ''}</div>
  ${all.length ? listTabs(PROJTABS, base, tab[0]) : ''}
  ${rows.length ? `<table class="flist"><thead><tr><th>Project</th><th>Client</th><th>Status</th><th>Tasks</th><th>Budget</th><th class="r">Hours</th><th class="r">Unbilled</th><th>Due</th><th>Last worked</th><th></th></tr></thead><tbody>${rows.map(p => `<tr data-href="#/project/${p.id}"><td><b>${esc(p.name)}</b></td><td>${esc(name(p))}</td><td>${badge(p.status)}</td><td>${p.tasks_total ? `${p.tasks_done}/${p.tasks_total}` : '<span class="muted">—</span>'}</td><td>${p.used_pct != null ? `<span class="pmmini">${pmBar(p.used_pct, pmState(p.used_pct))}<span class="${p.budget_state === 'over' ? 'neg' : ''}">${p.used_pct}%</span></span>` : '<span class="muted">—</span>'}</td><td class="r">${pmHours(p.hours)}</td><td class="r" data-sort="${(p.billing === 'fixed' ? p.fixed_remaining : p.unbilled_amount) / 100 || p.unbilled_hours || ''}">${unb(p)}</td><td data-sort="${esc(p.due_date)}">${due(p)}</td><td data-sort="${esc(p.last_worked)}">${p.last_worked ? esc(agoDay(p.last_worked)) : ''}</td><td class="r">${acts(p)}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty">${all.length ? 'No projects match. <button type="button" class="btn sm" id="pClear">Show all projects</button>' : 'No projects yet. Create one to track its tasks, time and budget.'}</div>`}`);
  { const act = rows.filter(p => p.status === 'active').length, ub = rows.reduce((n, p) => n + (+p.unbilled_hours || 0), 0); subline([plural(rows.length, 'project'), act && act + ' active', ub > 0 && pmHours(Math.round(ub * 10) / 10) + ' unbilled hours']); }
  const go = t => { location.hash = listHash('projects', { tab: t || tab[0], q: $('#pq').value.trim(), status: $('#pst').value }); };
  $('#pq').onchange = () => go(); $('#pst').onchange = () => go(); if ($('#pClear')) $('#pClear').onclick = () => { location.hash = '#/projects'; };
  if ($('#new')) $('#new').onclick = guard(async () => { const id = await newProject(); if (id) location.hash = '#/project/' + id; });
  wireFit();
  $('#main').addEventListener('click', guard(async e => {
    const t = e.target.closest('.ptabs [data-tab]'); if (t) return go(t.dataset.tab);
    const x = e.target.closest('[data-pa]'); if (!x) return; const id = +x.closest('[data-href]').dataset.href.split('/').pop(), p = rows.find(r => r.id === id), a = x.dataset.pa, y = scrollY; let done = false;
    if (a === 'bill') { const r = await post(`/projects/${id}/bill-time`); toast('Draft invoice created'); location.hash = '#/invoice/' + r.id; return; }
    if (a === 'fee') return invoiceFee(p, p.fixed_remaining);
    if (a === 'log') { done = await logTime(await get('/projects/' + id)); if (done) toast('Time logged'); }
    else { await put('/projects/' + id, { status: a }); toast(`${p.name}: ${COLS.find(c => c[0] === a)[1].toLowerCase()}`); done = true; }
    if (done) { await projectsView(); requestAnimationFrame(() => scrollTo(0, y)); }
  }), { signal: viewAbort.signal });
  if (rows.length) projectsBoard(rows);
}
async function invoiceFee(p, left) {     // all of a fixed fee, or part of it; opens the new invoice
  const v = await modal('Invoice the fixed fee', [{ name: 'amount', label: `Amount to invoice now (${money(left, p.currency, p.locale)} not yet invoiced)`, type: 'money' }, { type: 'note', html: '<span class="muted">Invoice it all now, or part of it (for example a deposit) and the rest later.</span>' }], { amount: left }, { submit: 'Create invoice' });
  if (!v) return; const r = await post(`/projects/${p.id}/bill-fixed`, { amount: v.amount }); location.hash = '#/invoice/' + r.id;
}
const COLS = [['proposed', 'Proposed'], ['active', 'Active'], ['on_hold', 'On hold'], ['done', 'Done']];
function projectsBoard(rows) {          // list/board toggle; cards move between columns by drag or with ← → keys
  const mode = vwMode('projView'), tbl = $('#main table'), edit = can('projects', 'edit');
  const bar = $('#main .bar'); bar.querySelector('h1').insertAdjacentHTML('afterend', '<div class="seg" role="group" aria-label="View"><button data-v="list">List</button><button data-v="board">Board</button><button data-v="cards">Cards</button></div>'.replace('data-v="' + mode + '"', 'data-v="' + mode + '" class="on" aria-pressed="true"'));
  bar.querySelectorAll('.seg button').forEach(b => b.onclick = guard(async () => { setPref('projView', b.dataset.v); await projectsView(); }));
  if (mode !== 'board') return;
  const colOf = p => COLS.some(c => c[0] === p.status) ? p.status : 'active';
  tbl.outerHTML = `<div class="board">${COLS.map(([k, label]) => `<section class="col" data-col="${k}" aria-label="${label}"><h3>${label} <span class="muted">${rows.filter(p => colOf(p) === k).length}</span></h3>${rows.filter(p => colOf(p) === k).map(p => `<a class="pcard" ${edit ? 'draggable="true"' : ''} data-id="${p.id}" href="#/project/${p.id}"><b>${esc(p.name)}</b><span class="muted">${esc(name(p))}</span>${+p.unbilled_hours ? `<span class="muted">${+(+p.unbilled_hours).toFixed(2)} h unbilled</span>` : ''}</a>`).join('') || '<p class="muted empty-col">Nothing here</p>'}</section>`).join('')}</div>${edit ? '<p class="muted">Drag a card to another column, or focus it and press ← or →.</p>' : ''}`;
  if (!edit) return;
  const move = async (id, to) => { const p = rows.find(x => x.id == id); if (!p || colOf(p) === to) return; await put('/projects/' + id, { status: to }); toast(`Moved to ${COLS.find(c => c[0] === to)[1]}`); projectsView(); };
  let dragId = null; const board = $('.board');
  board.ondragstart = e => { const a = e.target.closest('.pcard'); if (a) { dragId = a.dataset.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); a.classList.add('drag'); } };
  board.ondragend = e => { e.target.classList?.remove('drag'); board.querySelectorAll('.over').forEach(x => x.classList.remove('over')); };
  board.ondragover = e => { const c = e.target.closest('.col'); if (c && dragId) { e.preventDefault(); board.querySelectorAll('.over').forEach(x => x !== c && x.classList.remove('over')); c.classList.add('over'); } };
  board.ondrop = guard(async e => { const c = e.target.closest('.col'); if (c && dragId) { e.preventDefault(); const id = dragId; dragId = null; await move(id, c.dataset.col); } });
  board.onkeydown = guard(async e => { const a = e.target.closest('.pcard'); if (!a || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return; e.preventDefault(); const i = COLS.findIndex(c => c[0] === a.closest('.col').dataset.col), j = i + (e.key === 'ArrowRight' ? 1 : -1); if (COLS[j]) await move(a.dataset.id, COLS[j][0]); });
}
async function logTime(project) {
  const open = (project.tasks || []).filter(t => !+t.done);
  const v = await modal('Log time', [{ name: 'date', label: 'Date', type: 'date' }, { name: 'hours', label: 'Hours', type: 'number', step: '0.05' },
    ...(open.length ? [{ name: 'task_id', label: 'Task (optional)', type: 'select', options: [['', 'No particular task'], ...open.map(t => [t.id, t.title])] }] : []),
    { name: 'description', label: 'What did you do?' }, ...(project.billing === 'fixed' ? [] : [{ name: 'rate', label: 'Rate override (blank = project rate)', type: 'money' }])], { date: today(), rate: '' });
  if (v && v.hours > 0) { if (!v.task_id) delete v.task_id; await post('/time_entries', { ...v, project_id: project.id, rate: v.rate || project.rate }); return true; }
}
// time for a project chosen first: + New › Time entry, and the Time page
async function logAny() {
  const act = (await get('/projects')).filter(p => p.status === 'active'); if (!act.length) { toast('Create an active project first', true); return false; }
  const v = act.length === 1 ? { p: act[0].id } : await modal('Choose project', [{ name: 'p', label: 'Project', type: 'select', options: act.map(p => [p.id, `${name(p)} — ${p.name}`]) }], {}, { submit: 'Next' });
  if (!v || !await logTime(await get('/projects/' + v.p))) return false;
  toast('Time logged'); if (/^#\/project\//.test(location.hash)) route(); return true;
}
async function projectView(id) {
  const p = await get('/projects/' + id), L = p.locale, g = p.progress, fixed = p.billing === 'fixed', un = fixed ? [] : p.time.filter(t => !t.billed_invoice_id), notes = can('contacts') ? await get('/activities?project_id=' + id) : null;
  const taskName = Object.fromEntries(p.tasks.map(t => [t.id, t.title])), blocks = fixed ? [] : (await get('/hour-blocks?project_id=' + id).catch(() => [])).filter(b => b.status === 'active' && (!b.project_id || b.project_id === p.id));
  crumbMore = `<a href="#/contact/${p.contact_id}">${esc(name(p))}</a>`;
  const main = fixed ? `<button class="btn primary" id="billFixed" ${g.fixed_remaining > 0 ? '' : 'disabled'}>${g.fixed_remaining > 0 ? 'Invoice the fixed fee' : 'Fee invoiced'}</button>`
    : un.length ? `<button class="btn primary" id="bill">Bill ${pmHours(un.reduce((a, t) => a + t.hours, 0))} h unbilled</button>` : '';
  const unH = un.reduce((a, t) => a + t.hours, 0), unAmt = un.reduce((a, t) => a + lineAmt(t.hours, t.rate || p.rate || 0), 0);
  const tiles = [['Client', `<a href="#/contact/${p.contact_id}">${esc(name(p))}</a>`],
    fixed ? ['Fixed fee', p.fixed_fee ? money(p.fixed_fee, p.currency, L) : '<span class="muted">Not set</span>'] : ['Rate', p.rate ? money(p.rate, p.currency, L) + '<small>/h</small>' : '<span class="muted">Not set</span>'],
    ['Logged', `${pmHours(g.hours || 0)} h`],
    !fixed && ['Unbilled', unH ? `${pmHours(unH)} h${unAmt ? `<small> · ${money(unAmt, p.currency, L)}</small>` : ''}` : '<span class="muted">Nothing</span>'],
    g.used_pct != null && ['Budget used', `${g.used_pct}%`],
    p.due_date && ['Due', esc(fdate(p.due_date, L))]].filter(Boolean);
  view(`<div class="bar"><h1 class="grow">${esc(p.name)} ${badge(p.status)}</h1><button class="btn" id="edit">Edit</button><button class="btn ${main ? '' : 'primary'}" id="log" data-keep>+ Log time</button>${main}</div>
  <div class="projstrip">${tiles.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>
  ${pmProgressCard(p)}
  ${fixed ? '' : blocksCard(blocks, p.locale, false)}
  ${pmTasksCard(p)}
  ${p.notes ? `<div class="card rt">${RT.html(p.notes)}</div>` : ''}
  ${notes ? notesCard({ project_id: id }, notes, { locale: L }) : ''}${filesCard('project', +id)}
  <h2>Time</h2>${p.time.length ? `<table><thead><tr><th>Date</th><th>Description</th><th class="r">Hours</th>${fixed ? '' : '<th class="r">Rate</th><th>Billed</th>'}<th></th></tr></thead><tbody>${p.time.map(t => `<tr><td>${esc(fdate(t.date, L))}</td><td>${t.task_id && taskName[t.task_id] ? `<span class="muted">${esc(taskName[t.task_id])}${t.description ? ' · ' : ''}</span>` : ''}${esc(t.description)}</td><td class="r">${t.hours}</td>${fixed ? '' : `<td class="r">${money(t.rate, p.currency, L)}</td><td>${t.block_id ? `<a href="#/invoice/${t.billed_invoice_id}" title="Covered by a block of prepaid hours">prepaid</a>` : t.billed_invoice_id ? `<a href="#/invoice/${t.billed_invoice_id}">invoiced</a>` : '—'}</td>`}<td class="r">${t.billed_invoice_id && !t.block_id ? '' : `<span class="link" data-del="${t.id}" role="button" tabindex="0" aria-label="Delete time entry">✕</span>`}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No time logged</div>'}
  <h2>Invoices</h2>${invTable(p.invoices)}
  <p><button class="btn danger sm" id="delp">Delete project</button></p>`);
  { const s = [g.tasks_total && `${g.tasks_done}/${g.tasks_total} tasks done`, g.used_pct != null && `${g.used_pct}% of budget`, g.hours && `${pmHours(g.hours)} h logged`]; subline(s); }
  const again = () => projectView(id);
  $('#edit').onclick = guard(async () => {
    const v = await modal('Edit project', [{ name: 'name', label: 'Name' }, { name: 'status', label: 'Status', type: 'select', options: ['proposed', 'active', 'on_hold', 'done'] }, ...PM_BILLING_FIELDS('Hourly rate'), { name: 'start_date', label: 'Start', type: 'date' }, { name: 'due_date', label: 'Due', type: 'date' }, { name: 'notes', label: 'Notes', type: 'textarea', fmt: 1 }], p);
    if (v) { await put('/projects/' + id, v); again(); }
  });
  if (notes) wireNotes(again);
  wirePm(p, again);
  $('#log').onclick = guard(async () => { if (await logTime(p)) again(); });
  if ($('#bill')) $('#bill').onclick = guard(async () => { const r = await post(`/projects/${id}/bill-time`); location.hash = '#/invoice/' + r.id; });
  if ($('#billFixed')) $('#billFixed').onclick = guard(() => invoiceFee(p, g.fixed_remaining));
  $('#main').onclick = guard(async e => { if (e.target.dataset.del) { await del('/time_entries/' + e.target.dataset.del); again(); } });
  $('#delp').onclick = guard(async () => { if (await confirmBox('Delete this project, its tasks and its time entries? You can put it back for 30 days.', 'Delete')) { await del('/projects/' + id); location.hash = '#/projects'; } });
}
async function timeView() {
  const [all0, projects] = await Promise.all([get('/time'), get('/projects')]), all = await listFilter('time', all0);
  const tq = qs().get('q') || '', tp = qs().get('project') || '', tb = qs().get('billed') || '', tf = qs().get('from') || '', tt = qs().get('to') || '';
  const rows = all.filter(t => (!tp || t.project_id == tp) && (!tb || (tb === 'yes') === !!t.billed_invoice_id) && (!tf || t.date >= tf) && (!tt || t.date <= tt) && [t.description, t.project_name, name(t)].join(' ').toLowerCase().includes(tq.toLowerCase()));
  const hrs = rows.reduce((n, t) => n + t.hours, 0);
  view(`<div class="bar"><h1 class="grow">Time</h1><form class="invfilt" id="timeFilt"><input type="search" name="q" placeholder="Search description, client, project…" aria-label="Search time" value="${esc(tq)}"><details class="menu filtmenu"><summary class="btn">Filter${[tp, tb, tf || tt].filter(Boolean).length ? ` <span class="fcount">${[tp, tb, tf || tt].filter(Boolean).length}</span>` : ''}</summary><div class="pop"><div class="field"><label>Project</label><select name="project" aria-label="Project"><option value="">All projects</option>${projects.map(p => `<option value="${p.id}" ${p.id == tp ? 'selected' : ''}>${esc(name(p))} — ${esc(p.name)}</option>`).join('')}</select></div><div class="field"><label>Billed</label><select name="billed" aria-label="Billed"><option value="">Billed and unbilled</option><option value="no" ${tb === 'no' ? 'selected' : ''}>Unbilled only</option><option value="yes" ${tb === 'yes' ? 'selected' : ''}>Billed only</option></select></div><div class="field"><label>Between</label><div class="frange"><input type="date" name="from" aria-label="From date" value="${esc(tf)}"><span>and</span><input type="date" name="to" aria-label="To date" value="${esc(tt)}"></div></div><div class="factions"><button class="btn" type="button" id="timeClear">Clear filters</button></div></div></details></form><a class="btn" href="#/time/capture" id="toLog" data-keep>Time to log</a><a class="btn" href="/api/export/time.csv">Export CSV</a><button class="btn primary" id="log">+ Log time</button></div>
  ${rows.length ? `<p class="muted">${plural(rows.length, 'entry', 'entries')} · ${Math.round(hrs * 100) / 100} hours${rows.length !== all.length ? ' (filtered)' : ''}</p><table><thead><tr><th>Date</th><th>Client / project</th><th>Description</th><th class="r">Hours</th><th>Billed</th></tr></thead><tbody>${rows.map(t => `<tr><td>${fdate(t.date, S.default_locale)}</td><td>${esc(name(t))} / <a href="#/project/${t.project_id}">${esc(t.project_name)}</a></td><td>${esc(t.description)}</td><td class="r">${t.hours}</td><td>${t.billed_invoice_id ? 'yes' : '—'}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">${all.length ? 'No time entries match' : 'No time logged yet'}</div>`}`);
  { const mk = today().slice(0, 7), mh = rows.filter(t => t.date.startsWith(mk)).reduce((n, t) => n + t.hours, 0), ub = rows.filter(t => !t.billed_invoice_id).reduce((n, t) => n + t.hours, 0), r1 = n => Math.round(n * 10) / 10; subline([rows.length && r1(mh) + ' hours this month', ub > 0 && r1(ub) + ' not yet billed']); }
  { const f = $('#timeFilt'), go = () => { const p = new URLSearchParams(new FormData(f)); for (const [k, v] of [...p]) if (!v) p.delete(k); location.hash = '#/time' + (p.toString() ? '?' + p : ''); }; f.onsubmit = e => { e.preventDefault(); go(); }; f.onchange = go; $('#timeClear').onclick = () => location.hash = '#/time'; }
  $('#log').onclick = guard(async () => { if (await logAny()) timeView(); });
  get('/time/suggestions').then(r => { const b = $('#toLog'); if (b && r.items.length) b.textContent = `Time to log (${r.items.length})`; }).catch(() => { });   // meetings and emails waiting to be logged
}

/* ---------- preview a draft before it goes out ---------- */
const pvSmall = () => matchMedia('(max-width:700px)').matches;   // phones: PDFs don't display well in a frame, so use a new tab
let pvWin = null;                                                   // tab opened up front on phones (it must open on the tap itself)
function previewDoc(kind, id, token, onSend) {
  const pdf = `/api/${kind}s/${id}/pdf`, page = (kind === 'invoice' ? '/pay/' : '/quote/') + token;
  if (pvWin && !pvWin.closed) { pvWin.location = pdf; pvWin = null; return; }
  if (pvSmall()) { window.open(pdf, '_blank'); return; }
  const root = $('#modalRoot'), back = document.createElement('div');
  back.className = 'back pvback';
  back.innerHTML = `<div class="pv" role="dialog" aria-label="Preview"><div class="pvbar"><div class="seg" role="tablist"><button type="button" class="on" data-pv="pdf" role="tab" aria-selected="true">PDF</button><button type="button" data-pv="page" role="tab" aria-selected="false">Client page</button></div>
    <span class="muted grow">This is what your client will get. Opening it here doesn't count as them viewing it.</span>
    <a class="btn" id="pvOpen" href="${pdf}" target="_blank" rel="noopener">Open in new tab</a>${onSend ? `<button class="btn primary" id="pvSend">Send ${kind}</button>` : ''}<button class="btn" data-x>Close</button></div>
    <iframe class="pvframe" src="${pdf}" title="Preview"></iframe></div>`;
  root.appendChild(back);
  const fr = back.querySelector('iframe'), close = () => back.remove();
  back.querySelector('[data-x]').onclick = close;
  back.onclick = e => { if (e.target === back) close(); };
  back.querySelectorAll('[data-pv]').forEach(b => b.onclick = () => {
    back.querySelectorAll('[data-pv]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); });
    const u = b.dataset.pv === 'pdf' ? pdf : page; fr.src = u; $('#pvOpen').href = u;
  });
  if (onSend) $('#pvSend').onclick = () => { close(); onSend(); };
}

/* ---------- invoices ---------- */
/* ---------- quick invoice (guided) ---------- */
async function quickInvoice(preContact) {
  const [clients, projects] = await Promise.all([get('/contacts?company=0'), can('projects') ? get('/projects?company=0').catch(() => []) : []]);
  const one = await modal('New invoice · 1 of 2 · Who is it for?', [
    { name: 'contact_id', label: 'Client', type: 'select', options: [['', '— choose a client —'], ...clients.map(c => [c.id, clientLabel(c)])] },
    { name: 'new_client', label: '…or a new client (type the name)' }], { contact_id: preContact || '' }, { submit: 'Next' });
  if (!one) return;
  let cid = +one.contact_id;
  const nn = (one.new_client || '').trim();
  if (!cid && nn) { const m = clients.find(c => clientLabel(c).toLowerCase() === nn.toLowerCase() || c.name.toLowerCase() === nn.toLowerCase()); cid = m ? m.id : (await post('/contacts', { name: nn, company_id: scopeId() || COS[0].id, country: S.default_country, currency: S.default_currency, locale: S.default_locale, rate: Math.round(+S.default_rate || 0), status: 'client' })).id; }
  if (!cid) return toast('Choose a client or type a new one', true);
  const c = clients.find(x => x.id === cid) || await get('/contacts/' + cid);
  const billable = projects.filter(p => p.contact_id === cid && p.unbilled_hours > 0);
  const opts = [...billable.map(p => ['time:' + p.id, `Unbilled time — ${p.name} (${+p.unbilled_hours.toFixed(2)} h)`]), ['line', 'One line item (fill in below)']];
  const two = await modal(`New invoice · 2 of 2 · What are you billing ${clientLabel(c)} for?`, [
    { name: 'what', label: 'Bill', type: 'select', options: opts },
    { name: 'description', label: 'Description (for a single line item)' },
    { name: 'amount', label: `Amount in ${c.currency || 'USD'} (for a single line item)`, type: 'money' }], { what: opts[0][0] }, { submit: 'Create draft invoice' });
  if (!two) return;
  let id;
  if (two.what.startsWith('time:')) id = (await post(`/projects/${two.what.slice(5)}/bill-time`)).id;
  else {
    if (!two.description.trim() || !(two.amount > 0)) return toast('Add a description and an amount', true);
    id = (await post('/invoices', { contact_id: cid, items: [{ description: two.description.trim(), qty: 1, unit_price: two.amount }] })).id;
  }
  toast('Draft invoice created. Review it, then send.');
  location.hash = '#/invoice/' + id;
}
/* invoice search and filters: search box, a Filters menu (company, currency, issued between with quick ranges, total between),
   and the active filters as tags you can remove one by one */
const DATE_PRESETS = () => {
  const t = today(), y = +t.slice(0, 4), m = +t.slice(5, 7), iso = d => d.toISOString().slice(0, 10), D = (yy, mm, dd) => new Date(Date.UTC(yy, mm, dd));
  const q0 = Math.floor((m - 1) / 3) * 3;
  return [['this_month', 'This month', iso(D(y, m - 1, 1)), t], ['last_month', 'Last month', iso(D(y, m - 2, 1)), iso(D(y, m - 1, 0))],
    ['this_quarter', 'This quarter', iso(D(y, q0, 1)), t], ['last_quarter', 'Last quarter', iso(D(y, q0 - 3, 1)), iso(D(y, q0, 0))],
    ['this_year', 'This year', `${y}-01-01`, t], ['last_year', 'Last year', `${y - 1}-01-01`, `${y - 1}-12-31`]];
};
function invFiltHtml(Q) {
  const n = [Q.get('company_id'), Q.get('currency'), Q.get('from') || Q.get('to'), Q.get('min') || Q.get('max'), Q.get('client'), Q.get('paid_from') || Q.get('paid_to'), Q.get('late')].filter(Boolean).length, preset = DATE_PRESETS().find(p => p[2] === Q.get('from') && p[3] === Q.get('to'));
  return `<form class="invfilt" id="invFilt" role="search" aria-label="Search and filter invoices"><input type="search" name="q" placeholder="Search number, client, line items, notes or payment reference…" value="${esc(Q.get('q') || '')}" aria-label="Search invoices">
    <details class="menu filtmenu"><summary class="btn">Filter${n ? ` <span class="fcount">${n}</span>` : ''}</summary><div class="pop">
      ${COS.length > 1 ? `<div class="field"><label>Issued by</label><select name="company_id"><option value="">All companies</option>${COS.map(c => `<option value="${c.id}" ${Q.get('company_id') == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>` : ''}
      <div class="field"><label>Client</label><select name="client"><option value="">Any client</option>${[...(window.CONTACTS || [])].filter(c => !+c.archived || Q.get('client') == c.id).sort((a, b) => name(a).localeCompare(name(b))).map(c => `<option value="${c.id}" ${Q.get('client') == c.id ? 'selected' : ''}>${esc(name(c))}</option>`).join('')}</select></div>
      <div class="field"><label>Currency</label><select name="currency"><option value="">Any currency</option>${CURRENCIES.map(c => `<option ${Q.get('currency') === c ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
      <div class="field"><label>Issued</label><select id="fPreset"><option value="">Any time</option>${DATE_PRESETS().map(p => `<option value="${p[0]}" ${preset && preset[0] === p[0] ? 'selected' : ''}>${p[1]}</option>`).join('')}<option value="custom" ${!preset && (Q.get('from') || Q.get('to')) ? 'selected' : ''}>Between dates…</option></select>
        <div class="frange ${!preset && (Q.get('from') || Q.get('to')) ? '' : 'hidden'}"><input type="date" name="from" value="${esc(Q.get('from') || '')}" aria-label="Issued from"><span>to</span><input type="date" name="to" value="${esc(Q.get('to') || '')}" aria-label="Issued to"></div></div>
      <div class="field"><label>Total between</label><div class="frange"><input type="number" name="min" min="0" step="0.01" placeholder="Min" value="${esc(Q.get('min') || '')}" aria-label="Minimum total"><span>and</span><input type="number" name="max" min="0" step="0.01" placeholder="Max" value="${esc(Q.get('max') || '')}" aria-label="Maximum total"></div></div>
      <div class="field"><label>Paid between</label><div class="frange"><input type="date" name="paid_from" value="${esc(Q.get('paid_from') || '')}" aria-label="Paid from"><span>and</span><input type="date" name="paid_to" value="${esc(Q.get('paid_to') || '')}" aria-label="Paid to"></div></div>
      <div class="field"><label>Overdue by more than</label><select name="late"><option value="">Any</option>${[7, 14, 30, 60, 90].map(d => `<option value="${d}" ${Q.get('late') == d ? 'selected' : ''}>${d} days</option>`).join('')}</select></div>
      <div class="factions"><button class="btn primary" type="submit">Apply</button>${n ? '<button class="btn" type="button" id="invClr">Clear filters</button>' : ''}</div>
    </div></details></form>`;
}
function invFiltTags(Q) {
  const co = Q.get('company_id') && COS.find(c => c.id == Q.get('company_id')), preset = DATE_PRESETS().find(p => p[2] === Q.get('from') && p[3] === Q.get('to'));
  const tags = [Q.get('q') && ['q', `Search: “${Q.get('q')}”`], co && ['company_id', co.name], Q.get('currency') && ['currency', Q.get('currency')],
    (Q.get('from') || Q.get('to')) && ['from,to', 'Issued ' + (preset ? preset[1].toLowerCase() : [Q.get('from') && fdate(Q.get('from')), Q.get('to') && fdate(Q.get('to'))].filter(Boolean).join(' – '))],
    (Q.get('min') || Q.get('max')) && ['min,max', 'Total ' + [Q.get('min') || '0', Q.get('max') || '…'].join(' – ')],
    Q.get('client') && ['client', 'Client: ' + name((window.CONTACTS || []).find(c => c.id == Q.get('client')) || { name: '#' + Q.get('client') })],
    (Q.get('paid_from') || Q.get('paid_to')) && ['paid_from,paid_to', 'Paid ' + [Q.get('paid_from') && fdate(Q.get('paid_from')), Q.get('paid_to') && fdate(Q.get('paid_to'))].filter(Boolean).join(' – ')],
    Q.get('late') && ['late', `Overdue more than ${Q.get('late')} days`]].filter(Boolean);
  return tags.length ? `<div class="ftags" aria-label="Active filters">${tags.map(([k, l]) => `<button type="button" class="ftag" data-rmf="${k}" aria-label="Remove filter ${esc(l)}">${esc(l)} <span aria-hidden="true">×</span></button>`).join('')}</div>` : '';
}
function wireInvFilt(st) {
  const f = $('#invFilt'); if (!f) return;
  const go = p => { if (st) p.set('status', st); else p.delete('status'); location.hash = '#/invoices' + ([...p].length ? '?' + p : ''); };
  f.onsubmit = e => { e.preventDefault(); const p = new URLSearchParams(); new FormData(f).forEach((v, k) => { if (String(v).trim()) p.set(k, String(v).trim()); }); go(p); };
  f.querySelector('input[name=q]').addEventListener('search', () => f.requestSubmit());
  const pr = f.querySelector('#fPreset');
  pr.onchange = () => { const p = DATE_PRESETS().find(x => x[0] === pr.value), box = pr.nextElementSibling; box.classList.toggle('hidden', pr.value !== 'custom'); f.elements.from.value = p ? p[2] : ''; f.elements.to.value = p ? p[3] : ''; };
  if ($('#invClr')) $('#invClr').onclick = () => { const q = f.elements.q.value.trim(); go(new URLSearchParams(q ? { q } : {})); };
  document.querySelectorAll('[data-rmf]').forEach(b => b.onclick = () => { const p = new URLSearchParams(location.hash.split('?')[1] || ''); b.dataset.rmf.split(',').forEach(k => p.delete(k)); p.delete('status'); go(p); });
}
async function invoicesView() {
  const Q = qs(), st = Q.get('status') || '', FK = ['q', 'from', 'to', 'min', 'max', 'company_id', 'currency', 'client', 'paid_from', 'paid_to', 'late'];
  const fp = new URLSearchParams(); if (st) fp.set('status', st); for (const k of FK) if (Q.get(k)) fp.set(k, Q.get(k));
  const f0 = new URLSearchParams(fp); f0.delete('status');       // every status comes back, so each tab can show how many it holds
  const [rows0, people] = await Promise.all([get('/invoices' + (f0.toString() ? '?' + f0 : '')), can('contacts') ? get('/contacts').catch(() => []) : []]);
  const every = await listFilter('invoices', rows0), rows = st ? every.filter(i => i.display_status === st) : every;
  window.CONTACTS = people;   // for the Client filter
  const filtered = FK.some(k => Q.get(k)), tot = {};
  for (const i of rows) if (i.status === 'sent' || i.status === 'paid') { const t = tot[i.currency] ??= { total: 0, paid: 0, balance: 0, wo: 0, loc: i.locale }; t.total += i.total - (i.credited || 0); t.paid += i.paid - (i.written_off || 0); t.wo += i.written_off || 0; t.balance += i.balance; }   // drafts aren't billed yet; a write-off isn't money received
  const sums = Object.entries(tot).map(([c, t]) => `<div class="stat"><span>${c}</span><b>${money(t.total, c, t.loc)}</b> <span class="muted">billed · ${money(t.paid, c, t.loc)} paid${t.wo ? ` · ${money(t.wo, c, t.loc)} written off` : ''} · ${money(t.balance, c, t.loc)} owing</span></div>`).join('');
  view(`<div class="bar"><h1 class="grow">Invoices</h1>${invPages('#/invoices')}<div class="seg ptabs" id="stSeg" role="group" aria-label="Show invoices">${[['', 'All'], ['draft', 'Draft'], ['sent', 'Sent'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']].map(([k, l]) => `<button data-st="${k}" class="${k === st ? 'on' : ''}" aria-pressed="${k === st}">${l} <span class="muted">${k ? every.filter(i => i.display_status === k).length : every.length}</span></button>`).join('')}</div>${invFiltHtml(Q)}${can('time') && can('invoices', 'edit') ? '<a class="btn" data-keep href="#/month-end">Month-end billing</a>' : ''}<button class="btn" id="quickInv">Quick invoice</button><details class="menu"><summary class="btn">More</summary><div class="pop">${can('reports') ? '<a href="#/reports/clients">Sales by client report</a><a href="#/reports/payments">Payments received report</a>' : ''}<a href="#/credits">Credit notes</a><a href="/api/export/invoices.csv${fp.toString() ? '?' + fp : ''}">${filtered || st ? 'Export what is shown (CSV)' : 'Export every invoice (CSV)'}</a><button type="button" id="acctExp">Export for your accountant…</button></div></details><a class="btn primary" href="#/invoice/new">+ New invoice</a></div>
  ${invFiltTags(Q)}
  ${rows.length ? `<div class="invsum">${sums}</div>` : ''}<div class="bulk hidden" id="bulk"><b id="bulkN"></b><button class="btn sm" id="bulkMail">Email selected</button><button class="btn sm" id="bulkSent">Mark as sent</button><button class="btn sm" id="bulkClr">Clear</button></div>${invTable(rows, filtered || st ? 'No invoices match. Try clearing a filter.' : 'No invoices yet', can('invoices', 'edit'))}`);
  { const od = rows.filter(i => i.display_status === 'overdue').length, dr = rows.filter(i => i.display_status === 'draft').length, op = rows.filter(i => ['sent', 'overdue'].includes(i.display_status) && i.balance > 0).length; subline([plural(rows.length, 'invoice'), od && od + ' overdue', op && op + ' awaiting payment', dr && plural(dr, 'draft')]); }
  document.querySelectorAll('#stSeg button').forEach(b => b.onclick = () => { const p = new URLSearchParams(location.hash.split('?')[1] || ''); p.delete('status'); if (b.dataset.st) p.set('status', b.dataset.st); location.hash = '#/invoices' + ([...p].length ? '?' + p : ''); });
  docSave.offer('invoice'); wireInvFilt(st);
  $('#quickInv').onclick = guard(() => quickInvoice());
  $('#acctExp').onclick = guard(accountantExport);
  const picks = () => [...document.querySelectorAll('.pick:checked')].map(x => +x.value);
  const upd = () => { const n = picks().length; $('#bulk').classList.toggle('hidden', !n); $('#bulkN').textContent = n + ' selected'; };
  $('#main').addEventListener('change', e => { if (e.target.id === 'pickAll') document.querySelectorAll('.pick').forEach(x => x.checked = e.target.checked); if (e.target.id === 'pickAll' || e.target.classList.contains('pick')) upd(); });
  $('#bulkClr').onclick = () => { document.querySelectorAll('.pick,#pickAll').forEach(x => x.checked = false); upd(); };
  const bulk = action => guard(async () => {
    const ids = picks(); if (!ids.length) return;
    if (!await modal(action === 'email' ? `Email ${ids.length} invoice${ids.length > 1 ? 's' : ''} to their clients?` : `Mark ${ids.length} as sent?`, [{ type: 'note', html: action === 'email' ? 'Each client gets their invoice (PDF attached) using your normal email template. Paid, void and clients without an email address are skipped.' : 'Only drafts are changed. Nothing is emailed.' }], {}, { submit: action === 'email' ? 'Send' : 'Mark as sent' })) return;
    const r = await post('/invoices/bulk', { action, ids });
    toast(`${r.sent} ${action === 'email' ? 'emailed' : 'marked as sent'}${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}`, !r.sent && !!r.skipped.length);
    if (r.skipped.length) await modal('Skipped', [{ type: 'note', html: r.skipped.map(k => `<div><b>${esc(k.number)}</b> — ${esc(k.reason)}</div>`).join('') }], {}, { submit: 'OK' });
    invoicesView();
  });
  const byId = new Map(rows.map(i => [i.id, i]));
  $('#main').addEventListener('click', guard(async e => {
    const x = e.target.closest('[data-ia]'); if (!x) return; const i = byId.get(+x.closest('[data-href]').dataset.href.split('/').pop()), a = x.dataset.ia, y = scrollY; let done = false;
    if (a === 'link') { await navigator.clipboard.writeText(`${S.base_url || location.origin}/pay/${i.token}`); return toast('Link copied'); }
    if (a === 'copy') { const r = await post(`/invoices/${i.id}/duplicate`); toast('Copied to a new draft'); location.hash = '#/invoice/' + r.id; return; }
    if (a === 'pay') done = await receivePayment(i.contact_id, { invoiceId: i.id, currency: i.currency, receiptsOn: (await get('/invoices/' + i.id)).receipts_on });
    if (a === 'remind') { done = await mailInvoice(i.id, 'reminder'); if (done) toast('Reminder sent'); }
    if (done) { await invoicesView(); requestAnimationFrame(() => scrollTo(0, y)); }
  }), { signal: viewAbort.signal });
  $('#bulkMail').onclick = bulk('email'); $('#bulkSent').onclick = bulk('mark_sent');
}
document.addEventListener('input', e => { const t = e.target; if (t.matches && t.matches('textarea.n')) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, 200) + 'px'; } });
// optional notes under a line item: what was done, dates, references
/* discounts and per-line tax (same sums as the server's docTotals in db.js) */
const discStr = (pct, amt) => +pct ? +pct + '%' : +amt ? major(amt) : '';
const parseDisc = v => { v = String(v || '').trim(); if (!v) return { pct: 0, amt: 0 }; if (v.endsWith('%')) return { pct: Math.min(100, Math.max(0, parseFloat(v) || 0)), amt: 0 }; return { pct: 0, amt: Math.max(0, toMinor(v)) }; };
const lineNetJS = it => { const a = lineAmt(it.qty, it.unit_price); if (a <= 0) return a; const d = +it.disc_pct ? rnd(a * it.disc_pct / 100) : Math.round(+it.disc_amt || 0); return a - Math.min(Math.max(d, 0), a); };
const docTotalsJS = (items, dpct, damt, rate) => {
  const sub = items.reduce((n, i) => n + lineNetJS(i), 0), taxable = items.filter(i => !i.notax).reduce((n, i) => n + lineNetJS(i), 0);
  const discount = sub <= 0 ? 0 : Math.min(+dpct ? rnd(sub * dpct / 100) : Math.max(0, damt || 0), sub), base = sub > 0 ? taxable - rnd(taxable * discount / sub) : taxable, tax = rnd(base * (rate || 0) / 100);
  return { sub, discount, tax, total: sub - discount + tax };
};
const readLineOpts = tr => { const d = parseDisc(tr.querySelector('.ld')?.value); return { disc_pct: d.pct, disc_amt: d.amt, notax: !!tr.querySelector('.tx') && !tr.querySelector('.tx').checked }; };
// a line's note and discount stay out of the way until they are used: an empty box is hidden (style.css) and these two buttons bring it back
const lineOpts = it => `<div class="lineopts"><input class="ld" value="${esc(discStr(it.disc_pct, it.disc_amt))}" placeholder="10% or 50" title="A discount on this line: an amount, or a percentage such as 10%" aria-label="Discount on this line (amount or %)"><span class="ldl muted">off this line</span><button type="button" class="linkb" data-reveal="n">+ Note</button><button type="button" class="linkb" data-reveal="ld">+ Discount</button><button type="button" class="linkb" data-reveal="dt">+ Date</button><input type="date" class="dt${it.line_date ? ' open' : ''}" value="${esc(it.line_date || '')}" title="The date of this work. Your client sees a Date column when any line has one" aria-label="Date of this line"><button type="button" class="linkb" data-star title="Save this line to Products &amp; services">★ Save item</button><label class="lt"><input type="checkbox" class="tx" ${+it.notax ? '' : 'checked'}> Taxed</label></div>`;
document.addEventListener('click', e => { const b = e.target.closest('[data-reveal]'); if (!b) return; const x = b.closest('td').querySelector('.' + b.dataset.reveal); x.classList.add('open'); x.focus(); });
const totalsHtml = (t, rate, label, cur, L, dpct) => `${t.discount || rate ? `<div><span>Subtotal</span><span>${money(t.sub, cur, L)}</span></div>` : ''}${t.discount ? `<div><span>Discount${+dpct ? ` (${+dpct}%)` : ''}</span><span>−${money(t.discount, cur, L)}</span></div>` : ''}${rate ? `<div><span>${esc(label)} (${rate}%)</span><span>${money(t.tax, cur, L)}</span></div>` : ''}<div class="big"><span>Total</span><span>${money(t.total, cur, L)}</span></div>`;
const discField = (d, kind) => `<div class="field docdisc"><label for="f_disc">Discount on the whole ${kind}</label><input id="f_disc" value="${esc(discStr(d.discount_pct, d.discount_amt))}" placeholder="None — or e.g. 10% or 50"></div>`;
// a credit for everything on an invoice: its lines after their discounts, with any whole-invoice discount shared across them (a credit note has no discount of its own)
const creditAll = inv0 => {
  const inv = { ...inv0, items: inv0.items.filter(i => !i.kind) };      // headings are not credited
  const hasDisc = inv.discount || inv.items.some(i => +i.disc_pct || +i.disc_amt);
  if (!hasDisc) return inv.items.map(i => ({ description: i.description, details: i.details, qty: i.qty, unit_price: i.unit_price, notax: !!+i.notax }));
  const nets = inv.items.map(lineNetJS), sub = nets.reduce((a, b) => a + b, 0); let left = inv.discount || 0;
  const out = inv.items.map((i, k) => { const share = k === inv.items.length - 1 ? left : sub ? Math.round((inv.discount || 0) * nets[k] / sub) : 0; left -= share; return { description: i.description, details: i.details, qty: 1, unit_price: nets[k] - share, notax: !!+i.notax }; }).filter(i => i.unit_price > 0);
  for (let n = 0, max = inv.total - (inv.credited || 0); n < 5 && out.length && docTotalsJS(out, 0, 0, +inv.tax_rate).total > max; n++) out.at(-1).unit_price--;   // rounding never takes it past what is owed
  return out;
};
const lineNote = it => `<textarea data-fmt class="n\" rows="${Math.min(6, Math.max(2, String(it.details || '').split('\n').length))}" maxlength="2000" placeholder="What was done (your client sees this)" aria-label="Notes for this line">${esc(it.details || '')}</textarea>${lineOpts(it)}`;
// a copy of a line goes straight below it, ready to edit. An expense is billed once, so a copy of its line is an ordinary one
const dupLine = (items, i) => { const { expense_id, ...copy } = items[i]; void expense_id; items.splice(i + 1, 0, copy); };
// one line of an invoice or quote being edited: an ordinary line, or a heading (kind 'head', or 'section' when its lines get a subtotal)
const lineRow = (it, i, n, off) => {
  const b = (at, sym, title, dis) => `<button type="button" class="btn sm ghost" ${at}="${i}" title="${title}" aria-label="${title}" ${dis ? 'disabled' : ''}>${sym}</button>`, what = it.kind ? 'heading' : 'line';
  const acts = `<td class="lineact">${off ? '' : b('data-up', '↑', `Move this ${what} up`, !i) + b('data-down', '↓', `Move this ${what} down`, i === n - 1) + (it.kind ? '' : b('data-duprow', '⧉', 'Duplicate this line')) + b('data-rm', '✕', `Remove this ${what}`)}</td>`;
  return it.kind ? `<tr class="hrow"><td colspan="3"><div class="hline"><input class="d hd" maxlength="200" value="${esc(it.description)}" placeholder="Heading, such as Support" aria-label="Heading"><label><input type="checkbox" class="sec" ${it.kind === 'section' ? 'checked' : ''}> Subtotal</label></div></td><td class="r a"></td>${acts}</tr>`
    : `<tr data-exp="${it.expense_id || ''}"><td><input class="d" aria-label="Line description" value="${esc(it.description)}">${lineNote(it)}</td><td><input class="q" type="number" step="0.01" value="${it.qty}" aria-label="Quantity"></td><td><input class="p" value="${major(it.unit_price)}" aria-label="Unit price"></td><td class="r a"></td>${acts}</tr>`;
};
const readLines = () => [...document.querySelectorAll('#rows tr')].map(tr => tr.classList.contains('hrow') ? { kind: tr.querySelector('.sec').checked ? 'section' : 'head', description: tr.querySelector('.d').value, qty: 0, unit_price: 0 }
  : { description: tr.querySelector('.d').value, qty: +tr.querySelector('.q').value || 0, details: tr.querySelector('.n').value, unit_price: toMinor(tr.querySelector('.p').value), line_date: tr.querySelector('.dt').value, ...readLineOpts(tr), ...(+tr.dataset.exp ? { expense_id: +tr.dataset.exp } : {}) });
// amounts down the right: each line's own, and beside a heading what its lines come to
const lineAmounts = (items, cur, L) => document.querySelectorAll('#rows tr').forEach((tr, i) => {
  let v = lineNetJS(items[i]); if (items[i].kind) { v = 0; for (let k = i + 1; k < items.length && !items[k].kind; k++) v += lineNetJS(items[k]); }
  tr.querySelector('.a').textContent = items[i].kind === 'head' ? '' : money(v, cur, L);
});
const newLine = items => ({ description: '', details: '', qty: 1, unit_price: items.findLast(x => !x.kind)?.unit_price || 0 });
// the buttons beside a line; true when one was used. sync() first, so nothing typed is lost
function lineClick(t, sync, items, render) {
  const d = t.dataset, go = d.up !== undefined ? -1 : d.down !== undefined ? 1 : 0;
  if (go) { const i = +(d.up ?? d.down), j = i + go; sync(); const L = items(); [L[i], L[j]] = [L[j], L[i]]; render(); const at = document.querySelectorAll('#rows tr')[j], b = at?.querySelector(go < 0 ? '[data-up]' : '[data-down]'); (b?.disabled ? at.querySelector(go < 0 ? '[data-down]' : '[data-up]') : b)?.focus(); return true; }
  if (d.duprow !== undefined) { const i = +d.duprow; sync(); dupLine(items(), i); render(); focusLine(i + 1); return true; }
  if (d.rm !== undefined) { sync(); items().splice(+d.rm, 1); if (!items().length) items().push({ description: '', qty: 1, unit_price: 0 }); render(); return true; }
  return false;
}
function addButtons(sync, items, render) {
  $('#addrow') && ($('#addrow').onclick = () => { sync(); items().push(newLine(items())); render(); focusLine(items().length - 1); });
  $('#addhead') && ($('#addhead').onclick = () => {      // above an empty last line, where there is one, so the heading has something under it
    sync(); const L = items(), z = L.at(-1), i = z && !z.kind && !z.description && !z.details && !z.expense_id ? L.length - 1 : L.length;
    L.splice(i, 0, { kind: 'section', description: '', qty: 0, unit_price: 0 }); if (i === L.length - 1) L.push(newLine(L)); render(); focusLine(i);
  });
}
const focusLine = i => { const d = document.querySelectorAll('#rows .d')[i]; if (d) { d.focus(); d.setSelectionRange(d.value.length, d.value.length); } };
const projShown = d => { try { return !!JSON.parse(coOf(d.company_id).invoice_layout || '{}').show_project; } catch { return false; } };      // a switch in each company's invoice layout
const cOf0 = (list, id) => list.find(c => c.id == id);
const termsFor = (c, co) => c.terms_days ?? (co || coOf(c.company_id)).default_terms_days ?? 30;
/* A new invoice or quote starts by choosing who it is for (nothing is picked for you, so nobody gets billed by accident).
   Type to filter; ↑/↓ and Enter to choose. Before you type, the people you billed most recently come first. */
// what the next number will look like, e.g. INV-001042 (the server makes the final choice when the document is saved)
const docNo = (prefix, n, digits) => (prefix || '') + String(n || 1).padStart(Math.max(0, Math.min(12, +digits || 0)), '0');
const numField = (doc, kind, co, editable) => editable
  ? `<div class="field"><label for="f_num">${kind} number</label><input id="f_num" value="${doc.id ? esc(doc.number) : ''}" placeholder="${doc.id ? '' : esc(docNo(kind === 'Invoice' ? co.invoice_prefix : co.quote_prefix || 'Q-', kind === 'Invoice' ? co.next_invoice_number : co.next_quote_number, co.number_digits))}" title="${doc.id ? 'Can be changed until it is sent' : 'Leave blank for the next number, or type your own'}" maxlength="40" autocomplete="off"></div>`
  : '';
async function pickClient(kind, contacts) {
  const rec = kind === 'recurring', what = kind === 'quote' ? 'quote' : 'invoice', page = rec ? 'recurring' : what, rank = c => c.status === 'client' ? 0 : c.status === 'lead' ? 1 : 2;
  const all = contacts.filter(c => !+c.archived).sort((a, b) => rank(a) - rank(b) || clientLabel(a).localeCompare(clientLabel(b)));
  let recent = [];
  try { const docs = await get(`/${what}s?company=0`, true), seen = new Set(); for (const d of docs.sort((x, y) => String(y.issue_date).localeCompare(String(x.issue_date)) || y.id - x.id)) { if (seen.size >= 5) break; if (!seen.has(d.contact_id)) { const c = contacts.find(x => x.id === d.contact_id); if (c) { seen.add(c.id); recent.push(c); } } } } catch { recent = []; }
  const item = (c, grp) => `<a role="option" data-g="${grp}" href="#/${page}/new?contact=${c.id}" data-s="${esc((clientLabel(c) + ' ' + (c.email || '')).toLowerCase())}"><b>${esc(clientLabel(c))}</b><span class="muted">${esc([c.email, c.currency, c.status].filter(Boolean).join(' · '))}</span></a>`;
  view(`<div class="bar"><h1 class="grow">New ${rec ? 'recurring invoice' : what}</h1><a class="btn" href="#/${rec ? page : what + 's'}">Cancel</a></div>
  <div class="card pickc-card"><h3>Who is this ${what} for?</h3>
  <input id="pcq" type="search" placeholder="Type a name, organization or email…" aria-label="Search clients" aria-controls="pclist" autocomplete="off">
  <div class="pclist" id="pclist" role="listbox" aria-label="Clients">${recent.length ? `<div class="pcg" data-gh="r">Recent</div>${recent.map(c => item(c, 'r')).join('')}<div class="pcg" data-gh="a">Everyone</div>` : ''}${all.map(c => item(c, 'a')).join('')}</div>
  <p class="muted" id="pcnone" hidden>No one matches. <a href="#/contacts?tab=people">Add them in Contacts</a> first.</p></div>`);
  if (!rec) docSave.offer(kind);
  const q = $('#pcq'), links = () => [...document.querySelectorAll('#pclist a')].filter(x => !x.hidden);
  let at = 0;
  const mark = () => { const v = links(); at = Math.max(0, Math.min(at, v.length - 1)); document.querySelectorAll('#pclist a').forEach(x => x.classList.remove('on')); if (v[at]) { v[at].classList.add('on'); v[at].scrollIntoView({ block: 'nearest' }); } };
  const filter = () => {
    const t = q.value.trim().toLowerCase(), seen = new Set();
    document.querySelectorAll('#pclist a').forEach(x => { const id = x.getAttribute('href'); const on = t ? x.dataset.s.includes(t) && x.dataset.g === 'a' && !seen.has(id) : true; if (on) seen.add(id); x.hidden = !on; });
    document.querySelectorAll('#pclist .pcg').forEach(h => { h.hidden = !!t; });
    $('#pcnone').hidden = links().length > 0; at = 0; mark();
  };
  q.oninput = filter;
  q.onkeydown = e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); at += e.key === 'ArrowDown' ? 1 : -1; mark(); }
    else if (e.key === 'Enter') { const a = links()[at]; if (a) { e.preventDefault(); location.hash = a.getAttribute('href'); } }
  };
  q.focus(); mark();
}
/* live preview beside the invoice editor (wide screens): the PDF as it stands, redrawn a moment after you stop typing */
let lpvTimer = 0, lpvUrl = '';
function livePreview(getBody) {
  document.querySelector('#livepv')?.remove(); document.body.classList.remove('withlpv');
  if (!matchMedia('(min-width:1360px)').matches) return;
  const bar = $('#main > .bar'); if (!bar) return;
  const on = getPref('livePreview', '0') === '1';
  const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn' + (on ? ' on' : ''); btn.id = 'lpvToggle'; btn.setAttribute('aria-pressed', String(on)); btn.textContent = on ? 'Hide preview' : 'Preview';
  btn.onclick = () => { setPref('livePreview', on ? '0' : '1'); livePreview(getBody); };
  bar.querySelector('#lpvToggle')?.remove(); bar.insertBefore(btn, bar.querySelector(':scope > h1').nextSibling);
  if (!on) return;
  document.body.classList.add('withlpv');
  const box = document.createElement('aside'); box.id = 'livepv'; box.setAttribute('aria-label', 'Live preview');
  box.innerHTML = `<div class="lpvbar"><b>Preview</b><span class="muted" id="lpvState">Updating…</span>
    <span class="lpvzoom" role="group" aria-label="Zoom"><button type="button" class="btn sm" data-z="-1" aria-label="Zoom out">−</button><button type="button" class="btn sm lpvpct" data-z="0" title="Fit to width"></button><button type="button" class="btn sm" data-z="1" aria-label="Zoom in">+</button><button type="button" class="btn sm" id="lpvOpen" title="Open the preview full size in a new tab">Open</button></span></div>
    <div class="lpvwrap"><iframe title="Invoice preview"></iframe></div>`;
  document.getElementById('pane').append(box);
  const fr = box.querySelector('iframe'), state = box.querySelector('#lpvState'), pct = box.querySelector('.lpvpct');
  // resize by dragging the left edge (or arrow keys on it); the width is remembered, double-click resets it
  const grip = document.createElement('div'); grip.className = 'lpvgrip'; grip.tabIndex = 0; grip.setAttribute('role', 'separator'); grip.setAttribute('aria-orientation', 'vertical'); grip.setAttribute('aria-label', 'Resize preview'); grip.title = 'Drag to resize · double-click to reset'; box.prepend(grip);
  const setW = w => { if (!w) { document.body.style.removeProperty('--lpvw'); setPref('lpvWidth', ''); return; }
    const side = document.getElementById('nav')?.getBoundingClientRect().right || 250;   // keep the form at least 500px wide
    w = Math.round(Math.max(320, Math.min(innerWidth - side - 500, w))); document.body.style.setProperty('--lpvw', w + 'px'); setPref('lpvWidth', String(w)); };
  if (+getPref('lpvWidth', '')) setW(+getPref('lpvWidth', ''));
  grip.onpointerdown = e => { e.preventDefault(); grip.setPointerCapture(e.pointerId); document.body.classList.add('lpvdrag');
    grip.onpointermove = ev => setW(innerWidth - ev.clientX);
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; document.body.classList.remove('lpvdrag'); }; };
  grip.ondblclick = () => setW(0);
  grip.onkeydown = e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); setW(box.offsetWidth + (e.key === 'ArrowLeft' ? 40 : -40)); } };
  // zoom: the frame is made wider than the panel (the viewer fits the page to the frame's width) and the panel scrolls sideways; works in every browser
  const STEPS = [100, 125, 150, 200, 300];
  const zoomTo = z => { z = STEPS.includes(z) ? z : 100; setPref('lpvZoom', String(z)); fr.style.width = z + '%'; pct.textContent = z === 100 ? 'Fit' : z + '%';
    box.querySelector('[data-z="-1"]').disabled = z === STEPS[0]; box.querySelector('[data-z="1"]').disabled = z === STEPS.at(-1); };
  zoomTo(+getPref('lpvZoom', '100'));
  box.querySelector('.lpvzoom').onclick = e => { const b = e.target.closest('[data-z]'); if (!b) return; const cur = STEPS.indexOf(+getPref('lpvZoom', '100')), d = +b.dataset.z;
    zoomTo(d ? STEPS[Math.max(0, Math.min(STEPS.length - 1, cur + d))] : 100); };
  box.querySelector('#lpvOpen').onclick = () => { if (lpvUrl) window.open(lpvUrl, '_blank', 'noopener'); };
  const draw = async () => {
    lpvTimer = 0; if (!box.isConnected) return;
    state.textContent = 'Updating…';
    try {
      const r = await fetch('/api/invoices/preview.pdf', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(getBody()) });
      if (!r.ok) { const j = await r.json().catch(() => ({})); state.textContent = j.error || 'Could not draw the preview'; return; }
      const url = URL.createObjectURL(await r.blob()); fr.src = url + '#toolbar=0&view=FitH'; if (lpvUrl) URL.revokeObjectURL(lpvUrl); lpvUrl = url;
      state.textContent = 'Up to date';
    } catch { state.textContent = 'Could not draw the preview'; }
  };
  const soon = () => { clearTimeout(lpvTimer); lpvTimer = setTimeout(draw, 800); state.textContent = 'Changes not shown yet…'; };
  const m = $('#main'), sig = { signal: viewAbort.signal }; m.addEventListener('input', soon, sig); m.addEventListener('change', soon, sig); m.addEventListener('click', e => { if (e.target.closest('[data-rm],[data-addm],#addrow,.lineact')) soon(); }, sig);
  window.addEventListener('hashchange', () => { box.remove(); document.body.classList.remove('withlpv', 'lpvdrag'); }, { once: true });
  draw();
}

/* ---------- Receive payment: one payment split across a client's open invoices (oldest first), anything left kept as credit ---------- */
async function receivePayment(contactId, { invoiceId = 0, currency = '', email = '', receiptsOn = true } = {}) {
  let d = await get(`/payments/open/${contactId}${currency ? '?currency=' + currency : ''}`);
  const root = $('#modalRoot'), cur = () => d.currency;
  return new Promise(resolve => {
    const order = () => invoiceId ? [...d.invoices.filter(i => i.id === invoiceId), ...d.invoices.filter(i => i.id !== invoiceId)] : d.invoices;
    const draw = (amt = '') => {
      const L = appLocale(), m = v => money(v, cur(), L);
      root.innerHTML = `<div class="back"><form class="modal recv" novalidate><h3>Receive payment</h3>
        <div class="two"><div class="field"><label>Amount received</label><div class="curin"><input name="amount" inputmode="decimal" value="${esc(amt)}" placeholder="0.00" autocomplete="off">${d.currencies.length > 1 ? `<select name="currency" aria-label="Currency">${d.currencies.map(c => `<option ${c === cur() ? 'selected' : ''}>${c}</option>`).join('')}</select>` : `<span class="muted">${cur()}</span>`}</div></div>
          <div class="field"><label>Date received</label><input name="date" type="date" value="${today()}"></div>
          <div class="field"><label>How it was paid</label><select name="method" data-managed="payment_methods">${managedOptions('payment_methods', 'bank')}</select></div>
          <div class="field"><label>Reference <span class="muted">(optional)</span></label><input name="reference" placeholder="e.g. bank ref or check no." autocomplete="off"></div></div>
        ${d.invoices.length ? `<table class="alloc"><thead><tr><th>Invoice</th><th>Due</th><th class="r">Owed</th><th class="r">Pay</th></tr></thead><tbody>${order().map(i => `<tr data-id="${i.id}"><td><b>${esc(i.number)}</b>${i.overdue ? ' <span class="badge overdue">overdue</span>' : ''}</td><td class="muted">${esc(fdate(i.due_date))}</td><td class="r">${m(i.balance)}</td><td class="r"><input class="al" inputmode="decimal" data-max="${i.balance}" aria-label="Amount for ${esc(i.number)}"></td></tr>`).join('')}</tbody></table>`
          : `<p class="muted">Nothing is owed in ${cur()} right now, so the whole payment will be kept as credit.</p>`}
        <div class="recvsum" aria-live="polite"></div>
        <div class="field cb hidden" id="keepRow"><label><input type="checkbox" name="keep" checked> Keep the rest as credit on the client's account</label></div>
        ${email ? `<div class="field cb"><label><input type="checkbox" name="receipt" ${receiptsOn ? 'checked' : ''}> Email a receipt to ${esc(email)}</label></div>` : ''}
        ${d.credit > 0 ? `<p class="muted">The client already has ${m(d.credit)} of credit.</p>` : ''}
        <div class="actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary">Record payment</button></div></form></div>`;
      const f = root.querySelector('form'), als = [...f.querySelectorAll('.al')];
      let touched = false;
      const total = () => toMinor(f.elements.amount.value) || 0;
      const spread = () => { if (touched) return; let left = total(); for (const a of als) { const v = Math.min(left, +a.dataset.max); a.value = v > 0 ? major(v) : ''; left -= Math.max(0, v); } };
      const sum = () => { const used = als.reduce((n, a) => n + (toMinor(a.value) || 0), 0), t = total(), left = t - used, box = f.querySelector('.recvsum');
        $('#keepRow').classList.toggle('hidden', !(left > 0));
        box.className = 'recvsum' + (left < 0 ? ' bad' : '');
        box.innerHTML = !t ? '' : left < 0 ? `The invoice amounts add up to ${m(used)}, more than the ${m(t)} received.` : `<span>On invoices <b>${m(used)}</b></span>${left > 0 ? `<span>Left over <b>${m(left)}</b></span>` : '<span>All of it is on invoices</span>'}`; return { used, t, left }; };
      f.elements.amount.oninput = () => { spread(); sum(); };
      als.forEach(a => a.oninput = () => { touched = true; sum(); });
      if (f.elements.currency) f.elements.currency.onchange = async e => { d = await get(`/payments/open/${contactId}?currency=${e.target.value}`); draw(f.elements.amount.value); };
      wireManaged(f);
      f.querySelector('[data-x]').onclick = () => { root.innerHTML = ''; resolve(null); };
      root.querySelector('.back').onmousedown = e => { if (e.target.classList.contains('back')) { root.innerHTML = ''; resolve(null); } };
      f.onsubmit = guard(async e => {
        e.preventDefault(); const { t, left } = sum();
        if (!(t > 0)) { toast('Enter the amount received', true); return f.elements.amount.focus(); }
        if (left < 0) return toast('The invoice amounts add up to more than the payment', true);
        if (left > 0 && !f.elements.keep.checked) return toast('Put the rest on an invoice, or tick "Keep the rest as credit"', true);
        for (const a of als) if ((toMinor(a.value) || 0) > +a.dataset.max) { a.focus(); return toast('That is more than is owed on the invoice', true); }
        const body = { contact_id: contactId, currency: cur(), amount: t, date: f.elements.date.value, method: f.elements.method.value === '__add__' ? 'bank' : f.elements.method.value, reference: f.elements.reference.value.trim(),
          allocations: als.map(a => ({ invoice_id: +a.closest('tr').dataset.id, amount: toMinor(a.value) || 0 })).filter(a => a.amount > 0), keep_credit: left > 0, receipt: !!f.elements.receipt?.checked };
        const r = await post('/payments/receive', body);
        root.innerHTML = '';
        toast(`Payment recorded${r.credit_added ? `. ${m(r.credit_added)} kept as credit` : ''}${r.receipt ? '. Receipt sent' : r.receipt_error ? '. The receipt could not be sent: ' + r.receipt_error : ''}`, !!r.receipt_error);
        resolve(r);
      });
      (f.elements.amount).focus();
    };
    draw(invoiceId ? major(d.invoices.find(i => i.id === invoiceId)?.balance || 0) : '');
    if (invoiceId) root.querySelector('[name=amount]').dispatchEvent(new Event('input'));
  });
}
// the client's own page inside the CRM, as tall as it needs to be
function fitDoc() {
  const fr = $('#docFrame'), fit = () => { try { const d = fr.contentDocument; if (!d || !d.body) return; fr.style.height = '0'; fr.style.height = d.documentElement.scrollHeight + 'px'; } catch { /* still loading */ } };
  let wide = 0; fr.onload = fit; new ResizeObserver(() => { if (fr.clientWidth !== wide) { wide = fr.clientWidth; fit(); } }).observe(fr);
}
async function invoiceEditor(id) {
  const isNew = id === 'new'; await docSave.settle();
  let editing = false;                       // an invoice that has gone out opens as the finished document; the form is behind Edit
  const [contacts, projects] = await Promise.all([get('/contacts?company=0'), get('/projects?company=0')]);   // all companies, so any invoice can be opened
  if (isNew && contacts.length && !cOf0(contacts, +qs().get('contact'))) return await pickClient('invoice', contacts);
  await loadItems(+qs().get('contact') || (isNew ? 0 : (await get('/invoices/' + id)).contact_id));
  let inv = isNew ? { contact_id: +qs().get('contact') || contacts[0]?.id, project_id: null, issue_date: today(), items: [{ description: '', qty: 1, unit_price: cOf0(contacts, +qs().get('contact') || contacts[0]?.id)?.rate || 0 }], notes: '', status: 'draft', payments: [], balance: 0 } : await get('/invoices/' + id);
  if (!contacts.length) { view('<div class="empty">Add a contact first.</div>'); return; }
  const cOf = cid => contacts.find(c => c.id == cid);
  const taxDefaults = (c, co) => c.country === 'GB' ? { label: co.gb_tax_label, rate: +co.gb_tax_rate } : c.country === 'US' ? { label: co.us_tax_label, rate: +co.us_tax_rate } : { label: 'Tax', rate: 0 };
  if (isNew) {
    const c = cOf(inv.contact_id); inv.company_id = c.company_id || COS[0].id; const co = coOf(inv.company_id), t = taxDefaults(c, co);
    Object.assign(inv, { currency: c.currency, tax_label: t.label, tax_rate: t.rate, due_date: addDays(inv.issue_date, termsFor(c, co)), fx_rate: JSON.parse(S.fx)[c.currency] || 1, locale: c.locale });
  }
  const render = () => {
    const c = cOf(inv.contact_id), L = c.locale, locked = inv.status === 'void';
    const st = inv.display_status, draft = isNew || inv.status === 'draft', voided = inv.status === 'void', paidUp = st === 'paid', late = st === 'overdue', open = !isNew && !draft && !voided && inv.balance > 0;
    const daysLate = late ? Math.max(1, Math.round((Date.parse(today()) - Date.parse(inv.due_date)) / 864e5)) : 0;
    const sched = draft && inv.send_on ? inv.send_on : '';
    const hint = isNew ? 'Fill in the lines, then save. You can send it from the next screen.' : voided ? 'This invoice is void and no longer counts as owed.' : sched ? `Scheduled to email on ${fdate(sched, L)}. It will be dated that day. Changes you save before then go out with it.` : draft ? 'Check the lines, then send it to your client.' : st === 'written_off' ? `Closed. ${money(inv.written_off, inv.currency, L)} was written off as not going to be paid.` : paidUp ? 'Paid in full. Nothing more to do.' : late ? `Overdue by ${daysLate} day${daysLate === 1 ? '' : 's'}. Send a reminder or record a payment.` : inv.paid > 0 ? 'Part paid. Record the rest when it arrives.' : 'Sent. Record the payment when it arrives.';
    const payBtn = primary => `<button class="btn ${primary ? 'primary' : ''}" id="pay">Record payment</button>`;
    const emailed = (inv.events || []).some(e => e.type === 'emailed');
    const main = isNew ? '' : draft ? '<button class="btn primary" id="sendNow">Send invoice</button>' : voided ? '' : late && open ? '<button class="btn primary" id="remind">Send reminder</button>' + payBtn(false) : open ? payBtn(true) + `<button class="btn" id="mailInv">${emailed ? 'Email again' : 'Email invoice'}</button>` : `<button class="btn" id="mailInv">Email invoice</button>`;
    const share = isNew ? '' : `<details class="menu"><summary class="btn">Share</summary><div class="pop"><a href="/pay/${inv.token}" target="_blank">View as your client sees it</a><button type="button" id="copy">Copy pay link</button><a href="/api/invoices/${inv.id}/pdf" target="_blank">Download PDF</a></div></details>`;
    const more = isNew ? '' : `<details class="menu"><summary class="btn" aria-label="More actions">More</summary><div class="pop"><button type="button" id="dup">Duplicate as new draft</button>${can('recurring', 'edit') ? `<a href="#/recurring/new?from=${inv.id}">Repeat this invoice…</a>` : ''}${['sent', 'paid'].includes(inv.status) ? '<button type="button" id="credit">Issue credit note</button>' : ''}${inv.status === 'sent' && inv.balance > 0 ? '<button type="button" id="writeOff">Write off the balance…</button>' : ''}${inv.status !== 'draft' && !voided ? '<button type="button" id="unsend">Move back to draft</button>' : ''}${draft ? '<button type="button" class="dangerItem" id="delinv">Delete draft</button>' : ''}${!draft && !voided ? '<button type="button" class="dangerItem" id="void">Void invoice</button>' : ''}</div></details>`;
    const revEvents = (inv.events || []).filter(e => e.type === 'revised'), revOf = e => (inv.revisions || [])[revEvents.indexOf(e)];
    // the parts both screens share: money in, plan, credit notes, files and history
    const payList = !inv.payments?.length ? '<div class="muted">No payments yet</div>' : `<table><tbody>${inv.payments.map(p => `<tr><td>${esc(fdate(p.date, L))}</td><td>${esc({ credit: 'Credit applied', writeoff: 'Written off', stripe: 'card/bank' }[p.method] || p.method)}</td><td>${esc(p.method === 'stripe' ? 'via Stripe' : /^(manual|credit|writeoff|pay)-/.test(p.reference) ? '' : p.reference)}</td><td class="r">${money(p.amount, inv.currency, L)}</td><td class="r"><span class="link" data-delpay="${p.id}">✕</span></td></tr>`).join('')}</tbody></table>`;
    const planCard = `${(inv.plan || []).length > 1 ? `<section class="card"><h3>Payment plan</h3>${inv.plan.map(p => `<div class="frow"><a href="#/invoice/${p.id}"><b>${esc(p.number)}</b></a><span class="muted">Part ${p.plan_part} of ${p.plan_parts} · dated ${esc(fdate(p.issue_date, L))}${p.id === inv.id ? ' · this invoice' : ''}</span><span class="grow"></span>${badge(p.status)} <b>${money(p.total, inv.currency, L)}</b></div>`).join('')}</section>` : ''}`, notesCredit = `${(inv.credit_notes || []).length ? `<section class="card"><h3>Credit notes</h3>${inv.credit_notes.map(c => `<div class="frow cnrow"><a href="#/credit/${c.id}"><b>${esc(c.number)}</b></a><span class="grow"></span><b>${money(c.total, inv.currency, L)}</b><span class="muted">${esc(fdate(c.date, L))}${c.reason ? ' · ' + esc(c.reason) : ''}</span></div>`).join('')}${inv.balance < 0 ? `<p>The client has paid ${money(-inv.balance, inv.currency, L)} more than is now owed. <button class="btn sm" id="refund" data-cn="${inv.credit_notes.at(-1).id}">Record a refund</button></p>` : ''}</section>` : ''}`;
    const history = `<ul class="timeline">${(inv.events || []).map(e => `<li>${esc({ created: 'Created', sent: 'Marked as sent', draft: 'Moved back to draft', emailed: 'Emailed', viewed: 'Viewed by client', payment: 'Payment', payment_removed: 'Payment removed', paid: 'Fully paid', closed: 'Closed (nothing left owed)', reopened: 'Reopened (balance due again)', auto_reminder: 'Automatic reminder', early_reminder: 'Reminder before the due date', scheduled: 'Scheduled to send', unscheduled: 'Scheduled send cancelled', auto_sent: 'Sent on schedule', late_fee: 'Late fee added', credit: 'Credit note issued', expenses: 'Expenses added', terms: 'Client agreed to the terms', warning: '⚠ Warning', void: 'Voided', revised: 'Changed after sending', credit_applied: 'Client credit used', credit_removed: 'Client credit given back', written_off: 'Balance written off', writeoff_undone: 'Write-off undone', receipt: 'Receipt emailed', note: 'Note', edited_after_payment: 'Total changed after a payment', number_changed: 'Number changed' }[e.type] || e.type)}${e.detail ? ' — ' + esc(e.detail) : ''}${e.type === 'revised' && revOf(e) ? ` · <span class="link" data-rev="${revOf(e).id}">See the version before</span>` : ''}<br><small>${esc(new Date(e.at.replace(' ', 'T') + 'Z').toLocaleString())}${e.by ? ' · ' + esc(e.by) : ''}</small></li>`).join('') || '<li class="muted">No activity</li>'}</ul>`;
    // a sent, paid or void invoice: the finished document as the client sees it, with money, history and private notes beside it
    const showDocument = () => {
      const ev = inv.events || [], day = t => esc(fdate(localDay(t), L)), seen = ev.find(x => x.type === 'viewed'), out = ev.find(x => x.type === 'emailed' && !/^reminder/.test(x.detail)) || ev.find(x => x.type === 'sent');
      const isRem = x => x.type === 'auto_reminder' || (x.type === 'emailed' && /^reminder/.test(x.detail)), rem = ev.filter(isRem).sort((a, b) => a.at < b.at ? 1 : -1)[0];
      const auto = rem && ev.some(x => x.type === 'auto_reminder' && x.at.slice(0, 16) === rem.at.slice(0, 16)), lastPay = inv.payments.filter(x => x.amount > 0 && x.method !== 'writeoff').map(x => x.date).sort().at(-1);
      const paid = inv.paid - (inv.written_off || 0), m = v => money(v, inv.currency, L);
      const parts = [paid > 0 && m(paid) + ' paid', inv.credited > 0 && m(inv.credited) + ' credited', inv.written_off > 0 && m(inv.written_off) + ' written off'].filter(Boolean).join(', ');
      const tiles = voided ? [['Total', m(inv.total), 'Void, so it no longer counts as owed', 'big']] : [
        inv.balance < 0 ? ['Refund due to client', m(-inv.balance), parts, 'big'] : ['Left to pay', inv.balance ? m(inv.balance) : 'Nothing', `of ${m(inv.total)}${parts ? ', ' + parts : ''}`, late ? 'big warn' : 'big'],
        inv.balance <= 0 && lastPay ? ['Last payment', esc(fdate(lastPay, L)), 'Was due ' + esc(fdate(inv.due_date, L))] : ['Due', esc(fdate(inv.due_date, L)), late ? `<span class="bad">${plural(daysLate, 'day')} late</span>` : inv.balance > 0 ? 'Not late' : ''],
        ['Opened by client', seen ? day(seen.at) : 'Not yet', !seen && out ? 'Sent ' + day(out.at) : ''],
        ['Last reminder', rem ? day(rem.at) : 'None', rem ? auto ? 'Sent automatically' : 'Sent by you' : inv.reminders_paused ? 'Automatic reminders are paused' : '']];
      const edit = !voided && can('invoices', 'edit'), pr = projects.find(x => x.id === inv.project_id);
      view(`<div class="bar rechead"><h1 class="grow">${esc(inv.number)} ${invBadge(inv)}</h1>${edit ? '<button class="btn" id="edit">Edit</button>' : ''}${share}${more}${late && open ? payBtn(false) + '<button class="btn primary" id="remind">Send reminder</button>' : main}</div>
      <div class="recsub"><span class="rsfacts"><a href="#/contact/${inv.contact_id}">${esc(c.name)}</a>${c.company && c.company !== c.name ? ' at ' + esc(c.company) : ''}${pr ? `<span aria-hidden="true"> · </span><a href="#/project/${pr.id}">${esc(pr.name)}</a>` : ''}</span></div>
      <section class="sumstrip glance" aria-label="Where this invoice stands">${tiles.map(([k, v, sub, cls]) => `<div class="${cls || ''}"><span>${k}</span><b>${v}</b><small>${sub || ''}</small></div>`).join('')}</section>
      <div class="cpage idoc"><div class="cmain"><div class="card ipaper"><iframe id="docFrame" src="/pay/${esc(inv.token)}?embed=1" title="Invoice ${esc(inv.number)} as your client sees it"></iframe></div></div>
      <aside class="cside">
        <section class="card"><h3>Payments</h3>${payList}
          ${inv.balance > 0 && inv.client_credit > 0 && inv.status === 'sent' ? `<p class="payacts"><button class="btn sm" id="useCredit">Use ${m(Math.min(inv.client_credit, inv.balance))} of credit</button> <span class="muted">The client has ${m(inv.client_credit)}.</span></p>` : ''}
          ${inv.status === 'sent' ? `<p class="field cb"><label><input type="checkbox" id="pauseRem" ${inv.reminders_paused ? 'checked' : ''}> Pause automatic reminders</label></p>` : ''}</section>
        ${planCard}${notesCredit}
        <section class="card"><div class="bar"><h3 class="grow">Private notes</h3>${edit ? `<button type="button" class="btn sm" id="privEdit">${inv.internal_notes ? 'Edit' : 'Add'}</button>` : ''}</div><p class="muted">Only you see these.</p>${inv.internal_notes ? `<div class="rt">${RT.html(inv.internal_notes)}</div>` : ''}</section>
        <section class="card"><div class="bar"><h3 class="grow">History</h3><a href="#/emails?contact_id=${inv.contact_id}">Emails</a></div>${history}</section>
        ${filesCard('invoice', +id, { mail: true })}
      </aside></div>`);
      document.querySelector('#livepv')?.remove(); document.body.classList.remove('withlpv', 'lpvdrag');
      fitDoc();
      wire();
      $('#edit') && ($('#edit').onclick = () => { editing = true; render(); });
      $('#privEdit') && ($('#privEdit').onclick = guard(async () => { const v = await modal('Private notes', [{ name: 'internal_notes', label: 'Only you see these; they never go to the client', type: 'textarea', fmt: 1 }], inv, { submit: 'Save' }); if (v) { await put('/invoices/' + id, { internal_notes: v.internal_notes }); toast('Saved'); invoiceEditor(id); } }));
    };
    if (!isNew && !draft && !editing) return showDocument();
    view(`<div class="bar rechead"><h1 class="grow">${isNew ? 'New invoice' : esc(inv.number)} ${isNew ? '' : badge(inv.display_status)}</h1>${isNew || draft ? (isNew ? '' : '<button class="btn" id="preview">Preview</button>') + share + more + main : '<button class="btn" id="cancelEdit">Cancel</button><button class="btn primary" id="save">Save changes</button>'}</div>
    ${isNew || draft ? '' : `<div class="editnote">${(inv.events || []).some(x => x.type === 'viewed') ? 'Your client has already opened this invoice.' : 'This invoice has already gone out.'} Saving changes what they see, and the earlier version is kept in its history.</div>`}
    <div class="flowrow"><span class="muted">${isNew || draft ? esc(hint) : ''}</span>${sched ? ' <button class="btn sm" id="unsched">Cancel scheduled send</button>' : ''}</div>
    <div class="card invhead"><div class="invgrid four ${COS.length > 1 ? '' : 'wideclient'}">
      ${COS.length > 1 ? `<div class="field"><label>From (your company)</label><select id="f_company" ${isNew ? '' : 'disabled'}>${COS.map(x => `<option value="${x.id}" ${x.id == inv.company_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></div>` : ''}<div class="field"><label>Client</label><select id="f_contact" title="${esc(clientLabel(cOf(inv.contact_id)))}" ${isNew ? '' : 'disabled'}>${contacts.filter(x => !+x.archived || x.id == inv.contact_id).map(x => `<option value="${x.id}" ${x.id == inv.contact_id ? 'selected' : ''}>${esc(clientLabel(x))}</option>`).join('')}</select></div>
      ${numField(inv, 'Invoice', COS.find(x => x.id == inv.company_id) || COS[0] || {}, isNew || inv.status === 'draft')}
      <div class="field"><label>PO number (optional)</label><input id="f_po" maxlength="60" autocomplete="off" value="${esc(inv.po_number || '')}" title="Your client’s purchase order number. It prints on the invoice"></div>
      <div class="field"><label>Issue date</label><input id="f_issue" type="date" title="Your client sees dates as ${L === 'en-GB' ? 'DD/MM/YYYY' : 'MM/DD/YYYY'}" value="${inv.issue_date}"></div>
      <div class="field"><label>Due date</label><input id="f_due" type="date" value="${inv.due_date}"></div>
      <div class="field"><label>Project ${projShown(inv) ? '(client sees it)' : '(optional)'}</label><select id="f_project"><option value="">—</option>${projects.filter(p => p.contact_id == inv.contact_id).map(p => `<option value="${p.id}" ${p.id == inv.project_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
      <details class="invmore"><summary>Currency, tax and deposit <span class="muted">· ${esc(inv.currency)} · ${+inv.tax_rate ? `${esc(inv.tax_label || 'Tax')} ${+inv.tax_rate}%` : 'no tax'}${inv.deposit ? ' · deposit ' + money(inv.deposit, inv.currency, L) : ''}</span></summary><div class="invgrid">
        <div class="field"><label>Currency</label><select id="f_cur">${CURRENCIES.map(x => `<option ${x === inv.currency ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        ${inv.currency !== S.base_currency ? `<div class="field"><label>Exchange rate: 1 ${inv.currency} = ? ${S.base_currency} (for reporting)</label><input id="f_fx" type="number" step="0.0001" value="${inv.fx_rate}"></div>` : ''}
        <div class="field"><label>Tax label</label><input id="f_taxl" list="dl_taxl" autocomplete="off" value="${esc(inv.tax_label)}"><datalist id="dl_taxl">${listOf('tax_labels').map(x => `<option value="${esc(x)}">`).join('')}</datalist></div>
        <div class="field"><label>Tax rate %</label><input id="f_tax" type="number" step="0.01" value="${inv.tax_rate}"></div>
        ${locked ? '' : `<div class="field"><label>Deposit requested (${esc(inv.currency)}, optional)</label><input id="f_dep" inputmode="decimal" value="${inv.deposit ? major(inv.deposit) : ''}" placeholder="None"></div>`}
        ${coOf(inv.company_id).late_fee_on && !locked ? `<div class="field cb"><label><input type="checkbox" id="f_nolate" ${+inv.late_fee_off ? 'checked' : ''}> Don't add an automatic late fee to this invoice${+inv.late_fee_applied ? ' (already applied)' : ''}</label></div>` : ''}</div></details></div>
    <table class="items"><thead><tr><th>Description</th><th style="width:84px">Qty</th><th style="width:124px">Unit price</th><th class="r" style="width:96px">Amount</th><th style="width:30px"></th></tr></thead><tbody id="rows">
      ${inv.items.map((it, i) => lineRow(it, i, inv.items.length, false)).join('')}</tbody></table>
    <p><button class="btn sm" id="addrow">+ Add line</button> <button class="btn sm" id="addhead">+ Heading</button> ${!isNew && inv.status === 'draft' && can('expenses') ? '<button class="btn sm" id="addexp">+ Billable expenses</button>' : ''}</p>
    <div class="docfoot"><div><div class="field"><label>Notes (shown on invoice)</label><textarea data-fmt id="f_notes">${esc(inv.notes)}</textarea></div>
      <div class="field internal"><label>Private notes <span class="muted">(only you see these)</span></label><textarea data-fmt id="f_inotes" placeholder="e.g. client disputes line 3, waiting on PO">${esc(inv.internal_notes || '')}</textarea></div></div>
      <div>${discField(inv, 'invoice')}<div class="totals" id="totals"></div></div></div>
    ${locked || !draft ? '' : `<div class="savebar"><button class="btn primary" id="save">Save draft</button>${isNew ? '<button class="btn" id="saveSend">Save and send…</button><button class="btn" id="preview">Preview</button>' : ''}</div>`}
    ${draft && !isNew ? `${inv.payments?.length ? `<h2>Payments</h2>${payList}` : ''}${planCard}${notesCredit}<div class="docside">${filesCard('invoice', +id, { mail: true })}<section class="card"><div class="bar"><h3 class="grow">History</h3><a href="#/emails?contact_id=${inv.contact_id}">Emails</a></div>${history}</section></div>` : ''}`);
    wire(); recalc(); ds.attach();
    if (!voided) livePreview(() => ({ ...readForm(), id: isNew ? 0 : +id, contact_id: isNew ? +$('#f_contact').value : inv.contact_id, company_id: isNew ? +($('#f_company')?.value || inv.company_id) : inv.company_id }));
  };
  const readItems = readLines;
  const ds = docSave.open({ kind: 'invoice', id, isNew, number: inv.number, rev: inv.rev, manual: !isNew && (inv.status !== 'draft' || !!inv.send_on), read: () => readForm(), who: () => clientLabel(cOf(inv.contact_id)), apply: b => { Object.assign(inv, structuredClone(b)); render(); }, save: () => save(false, true), reopen: () => invoiceEditor(id) });
  const readForm = () => ({ ...(isNew ? { contact_id: +$('#f_contact').value, company_id: +($('#f_company')?.value || inv.company_id) } : {}), ...($('#f_num') && $('#f_num').value.trim() ? { number: $('#f_num').value.trim() } : {}), project_id: $('#f_project').value || null, currency: $('#f_cur').value, issue_date: $('#f_issue').value, due_date: $('#f_due').value, po_number: $('#f_po').value,
    tax_label: $('#f_taxl').value, tax_rate: +$('#f_tax').value || 0, notes: $('#f_notes').value, internal_notes: $('#f_inotes').value, discount_pct: parseDisc($('#f_disc').value).pct, discount_amt: parseDisc($('#f_disc').value).amt, ...($('#f_dep') ? { deposit: toMinor($('#f_dep').value) } : {}), ...($('#f_nolate') ? { late_fee_off: $('#f_nolate').checked ? 1 : 0 } : {}), ...($('#f_fx') ? { fx_rate: +$('#f_fx').value || 1 } : {}), items: readItems() });
  const sync = () => { Object.assign(inv, readForm()); };
  function recalc() {
    const items = readItems(), cur = $('#f_cur').value, L = cOf(inv.contact_id).locale, rate = +$('#f_tax').value || 0, d = parseDisc($('#f_disc').value);
    lineAmounts(items, cur, L);
    document.querySelectorAll('#rows .lt').forEach(e => e.hidden = !rate);
    $('#totals').innerHTML = totalsHtml(docTotalsJS(items, d.pct, d.amt, rate), rate, $('#f_taxl').value, cur, L, d.pct);
  }
  async function save(send, quiet) {
    const body = readForm();
    if (!body.items.some(i => !i.kind && (i.description || i.unit_price))) { toast('Add at least one line', true); return false; }
    let iid = id;
    let r = {};
    if (isNew) { iid = (await post('/invoices', body)).id; ds.done(); } else r = await ds.put(body);
    if (quiet) return true;
    if (r.revised) { toast('Saved. The earlier version is in the history'); if (await confirmBox('Email the updated invoice to the client now?', 'Email it')) { location.hash = '#/invoice/' + id + '?resend=1'; return true; } invoiceEditor(id); return true; }
    toast('Saved');
    if (isNew) location.hash = '#/invoice/' + iid + (send === 'preview' ? '?preview=1' : send ? '?send=1' : ''); else invoiceEditor(id);
    return true;
  }
  function wireForm() {
    const applyDefaults = (c, co) => { const t = taxDefaults(c, co); Object.assign(inv, { company_id: co.id, currency: c.currency, tax_label: t.label, tax_rate: t.rate, due_date: addDays(inv.issue_date, termsFor(c, co)), fx_rate: JSON.parse(S.fx)[c.currency] || 1 }); };
    if ($('#f_company')) $('#f_company').onchange = () => { sync(); applyDefaults(cOf(inv.contact_id), coOf(+$('#f_company').value)); render(); };
    $('#f_contact').onchange = () => { sync(); const c = cOf(inv.contact_id); inv.project_id = null; applyDefaults(c, coOf(c.company_id)); render(); };
    $('#f_cur').onchange = () => { sync(); inv.fx_rate = JSON.parse(S.fx)[inv.currency] || 1; render(); };
    $('#f_issue').onchange = () => { if (isNew || inv.status === 'draft') $('#f_due').value = addDays($('#f_issue').value, termsFor(cOf(inv.contact_id), coOf(inv.company_id))); };
    $('#addexp') && ($('#addexp').onclick = guard(async () => {
      sync(); const list = await get(`/invoices/${id}/billable-expenses`);
      if (!list.length) return toast(`No unbilled ${inv.currency} expenses are marked billable for this client yet`, true);
      const v = await modal('Add billable expenses', list.map(e => ({ name: 'e' + e.id, label: `${fdate(e.date, cOf(inv.contact_id).locale)} · ${e.vendor || e.category} · ${money(e.amount, inv.currency, cOf(inv.contact_id).locale)}`, type: 'checkbox' })), Object.fromEntries(list.map(e => ['e' + e.id, 1])), { submit: 'Add to invoice' });
      const ids = v ? list.filter(e => v['e' + e.id]).map(e => e.id) : [];
      if (ids.length) { await save(false, true); await post(`/invoices/${id}/expenses`, { ids }); toast('Expenses added'); invoiceEditor(id); }
    }));
    addButtons(sync, () => inv.items, render);
  }
  function wire() {
    const m = $('#main');
    m.oninput = $('#rows') ? recalc : null;
    $('#cancelEdit') && ($('#cancelEdit').onclick = guard(async () => { if (await ds.leave()) invoiceEditor(id); }));
    if ($('#rows')) wireForm();
    m.onclick = guard(async e => {
      const t = e.target;
      if (lineClick(t, sync, () => inv.items, render)) return;
      if (t.dataset.delpay) { await del('/payments/' + t.dataset.delpay); invoiceEditor(id); }
      document.querySelectorAll('details.menu[open]').forEach(d => { if (!(d.contains(t) && t.closest('summary'))) d.open = false; });
    });
    $('#save') && ($('#save').onclick = guard(() => save(false)));
    $('#saveSend') && ($('#saveSend').onclick = guard(() => save(true)));
    $('#sendNow') && ($('#sendNow').onclick = guard(sendFlow));
    $('#preview') && ($('#preview').onclick = guard(async () => {
      if (pvSmall()) pvWin = window.open('', '_blank');
      let ok = false;
      try { ok = isNew ? await save('preview') : await save(false, true) && (previewDoc('invoice', id, inv.token, guard(sendFlow)), true); }
      finally { if (!ok && pvWin) { pvWin.close(); pvWin = null; } }
    }));
    $('#unsched') && ($('#unsched').onclick = guard(async () => { await del(`/invoices/${id}/schedule`); toast('Scheduled send cancelled'); invoiceEditor(id); }));
    $('#unsend') && ($('#unsend').onclick = guard(async () => { await post(`/invoices/${id}/status`, { status: 'draft' }); invoiceEditor(id); }));
    $('#void') && ($('#void').onclick = guard(async () => { if (await confirmBox('Void this invoice? It will no longer count as owed.')) { await post(`/invoices/${id}/status`, { status: 'void' }); invoiceEditor(id); } }));
    $('#delinv') && ($('#delinv').onclick = guard(async () => { if (await confirmBox('Delete this draft?', 'Delete')) { ds.done(); await del('/invoices/' + id); location.hash = '#/invoices'; } }));
    const mailFlow = guard(async kind => {
      if (!S.smtp_enabled) return toast('Email isn\'t set up yet — connect an account under Settings → Email', true);
      const d = await get(`/invoices/${id}/email-draft?kind=${kind}`);
      const later = kind === 'invoice' && inv.status === 'draft';      // a draft can go out on a chosen date instead
      const v = await modal(kind === 'reminder' ? 'Send payment reminder' : 'Email invoice', [{ name: 'to', label: 'To (comma-separate for several)' }, { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message (sent as a styled email with the PDF attached)', type: 'textarea', fmt: 1 },
        ...(later ? [{ name: 'when', label: 'When', type: 'select', options: [['now', 'Send now'], ['later', 'Send on a date']] }, { name: 'date', label: 'Date to send (goes out from 8am, dated that day)', type: 'date', when: ['when', 'later'] }] : [])],
        { ...d, when: 'now', date: addDays(today(), 1) }, { submit: 'Send' });
      if (!v) return;
      if (later && v.when === 'later') { await post(`/invoices/${id}/schedule`, { to: v.to, subject: v.subject, body: v.body, date: v.date }); toast('Scheduled for ' + fdate(v.date, cOf(inv.contact_id).locale)); return invoiceEditor(id); }
      await post(`/invoices/${id}/email`, { ...v, kind }); toast('Email sent'); invoiceEditor(id);
    });
    mailFlowRef = k => mailFlow(k);
    $('#mailInv') && ($('#mailInv').onclick = () => mailFlow('invoice'));
    $('#remind') && ($('#remind').onclick = () => mailFlow('reminder'));
    $('#dup') && ($('#dup').onclick = guard(async () => { const r = await post(`/invoices/${id}/duplicate`); toast('Duplicated as a new draft'); location.hash = '#/invoice/' + r.id; }));
    $('#pauseRem') && ($('#pauseRem').onchange = guard(async e => { await put('/invoices/' + id, { reminders_paused: e.target.checked ? 1 : 0 }); toast(e.target.checked ? 'Automatic reminders paused' : 'Automatic reminders resumed'); }));
    $('#copy') && ($('#copy').onclick = () => navigator.clipboard.writeText(inv.pay_url).then(() => toast('Pay link copied')));
    const recordPay = guard(async () => { if (await receivePayment(inv.contact_id, { invoiceId: inv.id, currency: inv.currency, email: cOf(inv.contact_id)?.email || '', receiptsOn: inv.receipts_on })) invoiceEditor(id); });
    $('#useCredit') && ($('#useCredit').onclick = guard(async () => { const r = await post(`/invoices/${id}/apply-credit`); toast(`${money(r.applied, inv.currency, inv.locale)} of credit applied`); invoiceEditor(id); }));
    $('#main').querySelectorAll('[data-rev]').forEach(el => el.onclick = guard(async () => {
      const r = await get(`/invoices/${id}/revisions/${el.dataset.rev}`), v = r.snapshot, L = cOf(inv.contact_id)?.locale, m = x => money(x, v.currency, L);
      await modal('Before the change on ' + new Date(r.at.replace(' ', 'T') + 'Z').toLocaleString(), [{ type: 'note', html: `<table class="revtab"><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Price</th></tr></thead><tbody>${v.items.map(it => it.kind ? `<tr><td colspan="3"><b>${esc(it.description)}</b></td></tr>` : `<tr><td>${it.line_date ? `<span class="muted">${esc(fdate(it.line_date, L))}</span> ` : ''}${esc(it.description)}${it.details ? `<br><small class="muted">${esc(RT.plain(it.details))}</small>` : ''}</td><td class="r">${+it.qty}</td><td class="r">${m(it.unit_price)}</td></tr>`).join('')}</tbody></table>
        <p>Total <b>${m(r.total_before)}</b> → now <b>${m(r.total_after)}</b>${v.due_date ? ` · due ${esc(fdate(v.due_date, L))}` : ''}${+v.tax_rate ? ` · ${esc(v.tax_label)} ${+v.tax_rate}%` : ''}</p>${r.by ? `<p class="muted">Changed by ${esc(r.by)}</p>` : ''}` }], {}, { submit: 'Close' });
    }));
    $('#writeOff') && ($('#writeOff').onclick = guard(async () => { document.querySelector('details.menu[open]')?.removeAttribute('open');
      const v = await modal('Write off the balance', [{ type: 'note', html: `<p>Mark the <b>${money(inv.balance, inv.currency, inv.locale)}</b> still owed on ${esc(inv.number)} as not going to be paid. The invoice stays on record as billed, stops counting as owed, and no more reminders go out.</p><p class="muted">You can undo this from the invoice's payments.</p>` },
        { name: 'note', label: 'Why (only you see this, optional)' }, { name: 'date', label: 'Date', type: 'date' }], { date: today() }, { submit: 'Write off' });
      if (v) { await post(`/invoices/${id}/write-off`, v); toast('Balance written off'); invoiceEditor(id); } }));
    $('#credit') && ($('#credit').onclick = guard(async () => { document.querySelector('details.menu[open]')?.removeAttribute('open');
      const v = await modal('Issue a credit note', [{ type: 'note', html: `Against ${esc(inv.number)} (total ${money(inv.total, inv.currency, inv.locale)}). Credit notes reduce what the client owes. If they have already paid, you can record a refund afterwards.` },
        { name: 'mode', label: 'Credit', type: 'select', options: [['full', 'Everything on the invoice'], ['amount', 'Just one amount']] },
        { name: 'description', label: 'Description', when: ['mode', 'amount'] }, { name: 'amount', label: `Amount before tax (${inv.currency})`, type: 'money', when: ['mode', 'amount'] },
        { name: 'reason', label: 'Reason (shown on the credit note)' }, { name: 'date', label: 'Date', type: 'date' }], { mode: 'full', date: today() }, { submit: 'Create credit note' });
      if (!v) return;
      const items = v.mode === 'full' ? creditAll(inv) : [{ description: v.description || 'Credit', qty: 1, unit_price: v.amount || 0 }];
      const r = await post(`/invoices/${id}/credit-notes`, { items, reason: v.reason, date: v.date }); toast('Credit note ' + r.number + ' created'); location.hash = '#/credit/' + r.id; }));
    $('#refund') && ($('#refund').onclick = guard(async () => {
      const v = await modal('Record a refund', [{ name: 'amount', label: `Amount refunded (${inv.currency})`, type: 'money' }, { name: 'date', label: 'Date refunded', type: 'date' }], { amount: -inv.balance, date: today() }, { submit: 'Record refund' });
      if (v && v.amount > 0) { await post(`/credit-notes/${$('#refund').dataset.cn}/refund`, v); toast('Refund recorded'); invoiceEditor(id); } }));
    $('#pay') && ($('#pay').onclick = recordPay);
  }
  async function sendFlow() {            // draft -> saved -> emailed (or marked sent with the link copied when email is not set up)
    if (!(await save(false, true))) return;
    if (S.smtp_enabled) return mailFlowRef('invoice');
    const v = await modal('Send this invoice', [{ type: 'note', html: "Email isn't connected yet, so the app can't send it for you. You can mark it as sent and share the client link yourself (it is copied for you), or connect email under Settings → Email." }], {}, { submit: 'Mark as sent and copy link' });
    if (!v) return;
    await post(`/invoices/${id}/status`, { status: 'sent' }); await navigator.clipboard.writeText(inv.pay_url).catch(() => { }); toast('Marked as sent. The client link is copied.'); invoiceEditor(id);
  }
  let mailFlowRef = () => { };
  render();
  if (!isNew && inv.status === 'draft' && qs().get('send') === '1') { history.replaceState(null, '', '#/invoice/' + id); guard(sendFlow)(); }
  if (!isNew && inv.status !== 'draft' && qs().get('resend') === '1') { history.replaceState(null, '', '#/invoice/' + id); guard(() => mailFlowRef('invoice'))(); }
  if (!isNew && qs().get('remind') === '1') { history.replaceState(null, '', '#/invoice/' + id); if (inv.display_status === 'overdue') guard(() => mailFlowRef('reminder'))(); }     // "Chase" on the client page: the reminder opens ready to check, nothing is sent yet
  if (!isNew && qs().get('preview') === '1') { history.replaceState(null, '', '#/invoice/' + id); previewDoc('invoice', id, inv.token, inv.status === 'draft' ? guard(sendFlow) : null); }
}

/* ---------- quotes ---------- */
// quick tabs on Quotes, in the order a quote moves
const qWaiting = q => q.display_status === 'sent', qToInvoice = q => q.status === 'accepted' && !q.converted_invoice_id;
const QTABS = [['all', 'All', () => true], ['draft', 'Draft', q => q.status === 'draft'], ['waiting', 'Waiting', qWaiting, 'Sent, with no answer yet'],
  ['soon', 'Expiring soon', q => qWaiting(q) && q.valid_until <= addDays(today(), 7), 'No answer yet, and valid for a week or less'],
  ['toinvoice', 'To invoice', qToInvoice, 'Accepted, but not turned into an invoice yet'], ['closed', 'Declined or expired', q => ['declined', 'expired'].includes(q.display_status)]];
async function quotesView() {
  const rows = await get('/quotes'), edit = can('quotes', 'edit'), Q = qs(), t0 = today();
  const F = { tab: QTABS.some(t => t[0] === Q.get('tab')) ? Q.get('tab') : 'all', q: Q.get('q') || '' };
  const left = q => { const n = Math.round((Date.parse(q.valid_until) - Date.parse(t0)) / 864e5); return !qWaiting(q) || n > 7 ? '' : `<div class="pl ${n <= 2 ? 'bad' : 'muted'}">${n === 0 ? 'last day' : plural(n, 'day') + ' left'}</div>`; };
  const seen = q => q.viewed_at ? esc(agoDay(q.viewed_at)) : qWaiting(q) ? '<span class="muted">Not yet</span>' : '';
  const b = (a, l) => `<button type="button" class="btn sm" data-qa="${a}">${l}</button> `, copy = b('copy', 'Copy client link');
  const acts = q => !edit ? '' : q.converted_invoice_id ? `<a class="btn sm" href="#/invoice/${q.converted_invoice_id}">Open invoice</a> ${copy}` : q.status === 'draft' ? b('send', 'Send quote') + `<a class="btn sm" href="#/quote/${q.id}">Edit</a>`
    : q.status === 'accepted' ? b('convert', 'Convert to invoice') + copy : q.status === 'declined' ? b('reopen', 'Reopen') + copy : b('mail', 'Email again') + b('accept', 'Mark accepted') + b('decline', 'Mark declined') + copy;
  view(`<div class="bar"><h1 class="grow">Quotes</h1>${rows.length ? `<input id="q" placeholder="Search quotes…" aria-label="Search quotes" value="${esc(F.q)}">${can('data') ? '<a class="btn" href="/api/export/quotes.csv">Export CSV</a>' : ''}` : ''}${edit ? '<a class="btn primary" href="#/quote/new">+ New quote</a>' : ''}</div>
  ${rows.length ? `<div class="seg ptabs" role="group" aria-label="Show">${QTABS.map(([k, l, f, hint]) => `<button type="button" data-tab="${k}" aria-pressed="false"${hint ? ` title="${hint}"` : ''}>${l} <span class="muted">${rows.filter(f).length}</span></button>`).join('')}</div>
  <table class="flist"><thead><tr><th>Number</th><th>Client</th><th>Issued</th><th>Valid until</th><th>Opened</th><th>Status</th><th class="r">Total</th><th></th></tr></thead><tbody>${rows.map(q =>
    `<tr data-href="#/quote/${q.id}"><td><b>${esc(q.number)}</b></td><td>${esc(name(q))}</td><td data-sort="${esc(q.issue_date)}">${esc(fdate(q.issue_date, q.locale))}</td><td data-sort="${esc(q.valid_until)}">${esc(fdate(q.valid_until, q.locale))}${left(q)}</td><td data-sort="${esc(localDay(q.viewed_at))}">${seen(q)}</td><td>${badge(q.display_status)}${q.invoice_number ? ` <small class="muted">→ ${esc(q.invoice_number)}</small>` : ''}</td><td class="r">${money(q.total, q.currency, q.locale)}</td><td class="r">${acts(q)}</td></tr>`).join('')}</tbody></table><div class="empty hidden" id="qNone">No quotes match. <button type="button" class="btn sm" id="qClear">Show all quotes</button></div>`
    : '<div class="empty">No quotes yet. Create one and convert it to an invoice once the client accepts.</div>'}`);
  { const op = rows.filter(qWaiting).length, ac = rows.filter(qToInvoice).length; subline([plural(rows.length, 'quote'), op && op + ' waiting for an answer', ac && ac + ' to invoice']); }
  docSave.offer('quote');
  if (!rows.length) return;
  const byHref = new Map(rows.map(q => ['#/quote/' + q.id, q])), text = new Map(rows.map(q => [q.id, [q.number, q.contact_name, q.contact_company, q.invoice_number, q.notes, q.total / 100, money(q.total, q.currency, q.locale)].join(' ').toLowerCase()])), main = $('#main'), sig = { signal: viewAbort.signal };
  const filt = () => {
    const words = F.q.toLowerCase().split(/\s+/).filter(Boolean), tab = QTABS.find(t => t[0] === F.tab)[2], n = showOnly(new Set(rows.filter(q => tab(q) && words.every(w => text.get(q.id).includes(w))).map(q => '#/quote/' + q.id)), tr => tr.dataset.href);
    main.querySelectorAll('.board .col').forEach(c => { c.querySelector('h3 .muted').textContent = c.querySelectorAll('.vcard:not(.hidden)').length; });
    main.querySelectorAll('.ptabs button').forEach(x => { const on = x.dataset.tab === F.tab; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    $('#qNone').classList.toggle('hidden', !!n); main.querySelector(':scope > table.flist, .gridwrap, .vcards, .board')?.classList.toggle('hidden', !n);
  };
  const set = o => { Object.assign(F, o); const p = new URLSearchParams(); if (F.tab !== 'all') p.set('tab', F.tab); if (F.q) p.set('q', F.q); const t = p.toString(); history.replaceState(null, '', '#/quotes' + (t ? '?' + t : '')); filt(); };
  wireFit(); filt(); setTimeout(() => { if (main.querySelector('#qNone')) filt(); }, 0);          // again once Cards or Board has been laid out
  $('#q').oninput = e => set({ q: e.target.value.trim() });
  main.addEventListener('click', guard(async e => {
    const t = e.target.closest('.ptabs [data-tab]'); if (t) return set({ tab: t.dataset.tab });
    if (e.target.closest('#qClear')) { $('#q').value = ''; return set({ tab: 'all', q: '' }); }
    const x = e.target.closest('[data-qa]'); if (!x) return; const q = byHref.get(x.closest('[data-href]').dataset.href), a = x.dataset.qa, y = scrollY; let done = false;
    if (a === 'copy') { await navigator.clipboard.writeText(`${S.base_url || location.origin}/quote/${q.token}`); return toast('Link copied'); }
    if (a === 'convert') return convertQuote(q);
    if (a === 'send') done = await sendQuote(q); else if (a === 'mail') done = await mailQuote(q.id);
    else { const st = { accept: 'accepted', decline: 'declined', reopen: 'sent' }[a]; await post(`/quotes/${q.id}/status`, { status: st }); toast(`${q.number}: ${st === 'sent' ? 'reopened' : st}`); done = true; }
    if (done) { await quotesView(); requestAnimationFrame(() => scrollTo(0, y)); }
  }), sig);
}
// what you can do with a quote, from the list or from its own page. Each returns true when something changed
async function mailQuote(id) {
  if (!S.smtp_enabled) { toast('Email isn\'t set up yet — connect an account under Settings → Email', true); return false; }
  const d = await get(`/quotes/${id}/email-draft`);
  const v = await modal('Email quote', [{ name: 'to', label: 'To (comma-separate for several)' }, { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message (sent as a styled email with the PDF attached)', type: 'textarea', fmt: 1 }], d, { submit: 'Send' });
  if (!v) return false; await post(`/quotes/${id}/email`, v); toast('Email sent'); return true;
}
async function sendQuote(q) {            // emailed, or marked sent with the link copied when email is not set up
  if (S.smtp_enabled) return mailQuote(q.id);
  const v = await modal('Send this quote', [{ type: 'note', html: "Email isn't connected yet, so the app can't send it for you. You can mark it as sent and share the client link yourself (it is copied for you), or connect email under Settings → Email." }], {}, { submit: 'Mark as sent and copy link' });
  if (!v) return false;
  await post(`/quotes/${q.id}/status`, { status: 'sent' }); await navigator.clipboard.writeText(q.view_url || `${S.base_url || location.origin}/quote/${q.token}`).catch(() => { }); toast('Marked as sent. The client link is copied.'); return true;
}
async function convertQuote(q) {         // opens the new invoice
  const fields = [{ name: 'plan', label: 'How should it be billed?', type: 'select', options: [['single', 'One invoice for the full amount'], ['deposit', 'A deposit now and the balance later'], ['installments', 'Equal instalments']] },
    { name: 'pct', label: 'Deposit %', type: 'text', when: ['plan', 'deposit'] }, { name: 'balance_days', label: 'Days until the balance invoice is dated', type: 'text', when: ['plan', 'deposit'] },
    { name: 'count', label: 'Number of instalments (2 to 12)', type: 'text', when: ['plan', 'installments'] }, { name: 'every_days', label: 'Days between instalments', type: 'text', when: ['plan', 'installments'] },
    { type: 'note', name: 'parts', when: ['plan', 'deposit', 'installments'], html: 'Each part becomes its own draft invoice, dated on its schedule, so you can send them one at a time. The amounts add up to the quote, with any rounding on the last one.' },
    ...(q.project_id ? [] : [{ name: 'create_project', label: 'Also create a project for this work', type: 'checkbox' }])];
  const v = await modal('Convert to invoice', fields, { create_project: 1, plan: 'single', pct: 30, balance_days: 30, count: 3, every_days: 30 }, { submit: 'Create invoice' });
  if (!v) return false;
  const plan = v.plan === 'deposit' ? { type: 'deposit', pct: v.pct, balance_days: v.balance_days } : v.plan === 'installments' ? { type: 'installments', count: v.count, every_days: v.every_days } : null;
  const r = await post(`/quotes/${q.id}/convert`, { create_project: !!v.create_project, plan }); toast(r.ids.length > 1 ? `${r.ids.length} draft invoices created` : 'Invoice created (draft)'); location.hash = '#/invoice/' + r.id; return true;
}
async function quoteEditor(id) {
  const isNew = id === 'new'; await docSave.settle();
  const [contacts, projects] = await Promise.all([get('/contacts?company=0'), get('/projects?company=0')]);
  if (!contacts.length) return view('<div class="empty">Add a contact first.</div>');
  if (isNew && !cOf0(contacts, +qs().get('contact'))) return await pickClient('quote', contacts);
  await loadItems(+qs().get('contact') || (isNew ? 0 : (await get('/quotes/' + id)).contact_id));
  const cOf = cid => contacts.find(c => c.id == cid);
  const taxDefaults = (c, co) => c.country === 'GB' ? { label: co.gb_tax_label, rate: +co.gb_tax_rate } : c.country === 'US' ? { label: co.us_tax_label, rate: +co.us_tax_rate } : { label: 'Tax', rate: 0 };
  let q;
  if (isNew) {
    const c = cOf(+qs().get('contact')) || contacts[0], co = coOf(c.company_id), t = taxDefaults(c, co), issue = today();
    q = { contact_id: c.id, company_id: co.id, project_id: null, issue_date: issue, valid_until: addDays(issue, 30), currency: c.currency, tax_label: t.label, tax_rate: t.rate, status: 'draft', display_status: 'draft', notes: '', items: [{ description: '', qty: 1, unit_price: c.rate || 0 }] };
    const dl = qs().get('deal') && can('contacts') ? await get('/deals/' + qs().get('deal')).catch(() => null) : null;      // a quote started from a lead begins with that lead's title and value
    if (dl) { q.items = [{ description: dl.title, qty: 1, unit_price: dl.value || 0 }]; if (CURRENCIES.includes(dl.currency)) q.currency = dl.currency; }
  } else q = await get('/quotes/' + id);
  let editing = false;
  const frozen = !isNew && (q.converted_invoice_id || ['accepted', 'declined'].includes(q.status));
  const render = () => {
    const stt = q.status, draft = isNew || stt === 'draft', conv = !!q.converted_invoice_id, declined = stt === 'declined', accepted = stt === 'accepted';
    const hint = isNew ? 'Fill in the lines, then save. You can send it from the next screen.' : conv ? `Converted to invoice ${q.invoice_number || ''}.` : declined ? 'The client declined. Reopen it if they change their mind.' : accepted ? 'Accepted. Turn it into an invoice when you are ready to bill.' : draft ? 'Check the lines, then send it to your client.' : q.display_status === 'expired' ? 'This quote has expired. Update the date and send it again, or reopen it.' : 'Sent. Mark it accepted when the client agrees.';
    const main = isNew ? '' : conv ? `<a class="btn primary" href="#/invoice/${q.converted_invoice_id}">Open invoice ${esc(q.invoice_number || '')}</a>` : draft ? '<button class="btn primary" id="sendQuote">Send quote</button>' : accepted ? '<button class="btn primary" id="convert">Convert to invoice</button>' : declined ? '<button class="btn primary" id="reopen">Reopen</button>' : '<button class="btn primary" id="markAcc">Mark accepted</button><button class="btn" id="mailQuote">Email again</button>';
    const share = isNew ? '' : `<details class="menu"><summary class="btn">Share</summary><div class="pop"><a href="/quote/${q.token}" target="_blank">View as your client sees it</a><button type="button" id="copy">Copy quote link</button><a href="/api/quotes/${q.id}/pdf" target="_blank">Download PDF</a></div></details>`;
    const more = isNew ? '' : `<details class="menu"><summary class="btn" aria-label="More actions">More</summary><div class="pop">${!draft && !conv && !declined && !accepted ? '<button type="button" id="markDec">Mark declined</button>' : ''}${!conv && (accepted || stt === 'sent') ? '<button type="button" id="reopen2">Move back to sent</button>' : ''}${!conv && !accepted ? '<button type="button" id="convert2">Convert to invoice now</button>' : ''}${!conv ? '<button type="button" class="dangerItem" id="delq">Delete quote</button>' : ''}</div></details>`;
    if (!draft && !editing) {
      const L = cOf(q.contact_id).locale, day = t => esc(fdate(localDay(t), L)), left = dayDiff(q.valid_until), pr = projects.find(x => x.id === q.project_id), edit = can('quotes', 'edit') && !frozen;
      const tiles = [['Total', money(q.total, q.currency, L), '', 'big'], ['Valid until', esc(fdate(q.valid_until, L)), stt !== 'sent' ? '' : left < 0 ? '<span class="bad">Expired</span>' : left ? plural(left, 'day') + ' left' : 'Last day'],
        ['Opened by client', q.viewed_at ? day(q.viewed_at) : 'Not yet', ''], ['Answer', conv || accepted ? 'Accepted' : declined ? 'Declined' : 'Waiting', q.response_name ? `${esc(q.response_name)}${q.responded_at ? ', ' + day(q.responded_at) : ''}` : '']];
      view(`<div class="bar rechead"><h1 class="grow">${esc(q.number)} ${badge(q.display_status)}</h1>${edit ? '<button class="btn" id="edit">Edit</button>' : ''}${share}${more}${main}</div>
      <div class="recsub"><span class="rsfacts"><a href="#/contact/${q.contact_id}">${esc(clientLabel(cOf(q.contact_id)))}</a>${pr ? `<span aria-hidden="true"> · </span><a href="#/project/${pr.id}">${esc(pr.name)}</a>` : ''}</span></div>
      <div class="flowrow"><span class="muted">${esc(hint)}</span></div>
      <section class="sumstrip glance" aria-label="Where this quote stands">${tiles.map(([k, v, sub, cls]) => `<div class="${cls || ''}"><span>${k}</span><b>${v}</b><small>${sub || ''}</small></div>`).join('')}</section>
      <div class="cpage idoc"><div class="cmain"><div class="card ipaper"><iframe id="docFrame" src="/quote/${esc(q.token)}?embed=1" title="Quote ${esc(q.number)} as your client sees it"></iframe></div></div>
      <aside class="cside">${q.response_note ? `<section class="card"><h3>Their comment</h3><p>${esc(q.response_note)}</p></section>` : ''}
        ${conv ? `<section class="card"><h3>Invoice</h3><p><a href="#/invoice/${q.converted_invoice_id}">${esc(q.invoice_number || 'Open the invoice')}</a></p></section>` : ''}
        <section class="card"><h3>Private notes</h3><p class="muted">Only you see these.</p>${q.internal_notes ? `<div class="rt">${RT.html(q.internal_notes)}</div>` : ''}</section>
        ${filesCard('quote', +id, { mail: true })}</aside></div>`);
      fitDoc(); wire(); $('#edit') && ($('#edit').onclick = () => { editing = true; render(); }); return;
    }
    view(`<div class="bar rechead"><h1 class="grow">${isNew ? 'New quote' : esc(q.number)} ${isNew ? '' : badge(q.display_status)}</h1>${draft ? (isNew ? '' : '<button class="btn" id="preview">Preview</button>') + share + more + main : '<button class="btn" id="cancelEdit">Cancel</button><button class="btn primary" id="save">Save changes</button>'}</div>
    ${draft ? `<div class="flowrow"><span class="muted">${esc(hint)}</span></div>` : `<div class="editnote">${q.viewed_at ? 'Your client has already opened this quote.' : 'This quote has already gone out.'} Saving changes what they see.</div>`}
    <div class="card invhead"><div class="invgrid wideclient"><div class="field"><label>Client</label><select id="f_contact" title="${esc(clientLabel(cOf(q.contact_id)))}" ${isNew ? '' : 'disabled'}>${contacts.filter(x => !+x.archived || x.id == q.contact_id).map(x => `<option value="${x.id}" ${x.id == q.contact_id ? 'selected' : ''}>${esc(clientLabel(x))}</option>`).join('')}</select></div>
      ${numField(q, 'Quote', COS.find(x => x.id == q.company_id) || COS[0] || {}, isNew || q.status === 'draft')}<div class="field"><label>Issue date</label><input id="f_issue" type="date" value="${q.issue_date}"></div><div class="field"><label>Valid until</label><input id="f_until" type="date" value="${q.valid_until}"></div>
      <div class="field"><label>Project ${projShown(q) ? '(client sees it)' : '(optional)'}</label><select id="f_project"><option value="">—</option>${projects.filter(p => p.contact_id == q.contact_id).map(p => `<option value="${p.id}" ${p.id == q.project_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div></div>
      <details class="invmore"><summary>Currency and tax <span class="muted">· ${esc(q.currency)} · ${+q.tax_rate ? `${esc(q.tax_label || 'Tax')} ${+q.tax_rate}%` : 'no tax'}</span></summary><div class="invgrid"><div class="field"><label>Currency</label><select id="f_cur">${CURRENCIES.map(x => `<option ${x === q.currency ? 'selected' : ''}>${x}</option>`).join('')}</select></div><div class="field"><label>Tax label</label><input id="f_taxl" list="dl_taxl" autocomplete="off" value="${esc(q.tax_label)}"><datalist id="dl_taxl">${listOf('tax_labels').map(x => `<option value="${esc(x)}">`).join('')}</datalist></div><div class="field"><label>Tax rate %</label><input id="f_tax" type="number" step="0.01" value="${q.tax_rate}"></div></div></details></div>
    <table class="items"><thead><tr><th>Description</th><th style="width:84px">Qty</th><th style="width:124px">Unit price</th><th class="r" style="width:96px">Amount</th><th style="width:30px"></th></tr></thead><tbody id="rows">
      ${q.items.map((it, i) => lineRow(it, i, q.items.length, frozen)).join('')}</tbody></table>
    ${frozen ? '' : '<p><button class="btn sm" id="addrow">+ Add line</button> <button class="btn sm" id="addhead">+ Heading</button></p>'}
    <div class="docfoot"><div><div class="field"><label>Notes / scope (shown on the quote)</label><textarea data-fmt id="f_notes">${esc(q.notes)}</textarea></div>
      <div class="field internal"><label>Private notes <span class="muted">(only you see these)</span></label><textarea data-fmt id="f_inotes" placeholder="e.g. they also asked about backups">${esc(q.internal_notes || '')}</textarea></div></div>
      <div>${discField(q, 'quote')}<div class="totals" id="totals"></div></div></div>
    ${isNew ? '' : filesCard('quote', +id, { mail: true })}
    ${!draft ? '' : `<div class="savebar"><button class="btn primary" id="save">Save draft</button>${isNew ? '<button class="btn" id="saveSend">Save and send…</button><button class="btn" id="preview">Preview</button>' : ''}</div>`}`);
    if (frozen) document.querySelectorAll('#rows input,#rows textarea,#f_disc,#f_project,#f_cur,#f_issue,#f_until,#f_taxl,#f_tax,#f_notes').forEach(el => el.disabled = true);
    wire(); recalc(); if (!frozen) ds.attach();
  };
  const readItems = readLines;
  const ds = docSave.open({ kind: 'quote', id, isNew, number: q.number, rev: q.rev, manual: !isNew && (q.status !== 'draft'), read: () => readForm(), who: () => clientLabel(cOf(q.contact_id)), apply: b => { Object.assign(q, structuredClone(b)); render(); }, save: () => save(false, true), reopen: () => quoteEditor(id) });
  const readForm = () => ({ ...(isNew ? { contact_id: +$('#f_contact').value, company_id: q.company_id } : {}), ...($('#f_num') && $('#f_num').value.trim() ? { number: $('#f_num').value.trim() } : {}), project_id: $('#f_project').value || null, currency: $('#f_cur').value, issue_date: $('#f_issue').value, valid_until: $('#f_until').value,
    tax_label: $('#f_taxl').value, tax_rate: +$('#f_tax').value || 0, notes: $('#f_notes').value, internal_notes: $('#f_inotes').value, discount_pct: parseDisc($('#f_disc').value).pct, discount_amt: parseDisc($('#f_disc').value).amt, items: readItems(), ...(isNew && qs().get('deal') ? { deal_id: +qs().get('deal') } : {}) });
  const sync = () => Object.assign(q, readForm());
  function recalc() {
    const items = readItems(), L = cOf(q.contact_id).locale, cur = $('#f_cur').value, rate = +$('#f_tax').value || 0, d = parseDisc($('#f_disc').value);
    lineAmounts(items, cur, L);
    document.querySelectorAll('#rows .lt').forEach(e => e.hidden = !rate);
    $('#totals').innerHTML = totalsHtml(docTotalsJS(items, d.pct, d.amt, rate), rate, $('#f_taxl').value, cur, L, d.pct);
  }
  async function save(send, quiet) {
    const body = readForm();
    if (!body.items.some(i => !i.kind && (i.description || i.unit_price))) { toast('Add at least one line', true); return false; }
    if (isNew) { const r = await post('/quotes', body); ds.done(); toast('Quote created'); location.hash = '#/quote/' + r.id + (send === true ? '?send=1' : send === 'preview' ? '?preview=1' : ''); return true; }
    await ds.put(body); if (quiet) return true; toast('Saved'); quoteEditor(id); return true;
  }
  async function sendFlow() {            // draft -> saved -> emailed, or marked sent with the link copied when email is not set up
    if (!(await save(false, true))) return;
    if (await sendQuote({ ...q, id })) quoteEditor(id);
  }
  function wire() {
    const m = $('#main');
    m.oninput = $('#rows') ? recalc : null;
    $('#cancelEdit') && ($('#cancelEdit').onclick = guard(async () => { if (await ds.leave()) quoteEditor(id); }));
    if ($('#rows')) $('#f_contact').onchange = () => { sync(); const c = cOf(q.contact_id), co = coOf(c.company_id), t = taxDefaults(c, co); Object.assign(q, { company_id: co.id, project_id: null, currency: c.currency, tax_label: t.label, tax_rate: t.rate }); render(); };
    if ($('#rows')) addButtons(sync, () => q.items, render);
    m.onclick = e => { const t = e.target; if (!frozen && lineClick(t, sync, () => q.items, render)) return; document.querySelectorAll('details.menu[open]').forEach(d => { if (!(d.contains(t) && t.closest('summary'))) d.open = false; }); };
    $('#save') && ($('#save').onclick = guard(() => save(false)));
    $('#saveSend') && ($('#saveSend').onclick = guard(() => save(true)));
    $('#sendQuote') && ($('#sendQuote').onclick = guard(sendFlow));
    $('#preview') && ($('#preview').onclick = guard(async () => {
      if (pvSmall()) pvWin = window.open('', '_blank');
      let ok = false;
      try { ok = isNew ? await save('preview') : await save(false, true) && (previewDoc('quote', id, q.token, guard(sendFlow)), true); }
      finally { if (!ok && pvWin) { pvWin.close(); pvWin = null; } }
    }));
    const setStatus = guard(async st => { await post(`/quotes/${id}/status`, { status: st }); quoteEditor(id); });
    $('#markAcc') && ($('#markAcc').onclick = () => setStatus('accepted'));
    $('#markDec') && ($('#markDec').onclick = () => setStatus('declined'));
    $('#reopen') && ($('#reopen').onclick = () => setStatus('sent')); $('#reopen2') && ($('#reopen2').onclick = () => setStatus('sent'));
    $('#delq') && ($('#delq').onclick = guard(async () => { if (await confirmBox('Delete this quote?', 'Delete')) { ds.done(); await del('/quotes/' + id); location.hash = '#/quotes'; } }));
    $('#copy') && ($('#copy').onclick = () => navigator.clipboard.writeText(q.view_url).then(() => toast('Link copied')));
    const convertFlow = guard(async () => {
      if (!isNew && !frozen && $('#rows')) await ds.put(readForm());
      await convertQuote(q);
    });
    $('#convert') && ($('#convert').onclick = convertFlow); $('#convert2') && ($('#convert2').onclick = convertFlow);
    const mailQ = guard(async () => { if (await mailQuote(id)) quoteEditor(id); });
    $('#mailQuote') && ($('#mailQuote').onclick = mailQ);
  }
  render();
  if (!isNew && q.status === 'draft' && qs().get('send') === '1') { history.replaceState(null, '', '#/quote/' + id); guard(sendFlow)(); }
  if (!isNew && qs().get('preview') === '1') { history.replaceState(null, '', '#/quote/' + id); previewDoc('quote', id, q.token, q.status === 'draft' ? guard(sendFlow) : null); }
}

/* ---------- users & groups ---------- */
const AREA_LABELS = { contacts: 'Contacts & notes', projects: 'Projects', time: 'Time tracking', quotes: 'Quotes', invoices: 'Invoices & payments', expenses: 'Expenses', recurring: 'Recurring invoices', reports: 'Reports', companies: 'Companies (edit)', settings: 'Settings (edit)', data: 'Backups & CSV export', users: 'Users (non-admins)' };
async function usersView() {
  const [users, g] = await Promise.all([get('/users', true), get('/groups', true)]);
  const groups = g.groups, ago = d => d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString() : 'never';
  view(`<h1>Settings</h1>${settingsTabs('users')}<section class="sset"><h2>Users &amp; groups</h2><p class="muted sd">Who can sign in, and what each group can see and change.</p>
  <div class="card"><div class="bar"><h3 class="grow">Users</h3><button class="btn primary" id="addUser">+ Add user</button></div>
  <table><thead><tr><th>Name</th><th>Sign-in</th><th>Group</th><th>Last sign-in</th><th></th></tr></thead><tbody>${users.map(u => `<tr data-u="${u.id}" class="${u.active ? '' : 'muted'}"><td><b>${esc(u.name)}</b>${u.id === ME.id ? ' <small class="muted">(you)</small>' : ''}${u.owner ? ' <small class="muted">owner</small>' : ''}${u.totp_enabled ? ' <span class="badge" title="Two-factor sign-in is on">2FA</span>' : ''}</td><td>${esc(u.email)}${/@/.test(u.email) && !u.email_verified ? ` <span class="badge" title="They haven't opened a link sent to this address yet">unconfirmed</span>${u.active && u.id !== ME.id ? ` <span class="link" data-ver-u="${u.id}">Send confirmation</span>` : ''}` : ''}</td><td>${esc(u.group_name)}</td><td>${u.active ? esc(ago(u.last_login)) : '<span class="badge">disabled</span>'}</td><td class="r"><span class="link" data-edit-u="${u.id}">Edit</span>${u.active && u.id !== ME.id && /@/.test(u.email) ? ` · <span class="link" data-link-u="${u.id}">${u.last_login ? 'Send reset link' : 'Resend invitation'}</span>` : ''}${u.totp_enabled && u.id !== ME.id ? ` · <span class="link" data-reset-u="${u.id}">Reset 2FA</span>` : ''}${u.id !== ME.id && !u.owner ? ` · <span class="link" data-del-u="${u.id}">Remove</span>` : ''}</td></tr>`).join('')}</tbody></table></div>
  <div class="card"><div class="bar"><h3 class="grow">Groups & permissions</h3>${ME.is_admin ? '<button class="btn" id="addGroup">+ New group</button>' : ''}</div>
  <p class="muted">A group decides what its members can see (<b>view</b>) and change (<b>edit</b>). Everyone can see company names and tax defaults; changing them needs the Companies permission.</p>
  <table><thead><tr><th>Group</th><th>Members</th><th>Access</th><th></th></tr></thead><tbody>${groups.map(x => `<tr><td><b>${esc(x.name)}</b></td><td>${x.members}</td><td class="muted">${x.is_admin ? 'Everything, including users and groups' : esc(AREAS_ORDER.filter(a => x.perms[a] !== 'none').map(a => `${AREA_LABELS[a].split(' (')[0]}: ${x.perms[a]}`).join(' · ') || 'No access')}</td><td class="r">${ME.is_admin && !x.is_admin ? `<span class="link" data-edit-g="${x.id}">Edit</span>${x.members ? '' : ` · <span class="link" data-del-g="${x.id}">Delete</span>`}` : ''}</td></tr>`).join('')}</tbody></table></div>
  ${ME.is_admin ? `<div class="card"><div class="bar"><h3 class="grow">Activity log</h3><input id="auditQ" placeholder="Search user, action or path" style="max-width:260px"></div><p class="muted">Every change and every refused attempt, with who, when and from where. Contents of records are never logged. Kept 400 days.</p><div id="auditBody"></div><p><button class="btn sm hidden" id="auditMore">Load more</button></p></div>` : ''}</section>`);
  if (ME.is_admin) {
    let rows = [], seq = 0;
    const draw = () => { $('#auditBody').innerHTML = rows.length ? `<table><thead><tr><th>When</th><th>User</th><th>Action</th><th>Detail</th><th>Result</th><th>IP</th></tr></thead><tbody>${rows.map(r => `<tr class="${r.status >= 400 || r.action === 'login_failed' ? 'bad' : ''}"><td>${esc(new Date(r.at.replace(' ', 'T') + (/Z|\+/.test(r.at) ? '' : 'Z')).toLocaleString())}</td><td>${esc(r.user_name || '—')}</td><td>${esc(r.action)}</td><td>${esc(r.detail || '')}</td><td>${r.status || ''}</td><td class="muted">${esc(r.ip || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Nothing found.</p>'; };
    const load = guard(async more => {
      const me = ++seq, q = encodeURIComponent($('#auditQ').value.trim()), page = await get(`/audit?limit=100&q=${q}${more && rows.length ? '&before=' + rows[rows.length - 1].id : ''}`, true);
      if (me !== seq) return; rows = more ? rows.concat(page) : page; draw(); $('#auditMore').classList.toggle('hidden', page.length < 100);
    });
    let t; $('#auditQ').oninput = () => { clearTimeout(t); t = setTimeout(() => load(false), 250); };
    $('#auditMore').onclick = () => load(true);
    load(false);
  }
  const groupOpts = groups.filter(x => ME.is_admin || !x.is_admin).map(x => [x.id, x.name]);
  const userForm = (u = {}) => { const p = userModal(u); const f = document.querySelector('#modalRoot form') || document.querySelector('#main form.formpage'); if (f) pwRowShown(f); return p; };
  const userModal = (u = {}) => modal(u.id ? 'Edit user' : 'Add user', [
    ...NAME_FIELDS(), { name: 'email', label: 'Sign-in (email or username)' }, { name: 'group_id', label: 'Group', type: 'select', options: groupOpts },
    ...(u.id ? [] : [{ name: 'invite', label: 'Email them a link to choose their own password', type: 'checkbox' }]),
    { name: 'password', label: u.id ? 'New password (leave blank to keep the current one)' : 'Password', type: 'newpassword', optional: true },
    ...(u.id ? [{ name: 'active', label: 'Account is active (untick to block sign-in)', type: 'checkbox' }] : [])], u.id ? { ...u, password: '' } : { group_id: groups.find(x => x.name === 'Staff')?.id, invite: ME.mail_links ? 1 : 0, ...u },
    { submit: u.id ? 'Save' : 'Create user', onchange: (n, f) => { if (n === 'invite') pwRowShown(f); } });
  // the password boxes are only needed when no invitation is being sent
  const pwRowShown = f => { const inv = f.elements.invite, row = f.querySelector('[name="password"]')?.closest('.field'); if (inv && row) row.classList.toggle('hidden', inv.checked); };

  $('#main').querySelector('.setnav').onclick = e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab !== 'users') { setTab = b.dataset.tab; location.hash = '#/settings/' + b.dataset.tab; } };
  $('#addUser').onclick = guard(async () => {
    let v = await userForm();
    while (v && !v.invite && !v.password) { toast('Choose a password for them, or tick "Email them a link"', true); v = await userForm(v); }
    if (!v) return;
    if (v.invite) { if (!/@/.test(v.email)) return toast('To send an invitation, the sign-in must be an email address', true); delete v.password; }
    const r = await post('/users', v);
    if (r.error) toast(r.error, true); else toast(r.invited ? `User created. An invitation is on its way to ${v.email}` : 'User created');
    usersView();
  });
  const m = $('#main');
  m.onclick = guard(async e => {
    const eu = e.target.dataset.editU, eg = e.target.dataset.editG;
    if (eu) {
      const u = users.find(x => x.id == eu), v = await userForm(u); if (!v) return;
      if (!v.password) delete v.password; v.active = v.active ? 1 : 0;
      await put('/users/' + eu, v); toast('Saved'); if (+eu === ME.id) location.reload(); else usersView();
    }
    if (eg) groupForm(groups.find(x => x.id == eg));
    const lu = e.target.dataset.linkU, vu = e.target.dataset.verU;
    if (lu) { const u = users.find(x => x.id == lu); if (await confirmBox(u.last_login ? `Email ${u.email} a link to choose a new password? Their current password keeps working until they use it.` : `Send ${u.email} a new invitation link?`)) { const r = await post(`/users/${lu}/send-reset`); toast('Link sent to ' + r.to); } }
    if (vu) { const r = await post(`/users/${vu}/verify-email`); toast(r.already ? 'Already confirmed' : 'Confirmation email sent to ' + r.to); }
    if (e.target.dataset.resetU && await confirmBox('Turn off two-factor for this user? They will sign in with just their password until they set it up again.')) { await post(`/users/${e.target.dataset.resetU}/reset-2fa`); toast('Two-factor reset'); usersView(); }
    const du = e.target.dataset.delU, dg = e.target.dataset.delG;
    if (du && await confirmBox(`Remove ${users.find(x => x.id == du).name}? They will no longer be able to sign in. (To keep the account but block sign-in, untick "active" instead.)`)) { await del('/users/' + du); toast('User removed'); usersView(); }
    if (dg && await confirmBox('Delete this group?')) { await del('/groups/' + dg); toast('Group deleted'); usersView(); }
  });
  async function groupForm(x) {
    const fields = [{ name: 'name', label: 'Group name' }, ...AREAS_ORDER.map(a => ({ name: 'p_' + a, label: AREA_LABELS[a], type: 'select', options: [['none', 'No access'], ['view', 'View only'], ['edit', 'View & edit']] }))];
    const vals = { name: x?.name || '', ...Object.fromEntries(AREAS_ORDER.map(a => ['p_' + a, x?.perms[a] || 'none'])) };
    const v = await modal(x ? 'Edit group' : 'New group', fields, vals, { submit: 'Save' }); if (!v) return;
    const body = { name: v.name, perms: Object.fromEntries(AREAS_ORDER.map(a => [a, v['p_' + a]])) };
    if (x) await put('/groups/' + x.id, body); else await post('/groups', body);
    toast('Group saved'); usersView();
  }
  $('#addGroup') && ($('#addGroup').onclick = guard(() => groupForm(null)));
  if (!ME.is_admin) { m.querySelector('#addGroup')?.remove(); }
}
const AREAS_ORDER = ['contacts', 'projects', 'time', 'quotes', 'invoices', 'expenses', 'recurring', 'reports', 'companies', 'settings', 'data', 'users'];

/* ---------- recurring ---------- */
const EVERY = [['monthly', 'Every month'], ['quarterly', 'Every 3 months'], ['yearly', 'Every year']], everyText = k => (EVERY.find(e => e[0] === k) || [k, k])[1];
async function recurringView() {
  const rows = await get('/recurring'), edit = can('recurring', 'edit'), due = rows.filter(r => +r.active && r.next_date <= today()).length;
  view(`<div class="bar"><h1 class="grow">Recurring</h1>${invPages('#/recurring')}${edit ? `<button class="btn" id="run">Create due invoices now</button><a class="btn primary" id="new" href="#/recurring/new">+ New recurring invoice</a>` : ''}</div>
  ${rows.length ? `<table><thead><tr><th>Client</th><th>For</th><th class="r">Amount</th><th>How often</th><th>Next invoice</th><th>When it is made</th><th>Status</th><th></th></tr></thead><tbody>${rows.map(r => { const more = r.items.filter(x => !x.kind).length - 1; return `<tr data-href="#/recurring/${r.id}"><td><b>${esc(name(r))}</b></td><td>${esc(r.description)}${more > 0 ? `<div class="pl muted">and ${plural(more, 'more line')}</div>` : ''}</td><td class="r">${money(r.amount, r.currency, r.locale)}</td><td>${everyText(r.interval)}</td><td data-sort="${esc(r.next_date)}">${+r.active ? esc(fdate(r.next_date, r.locale)) : '<span class="muted">Paused</span>'}</td><td>${+r.auto_send ? 'Emailed to the client' : 'Kept as a draft'}</td><td>${badge(+r.active ? 'active' : 'inactive')}</td><td class="r">${edit ? `<a class="btn sm" href="#/recurring/${r.id}">Edit</a> <button type="button" class="btn sm" data-tg="${r.id}" data-a="${r.active}">${+r.active ? 'Pause' : 'Resume'}</button> <button type="button" class="btn sm" data-del="${r.id}">Delete</button>` : ''}</td></tr>`; }).join('')}</tbody></table>`
    : `<div class="empty">Nothing repeats yet. Set up a recurring invoice for work you bill regularly, such as a support contract.</div>`}`);
  subline([plural(rows.filter(r => +r.active).length, 'active recurring invoice'), due && due + ' due now']);
  if ($('#run')) $('#run').onclick = guard(async () => { const r = await post('/recurring/run'); toast(r.created ? plural(r.created, 'invoice') + ' created' : 'Nothing is due yet'); recurringView(); });
  $('#main').onclick = guard(async e => {
    const tg = e.target.closest('[data-tg]'), d = e.target.closest('[data-del]');
    if (tg) { await put('/recurring/' + tg.dataset.tg, { active: +tg.dataset.a ? 0 : 1 }); toast(+tg.dataset.a ? 'Paused' : 'Running again'); recurringView(); }
    if (d && await confirmBox('Delete this recurring invoice? Invoices it has already made are kept.', 'Delete')) { await del('/recurring/' + d.dataset.del); toast('Deleted'); recurringView(); }
  });
}
// set up like an invoice: the same lines, with how often and what happens each time in place of the dates
async function recurringEditor(id) {
  const isNew = id === 'new', Q = qs(); await docSave.settle();
  const [contacts, projects] = await Promise.all([get('/contacts?company=0'), get('/projects?company=0')]), from = isNew && +Q.get('from') ? await get('/invoices/' + +Q.get('from')) : null;       // "Repeat this invoice" starts from one
  if (isNew && !from && contacts.length && !cOf0(contacts, +Q.get('contact'))) return await pickClient('recurring', contacts);
  const keep = ({ kind = '', description, details = '', qty, unit_price, disc_pct = 0, disc_amt = 0, notax = false }) => ({ kind, description, details, qty, unit_price, disc_pct, disc_amt, notax });
  let r;
  if (isNew) {
    const c = cOf0(contacts, from ? from.contact_id : +Q.get('contact'));
    if (!c) return view('<div class="empty">Add a contact first.</div>');
    r = { contact_id: c.id, project_id: from?.project_id || null, interval: 'monthly', next_date: from ? [from.issue_date, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].reduce((d, n) => d > today() ? d : addMonthsJS(from.issue_date, n)) : today(), terms_days: termsFor(c), auto_send: 0, active: 1, notes: from?.notes || '', po_number: from?.po_number || '', items: from ? from.items.map(keep) : [{ description: '', qty: 1, unit_price: c.rate || 0 }] };
  } else { r = (await get('/recurring?company=0')).find(x => x.id == id); if (!r) return view('<div class="empty">That recurring invoice has been deleted. <a href="#/recurring">All recurring invoices</a></div>'); }
  await loadItems(r.contact_id);
  const edit = can('recurring', 'edit'), c = cOf0(contacts, r.contact_id), co = coOf(c.company_id), L = c.locale, rate = c.country === 'GB' ? +co.gb_tax_rate : c.country === 'US' ? +co.us_tax_rate : 0, taxl = c.country === 'GB' ? co.gb_tax_label : co.us_tax_label;
  let dirty = false;
  const readForm = () => ({ project_id: +$('#f_project').value || null, interval: $('#f_every').value, next_date: $('#f_next').value, terms_days: +$('#f_terms').value || 0, po_number: $('#f_po').value.trim(), auto_send: $('#f_send').value === '1' ? 1 : 0, notes: $('#f_notes').value, items: readLines().map(keep) });
  const sync = () => { Object.assign(r, readForm()); dirty = true; };
  const recalc = () => {
    const items = readLines(); lineAmounts(items, c.currency, L); document.querySelectorAll('#rows .lt').forEach(e => e.hidden = !rate);
    $('#totals').innerHTML = totalsHtml(docTotalsJS(items, 0, 0, rate), rate, taxl, c.currency, L, 0);
    $('#sendnote').innerHTML = $('#f_send').value === '1' ? (c.email ? `It goes to <b>${esc(c.email)}</b> that day, without you checking it first.` : `<span class="bad">${esc(c.name)} has no email address, so it could not be sent. <a href="#/contact/${c.id}">Add one</a></span>`) : 'It waits in Invoices for you to check and send.';
  };
  const render = () => {
    view(`<form class="recform" id="recForm"><div class="bar rechead"><h1 class="grow">${isNew ? 'New recurring invoice' : 'Recurring invoice'} ${isNew || +r.active ? '' : badge('inactive')}</h1><a class="btn" href="#/recurring" id="recCancel">Cancel</a>${edit ? '<button class="btn primary" id="save">Save</button>' : ''}</div>
    <p class="recsub"><a href="#/contact/${c.id}">${esc(clientLabel(c))}</a></p>
    <div class="card invhead"><div class="invgrid four">
      <div class="field"><label for="f_every">How often</label><select id="f_every">${EVERY.map(([k, l]) => `<option value="${k}" ${k === r.interval ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      <div class="field"><label for="f_next">${isNew ? 'First' : 'Next'} invoice date</label><input id="f_next" type="date" required value="${esc(r.next_date)}"></div>
      <div class="field"><label for="f_terms">Due after (days)</label><input id="f_terms" type="number" min="0" max="365" value="${+r.terms_days}"></div>
      <div class="field"><label for="f_send">Each time</label><select id="f_send"><option value="0">Make a draft to check</option><option value="1" ${+r.auto_send ? 'selected' : ''}>Email it to the client</option></select></div>
      <div class="field"><label for="f_project">Project (optional)</label><select id="f_project"><option value="">—</option>${projects.filter(p => p.contact_id == r.contact_id).map(p => `<option value="${p.id}" ${p.id == r.project_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="f_po">PO number (optional)</label><input id="f_po" maxlength="60" autocomplete="off" value="${esc(r.po_number || '')}"></div></div><p class="muted" id="sendnote" aria-live="polite"></p></div>
    <table class="items"><thead><tr><th>Description</th><th style="width:84px">Qty</th><th style="width:124px">Unit price</th><th class="r" style="width:96px">Amount</th><th style="width:30px"></th></tr></thead><tbody id="rows">${r.items.map((it, i) => lineRow(it, i, r.items.length, !edit)).join('')}</tbody></table>
    <p class="recadd"><button type="button" class="btn sm" id="addrow">+ Add line</button> <button type="button" class="btn sm" id="addhead">+ Heading</button> <span class="muted">Type {month}, {last month} or {year} in a line and each invoice fills in its own.</span></p>
    <div class="docfoot"><div><div class="field"><label for="f_notes">Notes (shown on each invoice)</label><textarea data-fmt id="f_notes">${esc(r.notes || '')}</textarea></div></div><div><div class="totals" id="totals"></div></div></div></form>`);
    addButtons(sync, () => r.items, render); recalc();
    if (!edit) $('#recForm').querySelectorAll('input,select,textarea').forEach(x => x.disabled = true);
    $('#main').oninput = $('#main').onchange = e => { if (e.target.closest('#recForm')) { dirty = true; recalc(); } };
    $('#main').onclick = guard(async e => {
      if (e.target.id === 'recCancel' && dirty) { e.preventDefault(); if (await confirmBox('Discard your changes?', 'Discard')) location.hash = '#/recurring'; return; }
      const b = e.target.closest('button'); if (b) lineClick(b, sync, () => r.items, render);
    });
    $('#recForm').onsubmit = guard(async e => {
      e.preventDefault(); const b = readForm();
      if (!b.items.some(i => !i.kind && i.description.trim())) return toast('Describe at least one line', true);
      if (isNew) await post('/recurring', { ...b, contact_id: c.id, active: 1 }); else await put('/recurring/' + id, b);
      toast(isNew ? `Set up. The first invoice is dated ${fdate(b.next_date, L)}` : 'Saved'); location.hash = '#/recurring';
    });
  };
  render();
}
const addMonthsJS = (d, n) => { const [y, m, x] = d.split('-').map(Number), t = new Date(Date.UTC(y, m - 1 + n, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate(); t.setUTCDate(Math.min(x, last)); return t.toISOString().slice(0, 10); };

/* ---------- recently deleted ---------- */
async function deletedView() {
  const r = await get('/deleted'), L = appLocale();
  view(`<div class="bar"><h1 class="grow">Recently deleted</h1></div><p class="muted">What you delete stays here for ${r.keep} days, with everything that went with it. After that it is gone for good.</p>
  ${r.rows.length ? `<table><thead><tr><th>What</th><th>Name</th><th>Deleted</th><th>Kept until</th><th></th></tr></thead><tbody>${r.rows.map(x => `<tr data-tid="${x.id}"><td>${esc(x.kind)}</td><td><b>${esc(x.label)}</b>${x.with > 0 ? `<div class="pl muted">with ${plural(x.with, 'linked record')}</div>` : ''}</td><td data-sort="${esc(x.date)}">${esc(fdate(x.date, L))}${x.by ? `<div class="pl muted">by ${esc(x.by)}</div>` : ''}</td><td data-sort="${esc(x.until)}">${esc(fdate(x.until, L))}</td><td class="r"><button type="button" class="btn sm" data-back>Put back</button> <button type="button" class="btn sm" data-gone>Delete for good</button></td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing has been deleted lately.</div>'}`);
  $('#main').onclick = guard(async e => {
    const id = e.target.closest('[data-tid]')?.dataset.tid; if (!id) return;
    if (e.target.matches('[data-back]')) { const b = await post(`/deleted/${id}/restore`); toast('Put back'); if (b.href) location.hash = b.href; else deletedView(); }
    if (e.target.matches('[data-gone]') && await confirmBox('Delete this for good? It cannot be put back after this.', 'Delete for good')) { await del('/deleted/' + id); toast('Deleted for good'); deletedView(); }
  });
}

/* ---------- reports ---------- */
async function reportsView() {
  const year = qs().get('year') || '', L = appLocale(), mon = m => new Date(m + '-15T12:00:00Z').toLocaleString(L, { month: 'short', timeZone: 'UTC' }), monLong = m => new Date(m + '-15T12:00:00Z').toLocaleString(L, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const [r, pl] = await Promise.all([get(year ? '/reports?year=' + year : '/reports?period=12m'), can('contacts') ? get('/reports/pipeline').catch(() => null) : null]), max = Math.max(1, ...r.months.map(m => m.base));
  const yrs = [0, 1, 2, 3].map(i => new Date().getFullYear() - i);
  view(`<div class="printhead"><b>${esc((COS.find(c => c.id == scopeId()) || COS[0] || {}).name || 'Report')}</b><span>Reports for ${esc(r.year)} · generated ${esc(fdate(today()))}</span></div>
  <div class="bar"><h1 class="grow">Reports</h1>${can('invoices') ? '<a class="btn" href="#/reports/clients">Sales by client</a><a class="btn" href="#/reports/payments">Payments received</a><a class="btn" href="#/reports/builder">Build an invoice report</a>' : ''}<button class="btn primary" id="rprint">Print / save as PDF</button><select id="yr" aria-label="Period"><option value="">Last 12 months</option>${yrs.map(y => `<option ${y == year ? 'selected' : ''}>${y}</option>`).join('')}</select><button class="btn" id="rcsv">Download CSV</button></div>
  <h2>Payments received by month (${esc(r.base)} equivalent, at each invoice's exchange rate)</h2>
  <div class="card"><div class="bars">${r.months.map((m, i) => `<button type="button" data-bar="${i}" aria-label="${esc(monLong(m.month))}: ${esc(money(Math.round(m.base), r.base))}"><i style="height:${m.base / max * 120}px"></i>${esc(mon(m.month))}</button>`).join('')}</div>
  <p><b>Total ${money(Math.round(r.months.reduce((a, m) => a + m.base, 0)), r.base)}</b> <span id="barSay" class="muted" aria-live="polite">Choose a month to see what came in.</span></p></div>
  <h2>Profit & loss — cash basis (${esc(r.year)})</h2>${Object.keys(r.pnl).length ? `<table><thead><tr><th>Currency</th><th class="r">Payments received</th><th class="r">Expenses</th><th class="r">Net</th></tr></thead><tbody>${Object.entries(r.pnl).map(([c, v]) => `<tr><td>${c}</td><td class="r">${money(v.income, c)}</td><td class="r">${money(v.expenses, c)}</td><td class="r"><b>${money(v.income - v.expenses, c)}</b></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No income or expenses yet</div>'}
  <div class="two"><div><h2>By client</h2>${r.clients.length ? `<table><tbody>${r.clients.map(c => `<tr><td>${esc(c.name)}</td><td class="r">${money(Math.round(c.amount), r.base)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No payments in this period</div>'}</div>
  <div><h2>Receivables ageing</h2>${Object.keys(r.aging).length ? `<table><thead><tr><th>Currency</th><th class="r">Current</th><th class="r">1–30</th><th class="r">31–60</th><th class="r">60+</th></tr></thead><tbody>${Object.entries(r.aging).map(([c, b]) => `<tr><td>${c}</td>${['current', '1-30', '31-60', '60+'].map(k => `<td class="r">${money(b[k], c)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing outstanding</div>'}
  <h2>Tax on invoices issued in ${esc(r.year)}</h2>${Object.keys(r.tax).length ? `<table><tbody>${Object.entries(r.tax).map(([k, v]) => { const [c, l] = k.split('|'); return `<tr><td>${esc(l)} (${c})</td><td class="r">${money(v, c)}</td></tr>`; }).join('')}</tbody></table>` : '<div class="empty">No tax charged</div>'}</div></div>
  ${can('invoices|quotes') ? `<h2>Sales by product &amp; service (${esc(r.year)})</h2>${r.items && r.items.length ? `<table><thead><tr><th>Item</th><th class="r">Qty</th><th class="r">Invoices</th><th class="r">Billed (before tax)</th></tr></thead><tbody>${r.items.map(x => `<tr><td>${esc(x.name)}${x.saved ? '' : ' <span class="tag" title="Not on your Products &amp; services list yet">not saved</span>'}</td><td class="r">${+(+x.qty).toFixed(2)}</td><td class="r">${x.invoices}</td><td class="r">${money(x.amount, x.currency)}</td></tr>`).join('')}</tbody></table><p class="muted">Sent and paid invoices issued in ${esc(r.year)}, grouped by line description. Drafts and void invoices are left out. <a href="#/products">Manage products &amp; services</a></p>` : '<div class="empty">No invoiced items in this period.</div>'}` : ''}`);
  $('#main').insertAdjacentHTML('beforeend', pipelineReport(pl));
  const say = e => { const b = e.target.closest('[data-bar]'); if (!b) return; const m = r.months[+b.dataset.bar]; $('#main').querySelectorAll('[data-bar]').forEach(x => x.classList.toggle('on', x === b)); $('#barSay').innerHTML = `${esc(monLong(m.month))}: <b>${money(Math.round(m.base), r.base)}</b>${Object.keys(m.by_currency).length > 1 || Object.keys(m.by_currency).some(c => c !== r.base) ? ' (' + esc(curMap(m.by_currency)) + ')' : ''}`; };
  for (const ev of ['click', 'mouseover', 'focusin']) $('#main').querySelector('.bars').addEventListener(ev, say);
  $('#yr').onchange = () => location.hash = '#/reports' + ($('#yr').value ? '?year=' + $('#yr').value : '');
  $('#rprint').onclick = () => window.print();
  $('#rcsv').onclick = () => {                                   // everything on this page, as one spreadsheet-friendly file
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`, row = a => a.map(q).join(','), n = v => (v / 100).toFixed(2), L = [];
    L.push(row(['Payments received by month (' + r.base + ' equivalent)', r.year]), row(['Month', 'Amount']), ...r.months.map(m => row([m.month, n(m.base)])), '');
    L.push(row(['Profit and loss, cash basis']), row(['Currency', 'Payments received', 'Expenses', 'Net']), ...Object.entries(r.pnl).map(([c, v]) => row([c, n(v.income), n(v.expenses), n(v.income - v.expenses)])), '');
    L.push(row(['By client (' + r.base + ')']), row(['Client', 'Amount']), ...r.clients.map(c => row([c.name, n(c.amount)])), '');
    L.push(row(['Receivables ageing']), row(['Currency', 'Current', '1-30', '31-60', '60+']), ...Object.entries(r.aging).map(([c, b]) => row([c, ...['current', '1-30', '31-60', '60+'].map(k => n(b[k]))])), '');
    L.push(row(['Tax on invoices issued']), row(['Tax', 'Amount']), ...Object.entries(r.tax).map(([k, v]) => { const [c, l] = k.split('|'); return row([l + ' (' + c + ')', n(v)]); }));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + L.join('\r\n')], { type: 'text/csv' })); a.download = `reports-${r.from.slice(0, 7)}-to-${r.to.slice(0, 7)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
}

/* ---------- settings ---------- */
async function loadAbout() {
  const box = $('#aboutKv'); if (!box) return;
  const a = await get('/about', true), mb = n => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB', up = s => s < 3600 ? Math.round(s / 60) + ' min' : s < 86400 ? (s / 3600).toFixed(1) + ' h' : (s / 86400).toFixed(1) + ' days';
  const rows = [['Version', a.version], ['Build', '#' + a.build + (a.date || a.commit ? ' (' + [a.date, a.commit].filter(Boolean).join(', ') + ')' : '')], ['Server', 'Node ' + a.node + ', running for ' + up(a.uptime_s)], ...(a.data_dir ? [['Data folder', a.data_dir], ['Database size', mb(a.db_bytes || 0)], ['Web address', a.base_url]] : [])];
  box.innerHTML = rows.map(([k, v]) => `<div>${esc(k)}</div><div>${esc(v)}</div>`).join('');
  $('#aboutCopy').onclick = async () => { try { await navigator.clipboard.writeText(rows.map(([k, v]) => k + ': ' + v).join('\n')); toast('Copied'); } catch { toast('Could not copy', true); } };
}
// Settings › Data & backups › Start fresh: tick what to clear, choose the next numbers, type the phrase
async function freshStart() {
  const d = await get('/data/fresh'), box = $('#freshCard'), many = { 'time entry': 'time entries', entry: 'entries' };
  const list = g => g.counts.filter(c => c[1]).map(([l, n]) => plural(n, l, many[l])).join(', ') || 'nothing to clear';
  box.innerHTML = `<h3>Start fresh</h3><form id="freshForm"><fieldset class="fresh"><legend>What to clear, for all companies</legend>${d.groups.map(g => `<label class="chk"><input type="checkbox" name="g" value="${g.key}"><span><b>${esc(g.label)}</b><small>${esc(list(g))}</small></span></label>`).join('')}</fieldset>
    <div id="freshNums" hidden><h4>Next numbers</h4>${d.companies.map(c => `<fieldset class="fresh"><legend>${esc(c.name)}</legend><div class="frnum">${[['invoice', 'Invoice', c.invoice_prefix, 1], ['quote', 'Quote', c.quote_prefix, 1], ['credit', 'Credit note', c.credit_prefix, 1]].map(([k, l, px, n]) => `<div class="field"><label for="fr_${k}${c.id}">${l}</label><input id="fr_${k}${c.id}" type="number" min="1" max="1000000000" step="1" required data-co="${c.id}" data-num="${k}" data-px="${esc(px)}" data-dg="${c.number_digits}" value="${n}"><small class="muted"></small></div>`).join('')}</div></fieldset>`).join('')}</div>
    <p id="freshSum" role="status"></p>
    <p class="muted">A backup is made first and listed under Backups above. Backups are kept for the newest ${d.keep} only, so download this one if you may want it later. Restoring it brings everything back. People who asked not to be emailed stay on the do-not-contact list.</p>
    <div class="field"><label for="freshSure">Type START FRESH to confirm</label><input id="freshSure" autocomplete="off" autocapitalize="characters"></div>
    <div class="actions"><button class="btn danger" id="freshDo" disabled>Clear</button><button type="button" class="btn" id="freshNo">Cancel</button></div></form>`;
  const form = $('#freshForm'), boxes = [...form.querySelectorAll('[name=g]')], on = () => new Set(boxes.filter(x => x.checked).map(x => x.value));
  const paint = () => {
    const forced = new Set(); for (const g of d.groups) if (boxes.find(x => x.value === g.key).checked) g.needs.forEach(n => forced.add(n));
    boxes.forEach(x => { if (forced.has(x.value)) x.checked = true; x.disabled = forced.has(x.value); });          // these go with something else that is ticked
    const sel = on(), n = d.groups.filter(g => sel.has(g.key)).reduce((t, g) => t + g.counts.reduce((a, c) => a + c[1], 0), 0);
    $('#freshNums').hidden = !sel.has('money'); form.querySelectorAll('[data-num]').forEach(i => { i.disabled = !sel.has('money'); i.nextElementSibling.textContent = 'First one: ' + docNo(i.dataset.px, i.value, i.dataset.dg); });
    $('#freshSum').innerHTML = sel.size ? `<b>${plural(n, 'record')} will be cleared.</b>` : 'Nothing is ticked yet.';
    $('#freshDo').textContent = sel.size ? `Clear ${plural(n, 'record')}` : 'Clear'; $('#freshDo').disabled = !sel.size || $('#freshSure').value.trim().toUpperCase() !== 'START FRESH';
  };
  form.oninput = e => { e.stopPropagation(); paint(); }; form.onchange = e => { e.stopPropagation(); paint(); }; paint(); boxes[0].focus();
  $('#freshNo').onclick = () => settingsView('data');
  form.onsubmit = guard(async e => {
    e.preventDefault(); if ($('#freshDo').disabled) return; const numbers = {}, sel = on();
    form.querySelectorAll('[data-num]').forEach(i => { (numbers[i.dataset.co] ||= {})[i.dataset.num] = +i.value; });
    $('#freshDo').disabled = true; $('#freshDo').textContent = 'Clearing…';
    let r; try { r = await post('/data/fresh', { groups: [...sel], confirm: $('#freshSure').value, numbers }); } catch (err) { paint(); throw err; }
    try { if (sel.has('projects')) tset(null); Object.keys(localStorage).filter(k => k.startsWith('recent:')).forEach(k => localStorage.removeItem(k)); } catch { /* nothing kept here */ }      // this browser's timer and recent list point at records that are gone
    timerUi(); refreshBadge(); loadLists();
    box.innerHTML = `<h3>Start fresh</h3><p role="status"><b>Done. ${plural(r.cleared, 'record')} cleared.</b></p><p>The backup made just before is <b>${esc(r.backup)}</b>. <a href="/api/backups/${esc(r.backup)}">Download a copy</a></p>`; loadBackupList?.();
  });
}
let loadBackupList = null;
async function settingsView(tab) {
  if (tab === 'users') { location.hash = '#/users'; return; }
  if (typeof tab === 'string' && SET_TABS().some(t => t[0] === tab)) setTab = tab;
  else if (qs().get('drive') || qs().get('drive_error')) setTab = 'data';
  else if (qs().get('mail') || qs().get('mail_error')) setTab = 'email';
  if (!SET_TABS().some(t => t[0] === setTab)) setTab = 'general';
  S = await get('/settings'); const fx = JSON.parse(S.fx);
  const F = (k, label, type = 'text') => `<div class="field"><label>${label}</label>${type === 'textarea' ? `<textarea data-k="${k}">${esc(S[k])}</textarea>` : `<input data-k="${k}" type="${type}" value="${esc(S[k])}">`}</div>`;
  const mode = getPref('theme', 'system'), acc = getPref('accent', '#0a7f55');
  view(`<h1>Settings</h1><p class="muted">Company details, logos, bank accounts, tax defaults, invoice numbering and invoice colour are on the <a href="#/companies">Companies</a> page.</p>${settingsTabs(setTab)}
  <div class="setcol">
  ${true ? `<section class="sset" id="s-general" role="tabpanel" aria-labelledby="t-general" ${setTab==='general'?'':'hidden'}><h2>General</h2><p class="muted sd">How the app looks for you, and your own account.</p>
  <div class="card"><h3>Appearance</h3><div class="field"><label id="themeL">Theme</label><div class="seg" id="modeSeg" role="group" aria-labelledby="themeL">${[['light', 'Light'], ['dark', 'Dark'], ['system', 'Match system']].map(([v, l]) => `<button type="button" data-mode="${v}" aria-pressed="${v === mode}" class="${v === mode ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="field"><label id="contrastL">Contrast</label><div class="seg" id="contrastSeg" role="group" aria-labelledby="contrastL">${[['soft', 'Soft'], ['standard', 'Standard'], ['strong', 'Strong']].map(([v, l]) => `<button type="button" data-contrast="${v}" aria-pressed="${v === document.documentElement.dataset.contrast}" class="${v === document.documentElement.dataset.contrast ? 'on' : ''}">${l}</button>`).join('')}</div><p class="muted" style="margin:6px 0 0;font-size:13px">How strongly cards, fields and labels stand out. Strong is easiest to read; Soft is the gentlest.</p></div>
    <div class="field"><label>Accent colour</label><div class="swatches" id="swatches">${ACCENTS.map(([c, n]) => `<button class="sw ${c === acc ? 'on' : ''}" data-accent="${c}" aria-pressed="${c === acc}" title="${n}" style="background:${c}"></button>`).join('')}<input type="color" id="customAccent" value="${acc}" title="Custom colour"></div></div>
    <p class="muted">Saved in this browser only. This changes the app, not your invoices.</p></div>
  <div class="card" id="aboutCard"><h3>About this CRM</h3><div class="kv" id="aboutKv"><div>Version</div><div>Loading…</div></div><p><button type="button" class="btn sm" id="aboutCopy">Copy details</button></p></div>
  <div class="card"><h3>Credit on client pages</h3><p>Built by <a href="https://boxtobox.tech" target="_blank" rel="noopener">BoxToBox.tech</a>.</p><div class="field cb"><label><input type="checkbox" id="poweredBy" ${S.powered_by === '0' ? '' : 'checked'}> Show “Powered by BoxToBox.tech” on client pages and emails</label></div><p class="muted">A small credit at the bottom of the invoice, quote, client portal and enquiry pages, and in invoice emails.</p></div>
  <div class="card" id="aiCard"></div>
  <div class="card"><h3>Simple mode</h3><div class="field cb"><label><input type="checkbox" id="simpleMode" ${S.simple_mode === '1' ? 'checked' : ''}> Show only the essentials</label></div><p class="muted">Keeps Quotes, Expenses, Recurring and Reports out of the menu until you have something on them. Nothing is deleted, and you can switch it off any time.</p></div>
  ${ME.is_admin ? `<div class="card" id="outCard"><h3>Signing out</h3><div class="two">
    <div class="field"><label for="idleSel">Sign out when idle</label><select id="idleSel">${[15, 30, 60, 120, 240, 480, 720, 1440, 0].map(m => `<option value="${m}" ${m === +(S.idle_minutes ?? 120) ? 'selected' : ''}>${m ? 'After ' + window.idle.lengthOf(m) : 'Never'}</option>`).join('')}</select></div>
    <div class="field"><label for="daysSel">Sign in again after</label><select id="daysSel">${[1, 7, 14, 30].map(d => `<option value="${d}" ${d === +(S.session_days ?? 14) ? 'selected' : ''}>${plural(d, 'day')}</option>`).join('')}</select></div></div>
    <p class="muted">For everyone, on every device. People get a warning a minute before they are signed out for being idle, and a running timer keeps going. The second limit applies even to someone who uses the CRM every day.</p></div>` : ''}
  ${ME.is_admin ? calendarCard() : ''}
  <div class="card"><h3>Your profile</h3><p class="muted">Your name, email, phone, password, two-factor sign-in and signed-in devices are under your name at the top right. <a href="#/account">Open your profile</a></p></div>
  </section>` : ''}
  ${true ? `<section class="sset" id="s-business" role="tabpanel" aria-labelledby="t-business" ${setTab==='business'?'':'hidden'}><h2>Business defaults</h2><p class="muted sd">Defaults for new clients, currencies, saved invoice items and the dropdown lists used across the CRM.</p>
  <div class="card"><h3>System defaults (used for new clients)</h3><div class="two">
    <div class="field"><label>Country</label><select data-k="default_country">${COUNTRIES.map(([v, l]) => `<option value="${v}" ${v === S.default_country ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="field"><label>Currency</label><select data-k="default_currency">${CURRENCIES.map(c => `<option ${c === S.default_currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
    <div class="field"><label>Date format</label><select data-k="default_locale"><option value="en-US" ${S.default_locale === 'en-US' ? 'selected' : ''}>MM/DD/YYYY (US)</option><option value="en-GB" ${S.default_locale === 'en-GB' ? 'selected' : ''}>DD/MM/YYYY (UK)</option></select></div>
    <div class="field"><label>Hourly rate (major units, e.g. 150)</label><input data-k="default_rate" type="number" step="0.01" value="${((+S.default_rate || 0) / 100)}"></div></div>
    <div class="field"><label>Business timezone (decides what "today" is for due dates and overdue)</label><input data-k="timezone" list="tzlist" value="${esc(S.timezone || '')}" placeholder="e.g. America/Los_Angeles"><datalist id="tzlist">${(Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : []).map(z => `<option>${z}</option>`).join('')}</datalist><div class="muted">This browser is in ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}.</div></div>
    <p class="muted">Each client can override country, currency, date format, hourly rate and payment terms on its own record. Rate cascade: time entry → project → client → system default.</p></div>
  <div class="card"><h3>Currencies</h3><div class="field"><label>Reporting (base) currency</label><select data-k="base_currency">${CURRENCIES.map(c => `<option ${c === S.base_currency ? 'selected' : ''}>${c}</option>`).join('')}</select></div>
  <label class="muted">Exchange rates: 1 unit = ? base currency (stamped on each invoice when created; used for reports only)</label><div class="two">${CURRENCIES.map(c => `<div class="field"><label>${c}</label><input data-fx="${c}" type="number" step="0.0001" value="${fx[c] ?? 1}"></div>`).join('')}</div></div>
  ${can('contacts|settings') ? listsCard() + cfCard() : ''}
  <div class="card" id="mileCard"><h3>Mileage</h3><div class="two"><div class="field"><label>Rate per distance unit (e.g. 0.70)</label><input id="mileRate" type="number" step="0.001" min="0" value="${((+S.mileage_rate || 0) / 100).toFixed(3).replace(/0$/, '')}"></div><div class="field"><label>Unit</label><select id="mileUnit"><option value="mi" ${S.mileage_unit !== 'km' ? 'selected' : ''}>Miles</option><option value="km" ${S.mileage_unit === 'km' ? 'selected' : ''}>Kilometres</option></select></div></div><p class="muted">Used to prefill the rate when you add an expense with a distance. The amount is distance × rate, in the expense currency.</p></div>
  <div class="card" id="qaCard"><h3>When a client accepts a quote</h3><div class="field cb"><label><input type="checkbox" id="qaOn" ${S.quote_accept_invoice === '1' ? 'checked' : ''}> Create a draft invoice automatically</label></div>
  <div class="two"><div class="field"><label>Deposit % (0 = one invoice for the full amount)</label><input id="qaDep" type="number" min="0" max="99" value="${esc(S.quote_accept_deposit || '0')}"></div><div class="field"><label>Days until the balance invoice is dated</label><input id="qaDays" type="number" min="0" max="365" value="${esc(S.quote_accept_balance_days || '30')}"></div></div>
  <p class="muted">Invoices are always created as drafts. Nothing is sent to the client until you send it.</p></div>

  </section>` : ''}
  ${true ? `<section class="sset" id="s-email" role="tabpanel" aria-labelledby="t-email" ${setTab==='email'?'':'hidden'}><h2>Email &amp; payments</h2><p class="muted sd">Connect email and payments, and choose how email to clients behaves.</p>
  ${ME.is_admin ? '<div id="intBox"><div class="card muted">Loading connections…</div></div><div id="mailSyncBox"></div><div id="calSyncBox"></div>' : `<div class="card"><h3>Email &amp; payments</h3><p>${S.smtp_enabled ? '✅ Email is connected.' : '⚠️ Email is not connected.'} ${S.stripe_enabled ? '✅ Card payments are on.' : '⚠️ Card payments are off.'}</p><p class="muted">An administrator manages these connections.</p></div>`}
  ${can('contacts|settings') ? emailCard() : ''}
  </section>` : ''}
  ${ME.is_admin ? `<section class="sset" id="s-website" role="tabpanel" aria-labelledby="t-website" ${setTab==='website'?'':'hidden'}><h2>Website enquiry form</h2><p class="muted sd">A public form that turns website visitors into leads.</p>
  ${enquiryCard()}
  </section>` : ''}
  ${true ? `<section class="sset" id="s-data" role="tabpanel" aria-labelledby="t-data" ${setTab==='data'?'':'hidden'}><h2>Data &amp; backups</h2><p class="muted sd">Back up, export, or move data in from an older version.</p>
  ${csvCard()}${phoneSyncCard()}${apiCard()}
  <div class="card"><h3>Backups</h3><p class="muted">A snapshot is taken automatically once a day and the newest ${esc(S.backup_keep)} are kept. Stored on the server at <code id="bdir"></code> — also download copies regularly or point BACKUP_DIR at a synced/off-server folder.</p>
    ${F('backup_keep', 'Snapshots to keep', 'number')}<button class="btn" id="bnow">Back up now</button><div id="blist" style="margin-top:10px"></div></div>
  ${ME.is_admin ? driveCard() : ''}
  <div class="card"><h3>Export data (CSV)</h3><p>${['organizations', 'contacts', 'deals', 'projects', 'time', 'invoices', 'invoice_lines', 'payments', 'expenses', 'activities'].map(t => `<a class="btn sm" href="/api/export/${t}.csv">${t.replace('_', ' ')}</a>`).join(' ')}</p><p class="muted">Invoice PDFs: open any invoice and click PDF.</p></div>
  ${ME.is_admin ? `<div class="card" id="impCard"><h3>Move data from an older version</h3><p class="muted">Bring your clients, projects, time, invoices and settings from an older copy of this app into this one. Choose the old <code>crm.db</code> file (inside the old app's <code>data</code> folder). If the old app is still running, stop it first or use one of its backups so nothing recent is missed.</p>
    <div class="field"><label>Old database file (crm.db)</label><input type="file" id="impFile"></div>
    <div class="field"><label>Old <code>.secret</code> file <span class="muted">(optional — keeps saved email and Stripe settings; it is in the same folder, and may be hidden)</span></label><input type="file" id="impSecret"></div>
    <button class="btn" id="impGo">Check the file</button>
    <p class="muted">Nothing changes until you confirm. This copy is backed up first, and that backup can be restored from the Backups list above.</p></div>
  <div class="card"><h3>Recently deleted</h3><p>Anything you delete is kept for 30 days, so you can put it back. <a href="#/deleted">See what has been deleted</a></p></div>
  <div class="card" id="freshCard"><h3>Start fresh</h3><p class="muted">Clear out what you entered while trying the CRM. You choose what goes. Your companies, logos, settings, email, templates, products and users stay, and a backup is made first.</p><button class="btn" id="freshGo">Choose what to clear</button></div>` : ''}
  </section>` : ''}
  </div>
  <div class="savebar" id="setBar" hidden><button class="btn primary" id="save">Save settings</button><span class="muted">You have changes that are not saved yet.</span></div>`);
  wireSettingsExtras();
  loadAbout();
  const showTab = k => { if (k === 'users') { location.hash = '#/users'; return; } setTab = k; location.hash.startsWith('#/settings') && history.replaceState(null, '', '#/settings/' + k); $('#main').querySelectorAll('.setnav [data-tab]').forEach(b => { const on = b.dataset.tab === k; b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; }); $('#main').querySelectorAll('.sset').forEach(x => x.hidden = x.id !== 's-' + k); };
  wireTabNav(showTab);
  const dot = (k, msg) => { const d = $('#main').querySelector(`[data-tab="${k}"] .tdot`); if (d) { d.hidden = false; d.title = msg; } };
  if (!S.smtp_enabled) dot('email', 'Email is not connected yet');
  if (ME.is_admin) get('/backups/drive', true).then(d => { if (d.targets.some(t => t.last_ok === false)) dot('data', 'A Google Drive backup failed'); }).catch(() => { });
  // the choice is marked in place: redrawing the page would take keyboard focus away from the button just used
  const mark = (box, b) => box.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
  $('#modeSeg').onclick = e => { const b = e.target.closest('[data-mode]'); if (b) { setPref('theme', b.dataset.mode); applyTheme(); mark($('#modeSeg'), b); } };
  $('#contrastSeg').onclick = e => { const b = e.target.closest('[data-contrast]'); if (b) { setPref('contrast', b.dataset.contrast); applyTheme(); mark($('#contrastSeg'), b); } };
  $('#swatches').onclick = e => { const b = e.target.closest('[data-accent]'); if (b) { setPref('accent', b.dataset.accent); applyTheme(); mark($('#swatches'), b); $('#customAccent').value = b.dataset.accent; } };
  $('#customAccent').oninput = e => { setPref('accent', e.target.value); applyTheme(); mark($('#swatches'), [...$('#swatches').querySelectorAll('button')].find(b => b.dataset.accent === e.target.value)); };
  if ($('#mileCard')) $('#mileCard').onchange = guard(async () => { await put('/settings', { mileage_rate: Math.round((parseFloat($('#mileRate').value) || 0) * 100), mileage_unit: $('#mileUnit').value }); S = await get('/settings'); toast('Saved'); });
  if ($('#qaCard')) $('#qaCard').onchange = guard(async () => { await put('/settings', { quote_accept_invoice: $('#qaOn').checked ? 1 : 0, quote_accept_deposit: +$('#qaDep').value || 0, quote_accept_balance_days: +$('#qaDays').value || 0 }); S = await get('/settings'); toast('Saved'); });
  if ($('#aiCard') && window.aiSettingsCard) aiSettingsCard($('#aiCard'));
  if ($('#poweredBy')) $('#poweredBy').onchange = guard(async e => { await put('/settings', { powered_by: e.target.checked ? 1 : 0 }); S = await get('/settings'); toast(e.target.checked ? 'Credit shown' : 'Credit hidden'); });
  if ($('#outCard')) $('#outCard').onchange = guard(async () => { await put('/settings', { idle_minutes: +$('#idleSel').value, session_days: +$('#daysSel').value }); S = await get('/settings'); ME.idle = +S.idle_minutes; window.idle.start(ME.idle); toast('Saved'); });
  if ($('#simpleMode')) $('#simpleMode').onchange = guard(async e => { await put('/settings', { simple_mode: e.target.checked ? 1 : 0 }); S = await get('/settings'); applyNav(); toast(e.target.checked ? 'Simple mode on' : 'Simple mode off'); settingsView(); });
  if ($('#intBox')) integrationsUi();
  if ($('#mailSyncBox')) mailSyncUi();
  if ($('#calSyncBox')) calSyncUi();
  const loadBackups = guard(async () => {
    const b = await get('/backups'); $('#bdir').textContent = b.dir;
    $('#blist').innerHTML = b.backups.length ? `<table><tbody>${b.backups.slice(0, 8).map(x => `<tr><td>${esc(new Date(x.created).toLocaleString())}</td><td>${(x.size / 1024).toFixed(0)} KB</td><td class="r"><a href="/api/backups/${esc(x.name)}">download</a>${ME.is_admin ? ` · <span class="link" data-restore="${esc(x.name)}">restore</span>` : ''}</td></tr>`).join('')}</tbody></table>` : '<span class="muted">No backups yet</span>';
  });
  loadBackupList = $('#blist') ? loadBackups : null; if ($('#blist')) loadBackups();
  const pc = $('.prodlink .muted'); if (pc) get('/catalog', true).then(r => { pc.textContent = `${r.length} saved · open the page to add or edit`; }).catch(() => { });
  const IMP_LABEL = { users: 'Users', companies: 'Companies', contacts: 'Contacts', projects: 'Projects', time_entries: 'Time entries', quotes: 'Quotes', invoices: 'Invoices', payments: 'Payments', expenses: 'Expenses', recurring: 'Recurring', activities: 'Notes', deals: 'Leads', contact_points: 'Extra phones & emails' };
  const importFlow = guard(async ({ file, secret, backup }) => {
    const send = async (dry, pw) => {
      const h = { 'Content-Type': 'application/octet-stream', 'x-crm-import': '1' }; if (secret) h['x-old-secret'] = secret; if (pw) h['x-confirm-password'] = pw;
      const r = await fetch('/api/data/import?' + (dry ? 'dry=1&' : '') + (backup ? 'backup=' + encodeURIComponent(backup) : ''), { method: 'POST', headers: h, body: backup ? undefined : file });
      const j = await r.json().catch(() => ({})); if (!r.ok) { toast(j.error || 'Import failed', true); throw Object.assign(new Error(j.error || 'Import failed'), { shown: true }); } return j;
    };
    const p = await send(true);
    const rows = Object.keys(IMP_LABEL).filter(k => p.old[k] !== null).map(k => `<tr><td>${IMP_LABEL[k]}</td><td class="r">${p.old[k]}</td><td class="r muted">${p.current[k] ?? 0}</td></tr>`).join('');
    const v = await modal(backup ? 'Restore this backup?' : 'Replace the data here?', [
      { type: 'note', html: `<table><thead><tr><th></th><th class="r">Will be loaded</th><th class="r">Here now</th></tr></thead><tbody>${rows}</tbody></table><p>This <b>replaces</b> everything shown above with the loaded data, and you will be signed out. People sign in again with the passwords from the loaded data. A backup of what is here now is made first.</p>` },
      { name: 'pw', label: 'Your current password', type: 'password' }, { name: 'sure', label: 'Type REPLACE to confirm' }], {}, { submit: 'Replace the data' });
    if (!v) return; if (v.sure.trim().toUpperCase() !== 'REPLACE') return toast('Type REPLACE to confirm', true); if (!v.pw) return toast('Enter your password', true);
    const r = await send(false, v.pw);
    await modal('Done', [{ type: 'note', html: `<p>The data has been loaded. Your previous data was saved as <b>${esc(r.safety_backup)}</b> in the Backups list.</p>${r.secrets_dropped.length ? `<p>These saved settings could not be carried over and need entering again: <b>${esc(r.secrets_dropped.join(', '))}</b>.</p>` : ''}<p>You will now sign in again.</p>` }], {}, { submit: 'Sign in again' });
    location.reload();
  });
  if ($('#impGo')) $('#impGo').onclick = async () => {
    const f = $('#impFile').files[0]; if (!f) return toast('Choose the old crm.db file first', true);
    const sf = $('#impSecret').files[0]; let secret = ''; if (sf) { if (sf.size > 1000) return toast('That does not look like a .secret file', true); secret = (await sf.text()).trim(); }
    importFlow({ file: f, secret });
  };
  if ($('#freshGo')) $('#freshGo').onclick = guard(freshStart);
  if ($('#blist')) $('#blist').addEventListener('click', e => { const n = e.target.dataset.restore; if (n) importFlow({ backup: n }); });
  if ($('#bnow')) $('#bnow').onclick = guard(async () => { await post('/backups'); toast('Backup created'); loadBackups(); });
  $('#save').onclick = guard(async () => {
    const body = {}; document.querySelectorAll('[data-k]').forEach(el => body[el.dataset.k] = el.value);
    body.default_rate = Math.round((+body.default_rate || 0) * 100); body.fx = {}; document.querySelectorAll('[data-fx]').forEach(el => body.fx[el.dataset.fx] = +el.value || 1);
    await put('/settings', body); S = await get('/settings'); toast('Settings saved'); $('#setBar').hidden = true;
  });
  for (const ev of ['input', 'change']) $('#main').addEventListener(ev, e => { if (e.target.matches('[data-k], [data-fx]')) $('#setBar').hidden = false; }, { signal: viewAbort.signal });      // most switches and lists save by themselves; the bar shows only when something is waiting
}

async function accountView() {      // password, two-factor and signed-in devices; opened from the user menu in the header
  view(`<div class="bar"><h1 class="grow">Your profile</h1></div><div class="card" id="acct"><div id="acctBody" class="muted">Loading…</div></div>`);
  const loadAcct = guard(async () => {
    const a = await get('/account', true), ago = t => new Date(t).toLocaleString();
    $('#acctBody').className = '';
    $('#acctBody').innerHTML = `<h4>Your details</h4>
    <form id="prof" class="profgrid">
      <label>First name<input name="first_name" value="${esc(a.first_name)}" autocomplete="given-name" required></label>
      <label>Last name<input name="last_name" value="${esc(a.last_name)}" autocomplete="family-name"></label>
      <label>Email (you sign in with this)<input name="email" type="text" inputmode="email" value="${esc(a.email)}" autocomplete="username" required></label>
      <label>Phone<input name="phone" type="tel" value="${esc(a.phone)}" autocomplete="tel"></label>
      ${a.email_is_address ? `<div class="full emailstat">${a.email_verified ? '<span class="mailstat ok">✓ Email confirmed: password reset links are sent here</span>' : `<span class="mailstat warn">Email not confirmed yet</span> ${a.can_mail ? '<button type="button" class="btn sm" id="verEmail">Send confirmation email</button>' : '<span class="muted">(email sending isn\'t set up yet)</span>'}`}</div>` : ''}
      <label>Job title<input name="job_title" value="${esc(a.job_title)}" autocomplete="organization-title"></label>
      <div class="full"><button class="btn primary" id="profSave">Save details</button></div>
    </form>
    <h4>Password</h4>
    <p><button class="btn" id="pwb">Change password</button></p>
    <h4>Two-factor sign-in</h4>
    ${a.totp_enabled ? `<p>✅ On. You need a code from your authenticator app each time you sign in. <span class="muted">${a.recovery_left} recovery code${a.recovery_left === 1 ? '' : 's'} left.</span></p><button class="btn" id="tfaOff">Turn off</button>`
      : `<p class="muted">Add a second step at sign-in using an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).</p><button class="btn primary" id="tfaOn">Set up two-factor</button>`}
    <h4>Passkeys</h4><div id="pkBox"></div>
    <h4>Signed-in devices</h4>
    <table><tbody>${a.sessions.map(x => `<tr><td>${esc(uaName(x.ua))}${x.current ? ' <span class="badge">this device</span>' : ''}</td><td class="muted">${esc(x.ip || '')}</td><td class="muted">${esc(ago(x.created))}</td></tr>`).join('')}</tbody></table>
    ${a.sessions.length > 1 ? '<p><button class="btn sm" id="revoke">Sign out other devices</button></p>' : ''}`;
    if (window.drawPasskeys) window.drawPasskeys($('#pkBox')).catch(() => { });
    $('#verEmail') && ($('#verEmail').onclick = guard(async () => { const r = await post('/account/verify-email'); toast(r.already ? 'Already confirmed' : `Sent. Open the link in the email to ${r.to}`); $('#verEmail').disabled = true; $('#verEmail').textContent = 'Sent'; }));
    const pf = $('#prof');
    pf.phone.onchange = async () => {      // tidy and check the number as soon as it's typed, like contacts
      const el = pf.phone; if (!el.value.trim()) { el.classList.remove('bad'); el.title = ''; return; }
      try { const r = await get(`/phone/format?number=${encodeURIComponent(el.value)}`); el.value = r.value; el.classList.toggle('bad', !r.valid); el.title = r.valid ? '' : 'This number looks incomplete. Add the area code, or + and the country code.'; } catch { /* keep what was typed */ }
    };
    pf.email.onchange = () => { const v = pf.email.value.trim(), ok = !v.includes('@') || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v); pf.email.classList.toggle('bad', !ok); pf.email.title = ok ? '' : 'This is not a valid email address'; };
    pf.onsubmit = guard(async e => {
      e.preventDefault();
      const body = Object.fromEntries(['first_name', 'last_name', 'email', 'phone', 'job_title'].map(k => [k, pf[k].value]));
      if (body.email.trim().toLowerCase() !== a.email.toLowerCase()) {      // changing the sign-in email: confirm with the current password
        const v = await modal('Confirm your password', [{ name: 'current', label: `Current password (to change your sign-in to ${body.email.trim()})`, type: 'password' }], {}, { submit: 'Save details' });
        if (!v) return; body.current = v.current;
      }
      const r = await put('/account/profile', body);
      Object.assign(ME, { name: r.name, first_name: r.first_name, email: r.email }); paintMe();
      toast('Details saved'); loadAcct();
    });
    $('#pwb').onclick = guard(async () => {
      const v = await modal('Change password', [{ name: 'current', label: 'Current password', type: 'password' }, { name: 'next', label: 'New password', type: 'newpassword' }]);
      if (v) { await post('/password', { ...v, confirm: v.next }); toast('Password changed. Your other devices are signed out.'); loadAcct(); }
    });
    if ($('#revoke')) $('#revoke').onclick = guard(async () => { await post('/account/sessions/revoke-others'); toast('Other devices signed out'); loadAcct(); });
    if ($('#tfaOn')) $('#tfaOn').onclick = guard(async () => {
      const s = await post('/account/2fa/setup'), grp = s.secret.match(/.{1,4}/g).join(' ');
      const v = await modal('Set up two-factor', [
        { type: 'note', html: `<p>1. In your authenticator app choose <b>Add account → Enter a setup key</b> and type this key (or <a href="${esc(s.otpauth)}">open it in an app on this device</a>):</p><p><code style="font-size:15px;user-select:all">${esc(grp)}</code></p><p>2. Enter the 6-digit code the app shows:</p>` },
        { name: 'code', label: 'Code' }], {}, { submit: 'Turn on' });
      if (!v) return;
      const r = await post('/account/2fa/enable', { code: v.code });
      await modal('Save your recovery codes', [{ type: 'note', html: `<p>Each code works <b>once</b> if you lose your phone. They will not be shown again — store them somewhere safe.</p><pre style="font-size:15px;line-height:1.6;user-select:all">${r.recovery_codes.map(esc).join('\n')}</pre>` }], {}, { submit: 'I have saved them' });
      loadAcct();
    });
    if ($('#tfaOff')) $('#tfaOff').onclick = guard(async () => {
      const v = await modal('Turn off two-factor', [{ name: 'password', label: 'Password', type: 'password' }, { name: 'code', label: 'Authenticator code or recovery code' }], {}, { submit: 'Turn off' });
      if (v) { await post('/account/2fa/disable', v); toast('Two-factor turned off'); loadAcct(); }
    });
  });
  loadAcct();
}

const SMTP_PRESETS = { '': ['Choose a provider…', '', '', ''],
  m365: ['Microsoft 365', 'smtp.office365.com', '587', 'The mailbox needs "Authenticated SMTP" turned on (Microsoft 365 admin centre → user → Mail → Manage email apps). If it uses MFA, create an app password.'],
  google: ['Google Workspace / Gmail', 'smtp.gmail.com', '587', 'Turn on 2-Step Verification, then create an app password and use that as the password.'],
  sendgrid: ['SendGrid', 'smtp.sendgrid.net', '587', 'Username is the word apikey; the password is your API key.'],
  postmark: ['Postmark', 'smtp.postmarkapp.com', '587', 'Use your server token as both username and password.'],
  resend: ['Resend', 'smtp.resend.com', '587', 'Username is the word resend; the password is your API key.'],
  mailgun: ['Mailgun', 'smtp.mailgun.org', '587', 'Use the SMTP credentials from your Mailgun domain settings.'],
  brevo: ['Brevo', 'smtp-relay.brevo.com', '587', 'Use the SMTP login and the SMTP key from Brevo (SMTP & API page).'],
  ses: ['Amazon SES', 'email-smtp.us-east-1.amazonaws.com', '587', 'Change us-east-1 to your SES region. Use SMTP credentials created in the SES console, not your AWS keys.'],
  zoho: ['Zoho Mail', 'smtp.zoho.com', '587', 'Use smtp.zoho.eu for EU accounts. With two-factor sign-in, create an app-specific password.'],
  fastmail: ['Fastmail', 'smtp.fastmail.com', '465', 'Create an app password in Fastmail (Settings → Privacy & Security) and use it as the password.'],
  icloud: ['iCloud Mail', 'smtp.mail.me.com', '587', 'Username is your full iCloud email address; the password is an app-specific password from your Apple Account.'],
  outlook: ['Outlook.com / Hotmail', 'smtp-mail.outlook.com', '587', 'For personal Outlook.com accounts. With two-step verification, create an app password.'],
  custom: ['Custom (enter your own server)', '', '', 'Enter your provider\'s mail server and port. 587 (STARTTLS) is the most common; 465 uses SSL.'] };
// the provider dropdown: the saved server picks its preset, or Custom when it matches none
const smtpPresetKey = host => { const h = String(host || '').trim().toLowerCase(); return !h ? '' : Object.keys(SMTP_PRESETS).find(k => k !== 'm365' && k !== 'google' && SMTP_PRESETS[k][1] === h) || 'custom'; };
const smtpPresetTip = host => SMTP_PRESETS[smtpPresetKey(host)][3];
const smtpPresetOptions = host => { const cur = smtpPresetKey(host);
  return Object.entries(SMTP_PRESETS).filter(([k]) => k !== 'google' && k !== 'm365').map(([k, x]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(x[0])}</option>`).join(''); };
const smtpPresetPick = (key, host, port, tip) => {      // fills the server for a known provider; Custom clears a preset's server so you can type yours
  const p = SMTP_PRESETS[key] || SMTP_PRESETS['']; tip.textContent = p[3];
  if (p[1]) { host.value = p[1]; port.value = p[2]; }
  else if (key === 'custom') { if (Object.values(SMTP_PRESETS).some(x => x[1] && x[1] === host.value.trim())) host.value = ''; if (!port.value) port.value = '587'; host.focus(); }
};
const MAIL_STEPS = {
    google: ['In <b>Google Cloud Console</b>, create a project. Under <b>APIs & Services → OAuth consent screen</b> choose <b>Internal</b> (Workspace only). Otherwise the sign-in expires after 7 days.', 'Open <b>Credentials → Create credentials → OAuth client ID → Web application</b> and add the redirect address below.', 'Paste the client ID and secret, then press <b>Sign in with Google</b>.'],
    microsoft: ['In the <b>Entra admin center → App registrations → New registration</b>, add the redirect address below as a <b>Web</b> redirect.', 'Open <b>API permissions → Add → Office 365 Exchange Online → Delegated → SMTP.Send</b>. Then <b>Certificates & secrets → New client secret</b>.', 'Paste the application (client) ID, secret <i>Value</i> and directory (tenant) ID, then press <b>Sign in with Microsoft</b>. The mailbox must have <b>Authenticated SMTP</b> turned on.'] };
// "Coming up": the next meetings with this person from the synced calendars
const meetWhen = m => { const z = /Z$/.test(m.start), d = z ? new Date(m.start) : new Date(m.start + ':00'), loc = appLocale();
  return d.toLocaleDateString(loc, { weekday: 'short', day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' }); };
const meetingsStrip = list => (list || []).length ? `<div class="meetstrip"><span class="muted">Coming up</span>${list.map(m => `<span class="meet"><b>${esc(meetWhen(m))}</b> ${esc(m.title)}${m.location ? ` <span class="muted">· ${esc(m.location.split('\n')[0].slice(0, 60))}</span>` : ''}</span>`).join('')}</div>` : '';

/* Settings → Email: meetings from your calendars on each person's page */
async function calSyncUi() {
  const box = $('#calSyncBox'); if (!box) return;
  const r = await get('/cal-sync', true).catch(() => null); if (!r || !box.isConnected) return;
  const res = id => { const f = r.last && r.last.feeds.find(x => x.id === id); if (!f) return ''; return f.ok ? `<span class="mailstat ok">checked ${esc(new Date(r.last.at).toLocaleString())}${f.logged ? `, ${plural(f.logged, 'meeting')} logged` : ''}${f.upcoming ? `, ${f.upcoming} coming up` : ''}</span>` : `<span class="mailstat bad">${esc(f.error)}</span>`; };
  box.innerHTML = `<div class="card"><h3>Log meetings from your calendar</h3>
    <p class="muted">Meetings with someone in your contacts are added to their page once they've happened, and the next few show at the top of the page. The calendar is read every hour and never changed.</p>
    ${r.feeds.length ? `<table class="calfeeds"><tbody>${r.feeds.map(f => `<tr><td><b>${esc(f.name)}</b><br>${res(f.id)}</td><td class="r"><button class="btn sm" data-calrm="${esc(f.id)}">Remove</button></td></tr>`).join('')}</tbody></table>` : ''}
    <div class="actions-row"><button class="btn" id="calAdd">+ Add a calendar</button>${r.feeds.length ? '<button class="btn" id="calRun">Check now</button>' : ''}</div></div>`;
  $('#calAdd').onclick = guard(async () => {
    const v = await modal('Add a calendar', [{ type: 'note', html: '<p><b>Google Calendar:</b> open Settings, choose the calendar under "Settings for my calendars", then copy <b>Secret address in iCal format</b>.</p><p><b>Outlook / Microsoft 365:</b> Settings → Calendar → Shared calendars → Publish a calendar, choose "Can view all details", then copy the <b>ICS</b> link.</p><p class="muted">Keep this address private: anyone who has it can see the calendar.</p>' },
      { name: 'url', label: 'Calendar address (.ics)' }, { name: 'name', label: 'Name (optional)' }], {}, { submit: 'Add calendar' });
    if (!v || !v.url) return;
    await post('/cal-sync', v); toast('Calendar added'); calSyncUi();
  });
  $('#calRun') && ($('#calRun').onclick = guard(async () => { $('#calRun').disabled = true; $('#calRun').textContent = 'Checking…'; await post('/cal-sync/run'); calSyncUi(); }));
  box.querySelectorAll('[data-calrm]').forEach(b => b.onclick = guard(async () => { if (await confirmBox('Stop reading this calendar? Meetings already logged stay on people\'s pages.')) { await del('/cal-sync/' + b.dataset.calrm); calSyncUi(); } }));
}

/* Settings → Email: log emails to and from clients on their pages automatically (Google / Microsoft 365 sign-in connections) */
async function mailSyncUi() {
  const box = $('#mailSyncBox'); if (!box) return;
  const r = await get('/mail-sync', true).catch(() => null); if (!r || !box.isConnected) return;
  const last = r.last, when = last ? new Date(last.at).toLocaleString() : '';
  const res = !last ? '' : last.note ? `<p class="muted">${esc(last.note)}</p>` : last.accounts.map(a => a.ok ? `<div class="mailstat ok">${esc(a.email)}: checked ${esc(when)}${a.logged ? `, ${plural(a.logged, 'email')} logged` : ''}</div>` : `<div class="mailstat bad">${esc(a.email)}: ${esc(a.error)}</div>`).join('');
  box.innerHTML = `<div class="card"><h3>Log client emails automatically</h3>
    <p class="muted">Every 15 minutes the CRM reads the inbox and sent mail of the mailbox it sends from, and adds each email to or from someone in your contacts to their page (subject and the first few lines). Other emails are ignored, nothing in the mailbox is changed, and the first check looks back 30 days.</p>
    ${r.accounts.length ? `<p>Reads: ${r.accounts.map(a => `<b>${esc(a.email)}</b>`).join(', ')}</p>` : '<p class="muted"><b>Needs a Google or Microsoft 365 sign-in connection</b> (above, or a company\'s own email). A mail server with a password can\'t be read.</p>'}
    <label class="chk"><input type="checkbox" id="msOn" ${r.on ? 'checked' : ''} ${r.accounts.length ? '' : 'disabled'}> Log emails with contacts on their pages</label>
    ${res}<div class="actions-row">${r.on && r.accounts.length ? '<button class="btn" id="msRun">Check now</button>' : ''}</div>
    <p class="muted">Microsoft 365 connections made before this was added need to be reconnected once, to allow reading.</p></div>`;
  $('#msOn').onchange = guard(async e => { await put('/mail-sync', { on: e.target.checked }); toast(e.target.checked ? 'Client emails will be logged' : 'Email logging is off'); mailSyncUi(); });
  $('#msRun') && ($('#msRun').onclick = guard(async () => { $('#msRun').disabled = true; $('#msRun').textContent = 'Checking…'; await post('/mail-sync/run'); mailSyncUi(); }));
}
async function integrationsUi() {
  const box = $('#intBox'); if (!box) return;
  const v = await get('/integrations', true), from = k => v.src[k] === 'env' ? ' <small class="muted">(set by the server environment)</small>' : '';
  const secretIn = (id, isSet, ph) => `<input id="${id}" type="password" autocomplete="new-password" placeholder="${isSet ? '•••••••• saved — leave blank to keep' : esc(ph || '')}">`;
  box.innerHTML = `${v.lost.length ? '<div class="card" style="border-color:#d97706"><b>⚠️ A saved secret could not be read</b><p class="muted">The encryption key for this server changed (or the <code>.secret</code> file in the data folder was lost), so saved passwords or keys need to be entered again.</p></div>' : ''}
  <div class="card"><h3>Public web address</h3><p class="muted">The address your clients use to reach this app, e.g. <code>https://app.boxtobox.tech</code>. It is used in emailed links, payment pages and the Stripe webhook.${from('base_url')}</p>
    <div class="field"><input id="iBase" value="${esc(v.base_url)}" placeholder="https://crm.example.com"></div><button class="btn" id="iBaseSave">Save address</button></div>
  <div class="card" id="mailCard"><h3>Email (shared connection)</h3>
    <div class="mailstat ${v.mail_mode ? (v.mail_status && !v.mail_status.ok ? 'bad' : 'ok') : ''}" id="mailStat" role="status">${v.mail_mode
      ? `<b>${v.mail_status && !v.mail_status.ok ? 'Last email failed' : 'Ready'}</b> — sending as <b>${esc(v.mail_from)}</b> via ${v.mail_mode === 'google' ? 'Google' : v.mail_mode === 'microsoft' ? 'Microsoft 365' : 'SMTP'}.${v.mail_status && !v.mail_status.ok ? `<div>${esc(v.mail_status.message)}</div>` : ''}`
      : 'Not set up yet. Invoices, quotes and reminders can’t be emailed until you connect an account.'}</div>
    <div class="seg wide" role="group" aria-label="Email provider" id="mProv">${[['google', 'Google'], ['microsoft', 'Microsoft 365'], ['smtp', 'Other SMTP']].map(([k, l]) => `<button type="button" data-p="${k}" class="${(v.mail_mode || v.oauth_provider || 'google') === k ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div id="mOauth" class="hidden">
      <ol class="steps" id="mSteps"></ol>
      <div class="field"><label>Redirect address</label><div class="copyrow"><input readonly id="oRedirect" value="${esc(v.redirect_uri)}"><button type="button" class="btn sm" id="oCopy">Copy</button></div>${v.https || /^http:\/\/localhost/.test(v.redirect_uri) ? '' : '<div class="muted">Enter your public https:// web address above first. Providers only accept https (or localhost).</div>'}</div>
      <div class="two"><div class="field"><label>Client ID${from('oauth_client_id')}</label><input id="oId" autocomplete="off"></div><div class="field"><label>Client secret${from('oauth_client_secret')}</label>${secretIn('oSecret', v.oauth_secret_set)}</div></div>
      <div class="field hidden" id="oTenantF"><label>Directory (tenant) ID</label><input id="oTenant" autocomplete="off" placeholder="00000000-0000-0000-0000-000000000000"></div>
      <div class="field"><label>Send from <span class="muted">(optional, defaults to the account you sign in with)</span></label><input id="oFrom" value="${esc(v.smtp_from)}" placeholder="billing@yourdomain.com"></div>
      <div class="actions-row"><button class="btn primary" id="oConnect"></button><button class="btn" id="oTest">Send a test email</button><span class="link" id="oOff">Disconnect</span></div>
    </div>
    <div id="mSmtp" class="hidden">
      <div class="field"><label>Provider</label><select id="iPreset">${smtpPresetOptions(v.smtp_host)}</select><div class="muted" id="iTip">${esc(smtpPresetTip(v.smtp_host))}</div></div>
      <div class="two"><div class="field"><label>Mail server${from('smtp_host')}</label><input id="iHost" value="${esc(v.smtp_host)}" placeholder="smtp.example.com"></div><div class="field"><label>Port</label><input id="iPort" value="${esc(v.smtp_port || '587')}" inputmode="numeric"></div></div>
      <div class="two"><div class="field"><label>Username${from('smtp_user')}</label><input id="iUser" value="${esc(v.smtp_user)}" autocomplete="off"></div><div class="field"><label>Password${from('smtp_pass')}</label>${secretIn('iPass', v.smtp_pass_set)}</div></div>
      <div class="field"><label>Send from</label><input id="iFrom" value="${esc(v.smtp_from)}" placeholder="billing@yourdomain.com"></div>
      <div class="actions-row"><button class="btn primary" id="iMailSave">Save and send a test</button>${v.smtp_pass_set && v.src.smtp_pass === 'app' ? '<span class="link" id="iPassClear">Remove saved password</span>' : ''}</div>
    </div>
    <p class="muted">Set up SPF, DKIM and DMARC for the sending domain so invoices reach the inbox. This is the shared connection. A company can use its own mailbox instead (Companies page → the company → Email); a company without one uses this connection, with its own email as the reply-to.</p></div>
  <div class="card"><h3>Sign in with Google or Microsoft</h3>
    <p>${v.sso_google_id && v.sso_google_set ? '✅ Google is on. ' : ''}${v.sso_ms_id && v.sso_ms_set && v.sso_ms_tenant ? '✅ Microsoft is on. ' : ''}${!(v.sso_google_set || v.sso_ms_set) ? 'Optional. Lets people on the <a href="#/users">Users</a> list log in with their Google or Microsoft account. It never creates accounts: the email must match an existing user. Password login keeps working.' : ''}</p>
    <div class="field"><label>Redirect address to register with the provider</label><input readonly value="${esc(v.sso_redirect)}"></div>
    <div class="field"><label>Only allow this email domain (optional)</label><input id="sDomain" value="${esc(v.sso_domain)}" placeholder="yourcompany.com"></div>
    <h4>Google</h4><div class="two"><div class="field"><label>Client ID${from('sso_google_id')}</label><input id="sGid" value="${esc(v.sso_google_id)}" autocomplete="off"></div><div class="field"><label>Client secret</label>${secretIn('sGsecret', v.sso_google_set)}</div></div>
    <h4>Microsoft</h4><div class="two"><div class="field"><label>Application (client) ID${from('sso_ms_id')}</label><input id="sMid" value="${esc(v.sso_ms_id)}" autocomplete="off"></div><div class="field"><label>Client secret</label>${secretIn('sMsecret', v.sso_ms_set)}</div></div>
    <div class="field"><label>Directory (tenant) ID — required, so only your organisation can sign in</label><input id="sMtenant" value="${esc(v.sso_ms_tenant)}" autocomplete="off"></div>
    <button class="btn primary" id="sSave">Save sign-in settings</button> ${v.sso_google_set ? '<span class="link" id="sGoff">Turn off Google</span> ' : ''}${v.sso_ms_set ? '<span class="link" id="sMoff">Turn off Microsoft</span>' : ''}
    <p class="muted">Signing in this way relies on your provider's own security, so the app's authenticator-code step is skipped. Make sure 2-step verification is required in Google Workspace or Microsoft 365. To test, open the login page in a private window.</p>
    <details><summary class="muted">How to register the app</summary><div class="muted"><ol><li><b>Google:</b> Cloud Console → APIs & Services → Credentials → OAuth client ID → Web application, with the redirect address above. The same Google app as email sign-in works if you add this second redirect address.</li><li><b>Microsoft:</b> Entra admin center → App registrations → New registration (this organisation only), Web redirect address above, then Certificates & secrets → New client secret. No extra API permissions are needed.</li></ol></div></details></div>
  <div class="card"><h3>Online payments (Stripe)</h3><p>${v.stripe_key_set ? `✅ Key saved (${esc(v.stripe_key_hint)}, ${v.stripe_mode} mode). ${v.stripe_webhook_set ? '✅ Webhook connected — invoices are marked paid automatically.' : '⚠️ Webhook not connected yet, so payments will not be recorded automatically.'}` : '⚠️ Not connected. Clients see bank details only.'}</p>
    <p class="muted">In the Stripe dashboard open Developers → API keys and copy the <b>secret key</b> (starts with <code>sk_live_</code>, or <code>sk_test_</code> to practise).${from('stripe_key')}</p>
    <div class="field"><label>Secret key</label>${secretIn('iKey', v.stripe_key_set, 'sk_live_…')}</div>
    <button class="btn primary" id="iStripeSave">Save key</button> <button class="btn" id="iStripeTest" ${v.stripe_key_set ? '' : 'disabled'}>Test connection</button> <button class="btn" id="iHook" ${v.stripe_key_set ? '' : 'disabled'}>${v.stripe_webhook_set ? 'Reconnect webhook' : 'Connect webhook automatically'}</button>
    ${v.https ? '' : '<p class="muted">⚠️ The webhook needs a public https:// address — enter it above first.</p>'}
    <details style="margin-top:10px"><summary class="muted">Set the webhook up by hand instead</summary><p class="muted">In Stripe → Developers → Webhooks add the endpoint <code>${esc(v.webhook_url)}</code> for the event <code>checkout.session.completed</code>, then paste its signing secret:</p>
    <div class="field">${secretIn('iHookSecret', v.stripe_webhook_set, 'whsec_…')}</div><button class="btn sm" id="iHookSave">Save signing secret</button></details>
    <p class="muted">Prefer PayPal, Wise or a Stripe Payment Link? Add it per company on the <a href="#/companies">Companies</a> page.</p></div>`;
  const reload = async () => { S = await get('/settings'); integrationsUi(); };
  const val = id => $('#' + id).value.trim(), save = guard(async (body, msg) => { await put('/integrations', body); toast(msg); await reload(); });
  let sel = v.mail_mode || v.oauth_provider || 'google';
  const showPanel = () => {
    const oa = sel === 'google' || sel === 'microsoft', active = v.oauth_provider === sel && v.oauth_connected;
    document.querySelectorAll('#mProv button').forEach(b => { const on = b.dataset.p === sel; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    $('#mOauth').classList.toggle('hidden', !oa); $('#mSmtp').classList.toggle('hidden', oa);
    if (!oa) return;
    const same = v.oauth_provider === sel; $('#oId').value = same ? v.oauth_client_id || '' : ''; $('#oTenant').value = same ? v.oauth_tenant || '' : '';
    $('#mSteps').innerHTML = MAIL_STEPS[sel].map(t => `<li>${t}</li>`).join(''); $('#oTenantF').classList.toggle('hidden', sel !== 'microsoft');
    $('#oConnect').textContent = active ? 'Sign in again' : sel === 'google' ? 'Sign in with Google' : 'Sign in with Microsoft';
    $('#oTest').classList.toggle('hidden', !active); $('#oOff').classList.toggle('hidden', !active);
    $('#oSecret').placeholder = same && v.oauth_secret_set ? '•••••••• saved — leave blank to keep' : '';
  };
  const mailTest = async (to, quiet) => {                           // sends a real message and reports the outcome right in the card
    const stat = $('#mailStat'); stat.className = 'mailstat'; stat.textContent = 'Sending a test email…';
    try { await post('/integrations/test-email', { to }); toast('Test email sent to ' + to + ' — check the inbox (and spam)'); } catch (e) { /* the message is shown by api() and in the status line below */ }
    await reload();
  };
  const askTo = async () => (await modal('Send a test email', [{ name: 'to', label: 'Send the test to' }], { to: /@/.test(ME.email || '') ? ME.email : '' }, { submit: 'Send' }))?.to;
  $('#mProv').onclick = guard(async e => { const b = e.target.closest('button'); if (!b) return; sel = b.dataset.p; showPanel(); });
  showPanel();
  $('#oCopy').onclick = () => navigator.clipboard.writeText($('#oRedirect').value).then(() => toast('Redirect address copied')).catch(() => { $('#oRedirect').select(); });
  $('#oConnect').onclick = guard(async () => {
    const b = { oauth_provider: sel, oauth_client_id: val('oId'), oauth_tenant: sel === 'microsoft' ? val('oTenant') : '', smtp_from: val('oFrom') }; if ($('#oSecret').value) b.oauth_client_secret = $('#oSecret').value.trim();
    if (!b.oauth_client_id) return toast('Paste the client ID first', true);
    if (!$('#oSecret').value && !(v.oauth_provider === sel && v.oauth_secret_set)) return toast('Paste the client secret first', true);
    if (sel === 'microsoft' && !b.oauth_tenant) return toast('Paste the directory (tenant) ID first', true);
    await put('/integrations', b); const r = await post('/integrations/oauth/start', { provider: sel }); location.href = r.url;
  });
  $('#oTest').onclick = guard(async () => { const to = await askTo(); if (to) await mailTest(to); });
  $('#oOff').onclick = guard(async () => { if (await confirmBox('Disconnect this account? Email stops until you connect another.')) { await post('/integrations/oauth/disconnect'); toast('Disconnected'); await reload(); } });
  const q = qs();
  if (q.get('mail')) { history.replaceState(null, '', '#/settings'); toast('Signed in as ' + q.get('mail')); mailTest(q.get('mail')); }      // sign-in worked: prove it by sending the account itself a test
  else if (q.get('mail_error')) { history.replaceState(null, '', '#/settings'); toast(q.get('mail_error'), true); }
  $('#sSave').onclick = guard(async () => {
    const b = { sso_domain: val('sDomain'), sso_google_id: val('sGid'), sso_ms_id: val('sMid'), sso_ms_tenant: val('sMtenant') };
    if ($('#sGsecret').value) b.sso_google_secret = $('#sGsecret').value.trim(); if ($('#sMsecret').value) b.sso_ms_secret = $('#sMsecret').value.trim();
    await put('/integrations', b); toast('Sign-in settings saved'); await reload();
  });
  $('#sGoff') && ($('#sGoff').onclick = guard(async () => { if (await confirmBox('Turn off Google sign-in?')) { await put('/integrations', { sso_google_id: '', clear: ['sso_google_secret'] }); toast('Google sign-in is off'); await reload(); } }));
  $('#sMoff') && ($('#sMoff').onclick = guard(async () => { if (await confirmBox('Turn off Microsoft sign-in?')) { await put('/integrations', { sso_ms_id: '', clear: ['sso_ms_secret'] }); toast('Microsoft sign-in is off'); await reload(); } }));
  $('#iPreset').onchange = e => smtpPresetPick(e.target.value, $('#iHost'), $('#iPort'), $('#iTip'));
  $('#iHost').oninput = () => { $('#iPreset').value = smtpPresetKey($('#iHost').value); $('#iTip').textContent = smtpPresetTip($('#iHost').value); };
  $('#iBaseSave').onclick = () => save({ base_url: val('iBase') }, 'Address saved');
  $('#iMailSave').onclick = guard(async () => {
    if (!val('iHost')) return toast('Enter the mail server first', true);
    if (v.oauth_connected && !await confirmBox(`Switch to SMTP? This disconnects ${v.oauth_email || 'the signed-in account'}.`)) return;
    if (v.oauth_provider) await post('/integrations/oauth/disconnect');
    const b = { smtp_host: val('iHost'), smtp_port: val('iPort'), smtp_user: val('iUser'), smtp_from: val('iFrom') }; if ($('#iPass').value) b.smtp_pass = $('#iPass').value;
    await put('/integrations', b); const to = await askTo(); if (to) await mailTest(to); else await reload();
  });
  $('#iPassClear') && ($('#iPassClear').onclick = guard(async () => { if (await confirmBox('Remove the saved email password?')) { await put('/integrations', { clear: ['smtp_pass'] }); toast('Password removed'); await reload(); } }));
  $('#iStripeSave').onclick = () => { const b = {}; if ($('#iKey').value) b.stripe_key = $('#iKey').value.trim(); else return toast('Paste your Stripe secret key first'); return save(b, 'Stripe key saved'); };
  $('#iStripeTest').onclick = guard(async () => { const r = await post('/integrations/stripe/test'); toast(`Connected to ${r.name} (${r.live ? 'live' : 'test'} mode)`); });
  $('#iHook').onclick = guard(async () => { await post('/integrations/stripe/webhook'); toast('Webhook connected'); await reload(); });
  $('#iHookSave').onclick = () => { if (!$('#iHookSecret').value) return toast('Paste the signing secret first'); return save({ stripe_webhook: $('#iHookSecret').value.trim() }, 'Signing secret saved'); };
}

/* ---------- expenses ---------- */
async function expenseForm(e = {}) {
  const clients = can('contacts') ? await get('/contacts?company=0').catch(() => []) : [];
  const past = can('expenses') ? await get('/expenses').catch(() => []) : [], vendors = [...new Set(past.map(x => x.vendor).filter(Boolean))].sort();
  const fields = [{ name: 'what', label: 'What is it?', type: 'select', options: [['purchase', 'Something you bought'], ['mileage', 'Mileage']] }, ...(COS.length > 1 ? [{ name: 'company_id', label: 'Company', type: 'select', options: COS.map(c => [c.id, c.name]) }] : []),
    { name: 'date', label: 'Date', type: 'date' }, { name: 'vendor', label: 'Vendor / paid to', list: vendors }, { name: 'category', label: 'Category', type: 'select', managed: 'expense_categories' },
{ name: 'miles', label: `Distance (${S.mileage_unit === 'km' ? 'km' : 'miles'})`, type: 'text', when: ['what', 'mileage'] }, { name: 'mile_rate', label: `Rate per ${S.mileage_unit === 'km' ? 'km' : 'mile'}`, type: 'money', when: ['what', 'mileage'] },
    { name: 'amount', label: 'Amount', type: 'money' }, { name: 'currency', label: 'Currency', type: 'select', options: CURRENCIES }, ...(clients.length ? [{ name: 'contact_id', label: 'Client (optional)', type: 'select', options: [['', '— none —'], ...clients.map(c => [c.id, clientLabel(c)])] }, { name: 'billable', label: 'Bill this to the client', type: 'checkbox' }] : []), { name: 'notes', label: 'Notes', type: 'textarea' }, ...(e.id ? [] : [{ name: 'receipts', label: 'Receipt', type: 'files', wide: true, when: ['what', 'purchase'] }])];
  const v = await modal(e.id ? 'Edit expense' : 'Add expense', fields, e.id ? { ...e, what: e.miles > 0 ? 'mileage' : 'purchase' } : { what: 'purchase', company_id: scopeId() || COS[0].id, date: today(), currency: coOf(scopeId() || COS[0].id).default_currency || S.default_currency, category: listOf('expense_categories')[0] || '', mile_rate: +S.mileage_rate || 0 }, { onchange: (n, f) => { if (n === 'miles' || n === 'mile_rate' || n === 'what') { if (f.elements.what.value !== 'mileage') return; const m = parseFloat(f.elements.miles.value), r = parseFloat(f.elements.mile_rate.value); if (m > 0 && r > 0) f.elements.amount.value = (Math.round(m * r * 100) / 100).toFixed(2); return; } if (n !== 'vendor' || e.id) return; const last = past.find(x => (x.vendor || '').toLowerCase() === f.elements.vendor.value.trim().toLowerCase()); if (!last) return; if (listOf('expense_categories').includes(last.category)) f.elements.category.value = last.category; if (last.currency) f.elements.currency.value = last.currency; if (f.elements.contact_id && last.contact_id && !f.elements.contact_id.value) f.elements.contact_id.value = last.contact_id; } });
  const receipts = v?.receipts || []; if (v) { if (v.what !== 'mileage') { v.miles = 0; if (!e.id) v.mile_rate = 0; } delete v.what; delete v.receipts; }
  if (v && +v.miles > 0 && v.mile_rate > 0) v.amount = Math.round(v.miles * v.mile_rate);
  if (!v) return false; if (!(v.amount > 0)) { toast('Enter an amount', true); return false; }
  if (!v.company_id) v.company_id = scopeId() || COS[0].id;
  if (e.invoice_id) { delete v.contact_id; delete v.billable; }   // already billed: client and billing flag are locked
  else if ('contact_id' in v) { v.contact_id = v.contact_id ? +v.contact_id : null; if (!v.contact_id) v.billable = 0; }
  if (e.id) await put('/expenses/' + e.id, v); else { const { id } = await post('/expenses', v); if (receipts.length) await uploadFiles('expense', id, receipts); }
  return true;
}
const eToBill = e => +e.billable && e.contact_id && !e.invoice_id, eNoReceipt = e => !e.files && !(e.miles > 0);
const ETABS = [['all', 'All', () => true], ['bill', 'To bill', eToBill, 'To be charged to a client, and not on an invoice yet'], ['billed', 'Billed', e => !!e.invoice_id, 'Already on a client invoice'], ['receipt', 'No receipt', eNoReceipt, 'No file attached. Mileage is left out']];
async function expensesView() {
  const Q = qs(), all = await get('/expenses'), q = Q.get('q') || '', per = ['this', 'last'].includes(Q.get('when')) ? Q.get('when') : '', tab = ETABS.find(t => t[0] === Q.get('tab')) || ETABS[0], yr = +today().slice(0, 4), year = String(per === 'last' ? yr - 1 : yr), L = S.default_locale;
  const edit = can('expenses', 'edit'), bill = edit && can('invoices', 'edit'), cats = getPref('view:expenses', '') === 'categories', unit = S.mileage_unit === 'km' ? 'km' : 'mi';       // Categories has its own period and shows every expense
  const base = all.filter(e => (!per || e.date.startsWith(year)) && [e.vendor, e.notes, e.category, e.client, e.invoice_number].join(' ').toLowerCase().includes(q.toLowerCase())), rows = base.filter(tab[2]);
  const sum = l => { const t = {}; for (const e of l) t[e.currency] = (t[e.currency] || 0) + e.amount; return curMap(t); }, owed = base.filter(eToBill);
  const client = e => !e.client ? '' : `${esc(e.client)}${e.invoice_id ? `<div class="pl muted">on ${can('invoices') ? `<a href="#/invoice/${e.invoice_id}">${esc(e.invoice_number)}</a>` : esc(e.invoice_number)}</div>` : +e.billable ? '<div class="pl warntxt">to bill</div>' : ''}`;
  const receipt = e => e.files ? `<button type="button" class="linkb" data-files="${e.id}">${plural(e.files, 'file')}</button>` : e.miles > 0 ? '<span class="muted">Mileage</span>' : edit ? `<button type="button" class="linkb" data-files="${e.id}">Add receipt</button>` : '<span class="muted">None</span>';
  const b = (a, l, id, c = '') => `<button type="button" class="btn sm${c}" data-${a}="${id}">${l}</button> `;
  view(`<div class="bar"><h1 class="grow">Expenses</h1>${all.length ? `<input id="eq" placeholder="Search expenses…" aria-label="Search expenses" value="${esc(q)}">${cats ? '' : `<select id="ewhen" aria-label="Dates"><option value="">All dates</option><option value="this" ${per === 'this' ? 'selected' : ''}>This year (${yr})</option><option value="last" ${per === 'last' ? 'selected' : ''}>Last year (${yr - 1})</option></select>`}` : ''}<a class="btn" href="/api/export/expenses.csv">Export CSV</a>${edit ? '<button class="btn primary" id="new">+ Add expense</button>' : ''}</div>
  <div class="grid"><div class="tile"><div class="k">Total ${year}</div><div class="v">${sum(rows.filter(e => e.date.startsWith(year)))}</div></div>${owed.length ? `<div class="tile"><div class="k">To bill to clients</div><div class="v">${sum(owed)}</div></div>` : ''}</div>
  ${all.length && !cats ? listTabs(ETABS, base, tab[0]) : ''}
  ${rows.length ? `<table class="flist"><thead><tr><th>Date</th><th>Vendor</th><th>Category</th><th>Client</th>${COS.length > 1 ? '<th>Company</th>' : ''}<th>Notes</th><th>Receipt</th><th class="r">Amount</th><th></th></tr></thead><tbody>${rows.map(e => `<tr data-eid="${e.id}"><td data-sort="${esc(e.date)}">${esc(fdate(e.date, L))}</td><td><b>${esc(e.vendor)}</b>${e.miles > 0 ? `<div class="pl muted">${+e.miles} ${unit} @ ${money(e.mile_rate, e.currency)}</div>` : ''}</td><td>${esc(e.category)}</td><td>${client(e)}</td>${COS.length > 1 ? `<td>${esc(e.issuer)}</td>` : ''}<td>${esc(e.notes)}</td><td data-sort="${e.files || ''}">${receipt(e)}</td><td class="r">${money(e.amount, e.currency)}</td><td class="r">${edit ? b('edit', 'Edit', e.id) + (bill && eToBill(e) ? b('inv', 'Invoice the client', e.id) : '') + b('del', 'Delete', e.id, ' danger') : ''}</td></tr>`).join('')}</tbody></table>`
    : `<div class="empty">${all.length ? `${tab[0] === 'bill' && !q && !per ? 'Nothing is waiting to be billed. ' : tab[0] === 'receipt' && !q && !per ? 'Every expense has a receipt. ' : 'No expenses match. '}<button type="button" class="btn sm" id="eClear">Show all expenses</button>` : 'No expenses yet. Add what you spend, and tick “Bill this to the client” to charge it on.'}</div>`}`);
  subline([plural(rows.length, 'expense'), owed.length && owed.length + ' to bill', base.filter(eNoReceipt).length && base.filter(eNoReceipt).length + ' without a receipt']);
  const go = t => { location.hash = listHash('expenses', { tab: t || tab[0], q: $('#eq').value.trim(), when: $('#ewhen')?.value || '' }); };
  if ($('#eq')) $('#eq').onchange = () => go(); if ($('#ewhen')) $('#ewhen').onchange = () => go(); if ($('#eClear')) $('#eClear').onclick = () => { location.hash = '#/expenses'; };
  if ($('#new')) $('#new').onclick = guard(async () => { if (await expenseForm()) expensesView(); });
  wireFit();
  $('#main').onclick = guard(async ev => {
    const tb = ev.target.closest('.ptabs [data-tab]'); if (tb) return go(tb.dataset.tab);
    const t = ev.target.closest('[data-files],[data-edit],[data-del],[data-inv]'); if (!t) return; const d = t.dataset, y = scrollY, again = async () => { await expensesView(); requestAnimationFrame(() => scrollTo(0, y)); };
    if (d.files) { const ex = rows.find(x => x.id == d.files); const shut = modal('Files: ' + (ex.vendor || ex.category || 'expense'), [{ type: 'note', html: filesCard('expense', ex.id) }], {}, { submit: 'Done' }); mountFiles($('#modalRoot')); await shut; return again(); }
    if (d.inv) { const r = await post(`/expenses/${d.inv}/invoice`); toast(r.count > 1 ? `Draft invoice created with ${r.count} expenses for this client` : 'Draft invoice created'); location.hash = '#/invoice/' + r.id; return; }
    if (d.edit && await expenseForm(rows.find(x => x.id == d.edit))) return again();
    if (d.del && await confirmBox('Delete this expense?', 'Delete')) { await del('/expenses/' + d.del); return again(); }
  });
}

/* ---------- credit notes ---------- */
async function creditView(id) {
  const c = await get('/credit-notes/' + id), L = c.locale;
  crumbMore = `<a href="#/invoice/${c.invoice_id}">${esc(c.invoice_number)}</a>`;
  view(`<div class="bar"><h1 class="grow">${esc(c.number)}</h1><a class="btn" href="/api/credit-notes/${c.id}/pdf" target="_blank">Download PDF</a><button class="btn primary" id="cnMail">Email credit note</button></div>
  <div class="card"><div class="kv"><div>Client</div><div><a href="#/contact/${c.contact_id}">${esc(c.contact_company || c.contact_name)}</a></div><div>Against invoice</div><div><a href="#/invoice/${c.invoice_id}">${esc(c.invoice_number)}</a></div><div>Date</div><div>${esc(fdate(c.date, L))}</div>${c.reason ? `<div>Reason</div><div>${esc(c.reason)}</div>` : ''}${c.refunded ? `<div>Refunded</div><div>${money(c.refunded, c.currency, L)}</div>` : ''}</div></div>
  <table><thead><tr><th>Description</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>${c.items.map(i => `<tr><td>${esc(i.description)}${i.details ? `<div class="muted">${RT.html(i.details)}</div>` : ''}</td><td class="r">${+i.qty}</td><td class="r">${money(i.unit_price, c.currency, L)}</td><td class="r">${money(Math.round(i.qty * i.unit_price), c.currency, L)}</td></tr>`).join('')}</tbody></table>
  <div class="totals"><div><span>Subtotal</span><b>${money(c.subtotal, c.currency, L)}</b></div>${c.tax_rate ? `<div><span>${esc(c.tax_label)} (${+c.tax_rate}%)</span><b>${money(c.tax, c.currency, L)}</b></div>` : ''}<div class="grand"><span>Total credited</span><b>${money(c.total, c.currency, L)}</b></div></div>
  <p><button class="btn danger sm" id="cnDel">Delete credit note</button></p>`);
  subline([money(c.total, c.currency, L) + ' credited', 'against ' + c.invoice_number]);
  $('#cnMail').onclick = guard(async () => {
    const ct = await get('/contacts/' + c.contact_id).catch(() => ({}));
    const v = await modal('Email credit note', [{ name: 'to', label: 'To (comma-separate for several)' }], { to: ct.email || '' }, { submit: 'Send' });
    if (v) { await post(`/credit-notes/${c.id}/email`, { to: v.to }); toast('Credit note emailed'); }
  });
  $('#cnDel').onclick = guard(async () => { if (await confirmBox('Delete this credit note? The invoice goes back to owing that amount.')) { await del('/credit-notes/' + c.id); toast('Credit note deleted'); location.hash = '#/invoice/' + c.invoice_id; } });
}
async function creditsView() {
  const rows = await get('/credit-notes');
  view(`<div class="bar"><h1 class="grow">Credit notes</h1>${invPages('#/credits')}</div>
  ${rows.length ? `<table><thead><tr><th>Number</th><th>Client</th><th>Invoice</th><th>Date</th><th class="r">Total</th></tr></thead><tbody>${rows.map(c => `<tr data-href="#/credit/${c.id}"><td><b>${esc(c.number)}</b></td><td>${esc(c.contact_company || c.contact_name)}</td><td>${esc(c.invoice_number)}</td><td>${esc(fdate(c.date, c.locale))}</td><td class="r">${money(c.total, c.currency, c.locale)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No credit notes yet. Open a sent invoice and choose More → Issue credit note.</div>'}`);
  subline([plural(rows.length, 'credit note')]);
}

/* ---------- export for the accountant (Xero / QuickBooks / payments) ---------- */
async function accountantExport() {
  const p = await get('/accounting/prefs'), t = new Date(today() + 'T12:00:00Z'), first = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 1, 1)), last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0));
  const v = await modal('Export for your accountant', [
    { type: 'note', html: 'Sent and paid invoices issued between the dates, one row per line, ready to import. Discounts are already taken off each line, so the totals match. Drafts and void invoices are left out.' },
    { name: 'format', label: 'File for', type: 'select', options: [['xero', 'Xero (sales invoice import, credit notes included)'], ['quickbooks', 'QuickBooks Online (invoice import)'], ['payments', 'Payments received (for reconciling)']] },
    { name: 'from', label: 'From', type: 'date' }, { name: 'to', label: 'To', type: 'date' },
    { name: 'datefmt', label: 'Dates as', type: 'select', options: [['dmy', 'DD/MM/YYYY'], ['mdy', 'MM/DD/YYYY'], ['iso', 'YYYY-MM-DD']] },
    { name: 'account', label: 'Sales account code (Xero)' },
    { name: 'tax_yes', label: 'Tax rate name for taxed lines (as named in your accounts, e.g. "20% (VAT on Income)")' },
    { name: 'tax_no', label: 'Tax rate name for untaxed lines (e.g. "No VAT" or "Tax Exempt")' }],
    { format: 'xero', from: first.toISOString().slice(0, 10), to: last.toISOString().slice(0, 10), datefmt: p.datefmt || (S.base_currency === 'USD' ? 'mdy' : 'dmy'), account: p.account, tax_yes: p.tax_yes, tax_no: p.tax_no }, { submit: 'Download CSV' });
  if (!v) return;
  const q = new URLSearchParams(Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => [k, String(x)]));
  const pv = await get('/accounting/export?preview=1&' + q);
  if (!pv.documents) return toast('Nothing to export between those dates', true);
  if (v.format === 'quickbooks' && (pv.documents > 100 || pv.rows > 1000)) toast('QuickBooks takes up to 100 invoices (1,000 rows) per import. Export a shorter date range for each file.', true);
  location.href = '/api/accounting/export?' + q;
  toast(v.format === 'payments' ? `${plural(pv.documents, 'payment')} exported` : `${plural(pv.documents, 'document')} exported${v.format === 'xero' ? '. In Xero choose "Tax exclusive" when importing.' : ''}`);
}

/* ---------- client statement ---------- */
async function statementView(id) {
  const t = today(), monthRange = d => { const y = +d.slice(0, 4), m = +d.slice(5, 7); return [`${d.slice(0, 7)}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)]; };
  const lastM = monthRange(addDays(t.slice(0, 8) + '01', -1)), thisM = monthRange(t);
  const q = qs(), from = q.get('from') || lastM[0], to = q.get('to') || lastM[1], period = `from=${from}&to=${to}`;
  const s = await get(`/contacts/${id}/statement?${period}`), pdf = `/api/contacts/${id}/statement.pdf?${period}`;
  const presets = [['Last month', lastM], ['This month', [thisM[0], t]], ['Last 3 months', [new Date(Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 4, 1)).toISOString().slice(0, 10), lastM[1]]], ['This year', [t.slice(0, 4) + '-01-01', t]]];
  const same = k => presets[k] && presets[k][1][0] === from && presets[k][1][1] === to, lit = same(+(qs().get('p') ?? -1)) ? +qs().get('p') : presets.findIndex((_, k) => same(k));      // in January, this month and this year are the same dates: only the one chosen lights up
  const sum = s.sections.length ? s.sections.map(x => `<div class="stsum"><div><span class="muted">Brought forward</span><b>${money(x.opening, x.currency)}</b></div><div><span class="muted">Invoiced</span><b>${money(x.invoiced, x.currency)}</b></div><div><span class="muted">Paid and credited</span><b>${money(x.received, x.currency)}</b></div><div><span class="muted">Carried forward</span><b>${money(x.closing, x.currency)}</b></div></div>`).join('')
    : '<p class="muted">No invoices, payments or credits in this period.</p>';
  view(`<div class="bar"><h1 class="grow">Statement: ${esc(s.name)}</h1><a class="btn" href="#/contact/${s.contact_id}">Back to ${esc(s.name)}</a></div>
  <div class="card"><div class="seg" role="group" aria-label="Period">${presets.map(([l, [a, b]], k) => `<button data-a="${a}" data-b="${b}" data-p="${k}" class="${k === lit ? 'on' : ''}">${l}</button>`).join('')}</div>
    <div class="frow stdates"><label>From<br><input type="date" id="stFrom" value="${esc(from)}"></label><label>To<br><input type="date" id="stTo" value="${esc(to)}"></label></div>
    ${sum}<p class="muted">${s.open ? plural(s.open, 'invoice') + ' still to pay, listed under the activity.' : 'Nothing outstanding today.'}</p>
    <div class="bar"><a class="btn" href="${pdf}" target="_blank">Download PDF</a>${can('invoices', 'edit') ? '<button class="btn primary" id="stMail">Email statement</button>' : ''}</div></div>
  ${can('invoices', 'edit') ? `<div class="card"><h3>Send every month</h3><p class="muted">On the 1st, email last month's statement to this client. Skipped when there was no activity and nothing is owed.</p>
    <label class="chk"><input type="checkbox" id="stMonthly" ${s.monthly ? 'checked' : ''}> Email a statement on the 1st of each month</label>
    <div class="field"><label for="stTo2">Send to (comma-separate for several)</label><input id="stTo2" value="${esc(s.email)}" placeholder="accounts@client.com"></div>
    <button class="btn" id="stSave">Save</button></div>` : ''}`);
  const go = (a, b, p) => { location.hash = `#/statement/${id}?from=${a}&to=${b}${p ? '&p=' + p : ''}`; };
  document.querySelectorAll('.seg[aria-label=Period] button').forEach(b => b.onclick = () => go(b.dataset.a, b.dataset.b, b.dataset.p));
  $('#stFrom').onchange = $('#stTo').onchange = () => { if ($('#stFrom').value && $('#stTo').value) go($('#stFrom').value, $('#stTo').value); };
  $('#stMail') && ($('#stMail').onclick = guard(async () => {
    if (!s.mail_ok) return toast('Email is not set up yet. Add it under Settings → Email.', true);
    const v = await modal('Email statement', [{ name: 'to', label: 'To (comma-separate for several)' }, { name: 'subject', label: 'Subject' }, { name: 'body', label: 'Message (the statement PDF is attached)', type: 'textarea' }], { to: s.email, subject: s.subject, body: s.body }, { submit: 'Send' });
    if (!v) return;
    await post(`/contacts/${id}/statement/email`, { ...v, period: { from, to } }); toast('Statement sent');
  }));
  $('#stSave') && ($('#stSave').onclick = guard(async () => { await put(`/contacts/${id}/statement`, { monthly: $('#stMonthly').checked, to: $('#stTo2').value }); toast($('#stMonthly').checked ? 'Monthly statements on' : 'Saved'); }));
}

/* ---------- month-end billing ---------- */
const monthEndDefault = () => { const t = today(), d = new Date(t + 'T12:00:00'); if (d.getDate() >= 25) return t; d.setDate(0); return d.toISOString().slice(0, 10); };
async function monthEndView() {
  const through = qs().get('through') || monthEndDefault(), r = await get('/billing/month-end?through=' + through), rows = r.clients;
  const tot = {}; for (const g of rows) { const t = tot[g.currency] ??= 0; tot[g.currency] = t + g.total; }
  const amt = (v, c) => v ? money(v, c) : '<span class="muted">—</span>';
  view(`<div class="bar"><h1 class="grow">Month-end billing</h1><a class="btn" href="#/invoices">Back to invoices</a></div>
  <div class="card"><label class="methrough">Bill work up to<br><input type="date" id="meThrough" value="${esc(r.through)}"></label>
  <p class="muted" style="margin:.6em 0 0">Unbilled hourly time and billable expenses up to this date, one draft invoice per client. Fixed-fee projects are left out. Nothing is sent: you review each draft first.</p></div>
  ${rows.length ? `<table class="metable"><thead><tr><th class="pickc"><input type="checkbox" id="meAll" checked aria-label="Select every client"></th><th>Client</th><th class="mehide">Projects</th><th class="r">Hours</th><th class="r mehide">Time</th><th class="r mehide">Expenses</th><th class="r">Total</th></tr></thead><tbody>
    ${rows.map(g => `<tr><td class="pickc"><input type="checkbox" class="mePick" value="${g.contact_id}" checked aria-label="Bill ${esc(g.company || g.name)}"></td><td><a href="#/contact/${g.contact_id}"><b>${esc(g.company || g.name)}</b></a>${g.company ? `<br><span class="muted">${esc(g.name)}</span>` : ''}</td>
      <td class="mehide">${g.projects.map(p => `<a href="#/project/${p.id}">${esc(p.name)}</a> <span class="muted">${p.hours} h</span>`).join('<br>') || '<span class="muted">—</span>'}</td>
      <td class="r">${g.hours || '<span class="muted">—</span>'}</td><td class="r mehide">${amt(g.time_total, g.currency)}</td><td class="r mehide">${g.expenses ? amt(g.expense_total, g.currency) + `<br><span class="muted">${plural(g.expenses, 'expense')}</span>` : amt(0)}</td><td class="r"><b>${money(g.total, g.currency)}</b></td></tr>`).join('')}
  </tbody></table>
  <div class="bar" style="margin-top:1em"><span class="grow muted">${Object.entries(tot).map(([c, v]) => money(v, c)).join(' · ')} to bill</span><button class="btn primary" id="meGo"></button></div>`
  : `<div class="empty">Nothing to bill up to ${esc(fdate(r.through))}. Every hour and billable expense up to then is already on an invoice.</div>`}`);
  subline([plural(rows.length, 'client'), Object.entries(tot).map(([c, v]) => money(v, c)).join(' · ')].filter(Boolean));
  document.getElementById('meThrough').onchange = e => { location.hash = '#/month-end?through=' + e.target.value; };
  if (!rows.length) return;
  const picks = [...document.querySelectorAll('.mePick')], go = document.getElementById('meGo'), all = document.getElementById('meAll');
  const sync = () => { const n = picks.filter(p => p.checked).length; go.textContent = n ? `Create ${plural(n, 'draft invoice')}` : 'Choose clients to bill'; go.disabled = !n; all.checked = n === picks.length; all.indeterminate = n > 0 && n < picks.length; };
  picks.forEach(p => p.onchange = sync); all.onchange = () => { picks.forEach(p => p.checked = all.checked); sync(); }; sync();
  go.onclick = guard(async () => {
    const ids = picks.filter(p => p.checked).map(p => +p.value);
    const out = await post('/billing/month-end', { through: r.through, contact_ids: ids });
    toast(`${plural(out.ids.length, 'draft invoice')} created`);
    location.hash = out.ids.length === 1 ? '#/invoice/' + out.ids[0] : '#/invoices?status=draft';
  });
}

/* ---------- duplicates ---------- */
async function duplicatesView() {
  const groups = await get('/duplicates');
  const card = (g, gi) => `<div class="card dupg" data-g="${gi}"><div class="muted" style="margin-bottom:.5em">Looks the same: ${esc(g.reasons.join(', ') || 'similar details')}. Choose the one to keep. The others are folded into it, with their invoices, projects, notes and files.</div>
    ${g.people.map((p, i) => `<label class="frow dupp"><input type="radio" name="keep${gi}" value="${p.id}" ${i === 0 ? 'checked' : ''}><span><a href="#/contact/${p.id}"><b>${esc(p.name)}</b></a>${p.company ? ' · ' + esc(p.company) : ''}<br><span class="muted">${esc([p.email, p.phone].filter(Boolean).join(' · ') || 'no email or phone')} · ${plural(p.invoices, 'invoice')}, ${plural(p.projects, 'project')}</span></span></label>`).join('')}
    <p><button class="btn primary sm mergeBtn" data-g="${gi}">Merge ${g.people.length} into one</button></p></div>`;
  view(`<div class="bar"><h1 class="grow">Possible duplicates</h1><a class="btn" href="#/contacts?tab=people">Back to contacts</a></div>${groups.length ? groups.map(card).join('') : '<div class="empty">No duplicates found. People are matched on email, phone or the same name at the same company.</div>'}`);
  subline([groups.length ? plural(groups.length, 'possible match', 'possible matches') : 'All clear']);
  document.querySelectorAll('.mergeBtn').forEach(b => b.onclick = guard(async () => {
    const g = groups[b.dataset.g], keep = Number(document.querySelector(`input[name=keep${b.dataset.g}]:checked`).value);
    const rest = g.people.filter(p => p.id !== keep);
    if (!(await confirmBox(`Merge ${rest.map(p => p.name).join(', ')} into ${g.people.find(p => p.id === keep).name}? This cannot be undone.`))) return;
    await post('/contacts/merge', { keep_id: keep, merge_ids: rest.map(p => p.id) }); toast('Merged'); duplicatesView();
  }));
}

/* ---------- products & services ---------- */
const PRODUCT_UNITS = ['hour', 'day', 'item', 'month', 'project'];
async function productForm(p = {}) {
  const v = await modal(p.id ? 'Edit product or service' : 'New product or service', [
    { name: 'description', label: 'Name (shown on invoices and quotes)' },
    { name: 'kind', label: 'Type', type: 'select', options: [['service', 'Service'], ['product', 'Product']] },
    { name: 'price', label: 'Standard price (per unit)' },
    { name: 'unit', label: 'Unit', type: 'select', options: [['', '— None —'], ...PRODUCT_UNITS] },
    { name: 'rates', label: 'Rates (optional): different prices for the same item, for example after hours, or per currency or country', type: 'rates' },
    { name: 'show_rate', label: 'Put the chosen rate\'s name in the line\'s notes on invoices and quotes', type: 'checkbox' },
    { name: 'details', label: 'Details (for your reference)', type: 'textarea', fmt: 1 },
    { name: 'active', label: 'Suggest on new invoices and quotes', type: 'select', options: [['1', 'Yes'], ['0', 'No — keep it, but hide it']] }],
    p.id ? { ...p, price: (p.unit_price / 100).toFixed(2), active: String(p.active), show_rate: p.show_rate ?? 1 } : { kind: 'service', active: '1', show_rate: 1, rates: [] });
  if (!v) return false;
  if (!v.description.trim()) { toast('Give it a name', true); return false; }
  const body = { description: v.description, kind: v.kind, unit: v.unit, details: v.details, active: +v.active, unit_price: toMinor(v.price), rates: v.rates, show_rate: v.show_rate };
  if (p.id) await put('/catalog/' + p.id, body); else await post('/catalog', body);
  return true;
}
async function productsView() {
  const rows = await get('/catalog');
  view(`<div class="bar"><h1 class="grow">Products &amp; services</h1><input id="pq" type="search" placeholder="Search…" aria-label="Search products and services" style="max-width:220px"><button class="btn primary" id="new">+ New item</button></div>
  ${rows.length ? `<table><thead><tr><th>Name</th><th>Type</th><th>Unit</th><th class="r">Price</th><th></th></tr></thead><tbody id="pbody">${rows.map(r => `<tr data-s="${esc((r.description + ' ' + r.details).toLowerCase())}" class="${r.active ? '' : 'faded'}"><td><b>${esc(r.description)}</b>${r.active ? '' : ' <span class="tag">hidden</span>'}${r.details ? `<div class="muted">${esc(r.details)}</div>` : ''}</td><td>${r.kind === 'product' ? 'Product' : 'Service'}</td><td>${esc(r.unit || '—')}</td><td class="r">${esc(rateSummary(r))}</td><td class="r"><span class="link" data-edit="${r.id}">Edit</span> · <span class="link" data-del="${r.id}">Remove</span></td></tr>`).join('')}</tbody></table>`
    : '<div class="empty">Nothing here yet. Add the services or products you bill often and they will be suggested as you type invoice and quote lines.<br><br><button class="btn primary" id="new2">+ Add your first one</button></div>'}`);
  subline([plural(rows.length, 'item'), rows.some(r => !r.active) ? plural(rows.filter(r => !r.active).length, 'hidden', 'hidden') : '']);
  const add = guard(async () => { if (await productForm()) productsView(); });
  $('#new').onclick = add; if ($('#new2')) $('#new2').onclick = add;
  if ($('#pq')) { const filt = () => { const q = $('#pq').value.trim().toLowerCase(); document.querySelectorAll('#pbody tr, #main .vcard').forEach(tr => tr.classList.toggle('hidden', !!q && !(tr.dataset.s || '').includes(q))); }; $('#pq').oninput = filt; $('#pq').value = qs().get('q') || ''; filt(); }
  $('#main').onclick = guard(async ev => {
    const t = ev.target;
    if (t.dataset.edit) { if (await productForm(rows.find(x => x.id == t.dataset.edit))) productsView(); }
    if (t.dataset.del && await confirmBox('Remove this item? Existing invoices and quotes are not changed.')) { await del('/catalog/' + t.dataset.del); productsView(); }
  });
}

/* ---------- sent emails ---------- */
async function emailsView() {
  const Q = qs(), q = Q.get('q') || '', p = new URLSearchParams(); for (const k of ['q', 'contact_id', 'deal_id']) if (Q.get(k)) p.set(k, Q.get(k));
  const rows = await get('/emails' + (p.toString() ? '?' + p : '')), scoped = Q.get('contact_id') || Q.get('deal_id');
  view(`<div class="bar"><h1 class="grow">Sent emails</h1></div>
  <form class="invfilt" id="emFilt" role="search"><input type="search" name="q" value="${esc(q)}" placeholder="Search recipient, subject or text…" aria-label="Search sent emails"><button class="btn sm primary" type="submit">Search</button>${q || scoped ? '<a class="btn sm" href="#/emails">Show all</a>' : ''}</form>
  ${rows.length ? `<div class="card emlist">${rows.map(r => `<details class="listed"><summary><b>${esc(r.subject)}</b> <span class="muted">to ${esc(r.to)} · ${esc(fdate(r.date))}${r.by ? ' · by ' + esc(r.by) : ''}</span></summary>
    <div class="muted">${r.who ? `Filed under <a href="#/${r.deal_id ? 'deal' : 'contact'}/${r.deal_id || r.contact_id}">${esc(r.who)}${r.org ? ' · ' + esc(r.org) : ''}</a>` : ''}${r.attached ? ` · Attached: ${esc(r.attached)}` : ''}</div>
    <pre class="embody">${esc(r.body)}</pre></details>`).join('')}</div>`
    : `<div class="empty">${q || scoped ? 'No emails match.' : 'Nothing sent yet. Every email the CRM sends (invoices, quotes, reminders and personal emails) is kept here and in the person\'s notes.'}</div>`}`);
  subline([plural(rows.length, 'email'), rows.length >= 300 ? 'showing the latest 300' : '']);
  $('#emFilt').onsubmit = e => { e.preventDefault(); const v = e.target.q.value.trim(); location.hash = '#/emails' + (v ? '?q=' + encodeURIComponent(v) : ''); };
}

/* ---------- search ---------- */
(() => {
  const box = document.querySelector('#search'), out = document.querySelector('#results'); let t;
  const hide = () => out.classList.add('hidden');
  box.oninput = () => { clearTimeout(t); t = setTimeout(async () => {
    const q = box.value.trim(); if (q.length < 3) return hide();
    try { const r = await get('/search?q=' + encodeURIComponent(q), true); out.innerHTML = r.length ? r.map(x => `<a href="${x.href}"><b class="t">${x.type}</b>${esc(x.label)}<small>${esc(x.sub)}</small></a>`).join('') : '<div class="empty" style="border:0">No matches</div>'; out.classList.remove('hidden'); } catch { }
  }, 200); };
  out.onclick = () => { hide(); box.value = ''; };
  box.onkeydown = e => { if (e.key === 'Escape') { hide(); box.blur(); } };
  document.addEventListener('keydown', e => { if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable) { e.preventDefault(); box.focus(); } });
  document.addEventListener('click', e => { if (!e.target.closest('#results,#search')) hide(); });
})();

/* ---------- companies ---------- */
async function companiesView() {
  await refreshCompanies();
  view(`<div class="bar"><h1 class="grow">Companies</h1><a class="btn primary" href="#/company/new">+ Add company</a></div>
  <p class="muted">The businesses you invoice from. Each has its own logo, address, tax ID, bank details, tax defaults and invoice numbering. Every client is assigned to one company, and each invoice is issued from it.</p>
  <div class="grid">${COS.map(c => `<a class="tile" href="#/company/${c.id}" style="text-decoration:none;color:inherit">${c.has_logo ? `<img src="/logo/${c.id}?v=${c.logo_v}" alt="" style="max-height:48px;max-width:100%;display:block;margin-bottom:8px">` : ''}<div class="v">${esc(c.name)}</div><div class="cofacts"><span>${plural(c.clients || 0, 'client')}</span><span>Next invoice ${esc(docNo(c.invoice_prefix, c.next_invoice_number, c.number_digits))}</span>${(c.prefix_clash || []).length ? `<span class="pfnote">Same ${c.prefix_clash.map(x => x.kind).join(' and ')} prefix as ${esc(c.prefix_clash[0].with)}</span>` : ''}<span class="mailst ${c.mail}">${c.mail === 'own' ? 'Own email connected' : c.mail === 'shared' ? 'Uses the shared email' : 'Email not set up'}</span></div></a>`).join('')}</div>`);
}
async function fileToPng(file) {    // re-encode any image (incl. SVG/WebP) to a right-sized PNG, with plain-English errors
  const kind = ((file.type || '') + ' ' + (file.name || '')).toLowerCase();
  if (/heic|heif/.test(kind)) throw new Error("HEIC photos can't be used here. Export the logo as PNG or JPG and try again.");
  if (/pdf|\.ai\b|\.eps\b|tiff?\b|\.psd\b/.test(kind)) throw new Error("That file type isn't an image the browser can open. Export the logo as PNG, JPG, SVG or WebP.");
  const isSvg = /svg/.test(kind);
  let src;
  if (isSvg) {                       // an SVG without a width and height draws at 0x0 in some browsers, so give it one
    let t = await file.text();
    const root = (t.match(/<svg\b[^>]*>/i) || [''])[0];
    if (!root) throw new Error('That SVG file looks damaged. Export it again or use a PNG.');
    if (!/\bwidth\s*=/.test(root) || !/\bheight\s*=/.test(root)) {
      const vb = (root.match(/viewBox\s*=\s*["']\s*[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)[ ,]+([\d.]+)/i) || []).slice(1).map(Number);
      const w = vb[0] > 0 ? vb[0] : 400, h = vb[1] > 0 ? vb[1] : 150;
      t = t.replace(/<svg\b/i, `<svg width="${w}" height="${h}"`);
    }
    if (!/xmlns\s*=/.test(root)) t = t.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(t);
  } else src = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read that file')); r.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Your browser could not open that image. Try exporting it as PNG or JPG.')); i.src = src; });
  const w0 = img.naturalWidth || 400, h0 = img.naturalHeight || 150;
  let sc = Math.min(isSvg ? 6 : 1, 700 / w0, 300 / h0);   // vector logos are drawn big and sharp; photos are only ever shrunk
  for (let k = 0; k < 8; k++) {
    const cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(w0 * sc)); cv.height = Math.max(1, Math.round(h0 * sc));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    let out; try { out = cv.toDataURL('image/png'); } catch { throw new Error('The browser blocked reading that image (it may link to outside files or fonts). Export it as a PNG instead.'); }
    if (out.length < 40) throw new Error('That image came out empty. Try a PNG or JPG version.');
    if (out.length * 0.75 < 1.4e6) return out;
    sc *= 0.75;                      // still over the 1.5 MB limit: shrink and try again
  }
  throw new Error('That logo is too detailed to fit under 1.5 MB. Try a simpler or smaller PNG.');
}
let coTab = 'details';
const CO_TABS = [['details', 'Details'], ['invoicing', 'Invoicing'], ['payments', 'Payments'], ['email', 'Email']];
async function companyView(id, tab) {
  if (CO_TABS.some(t => t[0] === tab)) coTab = tab; else if (id !== String(window.coLast)) coTab = 'details';
  window.coLast = id;
  if (qs().get('mail') || qs().get('mail_error')) coTab = 'email';       // back from signing in to this company's mailbox
  const isNew = id === 'new';
  const c = isNew ? { name: '', address: '', email: '', tax_id: '', invoice_prefix: 'INV-', next_invoice_number: 1, number_digits: 6, default_terms_days: 30, us_tax_label: 'Sales tax', us_tax_rate: 0, gb_tax_label: 'VAT', gb_tax_rate: 20, bank_USD: '', bank_GBP: '', bank_EUR: '', payment_url: '', payment_label: '', invoice_footer: 'Thank you for your business.', accent: '#3b6cf6', quote_prefix: 'Q-', next_quote_number: 1, credit_prefix: 'CN-', next_credit_number: 1, reminders_on: 0, reminder_days: '3,10,20' }
    : (await get('/companies')).find(x => x.id == id);
  if (!c) return view('<div class="empty">Company not found</div>');
  const MAIL_TPL = await get('/companies/email-wording', true).catch(() => ({}));      // what goes out when a box is left blank, shown in grey
  const F = (k, label, type = 'text') => `<div class="field"><label>${label}</label>${type === 'textarea' ? `<textarea data-k="${k}" ${MAIL_TPL[k] ? 'rows="9"' : ''} placeholder="${esc(MAIL_TPL[k] || '')}">${esc(c[k])}</textarea>` : `<input data-k="${k}" type="${type}" ${type === 'number' ? 'step="any"' : ''} placeholder="${esc(MAIL_TPL[k] || '')}" value="${esc(c[k])}">`}</div>`;
  view(`<div class="bar"><h1 class="grow">${isNew ? 'New company' : esc(c.name)}</h1></div>
  ${tabsHtml(CO_TABS, coTab, 'Company sections', 'c')}<div class="setcol">
  <section class="sset" id="c-details" role="tabpanel" aria-labelledby="t-details" ${coTab === 'details' ? '' : 'hidden'}><h2>Business details</h2><p class="muted sd">Your name, address and contact details, and logo.</p>
    <div class="card"><h3>Shown on your invoices</h3>${F('name', 'Company name')}${F('address', 'Address', 'textarea')}${F('email', 'Email')}${F('from_name', 'Sender name on emails (leave blank to use the company name)')}${F('reply_to', 'Replies go to (leave blank to use the email above)')}${F('tax_id', 'Tax / VAT / EIN number')}${F('invoice_footer', 'Invoice footer')}</div>
    ${isNew ? '<div class="card muted">Save the company first, then you can upload its logo.</div>' : `<div class="card"><h3>Logo</h3>${c.has_logo ? `<img class="logo-prev" src="/logo/${c.id}?v=${c.logo_v}" alt="Logo">` : '<p class="muted">No logo yet — the company name is shown instead.</p>'}
      <input type="file" id="logoFile" aria-label="Logo file" accept="image/png,image/jpeg,image/svg+xml,image/webp"> ${c.has_logo ? '<button class="btn sm danger" id="logoDel" style="margin-top:8px">Remove logo</button>' : ''}
      <p class="muted">PNG, JPG, SVG or WebP. Transparent PNG works best. It appears on the client's invoice page and the PDF.</p></div>`}
  </section>
  <section class="sset" id="c-invoicing" role="tabpanel" aria-labelledby="t-invoicing" ${coTab === 'invoicing' ? '' : 'hidden'}><h2>Invoicing</h2><p class="muted sd">Numbering, tax, colour, layout, terms and late fees for this company\'s invoices and quotes.</p>
    <div class="card"><h3>Numbering & terms</h3>${(c.prefix_clash || []).map(x => `<div class="pfwarn" role="alert"><b>${esc(x.with)} also numbers its ${x.kind}s with ${esc(x.prefix)}</b>, so the two companies could send the same number. Give this company its own prefix; ${x.kind}s already sent keep their numbers. <button type="button" class="btn sm" data-usepfx="${x.field}" data-v="${esc(x.suggest)}">Use ${esc(x.suggest)}</button></div>`).join('')}<div class="two">${F('invoice_prefix', 'Invoice prefix')}${F('next_invoice_number', 'Next number', 'number')}</div><div class="two">${F('number_digits', 'Number digits (padded with zeros)', 'number')}<div class="field"><label>Next invoice will be</label><p id="numPreview" class="numprev"></p></div></div><div class="two">${F('quote_prefix', 'Quote prefix')}${F('next_quote_number', 'Next quote number', 'number')}</div><div class="two">${F('credit_prefix', 'Credit note prefix')}${F('next_credit_number', 'Next credit note number', 'number')}</div><p class="muted">Next numbers used: invoice <b>${esc((c.invoice_prefix || '') + (c.next_invoice_number || 1))}</b> · quote <b>${esc((c.quote_prefix || '') + (c.next_quote_number || 1))}</b> · credit note <b>${esc((c.credit_prefix || 'CN-') + (c.next_credit_number || 1))}</b></p>${F('default_terms_days', 'Default payment terms (days)', 'number')}<p class="muted">A client can override the terms on their own record.</p></div>
    <div class="card"><h3>Default tax</h3><div class="two">${F('us_tax_label', 'US label')}${F('us_tax_rate', 'US rate %', 'number')}${F('gb_tax_label', 'UK label')}${F('gb_tax_rate', 'UK rate %', 'number')}</div><p class="muted">Applied to new invoices by client country; editable per invoice.</p></div>
    <div class="card"><h3>Invoice colour</h3>${F('accent', 'Accent colour used on this company\'s invoice page and PDF', 'color')}</div>
    ${isNew ? '' : layoutCard(c)}
    <div class="card"><h3>Terms & conditions</h3><p class="muted">Printed on the invoice page and PDF. Turn on the checkbox to make clients agree before they pay online.</p>${F('terms_text', 'Terms', 'textarea')}<div class="field"><label><input type="checkbox" data-k="require_terms" ${+c.require_terms ? 'checked' : ''}> Clients must agree before paying online</label></div></div>
    <div class="card"><h3>Late fees</h3><p class="muted">Adds one fee line to an unpaid sent invoice once it is this many days overdue. It is a percentage of the balance, added once, and you can switch it off on any single invoice.</p>
      <div class="field"><label><input type="checkbox" data-k="late_fee_on" ${+c.late_fee_on ? 'checked' : ''}> Add late fees automatically</label></div><div class="two">${F('late_fee_percent', 'Fee (% of balance)', 'number')}${F('late_fee_days', 'Days overdue first', 'number')}</div>${F('late_fee_label', 'Label on the invoice')}</div>
  </section>
  <section class="sset" id="c-payments" role="tabpanel" aria-labelledby="t-payments" ${coTab === 'payments' ? '' : 'hidden'}><h2>Getting paid</h2><p class="muted sd">How clients pay this company.</p>
    <div class="card"><h3>Bank transfer details</h3><p class="muted">Shown on this company's invoices of that currency (ACH/routing for USD, sort code/IBAN for GBP).</p>${F('bank_USD', 'USD account', 'textarea')}${F('bank_GBP', 'GBP account', 'textarea')}${F('bank_EUR', 'EUR account', 'textarea')}</div>
    <div class="card"><h3>Payment link (optional)</h3><p class="muted">Add a PayPal.me, Wise, Stripe Payment Link or any other https:// address. It appears as a button on this company's invoice page and in its PDF. Card payment through Stripe is set up in Settings. Payments made through a link are not recorded automatically — record them on the invoice.</p>${F('payment_url', 'Payment link (https://…)')}${F('payment_label', 'Button text (default: Pay online)')}</div>
  </section>
  <section class="sset" id="c-email" role="tabpanel" aria-labelledby="t-email" ${coTab === 'email' ? '' : 'hidden'}><h2>Email</h2><p class="muted sd">This company\'s mailbox, the messages it sends and the alerts it gets.</p>
    ${isNew || !ME.is_admin ? '' : '<div id="cmail"></div>'}
    <div class="card"><h3>Email templates</h3><p class="muted">Used by "Email invoice" and "Send reminder". Placeholders: {number} {first_name} {amount} {due} {link} {company}. Leave a box blank to use the wording shown in grey.</p>${F('email_subject', 'Invoice email subject')}${F('email_body', 'Invoice email message', 'textarea')}${F('upcoming_subject', 'Before-due reminder subject')}${F('upcoming_body', 'Before-due reminder message', 'textarea')}${F('reminder_subject', 'Late reminder subject')}${F('reminder_body', 'Late reminder message', 'textarea')}</div>
    <div class="card"><h3>Email style</h3><p class="muted">Invoices, reminders and quotes go out as a clean branded email with a button to view and pay, and your logo when this site has a public https:// address. A plain-text copy is always included for mail apps that need it.</p><div class="field"><label><input type="checkbox" data-k="email_html" ${c.email_html == null || +c.email_html ? 'checked' : ''}> Send styled HTML emails</label></div></div>
    <div class="card"><h3>Automatic reminders</h3><p class="muted">Emails the client (with the PDF attached) before an invoice is due, and again once it is late. Sent during business hours only, at most one every 3 days. Needs email set up.</p><div class="field"><label for="f_rb">Before the due date</label><select id="f_rb" data-k="remind_before">${[0, 1, 2, 3, 5, 7, 10, 14].concat([0, 1, 2, 3, 5, 7, 10, 14].includes(+c.remind_before || 0) ? [] : [+c.remind_before]).map(n => `<option value="${n}" ${n === (+c.remind_before || 0) ? 'selected' : ''}>${n ? `${n} day${n === 1 ? '' : 's'} before` : 'Don’t send one'}</option>`).join('')}</select></div><div class="field"><label><input type="checkbox" data-k="reminders_on" ${+c.reminders_on ? 'checked' : ''}> Send reminders automatically when an invoice is late</label></div>${F('reminder_days', 'Days overdue (comma-separated)')}</div>
    <div class="card"><h3>Payment receipts</h3><div class="field"><label><input type="checkbox" data-k="receipts_on" ${+c.receipts_on ? 'checked' : ''}> Email the client a thank-you receipt when they pay</label></div><p class="muted">Sent automatically for online payments. When you record a payment yourself, you can choose each time.</p></div>
    <div class="card"><h3>Email me when…</h3><p class="muted">Alerts go to this company's email address above. Needs email set up in Settings.</p><div class="field"><label><input type="checkbox" data-k="notify_paid" ${+c.notify_paid ? 'checked' : ''}> A client pays online</label></div><div class="field"><label><input type="checkbox" data-k="notify_viewed" ${+c.notify_viewed ? 'checked' : ''}> A client first opens an invoice</label></div></div>
  </section>
  </div>
  <div class="savebar"><button class="btn primary" id="save">${isNew ? 'Create company' : 'Save'}</button>${isNew ? '' : '<button class="btn danger" id="del">Delete company</button>'}</div>`);
  wireTabNav(k => showCoTab(id, k)); if (!isNew) layoutWire(id);
  if ($('#cmail')) companyMail(id);
  { const pv = () => { const v = k => (document.querySelector(`[data-k="${k}"]`) || {}).value; if ($('#numPreview')) $('#numPreview').textContent = docNo(v('invoice_prefix'), v('next_invoice_number'), v('number_digits')) + ' · quotes ' + docNo(v('quote_prefix') || 'Q-', v('next_quote_number'), v('number_digits')); };
    ['invoice_prefix', 'next_invoice_number', 'number_digits', 'quote_prefix', 'next_quote_number'].forEach(k => { const el = document.querySelector(`[data-k="${k}"]`); if (el) el.addEventListener('input', pv); }); pv(); }
  if ((c.prefix_clash || []).length) { const dot = document.querySelector('#t-invoicing .tdot'); if (dot) { dot.hidden = false; dot.title = 'Shares a numbering prefix with another company'; } }
  $('#main').querySelectorAll('[data-usepfx]').forEach(b => b.onclick = () => { const el = document.querySelector(`[data-k="${b.dataset.usepfx}"]`); if (el) { el.value = b.dataset.v; el.dispatchEvent(new Event('input')); el.focus(); } b.closest('.pfwarn').innerHTML = `Prefix set to <b>${esc(b.dataset.v)}</b>. Save to keep it.`; });
  $('#save').onclick = guard(async () => {
    const body = {}; document.querySelectorAll('[data-k]').forEach(el => body[el.dataset.k] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.type === 'number' ? +el.value || 0 : el.value);
    if (!body.name.trim()) return toast('Company name required', true);
    if (!isNew && document.querySelector('#lyCard')) body.invoice_layout = JSON.stringify(layoutRead());
    if (isNew) { const r = await post('/companies', body); await refreshCompanies(); toast((r.prefixes_changed || []).length ? `Company created. Its ${r.prefixes_changed.map(x => `${x.kind}s are numbered ${x.now}`).join(' and ')} (${r.prefixes_changed[0].was} is taken by another company)` : 'Company created — add its logo'); location.hash = '#/company/' + r.id; }
    else { await put('/companies/' + id, body); await refreshCompanies(); toast('Saved'); companyView(id); }
  });
  if (!isNew) {
    const rerender = async () => {       // the logo is saved on its own, so redraw the page without losing what is typed in the other boxes
      const keep = {}; document.querySelectorAll('#main [data-k]').forEach(el => keep[el.dataset.k] = el.type === 'checkbox' ? el.checked : el.value);
      await companyView(id);
      document.querySelectorAll('#main [data-k]').forEach(el => { if (el.dataset.k in keep) { if (el.type === 'checkbox') el.checked = keep[el.dataset.k]; else el.value = keep[el.dataset.k]; } });
    };
    $('#logoFile').onchange = guard(async e => {
      const f = e.target.files[0]; if (!f) return;
      try { await put(`/companies/${id}/logo`, { data_url: await fileToPng(f) }); toast('Logo saved. Press Save to keep your other changes'); await rerender(); } catch (err) { toast(err.message, true); }
    });
    $('#logoDel') && ($('#logoDel').onclick = guard(async () => { await del(`/companies/${id}/logo`); await rerender(); }));
    $('#del').onclick = guard(async () => { if (await confirmBox('Delete this company? (Only possible if it has no clients or invoices.)')) { await del('/companies/' + id); await refreshCompanies(); location.hash = '#/companies'; } });
  }
}

/* ---------- live timer (lives in this browser; saves a normal time entry when stopped) ---------- */
const TKEY = 'crm.timer';
const tget = () => { try { const t = JSON.parse(localStorage.getItem(TKEY)); return t && t.project_id && t.start ? t : null; } catch { return null; } };
const tset = t => { try { t ? localStorage.setItem(TKEY, JSON.stringify(t)) : localStorage.removeItem(TKEY); } catch { } };
const tfmt = ms => { const s = Math.max(0, Math.floor(ms / 1000)), p = n => String(n).padStart(2, '0'); return `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`; };
let timerTick = null;
function timerUi() {
  const box = $('#timer'); if (!box) return; clearInterval(timerTick); document.title = BASE_TITLE;
  if (!ME || !can('time', 'edit')) return box.classList.add('hidden');
  box.classList.remove('hidden'); const t = tget();
  if (!t) { box.innerHTML = '<button class="btn sm" id="tStart">▶ Start timer</button>'; $('#tStart').onclick = guard(startTimer); return; }
  box.innerHTML = `<div class="run"><span class="dot"></span><b id="tClock">0:00:00</b></div><div class="muted tname">${esc(t.label || 'Timer')}</div><div class="tbtns"><button class="btn sm primary" id="tStop">Stop & save</button><button class="btn sm" id="tDrop" title="Discard">Discard</button></div>`;
  const draw = () => { const c = tfmt(Date.now() - t.start); const el = $('#tClock'); if (el) el.textContent = c; document.title = c + ' · ' + BASE_TITLE; };
  draw(); timerTick = setInterval(draw, 1000);
  $('#tStop').onclick = guard(stopTimer);
  $('#tDrop').onclick = guard(async () => { if (await confirmBox('Discard this timer without saving the time?')) { tset(null); timerUi(); } });
}
async function startTimer() {
  const projects = (await get('/projects?company=0')).filter(p => p.status === 'active');
  if (!projects.length) return toast('Create an active project first', true);
  const v = await modal('Start timer', [{ name: 'p', label: 'Project', type: 'select', options: projects.map(p => [p.id, `${name(p)} — ${p.name}`]) }, { name: 'desc', label: 'What are you working on? (optional)' }], {}, { submit: 'Start' });
  if (!v) return; const p = projects.find(x => x.id == v.p);
  tset({ project_id: p.id, label: `${name(p)} — ${p.name}`, desc: v.desc, start: Date.now() }); timerUi();
}
async function stopTimer() {
  const t = tget(); if (!t) return timerUi();
  const hrs = Math.max(0.05, Math.round((Date.now() - t.start) / 36e3) / 100);       // hours to 2 decimals, at least 0.05
  const v = await modal('Save time', [{ type: 'note', html: `<b>${esc(t.label)}</b>` }, { name: 'hours', label: 'Hours', type: 'number', step: '0.05' }, { name: 'description', label: 'What did you do?' }, { name: 'date', label: 'Date', type: 'date' }], { hours: hrs, description: t.desc || '', date: new Date(t.start).toLocaleDateString('sv') }, { submit: 'Save time' });
  if (!v) return;                                                                      // cancelled: the timer keeps running
  if (!(v.hours > 0)) return toast('Enter the hours to save', true);
  await post('/time_entries', { project_id: t.project_id, date: v.date, hours: v.hours, description: v.description });
  tset(null); timerUi(); toast('Time saved'); if (/^#\/(time|project)/.test(location.hash)) route();
}
const BASE_TITLE = document.title;
window.addEventListener('storage', e => { if (e.key === TKEY) timerUi(); });          // keep several tabs in step

boot();
