// Assistant: ask questions about your CRM in plain English, and get email drafts back. Uses the Claude API
// (Anthropic) when ANTHROPIC_API_KEY is set; without it the feature stays switched off and hidden.
//
// Safety model:
// - It can only read. Every tool calls the CRM's own API as the person asking (their session), so the normal
//   permission rules decide what it can see. Secret links (payment, portal, unsubscribe tokens) are never passed on.
// - It never sends or changes anything. Emails come back as drafts the person reviews and sends themselves.
// - A monthly token limit (Settings → General → Assistant) stops it before costs run on; every question is audited.
// Part of server.js; shared names come in through ctx.
module.exports = ctx => {
const { api, audit, authUser, bad, db, getSettings, setSetting, today, wrap } = ctx;

const MODELS = { 'claude-sonnet-5-5': 'Claude Sonnet 5.5 (recommended)', 'claude-haiku-5-5': 'Claude Haiku 5.5 (fastest, lowest cost)', 'claude-opus-5-5': 'Claude Opus 5.5 (most capable, highest cost)' };
const DEFAULT_MODEL = 'claude-sonnet-5-5', DEFAULT_LIMIT = 2000000, MAX_STEPS = 8, MAX_TURNS = 20;
const keyOf = () => process.env.ANTHROPIC_API_KEY || '';
const baseUrl = () => (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
const month = () => today().slice(0, 7);
const conf = () => { const s = getSettings(); return { model: MODELS[s.ai_model] ? s.ai_model : DEFAULT_MODEL, limit: +s.ai_monthly_tokens > 0 ? +s.ai_monthly_tokens : DEFAULT_LIMIT, access: s.ai_access === 'everyone' ? 'everyone' : 'admins' }; };
db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (month TEXT PRIMARY KEY, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, questions INTEGER DEFAULT 0)`);
const usage = () => db.prepare('SELECT * FROM ai_usage WHERE month=?').get(month()) || { month: month(), input_tokens: 0, output_tokens: 0, questions: 0 };
const addUsage = (i, o, q) => db.prepare(`INSERT INTO ai_usage (month,input_tokens,output_tokens,questions) VALUES (?,?,?,?)
  ON CONFLICT(month) DO UPDATE SET input_tokens=input_tokens+excluded.input_tokens, output_tokens=output_tokens+excluded.output_tokens, questions=questions+excluded.questions`).run(month(), i, o, q);
const allowed = u => !!u && !u.api && (u.is_admin || conf().access === 'everyone');

// ---------- tools: each reads through the CRM's own API as the signed-in person ----------
const money = (minor, cur) => minor == null ? null : `${cur || ''} ${(minor / 100).toFixed(2)}`.trim();
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined && o[k] !== '' && o[k] !== null).map(k => [k, o[k]]));
const callApi = async (req, path) => {
  const sid = ((req.headers.cookie || '').match(/(?:^|;\s*)sid=([^;]+)/) || [])[1];
  const r = await fetch(`http://127.0.0.1:${req.socket.localPort}/api${path}`, { headers: { cookie: `sid=${sid}`, accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return { error: j.error || `Not available (${r.status})` };
  return j;
};
const q = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
const invRow = i => ({ ...pick(i, ['id', 'number', 'contact_name', 'contact_company', 'issue_date', 'due_date', 'display_status', 'currency']), total: money(i.total, i.currency), balance: money(i.balance, i.currency), link: `#/invoice/${i.id}` });

const TOOLS = [
  { name: 'search', description: 'Search contacts, organizations, leads, projects, invoices, quotes and expenses by name, company, email or number. Start here to find ids.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'At least 3 characters' } }, required: ['query'] },
    run: async (req, a) => { const r = await callApi(req, '/search?' + q({ q: a.query })); return Array.isArray(r) ? r.map(x => pick(x, ['type', 'label', 'sub', 'href'])) : r; } },
  { name: 'get_contact', description: 'Full details for one contact: details, projects, recent notes and activity, and their invoice and payment history.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async (req, a) => {
      const c = await callApi(req, `/contacts/${+a.id}`); if (c.error) return c;
      return { ...pick(c, ['id', 'name', 'company', 'job_title', 'email', 'phone', 'status', 'city', 'country', 'currency', 'tags', 'notes']), rate: money(c.rate, c.currency), link: `#/contact/${c.id}`,
        projects: (c.projects || []).map(p => pick(p, ['id', 'name', 'status'])),
        recent_activity: (c.activities || []).slice(0, 15).map(x => pick(x, ['type', 'text', 'date', 'due_date', 'done'])),
        money: Array.isArray(c.money) ? c.money.slice(0, 20) : undefined };
    } },
  { name: 'list_invoices', description: 'Invoices, newest first. Filter by status: overdue, unpaid (sent with a balance), draft, paid, or all. Optionally for one contact.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['overdue', 'unpaid', 'draft', 'paid', 'all'] }, contact_id: { type: 'integer' } } },
    run: async (req, a) => {
      const r = await callApi(req, '/invoices?' + q({ contact_id: a.contact_id })); if (!Array.isArray(r)) return r;
      const st = a.status || 'all', keep = i => st === 'all' || (st === 'overdue' ? i.display_status === 'overdue' : st === 'unpaid' ? i.balance > 0 && !['draft', 'void'].includes(i.status) : st === 'draft' ? i.status === 'draft' : i.display_status === 'paid');
      const rows = r.filter(keep); return { count: rows.length, invoices: rows.slice(0, 40).map(invRow) };
    } },
  { name: 'unbilled_time', description: 'Time logged but not yet invoiced, totalled by project, with the individual entries. Fixed-fee projects are left out (their time is not billed by the hour).',
    input_schema: { type: 'object', properties: { contact_name: { type: 'string', description: 'Optional: only this client (matches name or company)' } } },
    run: async (req, a) => {
      const r = await callApi(req, '/time'); if (!Array.isArray(r)) return r;
      const m = String(a.contact_name || '').toLowerCase(), rows = r.filter(t => !t.billed_invoice_id && t.billing !== 'fixed' && (!m || `${t.contact_name} ${t.contact_company}`.toLowerCase().includes(m)));
      const by = {}; for (const t of rows) { const k = t.project_id; by[k] = by[k] || { project: t.project_name, client: t.contact_company || t.contact_name, currency: t.currency, hours: 0, value_minor: 0, link: `#/project/${k}` }; by[k].hours += +t.hours; by[k].value_minor += Math.round(t.hours * (t.rate || 0)); }
      return { projects: Object.values(by).map(p => ({ ...p, hours: +p.hours.toFixed(2), value: money(p.value_minor, p.currency), value_minor: undefined })), entries: rows.slice(0, 50).map(t => pick(t, ['date', 'hours', 'description', 'project_name', 'contact_company'])) };
    } },
  { name: 'list_projects', description: 'Projects with client, status, hours logged and unbilled hours.',
    input_schema: { type: 'object', properties: {} },
    run: async req => { const r = await callApi(req, '/projects'); return Array.isArray(r) ? r.slice(0, 60).map(p => ({ ...pick(p, ['id', 'name', 'status', 'contact_name', 'contact_company', 'hours', 'unbilled_hours', 'due_date']), link: `#/project/${p.id}` })) : r; } },
  { name: 'list_leads', description: 'Leads (deals) in the pipeline with stage, value, next step and expected close.',
    input_schema: { type: 'object', properties: { stage: { type: 'string', description: 'Optional stage to filter by, e.g. new, won, lost' } } },
    run: async (req, a) => { const r = await callApi(req, '/deals'); if (!Array.isArray(r)) return r; return r.filter(d => !a.stage || d.stage === a.stage).slice(0, 60).map(d => ({ ...pick(d, ['id', 'title', 'stage', 'lead_name', 'lead_email', 'lead_company', 'next_step', 'next_step_date', 'expected_close', 'source', 'notes']), value: money(d.value, d.currency), link: `#/deal/${d.id}` })); } },
  { name: 'list_prospects', description: 'Prospects (researched companies to approach) with status, fit reason, last contacted and next follow-up. Filter by status or search text.',
    input_schema: { type: 'object', properties: { status: { type: 'string', enum: ['new', 'contacted', 'replied', 'meeting', 'not_interested', 'do_not_contact'] }, query: { type: 'string' } } },
    run: async (req, a) => { const r = await callApi(req, '/prospects?' + q({ status: a.status, q: a.query })); return Array.isArray(r) ? r.slice(0, 80).map(p => ({ ...pick(p, ['id', 'org_name', 'who', 'role', 'email', 'website', 'city', 'sector', 'size_note', 'fit_reason', 'status', 'last_contacted', 'next_follow_up', 'emails_sent', 'overdue', 'blocked']), link: `#/prospect/${p.id}` })) : r; } },
  { name: 'get_prospect', description: 'One prospect in full, with their notes and email history.',
    input_schema: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    run: async (req, a) => {
      const p = await callApi(req, `/prospects/${+a.id}`); if (p.error) return p;
      const t = await callApi(req, `/prospects/${+a.id}/timeline`);
      const { unsub_token, ...rest } = p; void unsub_token;
      return { ...rest, link: `#/prospect/${p.id}`, timeline: Array.isArray(t) ? t.slice(0, 30) : t };
    } },
  { name: 'follow_ups', description: 'Open follow-ups and tasks, grouped as overdue, today and upcoming.',
    input_schema: { type: 'object', properties: {} },
    run: async req => { const r = await callApi(req, '/tasks'); if (!r.rows) return r; return { today: r.today, tasks: r.rows.slice(0, 60).map(t => pick(t, ['text', 'due_date', 'bucket', 'about', 'href'])) }; } },
  { name: 'overview', description: 'Business overview: money outstanding and overdue by currency, paid this month, and overdue invoices.',
    input_schema: { type: 'object', properties: {} },
    run: async req => {
      const d = await callApi(req, '/dashboard'); if (d.error) return d;
      const cur = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, (v / 100).toFixed(2)]));
      return { outstanding: cur(d.outstanding), overdue: cur(d.overdue), paid_this_month: cur(d.paid_this_month), overdue_invoices: (d.overdue_invoices || []).slice(0, 20).map(invRow) };
    } },
  { name: 'draft_email', description: 'Prepare an email draft for the user to review and send themselves. Nothing is sent. Use for outreach, follow-ups and payment reminders.',
    input_schema: { type: 'object', properties: { to_name: { type: 'string' }, to_email: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string', description: 'Plain text. No unsubscribe line for prospects; the CRM adds it when sending.' }, prospect_id: { type: 'integer', description: 'If this is outreach to a prospect' }, contact_id: { type: 'integer' } }, required: ['subject', 'body'] },
    run: async (req, a, out) => { const d = pick(a, ['to_name', 'to_email', 'subject', 'body', 'prospect_id', 'contact_id']); out.drafts.push(d); return { ok: true, note: 'Draft shown to the user with Copy and Send options. Do not repeat the draft text in your reply.' }; } }
];
const toolDefs = TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));

const systemPrompt = u => {
  const s = getSettings();
  return `You are the assistant built into a CRM made by BoxToBox.tech. You help ${u.name} run their business: clients, projects, time, invoices, leads and prospects.
Today is ${today()} (${s.timezone || 'UTC'}).
- Use the tools to look things up; never guess figures, names or dates. If something isn't in the CRM, say so.
- You can only read. You cannot send, change or delete anything. For emails, use draft_email; the user reviews and sends.
- Money: keep each currency separate; never add different currencies together.
- Be brief and direct. Use short lists for several items. Link records with markdown links using the tool's link field, e.g. [INV-1001](#/invoice/12).
- Write emails in a neutral, professional, friendly tone, in plain language, short. Never invent facts about the recipient.`;
};

const callClaude = async body => {
  let r;
  try { r = await fetch(`${baseUrl()}/v1/messages`, { method: 'POST', headers: { 'x-api-key': keyOf(), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(90000) }); }
  catch (e) { throw bad(e.name === 'TimeoutError' ? 'The assistant took too long to answer. Try again, or ask a narrower question.' : 'The assistant could not reach the Claude API. Try again shortly.', 502); }   // network down or timed out: a clear answer, not a 500
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = (j.error && j.error.message) || `HTTP ${r.status}`;
    throw bad(r.status === 401 ? 'The Anthropic API key was not accepted. Check ANTHROPIC_API_KEY.' : r.status === 429 ? 'The assistant is busy or your Anthropic usage limit was reached. Try again shortly.' : `The assistant could not answer: ${m}`, 502);
  }
  return j;
};

// ---------- routes ----------
api.get('/assistant/status', wrap((req, res) => {
  const u = authUser(req), c = conf(), us = usage();
  res.json({ configured: !!keyOf(), allowed: allowed(u), can_manage: !!u.is_admin, model: c.model, models: MODELS, access: c.access, limit: c.limit, used: us.input_tokens + us.output_tokens, questions: us.questions, month: us.month });
}));

api.put('/assistant/settings', wrap((req, res) => {
  if (!authUser(req).is_admin) throw bad('Only administrators can change the assistant settings', 403);
  const b = req.body || {};
  if (b.model !== undefined) { if (!MODELS[b.model]) throw bad('Unknown model'); setSetting('ai_model', b.model); }
  if (b.limit !== undefined) { const n = Math.round(+b.limit); if (!(n >= 10000 && n <= 1e9)) throw bad('Monthly limit must be between 10,000 and 1,000,000,000 tokens'); setSetting('ai_monthly_tokens', String(n)); }
  if (b.access !== undefined) { if (!['admins', 'everyone'].includes(b.access)) throw bad('Choose admins or everyone'); setSetting('ai_access', b.access); }
  res.json({ ok: true });
}));

api.post('/assistant/ask', wrap(async (req, res) => {
  const u = authUser(req);
  if (!keyOf()) throw bad('The assistant is not set up. Add an Anthropic API key as ANTHROPIC_API_KEY.', 404);
  if (!allowed(u)) throw bad('The assistant is only available to administrators', 403);
  const c = conf(), us = usage();
  if (us.input_tokens + us.output_tokens >= c.limit) throw bad(`This month's assistant limit (${c.limit.toLocaleString('en-US')} tokens) has been reached. An administrator can raise it in Settings → General.`, 429);
  // the conversation so far: plain text turns only, newest last
  const hist = (Array.isArray((req.body || {}).messages) ? req.body.messages : []).slice(-MAX_TURNS)
    .filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.content === 'string' && m.content.trim())
    .map(m => ({ role: m.role, content: m.content.slice(0, 8000) }));
  while (hist.length && hist[0].role !== 'user') hist.shift();
  if (!hist.length || hist[hist.length - 1].role !== 'user') throw bad('Ask a question');
  const out = { drafts: [], tools: [] }; let inTok = 0, outTok = 0, msgs = hist, text = '';
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const r = await callClaude({ model: c.model, max_tokens: 2000, system: systemPrompt(u), tools: toolDefs, messages: msgs });
      inTok += (r.usage && r.usage.input_tokens) || 0; outTok += (r.usage && r.usage.output_tokens) || 0;
      const content = Array.isArray(r.content) ? r.content : [];
      text = content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
      const calls = content.filter(b => b.type === 'tool_use');
      if (r.stop_reason !== 'tool_use' || !calls.length) break;
      const results = [];
      for (const call of calls) {
        const t = TOOLS.find(x => x.name === call.name); let val;
        try { val = t ? await t.run(req, call.input || {}, out) : { error: 'Unknown tool' }; } catch (e) { val = { error: e.message }; }
        out.tools.push(call.name);
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(val).slice(0, 15000) });
      }
      msgs = [...msgs, { role: 'assistant', content }, { role: 'user', content: results }];
      if (step === MAX_STEPS - 1) text = text || 'That needed more steps than I can take in one go. Try a narrower question.';
    }
  } finally {
    addUsage(inTok, outTok, 1);
    audit('assistant_question', { user: u, ip: req.ip, status: 200, detail: `${out.tools.join(',') || 'no tools'} · ${inTok + outTok} tokens` });
  }
  res.json({ text: text || (out.drafts.length ? 'Here is a draft for you to review.' : 'I could not find an answer to that.'), drafts: out.drafts, tools: out.tools, tokens: inTok + outTok });
}));

Object.assign(ctx, { ASSISTANT_MODELS: MODELS });
};
