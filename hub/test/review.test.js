// What the review of step 2a found: sessions from before the take-over, a broker that drops, and what was missed while it was away.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { Remote } from "../src/remote/index.js";
import { filled, saveBroker } from "../src/remote/broker.js";
import { saveSettings } from "../src/settings.js";
import { bare, event, hook, nothing, office, withRemote, woken } from "./hooks.js";
import { bash, folder, run, until, wait } from "./hubs.js";
import { fakeBroker } from "./fake-broker.js";
import { standInRemote } from "./stand-in-remote.js";

const at = (sid, what) => `claude/session/${sid}/${what}`, json = (b, t) => (b.retained[t] ? JSON.parse(String(b.retained[t])) : null);
const session = (more = {}) => ({ id: "s1", agent: "claude", cwd: "/w/shop", client: "cli", state: "idle", summary: "Done.", items: [], can: { approval: true, questions: true, reply: true, stop: true, photo: true }, ...more });
function remote(t, port, more = {}) {
  const dir = more.dir ?? folder(t); fs.mkdirSync(dir, { recursive: true });
  const r = new Remote({ dir, broker: { host: "127.0.0.1", port, tls: false }, on: true, retryMs: 50, ...more }); r.dir = dir; r.start(); t.after(() => r.stop()); return r;
}

test("a broker that drops what we publish is no remote, and says so", async (t) => {
  const b = await fakeBroker(t, { drop: true, retained: { "claude/psv/online": "1", "claude/psv/mode": "sofa" } }), r = remote(t, b.port, { checkMs: 150 }), seen = []; r.on("change", (s) => seen.push(s));
  await until("said", () => r.state.why === "not-allowed"); await wait(300); assert.equal(r.state.broker, "down"); assert.ok(!seen.some((s) => s.online || s.broker === "up")); assert.equal(r.answers(), false);
  const w = remote(t, b.port, { on: false }); await until("only watching needs no such right", () => w.state.online);
});

test("how a message went is told after the connection is back", async (t) => {
  const { b, vita, dir } = await withRemote(t); await hook(t, dir, event("UserPromptSubmit", { prompt: "go" }), { how: "event" }).done; const ear = bare(t, dir, event("UserPromptSubmit"));
  await vita.send("s", { id: "m1", kind: "text", text: "later" }); await until("queued", () => vita.sessions.s.replies.at(-1)?.state === "queued");
  b.cut(); await wait(100); await hook(t, dir, event("Stop", { last_assistant_message: "ok" }), { how: "event" }).done; await ear.done; woken(ear, "later");
  await until("told", () => json(b, at("s", "reply_state"))?.state === "delivered", 9000); await until("taken away", () => !b.retained[at("s", "reply")]);
});
test("one that was being handed over when the hub was killed has failed; one still on its way is not said to have", async (t) => {
  const b = await fakeBroker(t), r = remote(t, b.port), got = []; r.on("reply", (_s, m) => got.push(m.id)); r.session(session(), "s1"); await until("shown", () => b.retained[at("s1", "status")]);
  b.publish(at("s1", "reply"), Buffer.from(JSON.stringify({ id: "m1", kind: "text", text: "x" })), 1); await until("taken", () => got.length === 1); r.claim("s1", "m1"); b.cut(); await until("back", () => r.state.broker === "up"); await wait(100); assert.equal(json(b, at("s1", "reply_state")), null);
  r.stop(); const next = remote(t, b.port, { dir: r.dir }); next.session(session(), "s1"); await until("told", () => json(b, at("s1", "reply_state"))?.state === "failed"); await until("away", () => !b.retained[at("s1", "reply")]); assert.equal(got.length, 1);
});
test("a session that ended while the broker was away goes from the remote, and so does a message for it", async (t) => {
  const b = await fakeBroker(t), r = remote(t, b.port); r.session(session(), "s1"); await until("shown", () => b.retained[at("s1", "status")]);
  b.cut(); await until("away", () => r.state.broker === "down"); r.session(null, "s1"); b.retained[at("s1", "reply")] = Buffer.from(JSON.stringify({ id: "m1", kind: "text", text: "x" }));
  await until("gone", () => !b.retained[at("s1", "status")] && !b.retained[at("s1", "reply")]); assert.deepEqual(json(b, at("s1", "reply_state")), { id: "m1", state: "failed" });
});
test("a session that ended while no hub ran goes after a while; one that comes back stays", async (t) => {
  const b = await fakeBroker(t), r = remote(t, b.port); for (const id of ["s1", "s2"]) r.session(session({ id }), id); await until("shown", () => b.retained[at("s1", "status")] && b.retained[at("s2", "status")]); r.stop();
  const next = remote(t, b.port, { dir: r.dir, graceMs: 400 }); await until("up", () => next.state.broker === "up"); next.session(session({ id: "s2" }), "s2"); await wait(100); assert.ok(b.retained[at("s1", "status")], "its listener may still come"); await until("gone", () => !b.retained[at("s1", "status")]); assert.ok(b.retained[at("s2", "status")]);
});

test("a password saved for TLS is not filled in for a plain connection", (t) => {
  const d = folder(t); fs.mkdirSync(d); saveBroker(d, { host: "b.example", port: 8884, tls: {}, user: "u", password: "pw" });
  assert.equal(filled(d, { host: "b.example", port: 8884, tls: false, user: "u" }).password, undefined); assert.equal(filled(d, { host: "b.example", port: 8884, tls: {}, user: "u" }).password, "pw");
});
