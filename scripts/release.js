// node scripts/release.js [--no-check]
// Runs the checks, bumps the build number, writes version.json, tags the commit and builds ../crm-build-N.zip.
const { execSync } = require('child_process'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..'), sh = c => execSync(c, { cwd: root, stdio: 'inherit' }), out = c => execSync(c, { cwd: root }).toString().trim();
if (out('git status --porcelain')) { console.error('Commit your changes first (git status is not clean).'); process.exit(1); }
if (!process.argv.includes('--no-check')) sh('npm run check');
const v = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8')); v.build++; v.date = new Date().toISOString().slice(0, 10);
fs.writeFileSync(path.join(root, 'version.json'), JSON.stringify(v) + '\n');
let since = ''; try { since = out('git describe --tags --abbrev=0') + '..'; } catch { }
const log = out(`git log ${since}HEAD --pretty=format:"- %s"`) || '- (no changes)';
const cl = path.join(root, 'CHANGELOG.md'), old = fs.existsSync(cl) ? fs.readFileSync(cl, 'utf8') : '# Changelog\n';
fs.writeFileSync(cl, old.replace('# Changelog\n', `# Changelog\n\n## Build ${v.build} (${v.date})\n${log}\n`));
sh(`git add -A && git commit -m "Release build ${v.build}" && git tag -f build-${v.build}`);
const zip = path.join(root, '..', `crm-build-${v.build}.zip`);
sh(`rm -f "${zip}" && git archive --format=zip --prefix=crm/ -o "${zip}" HEAD`);
console.log(`\nBuild ${v.build} ready: ${zip}`);
