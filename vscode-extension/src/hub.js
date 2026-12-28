'use strict';
// This window's line to the hub, the background program that carries requests between the agents, other apps and the
// remote. Whoever needs it first starts it; it goes on when VS Code is closed.

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const AGAIN_MS = 10_000;

class Hub {
  /** status({ hub: 'starting' | 'up' | 'down' | 'old' | 'stopped' | 'failed', view, sessions }): what the panel shows. */
  constructor({ source, env = process.env, status, log, protocol, againMs = AGAIN_MS }) {
    Object.assign(this, { source, env, status, log, protocol, againMs });
    this.now = { hub: 'starting', view: null, sessions: [] };
    this.client = null; this.busy = false; this.closed = false; this.timer = undefined;
  }

  tell(change) { if (this.closed) return; this.now = { ...this.now, ...change }; this.status(this.now); }

  /** force: also when it was stopped by hand. */
  async start(force = false) {
    if (this.busy || this.closed) return;
    this.busy = true;
    try {
      const load = (file) => import(pathToFileURL(path.join(this.source, 'src', file)).href);
      const [{ HubClient }, { ensureHub, programOf }, { hubDir }] = await Promise.all([load('client.js'), load('start.js'), load('folder.js')]);
      this.dir = hubDir(this.env);
      const how = await ensureHub({ source: this.source, env: this.env, dir: this.dir, force });
      if (this.closed) return;
      if (how === 'stopped') this.tell({ hub: 'stopped', view: null, sessions: [] });
      else if (how === 'failed') { this.log('The hub did not start.'); this.tell({ hub: 'failed' }); }
      else if (!this.client) this.join(HubClient, programOf(this.source));
    } catch (error) {
      this.log(`The hub did not start: ${error.message}`);
      this.tell({ hub: 'failed' });
    } finally { this.busy = false; }
    this.again();
  }

  /** It may have been stopped, or have ended: looked at again as long as the window is open. */
  again() {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => (['up', 'old'].includes(this.now.hub) ? this.again() : this.start()), this.againMs);
    this.timer.unref?.();
  }

  join(HubClient, { version, built, name }) {
    const client = this.client = new HubClient({ dir: this.dir, name: 'vscode', version, built, program: name, shows: false, ...(this.protocol === undefined ? {} : { protocol: this.protocol }) });
    const look = async () => { const view = await client.remote(); if (client.state === 'up') this.tell({ view }); };
    client.on('state', (state) => {
      if (state === 'up') { this.tell({ hub: 'up' }); void look(); return; }
      this.tell({ hub: state === 'down' && fs.existsSync(path.join(this.dir, 'stopped')) ? 'stopped' : state, view: null, sessions: [] });
    });
    client.on('sessions', (sessions) => this.tell({ sessions }));
    client.on('remote', () => void look());
    client.on('remote_changed', () => void look());
    client.connect();
  }

  close() { this.closed = true; clearTimeout(this.timer); this.client?.close(); }
}

module.exports = { Hub };
