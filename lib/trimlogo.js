// Cuts the empty margin (transparent or white) off a logo, so its artwork, not the blank space around it, lines up with the text on
// invoices, quotes and emails. Reads the PNGs the browser makes on upload (8-bit, RGB or RGBA, not interlaced); anything else comes back as it was.
const zlib = require('zlib');
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const chunk = (type, data) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4), body = Buffer.concat([Buffer.from(type), data]); len.writeUInt32BE(data.length); crc.writeUInt32BE(zlib.crc32(body)); return Buffer.concat([len, body, crc]); };

function trimLogo(png) {
  try {
    if (!png || !png.subarray(0, 8).equals(SIG)) return png;
    let at = 8, head = null; const idat = [];
    while (at + 8 <= png.length) { const n = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), data = png.subarray(at + 8, at + 8 + n); if (type === 'IHDR') head = data; else if (type === 'IDAT') idat.push(data); else if (type === 'tRNS') return png; at += 12 + n; }
    const w = head.readUInt32BE(0), h = head.readUInt32BE(4), bpp = { 2: 3, 6: 4 }[head[9]];
    if (head[8] !== 8 || !bpp || head[12] || w * h > 4e6) return png;
    const row = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (row + 1) * h }), px = Buffer.alloc(row * h);
    if (raw.length !== (row + 1) * h) return png;
    for (let y = 0; y < h; y++) {                      // undo the PNG row filters
      const f = raw[y * (row + 1)], src = y * (row + 1) + 1, dst = y * row;
      for (let i = 0; i < row; i++) {
        const a = i >= bpp ? px[dst + i - bpp] : 0, b = y ? px[dst + i - row] : 0, c = y && i >= bpp ? px[dst + i - row - bpp] : 0; let p = 0;
        if (f === 1) p = a; else if (f === 2) p = b; else if (f === 3) p = (a + b) >> 1; else if (f === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        px[dst + i] = raw[src + i] + p;
      }
    }
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += bpp) {
      if ((bpp === 4 && px[i + 3] < 13) || (px[i] > 244 && px[i + 1] > 244 && px[i + 2] > 244)) continue;      // nothing you could see on white paper
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0 || (!x0 && !y0 && x1 === w - 1 && y1 === h - 1)) return png;          // blank (a white logo, say), or no margin to cut
    const nw = x1 - x0 + 1, nh = y1 - y0 + 1, out = Buffer.alloc((nw * bpp + 1) * nh), ihdr = Buffer.from(head);
    for (let y = 0; y < nh; y++) { const o = y * (nw * bpp + 1), s = (y0 + y) * row + x0 * bpp; out[o] = 1; for (let i = 0; i < nw * bpp; i++) out[o + 1 + i] = px[s + i] - (i >= bpp ? px[s + i - bpp] : 0); }
    ihdr.writeUInt32BE(nw, 0); ihdr.writeUInt32BE(nh, 4);
    return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(out, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
  } catch (e) { console.error('logo trim', e.message); return png; }
}
module.exports = { trimLogo };
