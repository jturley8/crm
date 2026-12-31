/* Formatted text: bold, italics, bullets, numbers and links, kept as plain text in the database
     **bold**   _italic_   - bullet   1. number   [words](https://address)
   so search, exports and older notes keep working. One reader for the app, the client's pages, emails and PDFs (the server loads this file too).
   RT.parse(text) → lines; RT.html(text) → safe HTML; RT.plain(text) → the words alone. */
(function (root, make) { if (typeof module === 'object' && module.exports) module.exports = make(); else root.RT = make(); })(typeof self !== 'undefined' ? self : this, () => {
  'use strict';
  const e = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // addresses come first, so an underscore inside a link is never read as italics
  const TOKEN = /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)|(https?:\/\/[^\s<>]*[^\s<>.,;:!?)\]'"*_])|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_]|[^\s_])_(?![\p{L}\p{N}_])/gu;
  function runs(s, f = {}) {
    const out = []; let at = 0; TOKEN.lastIndex = 0;
    for (const m of s.matchAll(TOKEN)) {
      if (m.index > at) out.push({ ...f, text: s.slice(at, m.index) });
      if (m[2]) out.push(...runs(m[1], f).map(r => ({ ...r, href: m[2], bare: false })));
      else if (m[3]) out.push({ ...f, text: m[3], href: m[3], bare: true });
      else if (m[4]) out.push(...runs(m[4], { ...f, b: true }));
      else out.push(...runs(m[5], { ...f, i: true }));
      at = m.index + m[0].length;
    }
    if (at < s.length) out.push({ ...f, text: s.slice(at) });
    return out;
  }
  // each line: { kind: '' | 'ul' | 'ol', n, runs }
  const parse = text => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => {
    const ul = /^\s*[-*•]\s+(\S.*)$/.exec(l), ol = ul ? null : /^\s*(\d{1,3})[.)]\s+(\S.*)$/.exec(l);
    return ul ? { kind: 'ul', runs: runs(ul[1]) } : ol ? { kind: 'ol', n: +ol[1], runs: runs(ol[2]) } : { kind: '', runs: runs(l) };
  });
  const formatted = text => parse(text).some(l => l.kind || l.runs.some(r => r.b || r.i || (r.href && !r.bare)));
  // edit: for the editor (addresses stay plain words, as typed); color: link colour, and inline styles, for emails
  function html(text, { edit = false, color = '' } = {}) {
    const one = r => {
      let h = e(r.text); if (r.i) h = `<i>${h}</i>`; if (r.b) h = `<b>${h}</b>`;
      return r.href && !(edit && r.bare) ? `<a href="${e(r.href)}"${color ? ` style="color:${color}"` : ''} target="_blank" rel="noopener noreferrer">${h}</a>` : h;
    };
    const out = []; let open = '', next = 0;
    const shut = () => { if (open) out.push(`</${open}>`); open = ''; };
    for (const l of parse(text)) {
      const h = l.runs.map(one).join('');
      if (!l.kind) { shut(); out.push(`<div>${h || '<br>'}</div>`); continue; }
      if (open !== l.kind || (l.kind === 'ol' && l.n !== next)) { shut(); open = l.kind; out.push(`<${open}${open === 'ol' && l.n !== 1 ? ` start="${l.n}"` : ''}${color ? ' style="margin:4px 0;padding-left:24px"' : ''}>`); }
      if (l.kind === 'ol') next = l.n + 1;
      out.push(`<li>${h}</li>`);
    }
    shut(); return out.join('');
  }
  const word = r => r.href && !r.bare && r.text !== r.href ? `${r.text} (${r.href.replace(/^mailto:/, '')})` : r.text;
  const line = l => l.runs.map(word).join('');
  const plain = text => parse(text).map(l => (l.kind === 'ul' ? '- ' : l.kind === 'ol' ? l.n + '. ' : '') + line(l)).join('\n');
  const first = text => { const l = parse(text).find(x => x.runs.some(r => r.text.trim())); return l ? line(l).trim() : ''; };      // for one-line lists
  return { parse, html, plain, first, formatted };
});
