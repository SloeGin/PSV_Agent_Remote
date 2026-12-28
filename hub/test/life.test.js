// The hub as a program: one of it, who may talk to it, and how it ends.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { HubClient } from "../src/client.js";
import { ensureHub, programOf } from "../src/start.js";
import { HUB, alive, bash, folder, hookToken, post, run, until, wait } from "./hubs.js";

const sock = (dir) => path.join(dir, "hub.sock");
const up = (dir) => until("a hub", () => new Promise((r) => { const s = net.connect(sock(dir)); s.on("connect", () => { s.destroy(); r(true); }); s.on("error", () => r(false)); }));
async function client(t, dir, more = {}) {
  const c = new HubClient({ dir, name: "office", ...more });
  c.last = []; c.states = [];
  c.on("asks", (a) => { c.last = a; }); c.on("state", (s) => c.states.push(s));
  t.after(() => c.close());
  c.connect();
  await until("the client", () => c.states.length > 0);
  return c;
}

test("ten started at once leave one, and a stale socket does not matter", async (t) => {
  const dir = folder(t);
  fs.mkdirSync(dir, { recursive: true });
  await new Promise((r) => { const s = net.createServer().listen(sock(dir), () => { fs.renameSync(sock(dir), sock(dir) + ".x"); s.close(() => { r(); }); }); });
  try { fs.renameSync(sock(dir) + ".x", sock(dir)); } catch { fs.writeFileSync(sock(dir), ""); }
  const all = Array.from({ length: 10 }, () => run(t, dir));
  await up(dir);
  await until("nine to leave", () => all.filter(alive).length === 1, 8000);
  await wait(300);
  assert.equal(all.filter(alive).length, 1);
  await up(dir);
  const late = run(t, dir);
  assert.equal((await late.done).code, 0, "one that comes later sees the living one and goes");
});

test("a hub whose socket was taken away leaves", async (t) => {
  const dir = folder(t), a = run(t, dir, { AGENT_REMOTE_CHECK_MS: "100" });
  await up(dir);
  fs.renameSync(sock(dir), sock(dir) + ".old");
  assert.equal((await a.done).code, 0);
});

test("only the owner's folder, and a token for each side", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const mode = (f) => fs.statSync(path.join(dir, f)).mode & 0o777;
  assert.equal(mode("."), 0o700);
  for (const f of ["hook.token", "client.token"]) assert.equal(mode(f), 0o600);
  const bad = post(dir, bash("ls"), { token: "nope" });
  await bad.closed; assert.deepEqual([bad.status, bad.text], [401, ""]);
  const upgrade = (token) => new Promise((r) => {
    const q = http.request({ socketPath: sock(dir), path: "/client", headers: { connection: "Upgrade", upgrade: "agent-remote", authorization: `Bearer ${token}` } });
    q.on("upgrade", (res, s) => { s.destroy(); r(101); }); q.on("response", (res) => { res.resume(); r(res.statusCode); }); q.on("error", () => r("error")); q.end();
  });
  assert.equal(await upgrade(hookToken(dir)), 401);
  assert.equal(await upgrade(fs.readFileSync(path.join(dir, "client.token"), "utf8").trim()), 101);
  const wrong = post(dir, bash("ls"), { token: fs.readFileSync(path.join(dir, "client.token"), "utf8").trim() });
  await wrong.closed; assert.equal(wrong.status, 401);
});

test("an ask reaches the client, its answer the hook", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const c = await client(t, dir), h = post(dir, bash("ls -la"), { headers: { "x-terminal": "t9", "x-pid": "77" } });
  const [ask] = await until("the ask", () => c.last.length && c.last);
  assert.deepEqual([ask.runs[0].text, ask.origin.terminal, ask.origin.pid], ["ls -la", "t9", 77]);
  c.confirm(ask.id);
  await wait(1300);
  assert.match(h.text, /^\n+$/, "a sign of life every second");
  assert.deepEqual(await c.answer(ask.id, { choice: "allow" }), { ok: true });
  assert.equal(await h.closed, "end");
  assert.equal(JSON.parse(h.text).hookSpecificOutput.decision.behavior, "allow");
  await until("no ask", () => !c.last.length);
  assert.deepEqual(await c.answer(ask.id, { choice: "allow" }), { ok: false, reason: "gone" });
});

test("without a client, or one that shows it, the hook is let go", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const t0 = Date.now(), a = post(dir, bash("ls"));
  await a.closed; assert.equal(a.text.trim(), ""); assert.ok(Date.now() - t0 < 500);
  await client(t, dir);
  const b = post(dir, bash("ls"));
  await b.closed; assert.equal(b.text.trim(), "");
  for (const odd of ["", "{", "[]", JSON.stringify({ hook_event_name: "Stop" }), "x".repeat(5 << 20)]) {
    const o = post(dir, odd); await o.closed; assert.equal(o.text.trim(), "", odd.slice(0, 10));
  }
});

test("when the client that shows it goes, the ask goes back; when the hook goes, the ask is gone", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const a = await client(t, dir), b = await client(t, dir), h = post(dir, bash("ls"));
  const [ask] = await until("the ask", () => a.last.length && a.last);
  a.confirm(ask.id); await wait(100); a.close();
  assert.equal(await h.closed, "end"); assert.equal(h.text.trim(), "");
  await until("b empty", () => !b.last.length);
  const h2 = post(dir, bash("pwd"));
  const [two] = await until("the second", () => b.last.length && b.last);
  b.confirm(two.id); await wait(100); h2.abort();
  await until("it is gone", () => !b.last.length);
  assert.deepEqual(await b.answer(two.id, { choice: "allow" }), { ok: false, reason: "gone" });
});

test("TERM lets every hook go first", async (t) => {
  const dir = folder(t), hub = run(t, dir); await up(dir);
  const c = await client(t, dir), h = post(dir, bash("ls"));
  const [ask] = await until("the ask", () => c.last.length && c.last);
  c.confirm(ask.id); await wait(100);
  hub.kill("SIGTERM");
  assert.equal(await h.closed, "end"); assert.equal(h.text.trim(), "");
  assert.equal((await hub.done).code, 0);
  assert.equal(fs.existsSync(sock(dir)), false);
  await until("down", () => c.states.at(-1) === "down");
});

test("a newer client replaces the hub once nothing is open; an older one stays with it", async (t) => {
  const dir = folder(t), hub = run(t, dir); await up(dir);
  const old = await client(t, dir, { version: "0.0.1" }), h = post(dir, bash("ls"));
  const [ask] = await until("the ask", () => old.last.length && old.last);
  old.confirm(ask.id); await wait(100);
  await client(t, dir, { version: "99.0.0" });
  await wait(300);
  assert.ok(alive(hub), "an ask is open");
  const refused = post(dir, bash("pwd")); await refused.closed; assert.equal(refused.text.trim(), "");
  assert.deepEqual(await old.answer(ask.id, { choice: "deny" }), { ok: true });
  await h.closed; assert.match(h.text, /deny/);
  assert.equal((await hub.done).code, 0);
});

test("a client of an older protocol is told so", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const c = await client(t, dir, { protocol: 0 });
  assert.deepEqual(c.states, ["old"]);
});

test("ensureHub: starts one from a copy that outlives its starter, and respects a stop by hand", async (t) => {
  const dir = folder(t), env = { PATH: process.env.PATH, HOME: path.dirname(dir) };
  const go = (more) => ensureHub({ dir, source: HUB, env, ...more });
  assert.deepEqual((await Promise.all([go(), go()])).sort().at(-1), "started");
  assert.equal(await go(), "running");
  const { name } = programOf(HUB);
  assert.ok(fs.existsSync(path.join(dir, name, "src/main.js")));
  const c = await client(t, dir);
  assert.deepEqual(c.states, ["up"]);
  await c.stop();
  await until("down", () => c.states.at(-1) === "down");
  assert.equal(await go(), "stopped");
  assert.equal(await go({ force: true }), "started");
  await until("up again", () => c.states.at(-1) === "up");
  await c.stop();
  await until("the end", () => !fs.existsSync(sock(dir)));
});

test("the same program with newer file times is no newer one", async (t) => {
  const dir = folder(t), source = path.join(path.dirname(dir), "source"); fs.cpSync(HUB, source, { recursive: true, filter: (f) => !f.startsWith(path.join(HUB, "test")) });
  const env = { PATH: process.env.PATH, HOME: path.dirname(dir) }, touch = () => { const soon = new Date(Date.now() + 60_000); for (const f of programOf(source).files) fs.utimesSync(path.join(source, f), soon, soon); };
  assert.equal(await ensureHub({ source, dir, env }), "started"); touch();
  const { version, built, name } = programOf(source), states = [];
  const c = new HubClient({ dir, name: "office", version, built, program: name }); c.on("state", (s) => states.push(s)); t.after(() => c.close()); c.connect();
  await until("the client", () => c.state === "up"); await wait(900); assert.deepEqual(states, ["up"]);
  await c.stop(); await until("its end", async () => !fs.existsSync(path.join(dir, "hub.sock")));
  assert.equal(await ensureHub({ source, dir, env, force: true }), "started");
  assert.equal(programOf(path.join(dir, name)).built, built, "its copy is as new, so that another client does not replace it by turns");
  await wait(500); await until("the client again", () => c.state === "up"); await c.stop(); await until("its end", async () => !fs.existsSync(path.join(dir, "hub.sock")));
});

test("a client that shows nothing keeps no ask held, and cannot confirm one", async (t) => {
  const dir = folder(t); run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const quiet = new HubClient({ dir, name: "editor", shows: false }); let asks = [], heard = 0; quiet.on("asks", (a) => { heard += a.length; }); t.after(() => quiet.close()); quiet.connect(); await until("up", () => quiet.state === "up");
  const h = post(dir, bash("ls")); assert.equal(await h.closed, "end"); assert.equal(h.text.trim(), "");
  const office = new HubClient({ dir, name: "office" }); office.on("asks", (a) => { asks = a; }); t.after(() => office.close()); office.connect(); await until("up", () => office.state === "up");
  const held = post(dir, bash("ls")); const [ask] = await until("the ask", () => asks.length && asks); assert.equal(ask.at, "office"); quiet.confirm(ask.id);
  assert.equal(await held.closed, "end"); assert.equal(held.text.trim(), "", "only the office's word counts"); assert.equal(heard, 0);
});
test("only what runs is copied: no libraries for developing", (t) => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "hub-parts-")); t.after(() => fs.rmSync(source, { recursive: true, force: true }));
  const put = (/** @type {string} */ f, /** @type {string} */ text) => { fs.mkdirSync(path.dirname(path.join(source, f)), { recursive: true }); fs.writeFileSync(path.join(source, f), text); };
  put("package.json", JSON.stringify({ version: "1.0.0", dependencies: { ws: "^8" }, devDependencies: { typescript: "^7" } })); put("src/main.js", ""); put("node_modules/ws/index.js", "");
  const { name } = programOf(source); put("node_modules/typescript/lib.js", "big"); put("node_modules/.package-lock.json", "{}");
  assert.deepEqual(programOf(source).files.sort(), ["node_modules/ws/index.js", "package.json", "src/main.js"]); assert.equal(programOf(source).name, name);
});

test("an ask says which bot's chat it comes from; without one: null", async (t) => {
  const dir = folder(t); run(t, dir); await up(dir);
  const c = await client(t, dir), from = async (headers) => { const h = post(dir, bash("ls"), { headers }); const [a] = await until("the ask", () => c.last.length && c.last); c.release(a.id); await h.closed; await until("no ask", () => !c.last.length); return [a.origin.chat, a.origin.terminal]; };
  assert.deepEqual(await from({ "x-bot-chat": "bot-group-member-7", "x-pid": "77" }), ["bot-group-member-7", null]);
  assert.deepEqual(await from({ "x-bot-chat": "", "x-terminal": "t9", "x-pid": "78" }), [null, "t9"]);
});
