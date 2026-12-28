// Several paired remotes, one of which holds the place; and what a client may do with them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HubClient } from "../src/client.js";
import { Pairs } from "../src/remote/index.js";
import { loadSettings, saveSettings } from "../src/settings.js";
import { fakeBroker } from "./fake-broker.js";
import { bash, folder, post, run, until, wait } from "./hubs.js";
import { digits, scan } from "./pairing-remote.js";
import { pairOf, sealedRemote } from "./sealed-remote.js";
import { standInRemote } from "./stand-in-remote.js";

/** A hub as a program with these remotes paired, and an office at it that shows everything. */
async function setup(t, { n = 2, office = true } = {}) {
  const b = await fakeBroker(t), dir = folder(t); fs.mkdirSync(dir, { recursive: true });
  const pairs = new Pairs(dir), all = [1, 2].slice(0, n).map((i) => pairOf(i)); for (const p of all) pairs.add(p);
  fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify({ host: "127.0.0.1", port: b.port, tls: false })); saveSettings(dir, { remote: true, paired: n > 0, unpaired: JSON.stringify(["127.0.0.1", b.port, false]) });
  const child = run(t, dir, { AGENT_REMOTE_NAME: "Studio", AGENT_REMOTE_SEARCH_PORT: "0" });
  const client = async (name, shows = true) => { const c = new HubClient({ dir, name, shows }); c.list = []; c.steps = []; c.on("asks", (a) => { c.list = a; if (shows) for (const x of a) if (x.at === "office") c.confirm(x.id); }); c.on("pairing", (s) => c.steps.push(s)); t.after(() => c.close()); c.connect(); await until("the hub", () => c.state === "up", 9000); return c; };
  const c = await client("office", office), hub = new Pairs(dir).hub, join = (i, more = {}) => sealedRemote(t, b.port, all[i], { hub, ...more });
  if (n) await until("joined", async () => (await c.remote()).state.broker === "up");
  return { b, dir, c, child, client, all, join, hub, view: () => c.remote(), on: (what, f) => until(what, async () => f(await c.remote())), log: () => fs.readFileSync(path.join(dir, "hub.log"), "utf8") };
}
const here = (v) => v.remotes.filter((r) => r.here).map((r) => r.name);

test("the second one is told who is there, and asked nothing; it gets the place when that one leaves", async (t) => {
  const { c, dir, join, on } = await setup(t), a = await join(0); await on("first", (v) => here(v)[0] === "Remote 1"); const b = await join(1); await until("busy", () => b.busy); assert.equal(b.busy, "Remote 1");
  const h = post(dir, bash("ls")); await until("asked", () => a.requests().length); assert.equal(b.requests().length, 0); await b.setMode("desk"); await wait(50); assert.equal((await c.remote()).state.mode, "sofa");
  await a.leave(); await on("second", (v) => here(v)[0] === "Remote 2"); assert.equal(b.busy, null); h.abort();
});
test("handed over: what is asked goes along, without a stop at the office", async (t) => {
  const { c, dir, join, on, all } = await setup(t), a = await join(0); await on("first", (v) => here(v).length); const b = await join(1); await until("busy", () => b.busy);
  const h = post(dir, bash("ls")); const q = await until("asked", () => a.requests()[0]); const seen = []; c.on("asks", (x) => seen.push(...x.map((y) => y.at)));
  assert.equal(await c.giveRemote(all[1].pid), true); const next = await until("asked there", () => b.requests()[0]); await until("told", () => a.busy === "Remote 2"); assert.ok(!seen.includes("office"));
  await a.answer(q, { choice: "allow" }); await wait(50); assert.equal(h.text.trim(), ""); await b.answer(next, { choice: "allow" }); await h.closed; assert.match(h.text, /allow/); assert.equal(await c.giveRemote("0".repeat(16)), false);
});
test("handed over with nothing to show: the new one is told that the place is its own", async (t) => {
  const { c, join, on, all } = await setup(t), a = await join(0); await on("first", (v) => here(v).length); const b = await join(1); await until("busy", () => b.busy);
  assert.equal(await c.giveRemote(all[1].pid), true); await until("the old one", () => a.busy === "Remote 2"); await until("the new one", () => b.busy === null);
});
test("a removed one is told, and is nobody afterwards; without any, the open one does not come back", async (t) => {
  const { b, c, dir, join, on, all } = await setup(t, { n: 1 }), a = await join(0); await on("here", (v) => here(v).length); const h = post(dir, bash("ls")); await until("asked", () => a.requests().length);
  await c.removeRemote(all[0].pid); await until("told", () => a.removed); await until("at the office", () => c.list[0]?.at === "office"); assert.deepEqual((await c.remote()).remotes, []);
  const n = a.times.length; await a.hello(); await wait(80); assert.equal(a.times.length, n); assert.deepEqual(new Pairs(dir).list(), []);
  const old = await standInRemote(t, b.port); await wait(150); const v = await c.remote(); assert.deepEqual([v.paired, v.state.online, old.requests()], [true, false, []]); h.abort();
  assert.deepEqual(await c.setRemote({ unpaired: true }), { ok: true }); assert.equal((await c.remote()).paired, true);
});
test("paired by the office: from the open one to the paired one, only the asking window hears of it, and it lasts", async (t) => {
  const { b, c, dir, client, on, view, log, child } = await setup(t, { n: 0 }), other = await client("editor", false); await on("open", (v) => v.state.on && v.state.broker === "up"); assert.equal((await view()).paired, false);
  const old = await standInRemote(t, b.port); await on("online", (v) => v.state.online); const got = await c.pairStart(); assert.equal(got.ok, true); assert.ok(got.until > Date.now());
  const v = await scan(t, got.code); await until("asked", () => c.steps.at(-1)?.step === "asked"); assert.equal(c.steps.at(-1).check, v.check); await c.pairAccept(true); await until("done", () => c.steps.at(-1).step === "done"); assert.deepEqual(other.steps, []);
  const me = await sealedRemote(t, b.port, { pid: v.offer.pid, key: v.keys.line, far: "9f".repeat(8) }, { hub: v.offer.hub }); await on("here", (x) => here(x)[0] === "PS Vita"); assert.equal(v.offer.n, "Studio");
  const h = post(dir, bash("ls")); await until("asked", () => me.requests().length); assert.deepEqual(old.requests(), []); h.abort(); assert.equal(loadSettings(dir).paired, true);
  for (const secret of [got.code, v.code.s, v.keys.line.toString("base64"), v.check]) assert.ok(!log().includes(secret));
  child.kill("SIGTERM"); await until("over", () => c.state === "down"); run(t, dir, { AGENT_REMOTE_NAME: "Studio" }); await until("again", () => c.state === "up", 9000); await on("here again", (x) => here(x)[0] === "PS Vita");
  await c.renameRemote(v.offer.pid, "Mine"); await on("renamed", (x) => here(x)[0] === "Mine" && x.state.by.name === "Mine");
});
test("by digits through the client; a window that goes ends its pairing; one at a time", async (t) => {
  const { c, client } = await setup(t, { n: 0 }), other = await client("second"); const first = await other.pairStart(); assert.ok(first.ok); const got = await c.pairStart(); assert.ok(got.ok); await until("the first is over", () => other.steps.at(-1)?.step === "over");
  assert.ok(got.near); const v = digits(t, got.near); await until("digits", () => v.digits); await wait(30); assert.equal(await other.pairDigits(v.digits), "over", "not its pairing"); assert.equal(await c.pairDigits(v.digits), "ok"); await until("asked", () => c.steps.at(-1).step === "asked"); c.close(); await until("let go", () => v.ended);
});
test("no pairing while the hub does not have the remote, or its broker cannot be reached", async (t) => {
  const { c, b } = await setup(t, { n: 0 }); await b.close(); assert.deepEqual(await c.pairStart(), { ok: false, why: "address" }); await c.setRemote({ on: false }); assert.deepEqual(await c.pairStart(), { ok: false, why: "off" });
});
test("another broker: the remote that is here is told first, and goes along", async (t) => {
  const { c, join, on, all, hub } = await setup(t, { n: 1 }), a = await join(0); await on("here", (v) => here(v).length); const two = await fakeBroker(t), to = { host: "127.0.0.1", port: two.port, tls: false };
  const done = c.setRemote({ broker: to }); await until("told", () => a.broker); assert.deepEqual([a.broker.b.p, a.broker.b.t], [two.port, 0]); assert.equal((await c.remote()).broker.port !== two.port, true, "the old one is kept until it has it"); a.say("broker", "ok"); assert.deepEqual(await done, { ok: true, along: true });
  await sealedRemote(t, two.port, all[0], { hub }); await on("here", (v) => here(v).length); const third = await fakeBroker(t); assert.deepEqual(await c.setRemote({ broker: { ...to, port: third.port } }), { ok: true, along: false });
});
test("who means to pair need not agree to an open one", async (t) => {
  const { c, dir } = await setup(t, { n: 0 }), far = { host: "192.0.2.1", port: 1883, tls: false }; await c.setRemote({ on: false });
  assert.deepEqual(await c.setRemote({ broker: far, on: true }), { ok: false, why: "unpaired" }); assert.deepEqual(await c.setRemote({ broker: far, on: true, paired: true }), { ok: true }); assert.equal(loadSettings(dir).paired, true);
});
