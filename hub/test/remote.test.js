// The remote control: whether it answers, what it is asked and shown, and what of it is left at the broker.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Remote } from "../src/remote/index.js";
import { Desk } from "../src/desk.js";
import { joinRemote } from "../src/places.js";
import { saveSettings } from "../src/settings.js";
import { standInRemote } from "./stand-in-remote.js";
import { HubClient } from "../src/client.js";
import { bash, folder, post, run, until, wait } from "./hubs.js";
import { fakeBroker } from "./fake-broker.js";

const ON = "claude/psv/online", MODE = "claude/psv/mode";
const answers = (r) => (r.state.online && r.state.mode === "sofa" ? "remote" : "office");
function remote(t, port, more = {}) {
  const dir = more.dir ?? folder(t); fs.mkdirSync(dir, { recursive: true });
  const r = new Remote({ dir, broker: { host: "127.0.0.1", port, tls: false }, on: false, retryMs: 50, ...more }); r.dir = dir;
  r.start(); t.after(() => r.stop());
  return r;
}
test("who answers", async (t) => {
  const b = await fakeBroker(t, { retained: { [ON]: "1", [MODE]: "desk" }, pieces: true }), r = remote(t, b.port);
  assert.equal(answers(r), "office", "before anything is known");
  await until("desk", () => r.state.online && r.state.mode === "desk"); assert.equal(answers(r), "office");
  b.publish(MODE, "sofa"); await until("sofa", () => answers(r) === "remote");
  b.publish(ON, "", 1); await until("off", () => answers(r) === "office");
  b.publish(ON, "1"); await until("on", () => answers(r) === "remote");
  assert.deepEqual(b.topics.sort(), [MODE, ON]);
  assert.ok(!b.seen.includes(3), "nothing is ever published");
});
test("online without a mode counts as sofa", async (t) => {
  const b = await fakeBroker(t, { retained: { [ON]: "1" } }), r = remote(t, b.port);
  await until("remote", () => answers(r) === "remote");
});
test("a broker that goes, or that hangs, is no remote; it is joined again", async (t) => {
  const b = await fakeBroker(t, { retained: { [ON]: "1", [MODE]: "sofa" } }), r = remote(t, b.port, { pingMs: 100 });
  await until("remote", () => answers(r) === "remote");
  b.mute = true; await until("office", () => answers(r) === "office", 1500);
  b.mute = false; await until("remote again", () => answers(r) === "remote");
  await b.close(); await until("office again", () => answers(r) === "office");
  await fakeBroker(t, { retained: { [ON]: "1" }, port: b.port }); await until("back", () => answers(r) === "remote");
});
/** A desk with an office that shows everything, and a remote joined to it. */
async function setup(t, { mode = "sofa", office = true, person = true, ...more } = {}) {
  const b = await fakeBroker(t), vita = person ? await standInRemote(t, b.port, { mode }) : null;
  const desk = new Desk(), r = remote(t, b.port, { on: true, ...more }); desk.someone = () => office;
  const places = joinRemote({ desk, remote: r });
  if (office) for (const e of ["open", "moved"]) desk.on(e, (a) => desk.confirm(a.id, "c1"));
  const timer = setInterval(() => desk.tick(), 20); t.after(() => clearInterval(timer));
  await until("the remote", () => r.state.broker === "up" && (!person || r.state.online)); if (person && mode === "sofa") assert.ok(r.answers());
  const at = () => desk.list().map((a) => `${a.id}@${a.at}`);
  const put = (id, more = {}) => { const got = []; desk.put(ASK(id, more), async (a) => { got.push(a); return true; }); return got; };
  return { b, vita, desk, r, places, at, put, shown: (n = 1) => until(`${n} at the remote`, () => vita.requests().length === n && (vita.requests()[0] ?? true)) };
}
const ASK = (id, more = {}) => ({ id, at: "office", kind: "approval", app: "claude-code", tool: "Bash", origin: { terminal: "t1", pid: 7, cwd: "/w/shop", session: "s1" }, runs: [{ label: "command", text: `run ${id}` }], says: "", more: [], rules: [],
  cut: false, choices: ["allow", "deny", "deny_note"], questions: [], until: Date.now() + 120_000, ...more });
const Q = { kind: "question", tool: "AskUserQuestion", runs: [], choices: [], questions: [{ header: "H", question: "Which?", multi: false, freeText: true, options: [{ label: "A", description: "" }, { label: "B", description: "" }] }] };
const session = (more = {}) => ({ id: "s1", agent: "claude", cwd: "/w/shop", client: "cli", state: "idle", summary: "Done.", items: [{ k: "you", t: "go" }, { k: "assistant", t: "Done." }], can: { approval: true, questions: true, reply: true, stop: true, photo: true }, ...more });

test("the remote is asked, its answer reaches the agent, and the request is taken away", async (t) => {
  const { b, vita, at, put, shown } = await setup(t), got = put("a"), q = await shown();
  assert.deepEqual([at(), q.title, q.timeout_s <= 115 && q.timeout_s > 110], [["a@remote"], "run a", true]);
  assert.equal(Object.keys(b.retained).filter((x) => x.includes("/request/")).length, 1); assert.equal(vita.sessions.s1.status.state, "waiting");
  await vita.answer({ ...q, rid: "ffffffffffff" }, { choice: "allow" }); await vita.answer(q, { choice: "allow_always" }); await wait(50); assert.deepEqual(got, [], "not one of its answers");
  await vita.answer(q, { choice: "deny_note", note: "no" }); await shown(0); assert.deepEqual(got, [{ choice: "deny_note", note: "no" }]);
  await until("running", () => vita.sessions.s1.status.state === "running"); assert.ok(!Object.keys(b.retained).some((x) => x.includes("/request/")));
  const more = put("b", Q); await vita.answer(await shown(), { answers: [{ selected: [1] }] }); await shown(0); assert.deepEqual(more, [{ answers: [["B"]] }]);
});
test("answered elsewhere, taken to the office, or given back: it goes from the remote within a second", async (t) => {
  const { vita, desk, at, put, shown } = await setup(t); put("a"); await shown(); desk.gone("a"); await shown(0);
  const got = put("b"), q = await shown(); assert.ok(desk.move("b", "office", true)); await shown(0); await vita.answer(q, { choice: "allow" }); await wait(50); assert.deepEqual([got, at()], [[], ["b@office"]]);
  await until("said so", () => vita.sessions.s1.status.summary === "请在电脑上处理：run b");
  assert.deepEqual(await desk.answer("b", { choice: "deny" }, "c1"), { ok: true });
  put("c"); await vita.answer(await shown(), { choice: "mac" }); await until("at the office", () => at()[0] === "c@office"); await shown(0);
  await vita.setMode("desk"); await vita.setMode("sofa"); await wait(100); assert.deepEqual(at(), ["c@office"], "a person wanted it there");
});
test("desk mode, offline, no connection: its asks go to the office; back in sofa mode they come again", async (t) => {
  const { b, r, vita, at, put, shown } = await setup(t); const got = put("a"), old = await shown();
  await vita.setMode("desk"); await until("office", () => at()[0] === "a@office"); await shown(0);
  await vita.setMode("sofa"); const q = await shown(); assert.notEqual(q.rid, old.rid);
  b.publish(ON, "0"); await until("office", () => at()[0] === "a@office"); b.publish(ON, "1"); const last = await shown();
  for (const s of b.sockets) if (s.filters.includes(MODE)) s.destroy();   // ours alone
  await until("office", () => at()[0] === "a@office"); await until("asked anew", () => vita.requests().length === 1 && vita.requests()[0].rid !== last.rid);
  await vita.answer(last, { choice: "allow" }); await wait(50); assert.deepEqual(got, [], "an answer to the old one"); assert.ok(r.answers());
});
test("with nobody at the office, they go back to the agent", async (t) => {
  const { vita, at, put, shown } = await setup(t, { office: false }), got = put("a"); await shown(); await vita.setMode("desk"); await until("back", () => got.length); assert.deepEqual([got, at()], [[null], []]);
  assert.deepEqual(put("b"), [null]);
});
test("who does not answer is asleep: the next ones are asked at the office, until there is a sign of life", async (t) => {
  const { r, vita, at, put, shown } = await setup(t), got = put("a", { until: Date.now() + 6500 }); await shown(); await until("asleep", () => r.state.asleep); assert.deepEqual(got, [null]); await shown(0);
  put("b"); assert.deepEqual(at(), ["b@office"]); await vita.setMode("sofa"); await shown(); assert.deepEqual(at(), ["b@remote"]);
});
test("the ninth of a session stays at the office, and what the remote cannot show", async (t) => {
  const { at, put, shown } = await setup(t); for (let i = 0; i < 9; i++) put(`n${i}`); await shown(8); assert.equal(at()[8], "n8@office");
  put("cut", { cut: true, origin: { ...ASK("x").origin, session: "s2" } }); put("bad", { origin: { ...ASK("x").origin, session: "a/b" } }); assert.deepEqual(at().slice(-2), ["cut@office", "bad@office"]);
});
test("sessions: shown, told again after a break, taken away", async (t) => {
  const { b, r, vita, places } = await setup(t); places.session(session(), "s1"); await until("shown", () => vita.sessions.s1?.status);
  const { status, turn } = vita.sessions.s1; assert.deepEqual({ ...status, ts: 0 }, { state: "idle", project: "shop", cwd: "/w/shop", client: "cli", summary: "Done.", ts: 0, agent: "claude", capabilities: session().can }); assert.deepEqual(turn, session().items);
  const n = () => b.published.filter(([x]) => x === "claude/session/s1/status").length; places.session(session(), "s1"); await wait(50); assert.equal(n(), 1, "nothing new, nothing sent");
  for (const s of b.sockets) if (s.filters.includes(MODE)) s.destroy(); b.retained = { [ON]: "1", [MODE]: "sofa" }; await until("again", () => n() === 2); await until("up", () => r.state.online);
  places.session(null, "s1"); await until("gone", () => !vita.sessions.s1?.status && !Object.keys(b.retained).some((x) => x.includes("session")));
});
test("taken off the remote there, an idle session stays away until it wakes, also after a restart", async (t) => {
  const { b, r, vita, places } = await setup(t); places.session(session(), "s1"); await until("shown", () => vita.sessions.s1?.status);
  const n = () => b.published.filter(([x, y]) => x === "claude/session/s1/status" && y).length; await vita.remove("s1"); await wait(50); places.session(session(), "s1"); await wait(50); assert.equal(n(), 1);
  r.stop(); const again = remote(t, b.port, { on: true, dir: r.dir }); await until("up", () => again.state.broker === "up"); again.session(session(), "s1"); await wait(50); assert.equal(n(), 1);
  assert.ok(!fs.readFileSync(path.join(r.dir, "remote.json"), "utf8").includes("Done")); assert.equal(fs.statSync(path.join(r.dir, "remote.json")).mode & 0o777, 0o600);
  again.session(session({ state: "running" }), "s1"); await until("awake", () => n() === 2);
  await vita.remove("s1"); await until("it works: shown at once", () => n() === 3);
});
test("what a killed hub has left is taken away, and nothing else", async (t) => {
  const b = await fakeBroker(t), dir = folder(t), mine = "claude/session/s1/request/0123456789ab", other = "claude/session/s9/request/0123456789ab"; fs.mkdirSync(dir);
  b.retained = { [mine]: "{}", [other]: "{}", "claude/session/s1/status": "{}" }; fs.writeFileSync(path.join(dir, "remote.json"), JSON.stringify({ requests: [mine, ON, 5] }));
  remote(t, b.port, { on: true, dir }); await until("gone", () => !b.retained[mine]); assert.deepEqual(Object.keys(b.retained), [other, "claude/session/s1/status"]);
  await until("noted", () => !fs.readFileSync(path.join(dir, "remote.json"), "utf8").includes(mine));
});
test("messages: for our sessions, also one that came before its session, and taken away once dealt with", async (t) => {
  const { b, r, vita, places } = await setup(t), got = []; r.on("reply", (s, m) => got.push([s, m.id, m.text])); await vita.send("s1", { id: "m1", kind: "text", text: "go" }); await wait(50); assert.deepEqual(got, []);
  places.session(session(), "s1"); assert.deepEqual(got, [["s1", "m1", "go"]]); r.replyState("s1", "m1", "queued"); await wait(50); assert.ok(b.retained["claude/session/s1/reply"]);
  r.replyState("s1", "m1", "delivered"); await until("away", () => !b.retained["claude/session/s1/reply"]); assert.deepEqual(vita.sessions.s1.replies, [{ id: "m1", state: "queued" }, { id: "m1", state: "delivered" }]);
});
test("turned off it leaves nothing, and only watches", async (t) => {
  const { b, r, places, put, shown } = await setup(t); places.session(session(), "s1"); put("a"); await shown(); r.set({ broker: r.broker, on: false });
  await until("nothing left", () => !Object.keys(b.retained).some((x) => x.includes("session"))); await until("watches", () => r.state.online); const n = b.published.length; put("b"); places.session(session({ state: "running" }), "s1"); await wait(50); assert.equal(b.published.length, n);
});
test("the hub as a program asks the remote, without any office", async (t) => {
  const b = await fakeBroker(t), vita = await standInRemote(t, b.port), dir = folder(t); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify({ host: "127.0.0.1", port: b.port, tls: false })); saveSettings(dir, { remote: true });
  const c = run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock"))); await until("joined", () => b.topics.includes("claude/session/+/reply")); await wait(400);
  const h = post(dir, bash("ls")); const q = await until("asked", () => vita.requests()[0]); await vita.answer(q, { choice: "allow" }); await h.closed; assert.equal(JSON.parse(h.text).hookSpecificOutput.decision.behavior, "allow");
  const open = post(dir, bash("pwd")); await until("asked", () => vita.requests()[0]?.title === "pwd"); c.kill("SIGTERM"); assert.equal(await open.closed, "end"); assert.equal(open.text.trim(), ""); await until("taken away", () => vita.requests().length === 0);
});
test("what the remote let run out is asked at the office, with time of its own", async (t) => {
  const { r, at, put, shown } = await setup(t), now = Date.now(), got = put("a", { until: now + 6500, last: now + 60_000 }); await shown();
  await until("asleep", () => r.state.asleep); await wait(50); assert.deepEqual([got, at()], [[], ["a@office"]]); await shown(0);
});
