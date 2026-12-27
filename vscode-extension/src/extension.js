'use strict';

const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { Hub } = require('./hub');
const { makeProvider } = require('./panel');

let hub;

function barText({ hub: state, view, sessions }) {
  if (state === 'old') return '$(warning) Remote: update the extension';
  if (state === 'failed') return '$(warning) Remote: hub did not start';
  if (state !== 'up') return `$(${state === 'starting' ? 'sync~spin' : 'debug-disconnect'}) Remote`;
  if (!view || !view.on) return '$(device-mobile) Remote: off';
  if (view.state.broker !== 'up') return '$(warning) Remote: no broker';
  return `$(radio-tower) Remote: ${view.state.online ? view.state.mode : 'offline'} · ${sessions.length}`;
}

function activate(context) {
  const panel = makeProvider(vscode);
  const output = vscode.window.createOutputChannel('PSV Agent Remote');
  const bar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 20);
  bar.name = 'PSV Agent Remote'; bar.command = 'psvAgentRemote.menu'; bar.tooltip = 'Remote control of your coding agents';
  let state = { hub: 'disabled', view: null, sessions: [] };
  const update = (now) => { state = now; panel.update(now); bar.text = barText(now); bar.show(); };
  hub = new Hub({ source: path.join(context.extensionPath, 'runtime/hub'), status: update, log: (text) => output.appendLine(String(text)) });
  const commands = {
    start: async () => {
      if (!['darwin', 'linux'].includes(process.platform)) { update({ ...state, hub: 'failed' }); output.appendLine('Only macOS and Linux hosts are supported.'); return; }
      await hub.start(true);
    },
    logs: async () => {
      const file = hub.dir && path.join(hub.dir, 'hub.log');
      if (file && fs.existsSync(file)) await vscode.window.showTextDocument(vscode.Uri.file(file)); else output.show(true);
    },
    configure: () => vscode.commands.executeCommand('workbench.action.openSettings', '@ext:psv-agent-remote.psv-agent-remote'),
    menu: async () => {
      const item = await vscode.window.showQuickPick([{ label: '$(plug) Connect', action: 'start' }, { label: '$(output) Show logs', action: 'logs' },
        { label: '$(settings-gear) Configure', action: 'configure' }], { title: 'PSV Agent Remote' });
      if (item) await commands[item.action]();
    },
  };
  for (const [name, callback] of Object.entries(commands)) context.subscriptions.push(vscode.commands.registerCommand(`psvAgentRemote.${name}`, callback));
  context.subscriptions.push(vscode.window.registerTreeDataProvider('psvAgentRemote.panel', panel), output, bar);
  update(state);
  // not forced: a hub that a person has stopped stays stopped
  if (vscode.workspace.getConfiguration('psvAgentRemote').get('autoStart') && ['darwin', 'linux'].includes(process.platform)) void hub.start();
  return { getStatus: () => structuredClone(state) };
}

function deactivate() { hub?.close(); }

module.exports = { activate, deactivate };
