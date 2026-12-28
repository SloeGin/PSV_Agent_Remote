// A hub in a short temporary folder (a socket's path may have 104 characters), and what tests need around it.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const HUB = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, fn, ms = 6000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await wait(20);
  }
}
/** The hubs of a folder: they end before it is removed, or they would go on writing into it. @type {Map<string, any[]>} */
const running = new Map();
const stop = async (c) => { c.kill("SIGCONT"); c.kill("SIGKILL"); await c.done; };
export function folder(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.platform === "darwin" ? "/tmp" : os.tmpdir()), "hub-"));
  t.after(async () => { await Promise.all((running.get(path.join(dir, "h")) ?? []).map(stop)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  return path.join(dir, "h");
}
/** Starts the hub's program itself, without ensureHub. */
export function run(t, dir, env = {}, program = HUB) {
  const c = spawn(process.execPath, [path.join(program, "src/main.js")], { env: { PATH: process.env.PATH, HOME: path.dirname(dir), AGENT_REMOTE_DIR: dir, ...env }, stdio: ["ignore", "ignore", "pipe"] });
  c.err = ""; c.stderr.on("data", (d) => { c.err += d; });
  c.done = new Promise((r) => c.on("exit", (code, signal) => r({ code, signal })));
  t.after(() => stop(c)); running.set(dir, [...(running.get(dir) ?? []), c]);
  return c;
}
export const alive = (c) => c.exitCode === null && c.signalCode === null;
export function hookToken(dir) { return fs.readFileSync(path.join(dir, "hook.token"), "utf8").trim().replace(/^Authorization: Bearer /, ""); }

/** One hook request. -> { status, text(), closed, abort() } */
export function post(dir, event, { token = hookToken(dir), headers = {} } = {}) {
  let text = "";
  const p = { status: null, get text() { return text; }, answered: null, abort: null };
  const closed = new Promise((resolve) => {
    const req = http.request({ socketPath: path.join(dir, "hub.sock"), path: "/ask/claude", method: "POST", headers: { authorization: `Bearer ${token}`, ...headers } }, (res) => {
      p.status = res.statusCode;
      res.on("data", (d) => { text += d; });
      res.on("end", () => resolve("end")); res.on("error", () => resolve("broken"));
    });
    req.on("error", () => resolve("broken"));
    p.abort = () => req.destroy();
    req.end(typeof event === "string" ? event : JSON.stringify(event));
  });
  p.closed = closed;
  return p;
}
export const bash = (command, more = {}) => ({ session_id: "s", cwd: "/w", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command }, ...more });
