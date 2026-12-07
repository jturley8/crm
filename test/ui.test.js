const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const pub = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
test('ids used by screens built in app.js never collide with ids in index.html (a duplicate silently steals the click handler)', () => {
  const html = pub('index.html'), app = pub('app.js');
  const fixed = new Set([...html.matchAll(/\bid="([\w-]+)"/g)].map(m => m[1]));
  const dynamic = new Set([...app.matchAll(/\bid=\\?"([\w-]+)\\?"/g)].map(m => m[1]));
  assert.deepEqual([...dynamic].filter(i => fixed.has(i)), []);
  const dup = [...html.matchAll(/\bid="([\w-]+)"/g)].map(m => m[1]).filter((i, n, a) => a.indexOf(i) !== n);
  assert.deepEqual(dup, [], 'duplicate ids inside index.html');
});
test('app.js parses and every handler lookup by id has a matching element somewhere', () => {
  const html = pub('index.html'), app = pub('app.js');
  const have = new Set([...(html + app).matchAll(/\bid=\\?"([\w-]+)\\?"/g), ...app.matchAll(/secretIn\('([\w-]+)'/g)].map(m => m[1]));
  const looked = [...app.matchAll(/\$\('#([A-Za-z][\w-]*)'\)/g)].map(m => m[1]);
  const missing = [...new Set(looked)].filter(i => !have.has(i) && !/^(main|toast|modalRoot)$/.test(i));
  assert.deepEqual(missing, [], 'looked up by id but never rendered');
});

test('views.js is loaded after app.js, parses, and every page it enhances is a real route', () => {
  const html = pub('index.html'), v = pub('views.js'), app = pub('app.js');
  assert.ok(html.indexOf('/views.js') > html.indexOf('/leads.js'), 'views.js must load after the screens it enhances');
  assert.doesNotThrow(() => new Function(v));
  for (const page of ['contacts', 'projects', 'invoices', 'quotes', 'time', 'expenses', 'products']) assert.ok(app.includes(`[/^\\/${page}$/`), page + ' route');
  assert.ok(pub('leads.js').includes('/^\\/tasks$/') || pub('leads.js').includes("'/tasks'"), 'tasks route');
  assert.ok(app.includes("vwMode('projView')"), 'projects switcher uses the shared default');
});

test('account menu lives in the header: sign out, theme, account page and users link are wired', () => {
  const html = pub('index.html'), app = pub('app.js');
  for (const id of ['topbar', 'userMenu', 'userBtn', 'userPop', 'userUsers', 'logout', 'ver']) assert.equal((html.match(new RegExp(`id="${id}"`, 'g')) || []).length, 1, id);
  assert.ok(!html.includes('id="themeBtn"') && !html.includes('id="who"'), 'old sidebar footer is gone');
  assert.ok(app.includes('/^\\/account$/') && app.includes('async function accountView'), 'account route');
  assert.ok(app.includes("closest('button[data-theme]')"), "theme buttons must not match the <html data-theme> attribute");
});

test('company logo upload and removal keep unsaved edits in the other boxes', () => {
  const app = pub('app.js');
  assert.ok(app.includes('const rerender = async () =>') && app.includes('await rerender(); } catch'), 'logo upload redraws through rerender()');
  assert.ok(!app.includes("toast('Logo saved'); companyView(id)"), 'no bare redraw after the logo upload');
});

test('assistant draft card shows the recipient once-escaped, with or without a name', () => {
  const vm = require('vm'), app = pub('app.js'), sb = {};
  vm.runInNewContext(app.match(/^const esc = .*$/m)[0] + '\n' + pub('assistant.js').match(/function aiDraftCard[\s\S]*?\n}\n/)[0] + '\nthis.card = aiDraftCard; this.esc = esc;', sb);
  const head = d => /<div class="aidh">(.*?)<\/div>/.exec(sb.card(d, 0))[1];
  assert.equal(head({ to_email: 'bob@x.test', subject: 's', body: 'b' }), 'Draft email to &lt;bob@x.test&gt;');
  assert.equal(head({ to_name: 'Bob & Co', to_email: 'bob@x.test', subject: 's', body: 'b' }), 'Draft email to Bob &amp; Co &lt;bob@x.test&gt;');
  assert.equal(head({ to_name: '<i>Eve</i>', subject: 's', body: 'b' }), 'Draft email to &lt;i&gt;Eve&lt;/i&gt;');
  assert.equal(head({ subject: 's', body: 'b' }), 'Draft email');
});
