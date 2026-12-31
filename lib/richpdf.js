// Formatted text on a PDF: bold, italics (slanted), bullets, numbers and links, wrapped by hand so the height is known before it is drawn.
const RT = require('../public/richtext.js');
module.exports = (doc, F, { size, color, width, link = color }) => {
  const font = r => doc.font(r.b ? F.b : F.r).fontSize(size), wide = r => { font(r); return doc.widthOfString(r.text); };
  const layout = text => {
    const out = [];
    for (const l of RT.parse(text)) {
      const mark = l.kind === 'ul' ? '•' : l.kind === 'ol' ? l.n + '.' : '', pad = mark ? size * (l.kind === 'ol' ? 1.6 : 1.1) : 0, max = width - pad;
      let line = [], x = 0; const end = () => { out.push({ segs: line, pad, mark: out.at(-1)?.src === l ? '' : mark, src: l }); line = []; x = 0; };
      for (const r of l.runs) for (let w of r.text.split(/(\s+)/)) {
        if (!w) continue; let W = wide({ ...r, text: w });
        if (x + W > max && x > 0) { if (/^\s+$/.test(w)) { end(); continue; } end(); }
        while (W > max && w.length > 1) { let n = w.length; while (n > 1 && wide({ ...r, text: w.slice(0, n) }) > max) n--; line.push({ ...r, text: w.slice(0, n), x: 0 }); end(); w = w.slice(n); W = wide({ ...r, text: w }); }      // a very long word or address
        if (!x && /^\s+$/.test(w) && out.at(-1)?.src === l) continue;
        const p = line.at(-1); if (p && p.b === r.b && p.i === r.i && p.href === r.href) p.text += w; else line.push({ ...r, text: w, x }); x += W;
      }
      end();
    }
    return out;
  };
  const step = () => { doc.font(F.r).fontSize(size); return doc.currentLineHeight(true); };
  return {
    height: text => layout(text).length * step(),
    draw(text, x, y, turn) {                 // turn(y): called before each line, may start a new page; returns where to carry on
      const h = step();
      for (const l of layout(text)) {
        if (turn) y = turn(y, h);
        if (l.mark) font({}).fillColor(color).text(l.mark, x, y, { lineBreak: false });
        for (const s of l.segs) font(s).fillColor(s.href ? link : color).text(s.text, x + l.pad + s.x, y, { lineBreak: false, oblique: !!s.i, underline: !!s.href, ...(s.href ? { link: s.href } : {}) });
        y += h;
      }
      doc.x = x; doc.y = y; return y;
    },
  };
};
