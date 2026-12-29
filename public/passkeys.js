/* Passkeys: "Sign in with a passkey" on the sign-in card, and adding / naming / removing passkeys on Your profile.
   Talks to the browser's WebAuthn API directly (no library): the server sends options as JSON with base64url strings. */
(() => {
  'use strict';
  const supported = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const b2a = s => { s = String(s).replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  const a2b = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const list = l => (l || []).map(c => ({ ...c, id: b2a(c.id) }));
  const asJSON = c => {
    const r = c.response, out = { id: c.id, rawId: a2b(c.rawId), type: c.type, clientExtensionResults: c.getClientExtensionResults ? c.getClientExtensionResults() : {}, authenticatorAttachment: c.authenticatorAttachment || undefined, response: { clientDataJSON: a2b(r.clientDataJSON) } };
    if (r.attestationObject) { out.response.attestationObject = a2b(r.attestationObject); out.response.transports = r.getTransports ? r.getTransports() : []; }
    if (r.authenticatorData) { out.response.authenticatorData = a2b(r.authenticatorData); out.response.signature = a2b(r.signature); if (r.userHandle) out.response.userHandle = a2b(r.userHandle); }
    return out;
  };
  // a cancelled prompt is not an error worth showing
  const cancelled = e => e && (e.name === 'NotAllowedError' || e.name === 'AbortError');

  async function signIn() {
    const err = $('#loginErr'), btn = $('#pkLogin'); err.textContent = ''; btn.disabled = true;
    try {
      await window.idle?.leaving;
      const r1 = await fetch('/api/login/passkey/options', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), j1 = await r1.json();
      if (!r1.ok) throw new Error(j1.error || 'Passkey sign-in is not available');
      const o = j1.options, cred = await navigator.credentials.get({ publicKey: { ...o, challenge: b2a(o.challenge), allowCredentials: list(o.allowCredentials) } });
      const r2 = await fetch('/api/login/passkey', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: j1.id, response: asJSON(cred) }) }), j2 = await r2.json().catch(() => ({}));
      if (!r2.ok) throw new Error(j2.error || 'That passkey was not accepted');
      boot();
    } catch (e) { if (!cancelled(e)) err.textContent = e.message || 'Passkey sign-in failed'; }
    btn.disabled = false;
  }
  const pk = document.getElementById('pkLogin');
  if (pk) { pk.classList.toggle('hidden', !supported); pk.onclick = signIn; }

  // ---- Your profile › Passkeys ----
  const when = t => (t ? new Date(t.replace(' ', 'T') + 'Z').toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' }) : 'never');
  window.drawPasskeys = async box => {
    if (!box) return;
    if (!supported) { box.innerHTML = '<p class="muted">This browser can\'t use passkeys.</p>'; return; }
    const keys = await get('/account/passkeys', true);
    box.innerHTML = `<p class="muted">Sign in with Face ID, Touch ID, Windows Hello or a security key instead of your password. A passkey also counts as your second step, so you won't be asked for an authenticator code.</p>
      ${keys.length ? `<table class="pktab"><tbody>${keys.map(k => `<tr><td><b>${esc(k.name)}</b>${k.backed_up ? ' <span class="muted small">synced</span>' : ''}</td><td class="muted">Added ${esc(when(k.created_at))}</td><td class="muted">Last used ${esc(when(k.last_used))}</td><td class="r"><button class="btn sm ghost" type="button" data-pkren="${k.id}">Rename</button><button class="btn sm ghost" type="button" data-pkdel="${k.id}">Remove</button></td></tr>`).join('')}</tbody></table>` : ''}
      <p><button class="btn ${keys.length ? '' : 'primary'}" type="button" id="pkAdd">${keys.length ? 'Add another passkey' : 'Add a passkey'}</button></p>`;
    $('#pkAdd').onclick = guard(async () => {
      const v = await modal('Add a passkey', [{ name: 'password', label: 'Your password', type: 'password' }, { name: 'name', label: 'Name (optional)', placeholder: 'e.g. iPhone, MacBook' }], {}, { submit: 'Continue', page: false });
      if (!v) return;
      const o = await post('/account/passkeys/options', { password: v.password });
      let cred; try { cred = await navigator.credentials.create({ publicKey: { ...o, challenge: b2a(o.challenge), user: { ...o.user, id: b2a(o.user.id) }, excludeCredentials: list(o.excludeCredentials) } }); }
      catch (e) { if (cancelled(e)) return; if (e.name === 'InvalidStateError') return toast('This device already has a passkey for your account', true); throw e; }
      await post('/account/passkeys', { name: v.name, response: asJSON(cred) });
      toast('Passkey added'); window.drawPasskeys(box);
    });
    box.querySelectorAll('[data-pkren]').forEach(b => b.onclick = guard(async () => { const k = keys.find(x => x.id === +b.dataset.pkren), v = await modal('Rename passkey', [{ name: 'name', label: 'Name' }], { name: k.name }, { submit: 'Rename', page: false }); if (v) { await put('/account/passkeys/' + k.id, v); window.drawPasskeys(box); } }));
    box.querySelectorAll('[data-pkdel]').forEach(b => b.onclick = guard(async () => { const k = keys.find(x => x.id === +b.dataset.pkdel); if (!await confirmBox(`Remove the passkey “${k.name}”? You won't be able to sign in with it any more.`, 'Remove')) return; await del('/account/passkeys/' + k.id); toast('Passkey removed'); window.drawPasskeys(box); }));
  };
})();
