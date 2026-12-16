// Passkeys end to end with a software authenticator: add one, sign in with it, the counter and the rules that keep it safe.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { isoCBOR } = require('@simplewebauthn/server/helpers');
const { boot } = require('./helpers');
const ORIGIN = 'http://localhost:3999', RPID = 'localhost';
const b64u = b => Buffer.from(b).toString('base64url');
const sha = b => crypto.createHash('sha256').update(b).digest();

// a tiny authenticator: one P-256 key, a credential id, a counter
function authenticator() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' }), id = crypto.randomBytes(16);
  let count = 0;
  const flags = (at) => 0x01 | 0x04 | (at ? 0x40 : 0);              // user present, user verified, (attested data)
  const counter = () => { const b = Buffer.alloc(4); b.writeUInt32BE(++count); return b; };
  const client = (type, challenge, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id: b64u(id),
    create(opts, origin) {
      const cose = new Map([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]);
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      const authData = Buffer.concat([sha(opts.rp.id), Buffer.from([flags(true)]), counter(), Buffer.alloc(16), len, id, Buffer.from(isoCBOR.encode(cose))]);
      const att = isoCBOR.encode(new Map([['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)]]));
      return { id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64u(client('webauthn.create', opts.challenge, origin)), attestationObject: b64u(att), transports: ['internal'] } };
    },
    get(opts, { origin, replay } = {}) {
      if (replay) count -= 1;
      const authData = Buffer.concat([sha(RPID), Buffer.from([flags(false)]), counter()]), cd = client('webauthn.get', opts.challenge, origin);
      const sig = crypto.sign('sha256', Buffer.concat([authData, sha(cd)]), privateKey);
      return { id: b64u(id), rawId: b64u(id), type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: b64u(cd), authenticatorData: b64u(authData), signature: b64u(sig), userHandle: b64u('u1') } };
    },
  };
}

let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const signInWith = async (dev, o = {}) => {
  const s = await T.call('POST', '/api/login/passkey/options', {}, { auth: false });
  return T.call('POST', '/api/login/passkey', { id: s.data.id, response: dev.get(s.data.options, o) }, { auth: false });
};

test('adding a passkey needs the password, and the device must prove itself', async () => {
  const dev = authenticator();
  assert.equal((await api.post('/account/passkeys/options', { password: 'nope' })).status, 401);
  let o = (await api.post('/account/passkeys/options', { password: 'correct-horse-battery' })).data;
  assert.equal(o.rp.id, RPID); assert.equal(o.authenticatorSelection.userVerification, 'required');
  const bad = await api.post('/account/passkeys', { response: dev.create(o, 'https://evil.example') });
  assert.equal(bad.status, 400, 'a passkey made for another site is refused');
  o = (await api.post('/account/passkeys/options', { password: 'correct-horse-battery' })).data;
  const ok = await api.post('/account/passkeys', { name: 'Test phone', response: dev.create(o) });
  assert.equal(ok.status, 200, JSON.stringify(ok.data)); assert.equal(ok.data[0].name, 'Test phone');
  o = (await api.post('/account/passkeys/options', { password: 'correct-horse-battery' })).data;
  assert.deepEqual(o.excludeCredentials.map(c => c.id), [dev.id], 'the same device is not offered twice');
  assert.equal((await api.post('/account/passkeys', { response: dev.create(o) })).status, 400, 'already added');
  T.dev = dev;
});

test('signing in with the passkey starts a session; replays, strangers and other sites are refused', async () => {
  const dev = T.dev, keep = T.getCookie();
  T.setCookie('');
  const r = await signInWith(dev);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  T.setCookie((r.headers.get('set-cookie') || '').split(';')[0]);
  assert.match(T.getCookie(), /^sid=/);
  assert.equal((await api.get('/contacts')).status, 200, 'signed in');
  assert.equal((await signInWith(dev, { replay: true })).status, 401, 'a repeated counter (cloned key) is refused');
  assert.equal((await signInWith(authenticator())).status, 401, 'an unknown passkey is refused');
  assert.equal((await signInWith(dev, { origin: 'https://evil.example' })).status, 401, 'another site is refused');
  const s = await T.call('POST', '/api/login/passkey/options', {}, { auth: false });
  const resp = dev.get(s.data.options);
  assert.equal((await T.call('POST', '/api/login/passkey', { id: s.data.id, response: resp }, { auth: false })).status, 200);
  assert.equal((await T.call('POST', '/api/login/passkey', { id: s.data.id, response: resp }, { auth: false })).status, 400, 'a challenge works once');
  T.setCookie(keep);
});

test('passkeys can be renamed and removed, only by their owner; the dashboard stops nagging', async () => {
  assert.equal((await api.get('/dashboard')).data.secure_signin, true);
  const [k] = (await api.get('/account/passkeys')).data;
  assert.equal((await api.put('/account/passkeys/' + k.id, { name: 'iPhone 16 Pro Max' })).data[0].name, 'iPhone 16 Pro Max');
  assert.equal((await api.put('/account/passkeys/' + k.id, { name: '' })).status, 400);
  assert.equal((await api.del('/account/passkeys/999')).status, 404);
  assert.deepEqual((await api.del('/account/passkeys/' + k.id)).data, []);
  assert.equal((await api.get('/dashboard')).data.secure_signin, false);
  T.setCookie('');
  assert.equal((await signInWith(T.dev)).status, 401, 'a removed passkey no longer signs in');
});
