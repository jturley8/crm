// Lints the browser scripts together (they share globals, as in the page) and the server files.
const { execFileSync } = require('child_process'), fs = require('fs'), os = require('os'), path = require('path');
const root = path.join(__dirname, '..'), tmp = path.join(os.tmpdir(), 'crm-lint-' + process.pid + '.js');
fs.writeFileSync(tmp, ['app.js', 'leads.js', 'views.js', 'listtools.js', 'mobilebar.js', 'recent.js', 'paging.js', 'stepper.js', 'palette.js', 'reportbuilder.js', 'layout.js', 'assistant.js', 'pm.js', 'toolbar.js', 'records.js', 'inline.js', 'moneyreports.js', 'find.js', 'domains.js', 'timecapture.js', 'passkeys.js'].map(f => fs.readFileSync(path.join(root, 'public', f), 'utf8')).join('\n'));
const eslint = path.join(root, 'node_modules', '.bin', 'eslint');
let bad = false;
for (const [cfg, files] of [['qa/eslint-browser.json', [tmp]], ['qa/eslint-node.json', ['server.js', 'db.js', ...['lib', 'routes'].flatMap(d => fs.existsSync(path.join(root, d)) ? fs.readdirSync(path.join(root, d)).filter(f => f.endsWith('.js')).map(f => d + '/' + f) : [])].filter(f => fs.existsSync(path.join(root, f)))]]) {
  try { execFileSync(eslint, ['--no-eslintrc', '-c', path.join(root, cfg), '--max-warnings', '9999', ...files], { cwd: root, stdio: 'inherit' }); }
  catch { bad = true; }
}
fs.rmSync(tmp, { force: true });
console.log(bad ? 'lint FAILED' : 'lint ok'); process.exit(bad ? 1 : 0);
