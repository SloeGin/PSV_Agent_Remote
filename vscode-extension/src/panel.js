'use strict';
// Activity Bar panel: the hub, the remote, and the sessions the remote can see.
// buildTree is pure (tested without VS Code); makeProvider adapts it to a TreeDataProvider.

const STATE_TEXT = { waiting: 'waiting for you', running: 'working', idle: 'idle' };
const STATE_ICON = { waiting: ['bell', 'charts.yellow'], running: ['sync', undefined], idle: ['circle-outline', undefined] };
const AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex']];
const OK = 'testing.iconPassed', BAD = 'errorForeground';
const HUB = {
  starting: ['starting…', 'sync'], up: ['running', 'pass', OK], down: ['not answering, trying again', 'warning', BAD],
  stopped: ['stopped by hand; run Connect', 'circle-slash'], failed: ['did not start; see Show Logs', 'error', BAD],
  old: ['newer than this extension; update the extension', 'warning', BAD], disabled: ['auto start is off; run Connect', 'circle-slash'],
};
const WHY = { address: 'cannot be reached', login: 'user name or password refused', certificate: 'certificate not trusted',
  'not-allowed': 'this login may not use claude/#', 'no-answer': 'does not answer' };
const VOICE_WHY = { 'no-program': 'whisper-cli is not installed', 'no-model': 'no voice model yet', 'no-broker': 'waiting for the broker',
  measuring: 'measuring this computer', failed: 'whisper-cli fails' };

const row = (id, label, description, icon, color, tooltip) => ({ id, label, description, icon: [icon, color], ...(tooltip && { tooltip }) });
const info = (id, label, icon = 'info') => ({ id, label, icon: [icon, undefined] });

function connection({ hub, view }) {
  const [text, icon, color] = HUB[hub] || HUB.starting;
  const children = [row('hub', 'Hub', text, icon, color)];
  if (view) {
    const { on, state, broker, voice, voiceState } = view;
    children.push(!broker ? row('broker', 'Broker', 'not set', 'circle-slash')
      : state.broker === 'up' ? row('broker', 'Broker', 'connected', 'pass', OK, `${broker.host}:${broker.port}`)
        : row('broker', 'Broker', WHY[state.why] || 'connecting…', 'error', BAD, `${broker.host}:${broker.port}`));
    children.push(row('remote', 'Remote', !on ? 'not handled by the hub' : state.online ? `online · ${state.mode}` : 'offline',
      'device-mobile', on && state.online ? OK : undefined, on ? undefined : 'Turn it on in a terminal: agent-remote setup.'));
    if (on) children.push(row('voice', 'Voice', !voice.on ? 'off' : voiceState.state === 'active' ? 'written down on this computer'
      : voiceState.by ? `written down by ${voiceState.by}` : VOICE_WHY[voiceState.why] || 'off', voiceState.state === 'active' ? 'mic-filled' : 'mic',
    voiceState.state === 'active' ? OK : undefined));
  }
  return { id: 'connection', label: 'Connection', expanded: true, children };
}

function sessions({ hub, view, sessions: list = [] }) {
  const all = { id: 'sessions', label: `Sessions (${list.length})`, expanded: true };
  if (hub !== 'up') return { ...all, label: 'Sessions', children: [info('sessions:down', 'Not connected to the hub')] };
  if (!list.length) return { ...all, children: [info('sessions:none', view && !view.on ? 'Shown once the hub handles the remote' : 'No sessions on this computer')] };
  return { ...all, children: AGENTS.map(([agent, label]) => ({ id: `agent:${agent}`, label, expanded: true,
    children: list.filter((s) => s.agent === agent).map((s) => row(`session:${s.id}`, s.project, STATE_TEXT[s.state] || s.state,
      ...(STATE_ICON[s.state] || STATE_ICON.idle), `${label} · ${s.project}`)) })).filter((group) => group.children.length) };
}

/** Never what an agent asks or says: the hub does not tell it here. */
function buildTree(status) { return [connection(status), sessions(status)]; }

function makeProvider(vscode) {
  const emitter = new vscode.EventEmitter();
  let roots = buildTree({});
  let rendered = JSON.stringify(roots);
  return {
    onDidChangeTreeData: emitter.event,
    update(status) {
      const next = buildTree(status), text = JSON.stringify(next);
      if (text === rendered) return;
      roots = next; rendered = text;
      emitter.fire(undefined);
    },
    getChildren(node) { return node ? node.children || [] : roots; },
    getTreeItem(node) {
      const item = new vscode.TreeItem(node.label, node.children ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
      item.id = node.id;
      if (node.description) item.description = node.description;
      if (node.tooltip) item.tooltip = node.tooltip;
      if (node.icon) item.iconPath = new vscode.ThemeIcon(node.icon[0], node.icon[1] ? new vscode.ThemeColor(node.icon[1]) : undefined);
      return item;
    },
  };
}

module.exports = { buildTree, makeProvider };
