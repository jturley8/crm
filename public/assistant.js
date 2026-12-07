/* Assistant panel: ask questions about the CRM in plain English. Hidden unless the server has an Anthropic API key
   and this person is allowed to use it. It only reads; emails come back as drafts you send yourself. */
/* global prospectAct */
let AI = null;                 // status from the server
const aiChat = [];             // this session's conversation: { role, content, drafts? }
const AI_SUGGEST = ['Who owes me money right now?', 'What unbilled time do I have?', 'What follow-ups are due today?', 'Which prospects should I contact next?', 'Draft a friendly payment reminder for my oldest overdue invoice'];

// a small, safe subset of markdown: bold, lists, paragraphs, and links to CRM pages or https sites
function aiMd(t) {
  const inline = s => esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((#\/[^)\s]*|https:\/\/[^)\s]+)\)/g, (m, txt, href) => `<a href="${href}"${href[0] === '#' ? '' : ' target="_blank" rel="noopener"'}>${txt}</a>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  const out = []; let list = null;
  for (const line of String(t || '').split('\n')) {
    const li = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (li) { if (!list) { list = []; out.push(list); } list.push(`<li>${inline(li[1])}</li>`); continue; }
    list = null;
    if (/^#{1,4}\s+/.test(line)) out.push(`<p><b>${inline(line.replace(/^#+\s+/, ''))}</b></p>`);
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  return out.map(x => Array.isArray(x) ? `<ul>${x.join('')}</ul>` : x).join('');
}

function aiDraftCard(d, i) {
  const to = [d.to_name && esc(d.to_name), d.to_email && `&lt;${esc(d.to_email)}&gt;`].filter(Boolean).join(' ');   // each part escaped exactly once
  const send = d.prospect_id ? `<button class="btn primary sm" data-aisend="${i}">Review and send from the CRM</button>`
    : d.to_email ? `<a class="btn primary sm" href="mailto:${encodeURIComponent(d.to_email)}?subject=${encodeURIComponent(d.subject || '')}&body=${encodeURIComponent(d.body || '')}">Open in your email app</a>` : '';
  return `<div class="aidraft" data-i="${i}"><div class="aidh">Draft email${to ? ` to ${to}` : ''}</div><div class="aids"><b>${esc(d.subject || '')}</b></div><div class="aidb">${esc(d.body || '')}</div>
    <div class="aida"><button class="btn sm" data-aicopy="${i}">Copy</button>${send}</div></div>`;
}

function aiRender() {
  const log = $('#aiLog'); if (!log) return;
  if (!aiChat.length) {
    log.innerHTML = `<div class="aiempty"><p>Ask about your clients, invoices, time, leads or prospects. I can look things up and draft emails for you to review. I can't change or send anything.</p>
      <div class="aisug">${AI_SUGGEST.map(s => `<button class="btn sm" data-aisug="${esc(s)}">${esc(s)}</button>`).join('')}</div></div>`;
    return;
  }
  let n = 0; const drafts = [];
  log.innerHTML = aiChat.map(m => m.role === 'user' ? `<div class="aimsg me">${esc(m.content)}</div>`
    : m.pending ? '<div class="aimsg ai pending" aria-live="polite">Looking that up…</div>'
    : `<div class="aimsg ai${m.error ? ' err' : ''}">${aiMd(m.content)}${(m.drafts || []).map(d => { drafts.push(d); return aiDraftCard(d, n++); }).join('')}</div>`).join('');
  log._drafts = drafts;
  log.scrollTop = log.scrollHeight;
}

async function aiAsk(text) {
  text = String(text || '').trim(); if (!text || aiChat.some(m => m.pending)) return;
  aiChat.push({ role: 'user', content: text }, { role: 'assistant', content: '', pending: true }); aiRender();
  const history = aiChat.filter(m => !m.pending && !m.error).map(m => ({ role: m.role, content: m.content }));
  const slot = aiChat[aiChat.length - 1];
  try { const r = await post('/assistant/ask', { messages: history }); Object.assign(slot, { content: r.text, drafts: r.drafts, pending: false }); }
  catch (e) { Object.assign(slot, { content: (e && e.message) || 'Something went wrong.', pending: false, error: true }); }
  aiRender(); aiStatus(true);
}

function aiOpen(open = true) {
  let p = $('#aiPanel');
  if (!p) {
    p = document.createElement('aside'); p.id = 'aiPanel'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Assistant');
    p.innerHTML = `<div class="aihead"><b>Assistant</b><span class="muted" id="aiMeta"></span><button class="btn sm" id="aiNew">New chat</button><button class="btn sm" id="aiClose" aria-label="Close assistant">Close</button></div>
      <div id="aiLog" class="ailog"></div>
      <form id="aiForm" class="aiform"><textarea id="aiIn" rows="2" placeholder="Ask a question…" aria-label="Ask the assistant"></textarea><button class="btn primary" id="aiSend">Ask</button></form>
      <p class="muted aifoot">Answers come from your CRM data via Claude (Anthropic). Check anything important.</p>`;
    document.body.appendChild(p);
    $('#aiClose').onclick = () => aiOpen(false);
    $('#aiNew').onclick = () => { aiChat.length = 0; aiRender(); $('#aiIn').focus(); };
    $('#aiForm').onsubmit = e => { e.preventDefault(); const v = $('#aiIn').value; $('#aiIn').value = ''; aiAsk(v); };
    $('#aiIn').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#aiForm').requestSubmit(); } };
    p.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); aiOpen(false); } });
    p.onclick = guard(async e => {
      const sug = e.target.closest('[data-aisug]'); if (sug) return aiAsk(sug.dataset.aisug);
      const log = $('#aiLog'), cp = e.target.closest('[data-aicopy]'), sd = e.target.closest('[data-aisend]');
      if (cp) { const d = log._drafts[+cp.dataset.aicopy]; await navigator.clipboard.writeText(`Subject: ${d.subject}\n\n${d.body}`); toast('Draft copied'); }
      if (sd) { const d = log._drafts[+sd.dataset.aisend], pr = await get('/prospects/' + d.prospect_id); await prospectAct('email', pr, d); }
      if (e.target.closest('a[href^="#/"]') && matchMedia('(max-width:700px)').matches) aiOpen(false);   // phones: show the record
    });
    aiRender();
  }
  p.classList.toggle('open', open); document.body.classList.toggle('aiopen', open);
  $('#aiBtn') && $('#aiBtn').setAttribute('aria-expanded', open);
  if (open) setTimeout(() => $('#aiIn').focus(), 50);
}

async function aiStatus(quiet) {
  try { AI = await get('/assistant/status'); } catch { AI = null; }
  const on = !!(AI && AI.configured && AI.allowed), b = $('#aiBtn');
  if (b) b.classList.toggle('hidden', !on);
  if (!on && $('#aiPanel')) aiOpen(false);
  if (AI && $('#aiMeta')) $('#aiMeta').textContent = '';
  void quiet;
}

function aiInit() {
  if (!$('#aiBtn')) {
    const b = document.createElement('button'); b.id = 'aiBtn'; b.type = 'button'; b.className = 'btn aibtn hidden'; b.title = 'Ask the assistant';
    b.setAttribute('aria-expanded', 'false'); b.innerHTML = '<span aria-hidden="true">✦</span><span class="ail">Assistant</span>';
    b.onclick = () => aiOpen(!($('#aiPanel') && $('#aiPanel').classList.contains('open')));
    const um = $('#userMenu'); um.parentNode.insertBefore(b, um);
  }
  aiStatus();
}

// Settings → General: the assistant card (filled in when that page renders)
async function aiSettingsCard(el) {
  let st; try { st = await get('/assistant/status'); } catch { el.remove(); return; }
  const pct = Math.min(100, Math.round(st.used / st.limit * 100));
  el.innerHTML = `<h3>Assistant</h3>
    ${st.configured ? `<p>Switched on. Ask questions from the <b>✦ Assistant</b> button at the top right. It reads your CRM data and drafts emails; it can't change or send anything.</p>`
      : `<p>Switched off. To turn it on, create an API key at <a href="https://console.anthropic.com" target="_blank" rel="noopener">console.anthropic.com</a>, then add it to the server:</p><pre class="aicmd">fly secrets set ANTHROPIC_API_KEY=sk-ant-… -a jturley8-crm</pre><p class="muted">Usage is billed by Anthropic per question, separately from any Claude subscription. You can also set a spending limit in the Anthropic console.</p>`}
    ${st.can_manage ? `<div class="aiset">
      <label>Model<select id="aiModel">${Object.entries(st.models).map(([k, v]) => `<option value="${esc(k)}" ${k === st.model ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>
      <label>Monthly limit (tokens)<input id="aiLimit" type="number" min="10000" step="100000" value="${st.limit}"></label>
      <label>Who can use it<select id="aiAccess"><option value="admins" ${st.access === 'admins' ? 'selected' : ''}>Administrators only</option><option value="everyone" ${st.access === 'everyone' ? 'selected' : ''}>Everyone who can sign in</option></select></label>
    </div>` : ''}
    <p class="muted">This month: ${st.questions.toLocaleString()} question${st.questions === 1 ? '' : 's'}, ${st.used.toLocaleString()} of ${st.limit.toLocaleString()} tokens (${pct}%). A typical question uses a few thousand tokens.</p>
    <div class="aibar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Assistant usage this month"><i style="width:${pct}%"></i></div>`;
  const save = guard(async body => { await put('/assistant/settings', body); toast('Assistant settings saved'); aiStatus(true); });
  if ($('#aiModel')) { $('#aiModel').onchange = e => save({ model: e.target.value }); $('#aiLimit').onchange = e => save({ limit: +e.target.value }); $('#aiAccess').onchange = e => save({ access: e.target.value }); }
}

if (typeof ME !== 'undefined' && ME) aiInit();
