// node scripts/prepare_hub.mjs <azabu-office> [commit]: puts the hub of that commit into runtime/hub, with the libraries its lock file names.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [repo, commit = 'HEAD'] = process.argv.slice(2);
if (!repo) { console.error('Usage: node scripts/prepare_hub.mjs <azabu-office> [commit]'); process.exit(2); }
const extension = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), runtime = path.join(extension, 'runtime');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { maxBuffer: 64 << 20 });
const id = git('rev-parse', '--verify', `${commit}^{commit}`).toString().trim(), time = Number(git('log', '-1', '--format=%ct', id));
fs.rmSync(runtime, { recursive: true, force: true });
fs.mkdirSync(runtime);
execFileSync('tar', ['-x', '-C', runtime], { input: git('archive', id, 'hub/package.json', 'hub/package-lock.json', 'hub/src', 'hub/hook') });
const hub = path.join(runtime, 'hub');
execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: hub, stdio: 'inherit' });
// the hub compares ages to know which program is newer: the libraries are as old as the commit
for (const f of fs.readdirSync(path.join(hub, 'node_modules'), { recursive: true })) fs.utimesSync(path.join(hub, 'node_modules', f), time, time);
fs.writeFileSync(path.join(hub, 'FROM'), `${id}\n`);
fs.mkdirSync(path.join(extension, 'dist'), { recursive: true });
console.log(`runtime/hub is the hub of ${id.slice(0, 12)}`);
