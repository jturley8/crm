/* Edit in place: click a value on a record page (or Tab to it and press Enter), change it, and it saves when you
   click away or press Enter. Esc puts it back. Used in the details panel of people and organizations.
   ie(field, raw, opts) makes the value; the panel (.kv) carries data-ie-url, where the change is PUT as { field: value }. */
const ie = (field, raw, { type = 'text', show = '', opts = null, cur = '', label = '', reload = false } = {}) =>
  `<div class="ie" data-ie="${field}" data-type="${type}" data-raw="${esc(raw ?? '')}"${cur ? ` data-cur="${cur}"` : ''}${opts ? ` data-opts="${esc(JSON.stringify(opts))}"` : ''}${reload ? ' data-reload="1"' : ''} tabindex="0" role="button" aria-label="${esc('Edit ' + (label || field.replace(/_/g, ' ')))}" title="Click to change">${show}</div>`;

(function () {
  const main = document.getElementById('main');
  const shown = (el, v) => {                       // what the value looks like once saved
    const t = el.dataset.type;
    if (v === '' || v === null) return '';
    if (t === 'money') return esc(money(+v, el.dataset.cur || 'USD')) + (el.dataset.ie === 'rate' ? '/h' : '');
    if (t === 'select') { const o = JSON.parse(el.dataset.opts || '[]').find(x => String(x[0]) === String(v)); return esc(o ? o[1] : v); }
    if (t === 'days') return esc(v + (+v === 1 ? ' day' : ' days'));
    return t === 'textarea' ? `<div class="rt">${RT.html(v)}</div>` : esc(v);
  };
  function open(el) {
    if (el.classList.contains('editing') || !el.closest('[data-ie-url]')) return;      // read-only for people who can't edit
    const t = el.dataset.type, raw = el.dataset.raw, before = el.innerHTML;
    let inp;
    if (t === 'select') { inp = document.createElement('select'); for (const [v, l] of JSON.parse(el.dataset.opts || '[]')) { const o = document.createElement('option'); o.value = v; o.textContent = l; o.selected = String(v) === raw; inp.append(o); } }
    else if (t === 'textarea') { inp = document.createElement('textarea'); inp.rows = Math.min(8, Math.max(3, raw.split('\n').length + 1)); inp.value = raw; inp.dataset.fmt = ''; }
    else { inp = document.createElement('input'); inp.type = t === 'days' ? 'number' : 'text'; if (t === 'money') { inp.inputMode = 'decimal'; inp.value = raw === '' ? '' : major(+raw); } else inp.value = raw; if (t === 'days') { inp.min = 0; inp.max = 365; } }
    inp.className = 'ieinp'; inp.setAttribute('aria-label', el.getAttribute('aria-label') || '');
    const hint = document.createElement('span'); hint.className = 'iehint'; hint.textContent = t === 'textarea' ? 'Saves when you click away. Esc to cancel.' : 'Enter to save, Esc to cancel';
    el.classList.add('editing'); el.removeAttribute('role'); el.innerHTML = ''; el.append(inp, hint); if (t === 'textarea') RTE.mount(inp); inp.focus(); if (inp.select && t !== 'select') inp.select();
    let done = false;
    const close = html => { done = true; el.classList.remove('editing'); el.setAttribute('role', 'button'); el.innerHTML = html; };
    const cancel = () => { close(before); el.focus(); };
    const save = async () => {
      if (done) return;
      let v = inp.value.trim?.() ?? inp.value;
      if (t === 'textarea') v = inp.value.replace(/\s+$/, '');
      if (t === 'money') { if (v === '') v = 0; else { if (!/^[^\d-]{0,3}\s*\d[\d,]*(\.\d{0,2})?\s*$/.test(v)) { toast('Enter an amount, like 150.00', true); inp.focus(); return; } v = toMinor(v); } }   // never turn a typo into 0
      if (t === 'days') { if (v !== '' && !/^\d{1,3}$/.test(v)) { toast('Enter a number of days, like 30', true); inp.focus(); return; } v = v === '' ? null : +v; }
      if (String(v ?? '') === String(t === 'money' && raw === '' ? 0 : raw)) return cancel();
      done = true; inp.disabled = true;
      const url = el.closest('[data-ie-url]')?.dataset.ieUrl;
      try {
        await put(url, { [el.dataset.ie]: v });
        el.dataset.raw = v ?? '';
        close(shown(el, v) || '<span class="ieempty">Add</span>'); el.classList.add('saved'); setTimeout(() => el.classList.remove('saved'), 1400);
        if (el.dataset.reload) route();
      } catch { done = false; inp.disabled = false; inp.focus(); }          // the reason is already shown
    };
    inp.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
      else if (e.key === 'Enter' && t !== 'textarea') { e.preventDefault(); save(); }
      else if (e.key === 'Enter' && t === 'textarea' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
    });
    inp.addEventListener('blur', () => setTimeout(() => { if (!done && document.activeElement !== inp) save(); }, 120));
    if (t === 'select') inp.addEventListener('change', save);
  }
  main.addEventListener('click', e => {
    const el = e.target.closest('.ie'); if (!el || e.target.closest('a,input,select,textarea,button')) return;
    if (getSelection && String(getSelection()).length) return;          // selecting text to copy is not an edit
    open(el);
  });
  main.addEventListener('keydown', e => { const el = e.target.closest?.('.ie'); if (el && !el.classList.contains('editing') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(el); } });
  window.ieOpen = open;
})();
