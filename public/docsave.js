/* Looking after what you type on an invoice or quote.
   - A draft saves itself as you go, and can be put back to how it was when you opened it.
   - A new one is kept on this device until you save it, so it uses no number and leaves no stray draft.
   - One that has gone out (or is scheduled to) only changes when you press Save; leaving with changes asks first.
   Anything not yet saved is also kept on this device, and offered back. Loaded before app.js, so it hears about page changes first. */
const docSave = (() => {
  'use strict';
  const KEY = 'unsavedDocs', DAYS = 30, WAIT = 900, RETRY = 5000;
  let cur = null, leaving = false, pass = false;
  const J = JSON.stringify, word = k => k === 'quote' ? 'quote' : 'invoice';
  // ---- copies kept on this device
  const all = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const write = o => { try { const ks = Object.keys(o).sort((a, b) => o[b].at - o[a].at).slice(0, 12); if (ks.length) localStorage.setItem(KEY, J(Object.fromEntries(ks.map(k => [k, o[k]])))); else localStorage.removeItem(KEY); return true; } catch { return false; } };
  const drop = sid => { const o = all(); if (o[sid]) { delete o[sid]; write(o); } };
  const mine = () => Object.entries(all()).filter(([, c]) => ME && c.uid === ME.id && Date.now() - c.at < DAYS * 864e5).map(([sid, c]) => ({ sid, ...c })).sort((a, b) => b.at - a.at);
  const when = at => { const d = new Date(at), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return (d.toDateString() === new Date().toDateString() ? 'today at ' : fdate(localDay(d.toISOString().slice(0, 19).replace('T', ' '))) + ' at ') + t; };
  const real = b => b.items.some(i => !i.kind && (i.description || i.unit_price));

  const shown = c => c === cur && document.contains(c.host) && !!document.querySelector('#f_cur') && !!document.querySelector('#rows');
  const dirty = c => !!c && !!c.now && J(c.now) !== c.saved;
  function look(c) {                       // read the form, note whether anything changed, and keep a copy if so
    if (shown(c)) c.now = c.read();
    if (!c.now) return;
    if (!dirty(c)) { if (!c.fresh) drop(c.sid); return; }
    if (c.isNew && !/[?&]resume=/.test(c.hash)) { const was = c.hash; c.hash += (was.includes('?') ? '&' : '?') + 'resume=' + c.sid; if (location.hash === was) history.replaceState(null, '', c.hash); }      // so a refresh brings it straight back
    const o = all(); o[c.sid] = { uid: ME.id, kind: c.kind, id: c.isNew ? 0 : +c.id, at: Date.now(), who: c.who(), number: c.isNew ? '' : c.number, hash: c.isNew ? c.hash : `#/${c.kind}/${c.id}`, body: c.now }; c.keptOk = write(o); c.fresh = false;
  }
  function paint(c, text, bad) {
    if (text !== undefined) { c.text = text; c.bad = !!bad; }
    if (!shown(c)) return;
    const bar = document.querySelector('#main .savebar'); if (!bar) return;
    let s = bar.querySelector('.dsstate'); if (!s) { s = document.createElement('span'); s.className = 'dsstate'; bar.append(s); }
    s.textContent = c.text || ''; s.classList.toggle('bad', c.bad); if (c.bad) s.setAttribute('role', 'alert'); else s.removeAttribute('role');
    let u = bar.querySelector('#dsUndo'); if (!u) { u = document.createElement('button'); u.type = 'button'; u.id = 'dsUndo'; u.className = 'btn sm ghost'; u.onclick = () => undo(c); bar.append(u); }
    const moved = c.auto && c.now && J(c.now) !== c.base; u.hidden = !!c.clash || !(moved || (c.auto && c.redo)); u.textContent = moved ? 'Undo changes' : 'Redo changes'; u.title = moved ? `Put this ${word(c.kind)} back to how it was when you opened it` : 'Bring back the changes you just undid';
    let k = bar.querySelector('.dsclash'); if (c.clash && !k) {
      k = document.createElement('span'); k.className = 'dsclash'; k.innerHTML = '<button type="button" class="btn sm" data-l>Load the latest</button> ' + (c.clash === 'changed' ? '<button type="button" class="btn sm" data-m>Keep mine</button>' : ''); bar.append(k);
      k.querySelector('[data-l]').onclick = () => { finish(c); c.reopen(); };
      k.querySelector('[data-m]') && (k.querySelector('[data-m]').onclick = guard(async () => { c.rev = (await get(`/${c.kind}s/${c.id}`, true)).rev; c.clash = ''; paint(c, ''); if (c.auto) await flush(c); else document.querySelector('#save')?.click(); }));
    } else if (!c.clash && k) k.remove();
  }
  function undo(c) { look(c); const moved = J(c.now) !== c.base, to = moved ? JSON.parse(c.base) : c.redo; c.redo = moved ? c.now : null; c.apply(to); toast(moved ? 'Back to how it was when you opened it' : 'Your changes are back'); }
  function touch(c) {
    if (c !== cur) return; const was = J(c.now ?? null); look(c);
    if (J(c.now) !== was && c.redo && J(c.now) !== c.base) c.redo = null;
    clearTimeout(c.timer);
    if (!dirty(c)) return paint(c, c.auto ? (c.everSaved ? 'Saved' : '') : '');
    if (c.clash) return paint(c);
    if (!c.auto) return paint(c, c.isNew ? (c.keptOk ? 'Kept on this device until you save' : 'Not saved yet') : 'Not saved yet');
    paint(c, 'Saving…'); c.timer = setTimeout(() => flush(c), WAIT);
  }
  // ---- sending a draft's changes to the server
  async function send(c, last) {
    const body = { ...c.now }; if (!real(body)) return paint(c, 'Not saved: add at least one line', true), false;
    if (!last && document.activeElement?.id === 'f_num') { const old = JSON.parse(c.saved).number; if (body.number !== old) body.number = old; }      // a number half typed isn't a number yet
    const sent = J(body); let r;
    try { r = await fetch(`/api/${c.kind}s/${c.id}`, { method: 'PUT', keepalive: !!last, headers: { 'Content-Type': 'application/json' }, body: J({ ...body, autosave: 1, rev: c.rev }) }); }
    catch { r = { ok: false, status: 0 }; }
    const j = r.ok || r.status ? await r.json().catch(() => ({})) : {};
    if (r.ok) { c.rev = j.rev; c.saved = sent; c.everSaved = true; if (!dirty(c)) { drop(c.sid); paint(c, 'Saved'); } return true; }
    if (r.status === 401) { paint(c, 'Not saved: you were signed out', true); c.timer = setTimeout(() => flush(c), RETRY); if (!document.querySelector('#shell').classList.contains('hidden')) showLogin(); return false; }
    if (r.status === 409) { c.clash = j.error && /draft/.test(j.error) ? 'sent' : 'changed'; paint(c, j.error, true); return false; }
    if (!r.status || r.status >= 500 || r.status === 429) { paint(c, 'Not saved yet. Trying again…', true); clearTimeout(c.timer); c.timer = setTimeout(() => flush(c), RETRY); return false; }
    paint(c, 'Not saved: ' + (j.error || 'something went wrong'), true); return false;
  }
  async function flush(c = cur, last = false) {
    if (!c) return true; clearTimeout(c.timer); if (!last) while (c.busy) await c.busy;
    look(c); if (!dirty(c) || !c.auto || c.clash) return !dirty(c);
    if (c.uid !== ME?.id || document.querySelector('#shell').classList.contains('hidden')) { if (c === cur) c.timer = setTimeout(() => flush(c), RETRY); return false; }
    const p = send(c, last); c.busy = p; try { return await p; } finally { if (c.busy === p) c.busy = null; }
  }
  const finish = c => { if (!c) return; clearTimeout(c.timer); drop(c.sid); if (cur === c) cur = null; };
  const ask = c => confirmBox(`Leave without saving your changes to this ${word(c.kind)}?`, 'Leave');

  // ---- one editor: open() once, attach() after each time the form is drawn
  function open(o) {
    const resume = new URLSearchParams(location.hash.split('?')[1] || '').get('resume'), found = o.isNew && resume && mine().find(x => x.sid === resume && x.kind === o.kind);
    const c = { ...o, uid: ME.id, hash: o.isNew ? location.hash : `#/${o.kind}/${o.id}`, auto: !o.isNew && !o.manual, sid: found ? resume : Date.now().toString(36) + Math.random().toString(36).slice(2, 7), fresh: !!found };
    cur = c;
    c.attach = () => {
      if (cur !== c) return; c.host = document.querySelector('#main').firstElementChild;
      const m = document.querySelector('#main'), sig = { signal: viewAbort.signal };
      for (const ev of ['input', 'change', 'click']) m.addEventListener(ev, () => setTimeout(() => touch(c), 0), sig);
      m.addEventListener('click', e => {               // these act on the saved version, so save first
        const b = e.target.closest('#dup,#unsched,#markAcc,#markDec,#mailQuote,#reopen2,#copy'); if (!b || c.skip) return; look(c); if (!dirty(c) || c.isNew) return;
        e.stopImmediatePropagation(); e.preventDefault(); const sel = '#' + b.id;
        (async () => { if (c.auto ? await flush(c) : (await confirmBox('Save your changes first?', 'Save and carry on')) && await c.save()) { c.skip = true; try { document.querySelector(sel)?.click(); } finally { c.skip = false; } } })().catch(() => { });
      }, { ...sig, capture: true });
      if (c.saved === undefined) {
        c.now = c.read(); c.base = c.saved = J(c.now);
        if (found) { c.apply(found.body); return; }
      }
      offer(c.kind, c); touch(c);
    };
    // what the editor's own Save button uses: one save at a time, and never over someone else's change
    c.put = async body => {
      clearTimeout(c.timer); while (c.busy) await c.busy;
      try { const r = await api('PUT', `/${c.kind}s/${c.id}`, { ...body, rev: c.rev }); c.rev = r.rev; c.now = body; c.saved = J(body); c.everSaved = true; c.clash = ''; drop(c.sid); paint(c, c.auto ? 'Saved' : ''); return r; }
      catch (e) { if (e.status === 409) { c.clash = /draft/.test(e.message) ? 'sent' : 'changed'; paint(c, e.message, true); } throw e; }
    };
    c.done = () => finish(c);
    c.leave = async () => { look(c); if (!dirty(c) || await confirmBox('Discard your changes?', 'Discard')) { finish(c); return true; } return false; };
    return c;
  }
  // before an editor is drawn again: what was typed is saved (or kept) first
  async function settle() { const c = cur; if (!c) return; if (c.auto) await flush(c); clearTimeout(c.timer); if (cur === c) cur = null; }

  // ---- "You have an unfinished invoice": on the lists, on New, and on the document itself
  function offer(kind, c) {
    document.querySelector('#main .keptnote')?.remove();
    let list = mine().filter(x => x.kind === kind && x.sid !== cur?.sid);
    if (c && !c.isNew) { list = list.filter(x => x.id === +c.id); for (const x of list) if (J(x.body) === c.base) { drop(x.sid); list = list.filter(y => y !== x); } } else if (c) list = list.filter(x => !x.id);
    if (!list.length) return;
    const box = document.createElement('div'); box.className = 'keptnote'; box.setAttribute('role', 'status');
    const here = c && !c.isNew;
    box.innerHTML = list.slice(0, 4).map(x => `<div data-sid="${esc(x.sid)}"><span>${here ? `Changes you made ${esc(when(x.at))} were not saved.` : x.id ? `Changes to <b>${esc(x.number)}</b> from ${esc(when(x.at))} were not saved.` : `Unfinished ${kind} for <b>${esc(x.who)}</b>, from ${esc(when(x.at))}.`}</span><button type="button" class="btn sm" data-go>${here ? 'Put them back' : x.id ? 'Open it' : 'Carry on'}</button><button type="button" class="btn sm ghost" data-no>Discard</button></div>`).join('');
    const at = document.querySelector('#main .bar'); if (at) at.after(box); else document.querySelector('#main').prepend(box);
    box.onclick = e => {
      const row = e.target.closest('[data-sid]'), x = row && list.find(y => y.sid === row.dataset.sid); if (!x) return; e.stopPropagation();
      if (e.target.closest('[data-no]')) { drop(x.sid); row.remove(); if (!box.children.length) box.remove(); return; }
      if (!e.target.closest('[data-go]')) return;
      if (here) { drop(x.sid); box.remove(); c.apply(x.body); return; }
      if (c) look(c); cur = null; if (location.hash === x.hash) route(); else location.hash = x.hash;
    };
  }

  // ---- going somewhere else
  async function away(samePage) {          // → true when it is fine to go
    const c = cur; if (!c) return true; look(c); if (!dirty(c)) { clearTimeout(c.timer); return true; }
    if (c.isNew) { clearTimeout(c.timer); if (!samePage && real(c.now)) toast(`Kept on this device. You'll find it under ${c.kind === 'quote' ? 'Quotes' : 'Invoices'}`); return true; }
    if (!c.auto) { if (!await ask(c)) return false; finish(c); return true; }
    if (c.clash) return true;
    const ok = await Promise.race([flush(c), new Promise(r => setTimeout(r, 4000, false))]); clearTimeout(c.timer);
    if (!ok) toast(`${c.text || 'Not saved'}. Your changes are kept on this device`, true); return true;
  }
  window.addEventListener('hashchange', e => {
    if (pass || !cur || document.querySelector('#shell').classList.contains('hidden')) return;
    const c = cur; if (leaving) return e.stopImmediatePropagation();
    look(c); if (!dirty(c)) { clearTimeout(c.timer); cur = null; return; }
    e.stopImmediatePropagation(); leaving = true;
    away().then(go => {
      leaving = false; if (!go) { history.replaceState(null, '', c.hash); return; }
      if (cur === c) cur = null; pass = true; try { window.dispatchEvent(new HashChangeEvent('hashchange')); } finally { pass = false; }
    }, () => { leaving = false; });
  });
  window.addEventListener('beforeunload', e => { const c = cur; if (!c) return; look(c); if (dirty(c) && !c.isNew && (!c.auto || c.bad)) e.preventDefault(); });
  window.addEventListener('pagehide', () => { const c = cur; if (c && c.auto && !c.busy) flush(c, true); else if (c) look(c); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && cur) { if (cur.auto) flush(cur); else look(cur); } });
  window.addEventListener('online', () => { if (cur?.auto) flush(cur); });

  // signing out on purpose leaves nothing behind on this device, so it asks first if something would be lost
  async function signOut() {
    if (cur?.auto) await flush(cur); else if (cur) look(cur);
    const n = mine().length; if (n && !await confirmBox(`${n === 1 ? 'One invoice or quote has' : n + ' invoices or quotes have'} changes you haven't saved. Signing out deletes them from this device.`, 'Sign out')) return false;
    const o = all(); for (const k of Object.keys(o)) if (o[k].uid === ME?.id) delete o[k]; write(o); if (cur) clearTimeout(cur.timer); cur = null; return true;
  }
  return { open, settle, offer, away, signOut };
})();
