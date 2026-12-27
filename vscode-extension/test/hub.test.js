'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Hub } = require('../src/hub');

const SOURCE = path.join(__dirname, '../runtime/hub');
const READY = fs.existsSync(path.join(SOURCE, 'FROM')) ? false : 'run: node scripts/prepare_hub.mjs <azabu-office>';
const until = async (what, fn) => { for (const end = Date.now() + 8000; Date.now() < end;) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`waited for ${what}`); };
/** A hub folder of its own; what is started there is ended by its pid. */
function place(t) {
  const home = fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'ph-')), dir = path.join(home, 'hub');
  const env = { HOME: home, PATH: process.env.PATH, SHINAZABU_HUB_DIR: dir };
  const all = [], open = (more = {}) => { const seen = []; const hub = new Hub({ source: SOURCE, env, status: (s) => seen.push(s), log() {}, againMs: 200, ...more }); all.push(hub); return Object.assign(hub, { seen, last: () => seen.at(-1) }); };
  t.after(async () => { for (const h of all) h.close(); try {   // a window that is open would start it again
 for (const pid of execFileSync('pgrep', ['-f', `${dir}/[0-9]`]).toString().trim().split('\n')) process.kill(Number(pid)); } catch { /* none */ } await new Promise((r) => setTimeout(r, 600)); fs.rmSync(home, { recursive: true, force: true }); });
  return { dir, open };
}

test('the first window starts the hub, the second joins it, and it goes on without them', { skip: READY }, async (t) => {
  const { dir, open } = place(t), a = open(), b = open();
  await a.start(); await until('a', () => a.last()?.hub === 'up' && a.last().view); await b.start(); await until('b', () => b.last()?.hub === 'up');
  assert.equal(fs.readdirSync(dir).filter((f) => /^\d/.test(f)).length, 1); assert.deepEqual(a.last().sessions, []); assert.equal(a.last().view.on, false);
  a.close(); b.close(); const c = open(); await c.start(); await until('c', () => c.last()?.hub === 'up');
});

test('stopped by hand: it stays stopped until Connect', { skip: READY }, async (t) => {
  const { dir, open } = place(t), a = open(); await a.start(); await until('up', () => a.last()?.hub === 'up'); await a.client.stop(); await until('stopped', () => fs.existsSync(path.join(dir, 'stopped')) && a.last()?.hub === 'stopped');
  const b = open(); await b.start(); assert.equal(b.last().hub, 'stopped'); await b.start(true); await until('up again', () => b.last()?.hub === 'up');
});

test('an older extension beside a newer hub', { skip: READY }, async (t) => {
  const { open } = place(t), a = open(); await a.start(); await until('up', () => a.last()?.hub === 'up'); const old = open({ protocol: 0 }); await old.start(); await until('old', () => old.last()?.hub === 'old');
});

test('a hub that cannot be read', async () => {
  const seen = [], hub = new Hub({ source: '/nowhere', env: {}, status: (s) => seen.push(s), log() {} }); await hub.start(); assert.equal(seen.at(-1).hub, 'failed'); hub.close();
});
