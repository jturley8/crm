// node scripts/stamp-version.js
// Run by the deploy workflows just before deploying: sets version.json's build to the number of commits on main up to this one,
// with that commit's date and short id, so staging and production show the same build for the same code. Needs the full git history.
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), out = c => execSync(c, { cwd: root }).toString().trim();
const file = path.join(root, 'version.json'), v = JSON.parse(fs.readFileSync(file, 'utf8'));
if (out('git rev-parse --is-shallow-repository') === 'true') { console.error('Shallow checkout: fetch the full history (fetch-depth: 0) so the build number is right.'); process.exit(1); }
Object.assign(v, { build: +out('git rev-list --count HEAD'), date: out('git log -1 --format=%cs'), commit: out('git rev-parse --short HEAD') });
fs.writeFileSync(file, JSON.stringify(v) + '\n');
console.log(`version ${v.version}, build ${v.build} (${v.date}, ${v.commit})`);
