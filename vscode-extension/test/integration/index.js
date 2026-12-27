'use strict';
// Run in a VS Code Extension Development Host of its own: scripts in test/integration/run.sh. The hub gets a home and a folder of its own.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

async function until(what, fn) {
  for (const end = Date.now() + 20000; Date.now() < end;) { if (await fn()) return; await new Promise((r) => setTimeout(r, 100)); }
  throw new Error(`waited for ${what}`);
}

async function run() {
  const home = process.env.PSV_TEST_HOME;
  assert(home, 'a home of its own is required');
  process.env.HOME = home; process.env.SHINAZABU_HUB_DIR = path.join(home, 'hub');
  const extension = vscode.extensions.getExtension('psv-agent-remote.psv-agent-remote');
  const api = await extension.activate();
  assert.equal(api.getStatus().hub, 'disabled', 'auto start is off here');
  const commands = await vscode.commands.getCommands(true);
  for (const command of ['start', 'logs', 'configure', 'menu']) assert(commands.includes(`psvAgentRemote.${command}`));
  await vscode.commands.executeCommand('psvAgentRemote.start');
  await until('the hub', () => api.getStatus().hub === 'up' && api.getStatus().view);
  assert.deepEqual(api.getStatus().sessions, []);
  fs.writeFileSync(path.join(home, 'passed'), `${process.version}\n`);
}

module.exports = { run };
