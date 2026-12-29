// Logos lose the empty margin around the artwork, on upload and once for those already saved, and nothing else about them changes.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict'), zlib = require('node:zlib');
const { boot } = require('./helpers'), { trimLogo } = require('../lib/trimlogo');
// a w x h image, painted by at(x, y) -> [r,g,b,a], each row with a different PNG filter
function png(w, h, at, bpp = 4) {
  const rows = [], prev = Buffer.alloc(w * bpp); let up = prev;
  for (let y = 0; y < h; y++) {
    const cur = Buffer.from([...Array(w).keys()].flatMap(x => at(x, y).slice(0, bpp))), f = y % 5, enc = Buffer.alloc(w * bpp);
    for (let i = 0; i < cur.length; i++) { const a = i >= bpp ? cur[i - bpp] : 0, b = up[i], c = i >= bpp ? up[i - bpp] : 0, q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); enc[i] = cur[i] - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]; }
    rows.push(Buffer.from([f]), enc); up = cur;
  }
  const ch = (t, d) => { const n = Buffer.alloc(4), k = Buffer.alloc(4), b = Buffer.concat([Buffer.from(t), d]); n.writeUInt32BE(d.length); k.writeUInt32BE(zlib.crc32(b)); return Buffer.concat([n, b, k]); }, hd = Buffer.alloc(13); hd.writeUInt32BE(w, 0); hd.writeUInt32BE(h, 4); hd[8] = 8; hd[9] = bpp === 4 ? 6 : 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), ch('IHDR', hd), ch('IDAT', zlib.deflateSync(Buffer.concat(rows))), ch('IEND', Buffer.alloc(0))]);
}
const size = b => [b.readUInt32BE(16), b.readUInt32BE(20)], art = (x, y) => [x * 7 % 200, y * 11 % 200, 90, 255];
const box = (none, bpp) => png(40, 30, (x, y) => x >= 6 && x < 34 && y >= 5 && y < 21 ? art(x, y) : none, bpp), want = bpp => png(28, 16, (x, y) => art(x + 6, y + 5), bpp);
// pixels of a trimmed file: rows are written with filter 1
const pixels = (b, bpp) => { const [w, h] = size(b), n = b.readUInt32BE(33), raw = zlib.inflateSync(b.subarray(41, 41 + n)), out = []; for (let y = 0; y < h; y++) { const r = raw.subarray(y * (w * bpp + 1) + 1, (y + 1) * (w * bpp + 1)); const px = Buffer.from(r); for (let i = bpp; i < px.length; i++) px[i] += px[i - bpp]; out.push(px); } return Buffer.concat(out); };

test('a transparent or white margin goes, and the artwork is untouched', () => {
  const exact = bpp => Buffer.from([...Array(16).keys()].flatMap(y => [...Array(28).keys()].flatMap(x => art(x + 6, y + 5).slice(0, bpp))));
  for (const [none, bpp] of [[[0, 0, 0, 0], 4], [[255, 255, 255, 255], 4], [[255, 255, 255], 3]]) { const t = trimLogo(box(none, bpp)); assert.deepEqual(size(t), [28, 16]); assert.deepEqual(pixels(t, bpp), exact(bpp)); }
});
test('no margin, an all-white logo, a coloured background, or another kind of file: left as it was', () => {
  for (const b of [want(4), png(10, 10, () => [255, 255, 255, 255]), box([20, 40, 90, 255], 4), Buffer.from([0xff, 0xd8, 0xff, 1, 2]), box([0, 0, 0, 0], 4).subarray(0, 60)]) assert.equal(trimLogo(b), b);
});
let T;
before(async () => { T = await boot({ smtp: false }); await T.login(); });
after(() => T.close());
test('an upload is trimmed, and the invoice still draws with it', async () => {
  const { db } = require('../db'), api = T.api, co = (await api.get('/companies')).data[0].id;
  assert.equal((await api.put(`/companies/${co}/logo`, { data_url: 'data:image/png;base64,' + box([0, 0, 0, 0], 4).toString('base64') })).status, 200);
  assert.deepEqual(size(db.prepare('SELECT logo FROM companies WHERE id=?').get(co).logo), [28, 16]);
  const c = (await api.post('/contacts', { name: 'D', country: 'US' })).data.id, i = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  const r = await T.raw('GET', `/api/invoices/${i}/pdf`); assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
});
