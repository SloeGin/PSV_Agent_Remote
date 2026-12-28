// Codex on the remote: its sessions, messages and stops, and an ask that moves.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CodexSay } from "../src/codex-say.js";
import { codexSid, view } from "../src/codex-turn.js";
import { CodexServers } from "../src/codex.js";
import { Desk } from "../src/desk.js";
import { joinRemote } from "../src/places.js";
import { Remote } from "../src/remote/index.js";
import { fakeBroker } from "./fake-broker.js";
import { command, fakeCodex } from "./fake-codex.js";
import { folder, until, wait } from "./hubs.js";
import { standInRemote } from "./stand-in-remote.js";

const SID = codexSid("th1"), idle = { type: "idle" }, said = (id, status, you, it, more = {}) => ({ id, status, items: [{ type: "userMessage", content: [{ type: "text", text: you }] }, ...(it ? [{ type: "agentMessage", text: it, ...more }] : [])] });
test("a session's name is the one the PSV remote's own bridge gave it", () => {
  assert.equal(codexSid("abc", "mac"), "codex-" + "c493ab19ef6b8202e6ad83addcda0a9fd95cefee");
});
test("a thread as the remote shows it", () => {
  assert.deepEqual(view(idle, said("t", "completed", "hi", "done")), { state: "idle", turn: "t", active: false, items: [{ k: "you", t: "hi" }, { k: "assistant", t: "done" }] });
  assert.equal(view({ type: "active", activeFlags: [] }, said("t", "inProgress", "hi")).state, "running"); assert.equal(view({ type: "active", activeFlags: ["waitingOnApproval"] }, said("t", "inProgress", "hi")).state, "waiting");
  const two = said("t", "completed", "hi", "the answer", { phase: "final_answer" }); two.items.push({ type: "agentMessage", text: "a note", phase: "commentary" }); assert.equal(view(idle, two).items[1].t, "the answer");
  assert.deepEqual(view(idle, undefined), { state: "idle", turn: null, active: false, items: [] });
  assert.equal(view(idle, { id: "t", status: "completed", items: [{ type: "userMessage", content: [{ type: "text", text: "look" }, { type: "localImage", path: "/secret/x.jpg" }] }] }).items[0].t, "look\n[photo]"); assert.equal(view(idle, said("t", "completed", "x".repeat(9000), "y".repeat(9000))).items[1].t.length, 4001);
});

async function setup(t, { confirmMs = 600 } = {}) {
  const base = folder(t), root = path.join(base, "codex"), dir = path.join(base, "hub"), ctl = path.join(base, "ctl"); for (const d of [root, dir, ctl]) fs.mkdirSync(d, { recursive: true });
  const b = await fakeBroker(t), vita = await standInRemote(t, b.port), desk = new Desk();
  const remote = new Remote({ dir, broker: { host: "127.0.0.1", port: b.port, tls: false }, on: true }), codex = new CodexServers({ desk, root, shared: path.join(ctl, "app-server-control.sock"), shows: () => remote.state.on, scanMs: 50, takenMs: 400 });
  const places = joinRemote({ desk, remote, again: () => codex.offerAgain() }), states = [], ends = [];
  const say = new CodexSay({ line: codex.line, savePhoto: () => "/p/a.jpg", claim: (s, id) => remote.claim(s, id), confirmMs });
  codex.on("session", (s, id) => { places.session(s, id); say.changed(id); }); say.on("state", (s, id, x) => { states.push(`${id} ${x}`); remote.replyState(s, id, x); }); remote.on("reply", (s, m) => say.reply(s, m));
  desk.on("open", (a) => { if (a.at === "office") desk.confirm(a.id, "office"); }); desk.on("close", (id, end) => ends.push(end));
  remote.start(); codex.start(); t.after(() => { codex.stop(); remote.stop(); });
  await until("the remote is there", () => remote.answers());
  const shown = (what, f) => until(what, () => vita.sessions[SID]?.status && f(vita.sessions[SID]));
  return { b, vita, desk, codex, remote, say, root, ctl, states, ends, shown, text: (id, text = "go", more = {}) => vita.send(SID, { id, kind: "text", text, ...more }) };
}
test("a thread is shown, once, with what it does; the agents' own are not; it goes when it is closed", async (t) => {
  const { vita, root, ctl, shown } = await setup(t), f = await fakeCodex(t, ctl, { shared: true, turns: [said("a", "completed", "hi", "done")], threads: [{ id: "th1", cwd: "/w", source: "cli", status: idle }, { id: "th2", source: { subAgent: "review" } }, { id: "th3", source: "cli", threadSource: "thread_title" }] });
  await shown("idle", (s) => s.status.state === "idle" && s.turn?.[1]?.t === "done"); f.turn(said("b", "inProgress", "next")); await shown("working", (s) => s.status.state === "running" && s.turn[0].t === "next");
  const own = await fakeCodex(t, root, { turns: [said("a", "completed", "hi", "done")], threads: [{ id: "th1", cwd: "/w", source: "cli", status: idle }] }); await until("joined", () => own.calls.includes("thread/turns/list")); await wait(200); assert.deepEqual(Object.keys(vita.sessions), [SID]); assert.equal(vita.sessions[SID].status.state, "running", "where it works");
  own.close(); f.threads.length = 0; await until("gone", () => !vita.sessions[SID]?.status);
});
test("a message: at once when idle, else after the turn; said to be there only when it is", async (t) => {
  const { ctl, shown, text, states } = await setup(t), f = await fakeCodex(t, ctl, { shared: true, threads: [{ id: "th1", cwd: "/w", source: "cli", status: idle }] }); await shown("idle", (s) => s.status.state === "idle");
  await text("m1", "first"); await until("there", () => states.includes("m1 delivered")); assert.deepEqual(f.inputs[0], { threadId: "th1", clientUserMessageId: "psv-m1", input: [{ type: "text", text: "first", text_elements: [] }] });
  await text("m2", "second"); await until("waits", () => states.includes("m2 queued")); await wait(150); assert.equal(f.inputs.length, 1); f.turn({ ...f.turns.at(-1), status: "completed" }); await until("there too", () => states.includes("m2 delivered")); assert.equal(f.inputs.length, 2);
  f.turn({ ...f.turns.at(-1), status: "completed" }); await shown("idle again", (s) => s.status.state === "idle"); await text("m3", "", { photo: { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString("base64") } }); await until("the photo", () => f.inputs.length === 3 || states.some((x) => x.startsWith("m3 failed"))); assert.deepEqual(f.inputs[2]?.input, [{ type: "localImage", path: "/p/a.jpg" }]);
});
test("Codex does not confirm: failed, and never sent again", async (t) => {
  const { ctl, shown, text, states, remote } = await setup(t), f = await fakeCodex(t, ctl, { shared: true, starts: "silent", threads: [{ id: "th1", cwd: "/w", source: "cli", status: idle }] }); await shown("idle", (s) => s.status.state === "idle");
  await text("m1"); await until("failed", () => states.includes("m1 failed")); assert.ok(remote.kept.isDone(SID, "m1")); await text("m1"); await wait(200); assert.equal(f.inputs.length, 1); assert.deepEqual(states, ["m1 received", "m1 failed"]);
});
test("a stop: said when Codex has stopped; nothing to stop when idle", async (t) => {
  const { ctl, shown, vita, states } = await setup(t), f = await fakeCodex(t, ctl, { shared: true, turns: [said("a", "inProgress", "hi")], threads: [{ id: "th1", cwd: "/w", source: "cli", status: { type: "active", activeFlags: [] } }] }); await shown("working", (s) => s.status.state === "running");
  await vita.send(SID, { id: "s1", kind: "stop" }); await until("stopped", () => states.includes("s1 stopped")); assert.deepEqual(states, ["s1 received", "s1 stopping", "s1 stopped"]); assert.ok(f.calls.includes("turn/interrupt"));
  await vita.send(SID, { id: "s2", kind: "stop" }); await until("ignored", () => states.includes("s2 ignored"));
});
test("an ask of a Codex hired here moves from the office to the remote and back, and is answered once", async (t) => {
  const { root, desk, vita, ends, shown } = await setup(t), f = await fakeCodex(t, root, { turns: [said("tu1", "inProgress", "hi")], threads: [{ id: "th1", cwd: "/w", source: "cli", status: { type: "active", activeFlags: [] } }] }); await vita.setMode("desk"); await shown("working", (s) => s.status.state === "running"); await wait(100);
  f.ask(command(5)); await until("at the office", () => desk.list()[0]?.at === "office"); await vita.setMode("sofa"); await until("at the remote", () => vita.requests().length === 1); assert.equal(vita.requests()[0].sid, SID); assert.equal(desk.list()[0].at, "remote");
  const old = vita.requests()[0]; await vita.setMode("desk"); await until("back", () => desk.list()[0]?.at === "office" && !vita.requests().length); await vita.answer(old, { choice: "allow" }); await wait(100); assert.deepEqual(f.replies, [], "too late");
  assert.deepEqual(await desk.answer(desk.list()[0].id, { choice: "allow" }, "office"), { ok: true }); assert.deepEqual([f.replies.length, ends], [1, ["answered"]]);
});
test("an ask of another Codex is the remote's or its own dialog's, never the office's", async (t) => {
  const { ctl, desk, vita, shown } = await setup(t), f = await fakeCodex(t, ctl, { shared: true, turns: [said("tu1", "inProgress", "hi")], threads: [{ id: "th1", cwd: "/w", source: "cli", status: { type: "active", activeFlags: [] } }] }); await shown("working", (s) => s.status.state === "running");
  f.ask(command(5)); await until("at the remote", () => vita.requests().length === 1); assert.equal(desk.list()[0].origin.terminal, null); await vita.setMode("desk"); await until("let go", () => !desk.list().length); assert.deepEqual(f.replies, []);
  f.ask(command(6)); await wait(150); assert.equal(desk.list().length, 0); await vita.setMode("sofa"); await until("asked again", () => vita.requests().length === 2);
  await vita.answer(vita.requests().find((q) => q.body), { choice: "allow" }); await until("answered", () => f.replies.length === 1);
});
