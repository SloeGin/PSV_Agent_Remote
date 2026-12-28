// The hub with paired remotes: the same as with an open one, but nobody else can read or say anything.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Desk } from "../src/desk.js";
import { joinRemote } from "../src/places.js";
import { Mqtt } from "../src/remote/mqtt.js";
import { Remote } from "../src/remote/index.js";
import { fakeBroker } from "./fake-broker.js";
import { folder, until, wait } from "./hubs.js";
import { pairOf, sealedRemote } from "./sealed-remote.js";
import { standInRemote } from "./stand-in-remote.js";

const HUB = "c".repeat(16), ON = "claude/psv/online", MODE = "claude/psv/mode";
const ASK = (id, more = {}) => ({ id, at: "office", kind: "approval", app: "claude-code", tool: "Bash", origin: { terminal: "t1", pid: 7, cwd: "/w/secret-shop", session: "s-hidden" }, runs: [{ label: "command", text: `rm ${id}` }], says: "", more: [], rules: [],
  cut: false, choices: ["allow", "deny", "deny_note"], questions: [], until: Date.now() + 120_000, ...more });
const session = (more = {}) => ({ id: "s-hidden", agent: "claude", cwd: "/w/secret-shop", client: "cli", state: "idle", summary: "Done.", items: [{ k: "you", t: "go" }], can: { approval: true, questions: true, reply: true, stop: true, photo: true }, ...more });

async function setup(t, { office = true, pairs = [pairOf()], broker = {}, dir = folder(t), mode = "sofa" } = {}) {
  const b = await fakeBroker(t, broker), all = []; fs.mkdirSync(dir, { recursive: true });
  const spy = new Mqtt({ broker: { host: "127.0.0.1", port: b.port, tls: false }, topics: ["#"] }); spy.on("message", (x, y) => all.push([x, Buffer.from(y)])); await new Promise((ok) => spy.on("ready", ok)); t.after(() => spy.end());
  const r = new Remote({ dir, broker: { host: "127.0.0.1", port: b.port, tls: false }, on: true, pairs, hub: HUB, retryMs: 50 }); r.start(); t.after(() => r.stop());
  const desk = new Desk(); desk.someone = () => office; const places = joinRemote({ desk, remote: r });
  if (office) for (const e of ["open", "moved"]) desk.on(e, (a) => desk.confirm(a.id, "c1"));
  const timer = setInterval(() => desk.tick(), 20); t.after(() => clearInterval(timer));
  const vita = await sealedRemote(t, b.port, pairs[0], { hub: HUB, mode });
  await until("the remote", () => r.state.online);
  const put = (id, more = {}) => { const got = []; desk.put(ASK(id, more), async (a) => { got.push(a); return true; }); return got; };
  return { b, r, desk, places, vita, all, put, dir, at: () => desk.list().map((a) => `${a.id}@${a.at}`), shown: (n = 1) => until(`${n} at the remote`, () => vita.requests().length === n && (vita.requests()[0] ?? true)) };
}

test("asked, answered, shown and written to as before", async (t) => {
  const { r, vita, places, put, shown, at } = await setup(t), got = put("a"), said = []; r.on("reply", (s, m) => said.push([s, m.id, m.text, m.photo?.length]));
  const q = await shown(); assert.equal(q.title, "rm a"); assert.deepEqual(r.state.by, { pid: vita.pair.pid, name: "Remote 1" });
  await vita.answer(q, { choice: "deny_note", note: "no" }); await shown(0); assert.deepEqual(got, [{ choice: "deny_note", note: "no" }]);
  places.session(session(), "s-hidden"); await until("shown", () => vita.sessions["s-hidden"]?.status?.summary === "Done."); assert.deepEqual(vita.sessions["s-hidden"].turn, [{ k: "you", t: "go" }]);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(90_000, 7)]);
  await vita.send("s-hidden", { id: "m1", kind: "text", text: "look", photo: { mime: "image/jpeg", data: jpeg.toString("base64") } }); await until("said", () => said.length); assert.deepEqual(said, [["s-hidden", "m1", "look", jpeg.length]]);
  r.replyState("s-hidden", "m1", "delivered"); await until("told", () => vita.sessions["s-hidden"].replies.length); assert.deepEqual(vita.sessions["s-hidden"].replies, [{ id: "m1", state: "delivered" }]);
  put("b"); await shown(); await vita.setMode("desk"); await until("office", () => at()[0] === "b@office"); await vita.setMode("sofa"); await shown();
  places.session(null, "s-hidden"); await until("gone", () => !vita.sessions["s-hidden"]?.status);
});

test("the broker keeps nothing, and whoever listens learns no name and no word", async (t) => {
  const { b, vita, places, put, shown, all } = await setup(t); places.session(session(), "s-hidden"); put("a"); const q = await shown(); await vita.answer(q, { choice: "allow" }); await shown(0);
  assert.deepEqual(b.retained, {}); assert.ok(all.length > 6);
  const seen = Buffer.concat(all.flatMap(([x, y]) => [Buffer.from(x), y])).toString("latin1");
  for (const word of ["s-hidden", "secret-shop", "rm a", "allow", "sofa", "claude", "Remote 1"]) assert.ok(!seen.includes(word), word);
  assert.ok(!all.some(([x]) => !x.startsWith("remote/")));
});

test("somebody else at the broker cannot answer, repeat an answer, or come online", async (t) => {
  const { b, r, put, shown, vita, all } = await setup(t), got = put("a"), q = await shown();
  b.publish(`claude/session/s-hidden/response/${q.rid}`, JSON.stringify({ rid: q.rid, choice: "allow" })); b.publish(ON, "1"); b.publish(MODE, "sofa");
  await wait(80); assert.deepEqual(got, []);
  await vita.answer(q, { choice: "deny" }); await shown(0); const old = all.filter(([x]) => x.endsWith("/r")); const more = put("b"); await shown();
  for (const [x, y] of old) b.publish(x, y);
  await wait(80); assert.deepEqual([got, more, r.state.online], [[{ choice: "deny" }], [], true]);
});

test("back after a break it is asked again, with a new number and the time that is left", async (t) => {
  const { vita, at, put, shown } = await setup(t, { office: false }), got = put("a", { until: Date.now() + 60_000 }), q = await shown();
  await vita.hello(); const next = await until("asked anew", () => vita.requests()[0]?.rid !== q.rid && vita.requests()[0]);
  assert.deepEqual(at(), ["a@remote"], "it did not go to the computer in between"); assert.ok(next.timeout_s <= 55);
  await vita.answer(q, { choice: "allow" }); await wait(50); assert.deepEqual(got, []);
  await vita.answer(next, { choice: "allow" }); await until("answered", () => got.length); assert.deepEqual(got, [{ choice: "allow" }]);
});

test("gone is offline; a false one changes nothing", async (t) => {
  const { b, r, vita, put, at, shown, desk } = await setup(t); put("a"); await shown(); let moved = 0; desk.on("moved", () => { moved++; });
  b.publish(`remote/${vita.pair.far}/gone`, ""); await until("asked", () => vita.times.length === 2); await wait(1200); assert.deepEqual([moved, r.state.online, at()], [0, true, ["a@remote"]]); await shown();
  vita.link.socket.destroy(); await until("offline", () => !r.state.online); await until("office", () => at()[0] === "a@office"); assert.equal(r.state.by, null);
  assert.deepEqual(b.wills.filter(([x]) => x === `remote/${HUB}/gone`), [[`remote/${HUB}/gone`, "", false]]);
});

test("the hub's break: the remote hears of it, and is called when it is back", async (t) => {
  const { b, r, vita, places } = await setup(t); places.session(session(), "s-hidden"); await until("shown", () => vita.sessions["s-hidden"]);
  for (const s of b.sockets) if (s.will?.topic === `remote/${HUB}/gone`) s.destroy();
  await until("away", () => vita.away); await until("here", () => r.state.online); await until("shown", () => vita.sessions["s-hidden"]?.status); assert.equal(vita.times.length, 2);
  r.stop(); await until("said goodbye", () => vita.away);
});

test("an open remote is no longer heard, and what was left for it is taken away once", async (t) => {
  const dir = folder(t), mine = "claude/session/s-old/request/0123456789ab"; fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "remote.json"), JSON.stringify({ requests: [mine], shown: ["s-old"] }));
  const other = { "claude/session/s9/status": "{}" };
  const { b, r, put, vita, shown } = await setup(t, { dir, broker: { retained: { ...other, [mine]: "{}", "claude/session/s-old/status": "{}", "claude/session/s-old/turn": "{}" } } });
  await until("tidy", () => Object.keys(b.retained).length === 1); assert.deepEqual(Object.keys(b.retained), Object.keys(other));
  const old = await standInRemote(t, b.port); put("a"); await shown(); assert.deepEqual(old.requests(), []); assert.equal(r.state.by.pid, vita.pair.pid);
  const n = b.published.filter(([x]) => x.startsWith("claude/session/s-old")).length; for (const s of b.sockets) if (s.will?.topic === `remote/${HUB}/gone`) s.destroy();
  await until("back", () => vita.times.length === 2); await wait(50); assert.equal(b.published.filter(([x]) => x.startsWith("claude/session/s-old")).length, n);
});

test("a broker that drops messages is said to, also when paired", async (t) => {
  const b = await fakeBroker(t, { drop: true }), dir = folder(t); fs.mkdirSync(dir);
  const r = new Remote({ dir, broker: { host: "127.0.0.1", port: b.port, tls: false }, on: true, pairs: [pairOf()], hub: HUB, retryMs: 5000, checkMs: 100 }); r.start(); t.after(() => r.stop());
  await until("said", () => r.state.why === "not-allowed");
});
