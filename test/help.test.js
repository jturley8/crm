// Help inside the CRM: every button, menu and page a guide names must still be in the app, and every guide must lead somewhere real.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = path.join(__dirname, '..', 'public'), read = f => fs.readFileSync(path.join(dir, f), 'utf8');
const src = read('help.js'), { HELP, HELP_GROUPS, HELP_PAGES } = vm.runInNewContext(src.slice(0, src.indexOf('(() => {')) + ';({ HELP, HELP_GROUPS, HELP_PAGES })');
const app = fs.readdirSync(dir).filter(f => /\.(js|html)$/.test(f) && f !== 'help.js').map(read).join('\n').replace(/&amp;/g, '&');

test('the guides name only buttons, menus and pages the app has', () => {
  const gone = [];
  for (const [id, , , , , , steps, note = ''] of HELP) for (const m of [...steps, note].join(' ').matchAll(/\*\*([^*]+)\*\*/g)) if (!m[1].endsWith(':') && !app.includes(m[1])) gone.push(`${id}: ${m[1]}`);
  assert.deepEqual(gone, [], 'renamed or removed in the app, so change the guide in public/help.js');
});
test('every guide has a group, a page it belongs to, steps and a place to go that exists', () => {
  const ids = HELP.map(h => h[0]); assert.equal(new Set(ids).size, ids.length);
  for (const [id, g, title, pages, , kw, steps, , go = ''] of HELP) {
    assert.ok(HELP_GROUPS[g] && title && kw && steps.length, id);
    for (const p of pages.split(' ')) assert.ok(HELP_PAGES[p], `${id}: ${p}`);
    if (go) assert.ok(app.includes(go.replace(/\/(data|general|website)$/, '')), `${id}: ${go}`);
  }
});
