/* The formatting toolbar. Any <textarea data-fmt> becomes a box that shows bold, italics, bullets, numbers and links as you type.
   The textarea stays in the page, hidden, and always holds the saved form (see richtext.js), so every form reads and sets it as before.
   Nothing is rewritten unless you type: opening an old note and saving it leaves it as it was. */
(() => {
  'use strict';
  const BLOCK = /^(DIV|P|H[1-6]|BLOCKQUOTE|PRE|SECTION|ARTICLE|TABLE|TBODY|THEAD|TR|DL|DT|DD)$/, SKIP = /^(STYLE|SCRIPT|TITLE|META|LINK|HEAD)$/;
  const isBold = n => { const w = n.style && n.style.fontWeight; return w ? /^(bold|bolder|[6-9]00)$/.test(w) : /^(B|STRONG|H[1-6])$/.test(n.nodeName) ? true : null; };
  const isItal = n => { const s = n.style && n.style.fontStyle; return s ? s === 'italic' : /^(I|EM)$/.test(n.nodeName) ? true : null; };
  const md = list => {                                  // one line's pieces → text with its marks; spaces stay outside the marks
    const m = []; for (const r of list) { const p = m.at(-1); if (p && p.b === r.b && p.i === r.i && p.href === r.href) p.text += r.text; else m.push({ ...r }); }
    let out = '';
    m.forEach((r, k) => {
      const [, a, core, z] = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text); if (!core) { out += r.text; return; }
      const wordy = c => !!c && /[\p{L}\p{N}_]/u.test(c), before = a ? '' : out.at(-1), after = z ? '' : (m[k + 1]?.text || '')[0];
      let t = core; if (r.i && !core.includes('_') && !wordy(before) && !wordy(after)) t = `_${t}_`; if (r.b) t = `**${t}**`;      // italics on part of a word can't be stored, so that part stays plain
      if (r.href && r.href !== core) t = `[${t.replace(/[[\]]/g, '')}](${r.href})`;
      out += a + t + z;
    });
    return out;
  };
  function toText(root) {
    const lines = o => {                                // o: { node, b, i, href } → [{ kind, runs }]
      const out = []; let cur = null; const end = () => { if (cur) out.push(cur); cur = null; };
      const walk = (n, f) => {
        for (const c of n.childNodes) {
          if (c.nodeType === 3) { c.data.replace(/\u00a0/g, ' ').replace(/[\u200b\ufeff]/g, '').split('\n').forEach((t, k) => { if (k) { cur ??= { runs: [] }; end(); } if (t) (cur ??= { runs: [] }).runs.push({ text: t, b: !!f.b, i: !!f.i, href: f.href || '' }); }); continue; }
          if (c.nodeType !== 1 || SKIP.test(c.nodeName)) continue;
          if (c.nodeName === 'BR') { cur ??= { runs: [] }; end(); continue; }
          const g = { b: isBold(c) ?? f.b, i: isItal(c) ?? f.i, href: c.nodeName === 'A' && /^(https?:|mailto:)/.test(c.getAttribute('href') || '') ? c.getAttribute('href') : f.href };
          if (/^(UL|OL)$/.test(c.nodeName)) {
            end(); let n1 = (+c.getAttribute('start') || 1) - 1;
            for (const li of c.children) {
              if (/^(UL|OL)$/.test(li.nodeName)) { out.push(...lines({ node: { childNodes: [li] }, ...g })); continue; }
              const L = lines({ node: li, ...g }), own = L.filter(x => !x.kind), runs = own.flatMap((x, k) => k && x.runs.length ? [{ text: ' ', b: false, i: false, href: '' }, ...x.runs] : x.runs); n1++;
              if (runs.some(r => r.text.trim())) out.push({ kind: c.nodeName, n: n1, runs }); out.push(...L.filter(x => x.kind));
            }
          } else if (BLOCK.test(c.nodeName)) { end(); const L = lines({ node: c, ...g }); out.push(...(L.length ? L : [{ runs: [] }])); }
          else { if (c.nodeName === 'TD' || c.nodeName === 'TH') (cur ??= { runs: [] }).runs.push({ text: ' ', b: false, i: false, href: '' }); walk(c, g); }
        }
      };
      walk(o.node, o); end(); return out;
    };
    return lines({ node: root }).map(l => (l.kind === 'UL' ? '- ' : l.kind === 'OL' ? l.n + '. ' : '') + md(l.runs).replace(l.kind ? /^\s+/ : /$^/, '')).join('\n');
  }
  const NATIVE = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  const TOOLS = [['bold', '<b>B</b>', 'Bold (Ctrl/⌘ B)'], ['italic', '<i>I</i>', 'Italic (Ctrl/⌘ I)'],
    ['insertUnorderedList', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1.3"/><circle cx="4.5" cy="12" r="1.3"/><circle cx="4.5" cy="18" r="1.3"/></svg>', 'Bullet list'],
    ['insertOrderedList', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 6h10M10 12h10M10 18h10M3.6 4.6 5 4v4.6M3.6 15.8c.3-1 2.4-1 2.4.3 0 1-2.4 1.6-2.4 3.1H6"/></svg>', 'Numbered list'],
    ['link', '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2"/></svg>', 'Link (Ctrl/⌘ K)']];
  const run = (cmd, v) => { document.execCommand('styleWithCSS', false, false); document.execCommand(cmd, false, v); };
  function mount(ta) {
    if (ta._rte) return; const had = document.activeElement === ta;
    const box = document.createElement('div'); box.className = 'rte' + (ta.classList.contains('n') ? ' rte-line' : '');
    const label = ta.getAttribute('aria-label') || ta.closest('.field')?.querySelector('label')?.textContent.trim() || 'Notes';
    box.innerHTML = `<div class="rte-bar" role="toolbar" aria-label="Formatting">${TOOLS.map(([c, h, t]) => `<button type="button" data-c="${c}" title="${t}" aria-label="${t.replace(/ \(.*/, '')}" aria-pressed="false" tabindex="-1">${h}</button>`).join('')}<span class="rte-link" hidden><input type="text" inputmode="url" placeholder="https://" aria-label="Link address"><button type="button" data-go>Add link</button></span></div><div class="rte-ed" contenteditable="true" role="textbox" aria-multiline="true"></div>`;
    const ed = box.querySelector('.rte-ed'), lk = box.querySelector('.rte-link'), url = lk.querySelector('input'); let range = null;
    ed.setAttribute('aria-label', label); ed.dataset.ph = ta.placeholder || ''; ed.style.minHeight = Math.max(ta.classList.contains('n') ? 2 : 3, ta.rows || 2) * 1.5 + 'em';
    ta._rte = ed; ta.classList.add('rte-src'); ta.after(box);
    const empty = () => ed.classList.toggle('is-empty', !NATIVE.get.call(ta));
    const paint = () => { const v = NATIVE.get.call(ta); ed.innerHTML = v ? RT.html(v, { edit: true }) : ''; empty(); };
    const save = () => { NATIVE.set.call(ta, toText(ed)); empty(); ta.dispatchEvent(new Event('input', { bubbles: true })); };
    Object.defineProperty(ta, 'value', { configurable: true, get() { return NATIVE.get.call(ta); }, set(v) { NATIVE.set.call(ta, v); paint(); } });      // code that fills the box in still works
    ta.focus = () => { ed.focus(); const s = getSelection(); s.selectAllChildren(ed); s.collapseToEnd(); }; ta.select = ta.focus;
    const able = () => { const off = ta.disabled || ta.readOnly; ed.contentEditable = String(!off); box.classList.toggle('off', off); }; able(); new MutationObserver(able).observe(ta, { attributes: true, attributeFilter: ['disabled', 'readonly'] });
    paint();
    const state = () => box.querySelectorAll('[data-c]').forEach(b => { let on = false; try { on = b.dataset.c === 'link' ? !!getSelection().anchorNode?.parentElement?.closest('.rte-ed a') : document.queryCommandState(b.dataset.c); } catch { /* nothing selected */ } b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    const keep = () => { const s = getSelection(); if (s.rangeCount && ed.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); };
    const back = () => { ed.focus(); if (range) { const s = getSelection(); s.removeAllRanges(); s.addRange(range); } };
    const link = () => { keep(); const a = getSelection().anchorNode?.parentElement?.closest('.rte-ed a'); if (a) { getSelection().selectAllChildren(a); run('unlink'); save(); return state(); } lk.hidden = false; url.value = ''; url.focus(); };
    const addLink = () => {
      let v = url.value.trim(); lk.hidden = true; back(); if (!v) return;
      if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) v = 'mailto:' + v; else if (!/^(https?:\/\/|mailto:)/i.test(v)) v = 'https://' + v.replace(/^\/+/, '');
      v = v.replace(/\s/g, '%20').replace(/\)/g, '%29');
      if (getSelection().isCollapsed) run('insertHTML', `<a href="${esc(v)}">${esc(v.replace(/^mailto:/, ''))}</a>&nbsp;`); else run('createLink', v); save(); state();
    };
    box.querySelector('.rte-bar').addEventListener('mousedown', e => { if (!e.target.closest('input')) e.preventDefault(); });      // keeps your place in the text
    box.addEventListener('click', e => { const b = e.target.closest('[data-c],[data-go]'); if (!b || ta.disabled) return; e.preventDefault(); if ('go' in b.dataset) return addLink(); if (document.activeElement !== ed) ta.focus(); if (b.dataset.c === 'link') return link(); run(b.dataset.c); save(); state(); });
    url.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); addLink(); } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); lk.hidden = true; back(); } });
    for (const t of ['input', 'change']) url.addEventListener(t, e => e.stopPropagation());
    ed.addEventListener('input', e => { e.stopPropagation(); save(); state(); });
    ed.addEventListener('beforeinput', e => {              // "- " or "1. " at the start of a line begins a list
      if (e.inputType !== 'insertText' || e.data !== ' ') return; const s = getSelection(), n = s.anchorNode; if (!s.isCollapsed || !n || n.nodeType !== 3 || n.parentElement.closest('li')) return;
      const t = n.data.slice(0, s.anchorOffset), cmd = /^[-*]$/.test(t) ? 'insertUnorderedList' : t === '1.' ? 'insertOrderedList' : ''; if (!cmd || (n.previousSibling && n.previousSibling.nodeName !== 'BR' && n.previousSibling.nodeName !== 'DIV')) return;
      e.preventDefault(); const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, t.length); s.removeAllRanges(); s.addRange(r); run('delete'); run(cmd); save(); state();
    });
    ed.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); return link(); }
      if (mod && /^[bi]$/i.test(e.key)) { e.preventDefault(); e.stopPropagation(); run(/b/i.test(e.key) ? 'bold' : 'italic'); save(); return state(); }
      if (e.key === 'Escape' || (mod && e.key === 'Enter')) { e.preventDefault(); e.stopPropagation(); ta.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, bubbles: true, cancelable: true })); }      // forms listen on the textarea for these
    });
    ed.addEventListener('paste', e => {
      const h = e.clipboardData.getData('text/html'), t = e.clipboardData.getData('text/plain'); if (!h && !t) return; e.preventDefault();
      const text = h ? toText(new DOMParser().parseFromString(h, 'text/html').body).replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n') : t.replace(/\r\n?/g, '\n'), out = RT.html(text, { edit: true });
      if (!h || !text) run('insertText', t); else run('insertHTML', text.includes('\n') || /^<[uo]l/.test(out) ? out : out.replace(/^<div>|<\/div>$/g, '')); save();
    });
    ed.addEventListener('drop', e => { e.preventDefault(); const t = e.dataTransfer.getData('text/plain'); if (t) { run('insertText', t); save(); } });
    ed.addEventListener('click', e => { const a = e.target.closest('a'); if (a && (e.ctrlKey || e.metaKey)) { e.preventDefault(); window.open(a.href, '_blank', 'noopener'); } });
    box.addEventListener('focusin', () => { ta.classList.add('open'); box.classList.add('focus'); });
    box.addEventListener('focusout', e => { if (box.contains(e.relatedTarget)) return; setTimeout(() => { if (!box.contains(document.activeElement)) box.classList.remove('focus'); }, 250);      /* after the click that took you away has landed: hiding the toolbar moves what is below it */ lk.hidden = true; ta.dispatchEvent(new Event('blur')); ta.dispatchEvent(new Event('change', { bubbles: true })); });
    ed.addEventListener('keyup', state); ed.addEventListener('mouseup', state);
    if (had) ta.focus();
  }
  document.execCommand('defaultParagraphSeparator', false, 'div');
  const scan = () => document.querySelectorAll('textarea[data-fmt]:not(.rte-src)').forEach(mount);
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true }); scan();
  window.RTE = { mount, toText };
})();
