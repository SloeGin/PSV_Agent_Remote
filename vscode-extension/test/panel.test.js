'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildTree, makeProvider } = require('../src/panel');

const VIEW = (more = {}) => ({ on: true, state: { on: true, broker: 'up', why: '', online: true, mode: 'sofa', asleep: false }, broker: { host: 'h', port: 1883 }, voice: { on: true }, voiceState: { state: 'active', why: '', by: 'me' }, ...more });
const find = (nodes, id) => { for (const n of nodes) { const hit = n.id === id ? n : find(n.children || [], id); if (hit) return hit; } return undefined; };
const says = (status, id) => find(buildTree(status), id)?.description;

test('the hub, the broker, the remote, voice and the sessions', () => {
  const status = { hub: 'up', view: VIEW(), sessions: [{ id: 'c', agent: 'codex', project: 'notes', state: 'running' }, { id: 'a', agent: 'claude', project: 'shop', state: 'waiting' }] }, tree = buildTree(status);
  assert.deepEqual(tree.map((n) => n.label), ['Connection', 'Sessions (2)']); assert.deepEqual(['hub', 'broker', 'remote', 'voice'].map((id) => says(status, id)), ['running', 'connected', 'online · sofa', 'written down on this computer']);
  assert.deepEqual(find(tree, 'sessions').children.map((n) => n.label), ['Claude Code', 'Codex']); assert.equal(says(status, 'session:a'), 'waiting for you');
});
test('what is wrong is said, with what to do', () => {
  assert.match(says({ hub: 'old' }, 'hub'), /update the extension/); assert.match(says({ hub: 'stopped' }, 'hub'), /Connect/); assert.match(says({ hub: 'failed' }, 'hub'), /Logs/);
  const v = VIEW(); assert.match(says({ hub: 'up', view: { ...v, state: { ...v.state, broker: 'down', why: 'login' } } }, 'broker'), /password/); assert.equal(says({ hub: 'up', view: { ...v, broker: null } }, 'broker'), 'not set');
  const off = { hub: 'up', view: VIEW({ on: false }), sessions: [] }; assert.match(says(off, 'remote'), /not handled/); assert.match(find(buildTree(off), 'remote').tooltip, /agent-remote setup/); assert.equal(find(buildTree(off), 'voice'), undefined); assert.match(find(buildTree(off), 'sessions:none').label, /once the hub/);
});
test('nothing is redrawn when nothing changed', () => {
  let fired = 0; const p = makeProvider({ EventEmitter: class { fire() { fired++; } }, TreeItem: class { constructor(l, s) { this.label = l; this.state = s; } }, TreeItemCollapsibleState: { None: 0, Expanded: 2 }, ThemeIcon: class {}, ThemeColor: class {} });
  const s = { hub: 'up', view: VIEW(), sessions: [] }; p.update(s); p.update(structuredClone(s)); assert.equal(fired, 1); assert.equal(p.getTreeItem(p.getChildren()[0]).state, 2);
});
test('package: every command has a handler, and nothing of Python, Kiro or the broker is left in the settings', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')), source = fs.readFileSync(path.join(__dirname, '../src/extension.js'), 'utf8');
  for (const { command } of pkg.contributes.commands) assert.match(source, new RegExp(`\\b${command.split('.')[1]}:`)); for (const m of Object.values(pkg.contributes.menus).flat()) assert.ok(pkg.contributes.commands.some((c) => c.command === m.command));
  assert.deepEqual(Object.keys(pkg.contributes.configuration.properties), ['psvAgentRemote.autoStart']); assert.match(pkg.contributes.configuration.properties['psvAgentRemote.autoStart'].markdownDescription, /agent-remote setup/);
});
