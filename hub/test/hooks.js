// Runs hub/hook/claude.sh as Claude does.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { HubClient } from "../src/client.js";
import { saveSettings } from "../src/settings.js";
import { fakeBroker } from "./fake-broker.js";
import { standInRemote } from "./stand-in-remote.js";
import { HUB, folder, run, until, wait } from "./hubs.js";

export const SH = process.env.AGENT_REMOTE_TEST_SH || "/bin/sh", SCRIPT = path.join(HUB, "hook/claude.sh");
/** Runs the hook as Claude does: a shell with the command from the settings. */
export function hook(t, dir, event, { env = {}, script = SCRIPT, how = "" } = {}) {
  const c = spawn(SH, ["-c", `[ -r '${script}' ] && ${SH} '${script}' ${how} || :`], { env: { PATH: process.env.PATH, HOME: path.dirname(dir), AGENT_REMOTE_DIR: dir, ...env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const h = { pid: c.pid, out: "", err: "", t0: Date.now(), ms: 0, code: null };
  c.stdout.on("data", (d) => { h.out += d; }); c.stderr.on("data", (d) => { h.err += d; });
  c.stdin.on("error", () => {}); c.stdin.end(JSON.stringify(event));
  c.on("exit", () => { h.ended = Date.now(); });
  h.done = new Promise((r) => c.on("close", (code) => { h.code = code; h.ms = Date.now() - h.t0; h.heldMs = Date.now() - h.ended; r(h); }));
  h.kill = (s) => { try { process.kill(-c.pid, s); } catch { /* it has ended */ } };
  t.after(() => h.kill("SIGKILL"));
  return h;
}
export async function office(t, dir) {
  const c = new HubClient({ dir, name: "office" }); c.last = [];
  c.on("asks", (a) => { c.last = a; }); t.after(() => c.close()); c.connect();
  await until("the client", () => c.state === "up");
  return c;
}
export const nothing = (h) => assert.deepEqual([h.out, h.err, h.code], ["", "", 0]);
export const curls = (dir) => execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" }).split("\n").filter((l) => /\bcurl /.test(l) && l.includes(dir));

/** A hub with the remote on, and somebody at the remote. */
export async function withRemote(t) {
  const b = await fakeBroker(t), vita = await standInRemote(t, b.port), dir = folder(t); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify({ host: "127.0.0.1", port: b.port, tls: false })); saveSettings(dir, { remote: true });
  const start = async () => { const n = b.topics.length, c = run(t, dir); await until("joined", () => b.topics.slice(n).includes("claude/session/+/reply")); await wait(400); return c; };
  const c = await start(); return { b, vita, dir, c, start };
}
export const event = (hook_event_name, more = {}) => ({ session_id: "s", cwd: "/w/shop", hook_event_name, ...more });
export const woken = (h, words) => { assert.equal(h.code, 2); assert.equal(h.err.trim(), `Message from the user, sent from their remote control: ${words}`); assert.equal(h.out, ""); };
export const bare = (t, dir, e) => { const c = spawn(SH, ["-c", `${SH} '${SCRIPT}' listen`], { env: { PATH: process.env.PATH, HOME: path.dirname(dir), AGENT_REMOTE_DIR: dir }, stdio: ["pipe", "pipe", "pipe"], detached: true }), h = { out: "", err: "", code: null };
  c.stdout.on("data", (d) => { h.out += d; }); c.stderr.on("data", (d) => { h.err += d; }); c.stdin.end(JSON.stringify(e)); h.done = new Promise((r) => c.on("close", (code) => { h.code = code; r(h); })); t.after(() => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* ended */ } }); return h; };
