// Formatted notes: what is read as formatting, what is left alone, that nothing unsafe gets through, and how it looks on a PDF, a page and an email.
const { test } = require('node:test'); const assert = require('node:assert/strict');
const RT = require('../public/richtext.js'); const { boot } = require('./helpers');
test('reads formatting and leaves ordinary text alone', () => {
  assert.equal(RT.html('**a** _b_ **_c_**'), '<div><b>a</b> <i>b</i> <b><i>c</i></b></div>');
  assert.equal(RT.html('- x\n* y\n• z\nend'), '<ul><li>x</li><li>y</li><li>z</li></ul><div>end</div>');
  assert.equal(RT.html('1. x\n2. y\n4. z'), '<ol><li>x</li><li>y</li></ol><ol start="4"><li>z</li></ol>');
  assert.equal(RT.html('a\n\nb'), '<div>a</div><div><br></div><div>b</div>');
  for (const t of ['snake_case_name', '2 * 3 * 4', '5 ** 2 ** x', '-5 degrees', '--', '__init__', '1.5 hours', '10.0.0.1', '** a **', '_ a _', 'a_b_c@x.test', '2026. Something']) { assert.equal(RT.formatted(t), false, t); assert.equal(RT.plain(t), t); }
  const u = 'https://x.test/pay/_ab_cd_?a=_b_'; assert.match(RT.html(u), /^<div><a href="https:\/\/x\.test\/pay\/_ab_cd_\?a=_b[^<]*<\/a>_?<\/div>$/); assert.equal(RT.plain(u), u); assert.ok(!RT.html(u).includes('<i>'));
  assert.equal(RT.plain('**Hi** [site](https://x.test/a)\n- _one_\n3. two'), 'Hi site (https://x.test/a)\n- one\n3. two'); assert.equal(RT.first('\n- **Call** Ann\nmore'), 'Call Ann'); assert.equal(RT.first(null), '');
});
test('nothing unsafe gets through', () => {
  for (const t of ['<img src=x onerror=alert(1)>', '**<script>x</script>**', '[x](javascript:alert(1))', '[x](https://a"onmouseover="y)', '- <b onclick=1>', '[<i>](https://x.test)']) {
    const h = RT.html(t); assert.ok(!/<(img|script|b |i>)|href="javascript|"onmouseover/.test(h), h);
  }
  const t0 = Date.now(); RT.html('**'.repeat(4000)); RT.html('_a '.repeat(4000)); RT.html('[a]('.repeat(3000)); assert.ok(Date.now() - t0 < 1500, 'odd text does not hang it');
});
test('invoice page, PDF, email and exports', async t => {
  const T = await boot(); t.after(() => T.close()); const { api } = T; await T.login();
  const c = (await api.post('/contacts', { name: 'Rt', email: 'rt@x.test', country: 'US' })).data.id, details = '**Done:**\n- Reset _MFA_\n- [Guide](https://x.test/g)', notes = `Thanks **a lot**\n${Array.from({ length: 90 }, (_, i) => `${i + 1}. step ${'word '.repeat(30)}`).join('\n').slice(0, 4900)}`;
  const id = (await api.post('/invoices', { contact_id: c, status: 'sent', notes, items: [{ description: 'Work', details, qty: 1, unit_price: 100 }] })).data.id, inv = (await api.get('/invoices/' + id)).data;
  assert.equal(inv.items[0].details, details); const page = await (await fetch(T.base + '/pay/' + inv.token)).text(); assert.ok(page.includes('<b>Done:</b>') && page.includes('<li>Reset <i>MFA</i></li>') && page.includes('href="https://x.test/g"') && !page.includes('**'));
  const pdf = Buffer.from(await (await fetch(T.base + '/pay/' + inv.token + '/pdf')).arrayBuffer()), text = pdf.toString('latin1'); assert.equal(text.slice(0, 5), '%PDF-'); const n = (text.match(/\/Type \/Page\b/g) || []).length; assert.ok(n >= 2 && n <= 5, 'long notes run on to more pages: ' + n); assert.ok(text.includes('https://x.test/g'));
  if (T.smtp) { const r = await api.post(`/invoices/${id}/email`, { to: 'rt@x.test', subject: 'S', body: 'Hi **Ann**\n\n- one\n- two' }); assert.equal(r.status, 200, JSON.stringify(r.data)); const a = (await api.get('/activities?contact_id=' + c)).data.find(x => x.type === 'email'); assert.ok(a.text.includes('Hi Ann\n\n- one') && !a.text.includes('**'), a.text); }
  await api.post('/activities', { contact_id: c, type: 'call', text: '**Rang** Ann', date: '2026-01-02' }); assert.ok((await (await T.raw('GET', '/api/export/activities.csv')).text()).includes('Rang Ann')); assert.equal((await api.get('/contacts/glance')).data.people[c].last.text.includes('**'), false);
});
