// The hub takes the remote over, and lets it go.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { giveBack, install, status, takeOver } from "../src/claude-settings.js";
import { HubClient } from "../src/client.js";
import { fakeBroker } from "./fake-broker.js";
import { bash, folder, run, until } from "./hubs.js";
import { standInRemote } from "./stand-in-remote.js";

/** A line of a program that is gone: python ends with 2 without its file, which blocks Claude. */
const LEFT = { type: "command", command: "/x/.venv/bin/python /x/psv_hook.py", timeout: 5 };
const MINE = { model: "opus", hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "say done" }] }, { matcher: "", hooks: [LEFT] }], SessionStart: [{ matcher: "", hooks: [LEFT, { ...LEFT, command: LEFT.command.replace("hook", "listen") }] }] }, permissions: { allow: ["Bash(ls)"] } };
const text = (x) => `${JSON.stringify(x, null, 4)}\n`;
function setup(t, settings = text(MINE)) { const dir = folder(t), file = path.join(path.dirname(dir), ".claude/settings.json"); fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(path.dirname(file), { recursive: true }); if (settings !== null) fs.writeFileSync(file, settings); return { dir, file, at: { file, dir }, now: () => fs.readFileSync(file, "utf8") }; }

test("taken over and let go: lines whose program is gone go out for good, the person's stay", (t) => {
  const { at, now, dir } = setup(t); assert.equal(status(at), "partly"); takeOver(at); assert.equal(status({ ...at, remote: true }), "on"); const j = JSON.parse(now()); assert.deepEqual([j.model, j.hooks.Stop[0].hooks[0].command, j.permissions.allow[0]], ["opus", "say done", "Bash(ls)"]); assert.ok(!now().includes("psv_"));
  giveBack(at); assert.equal(status({ ...at, remote: false }), "on"); assert.ok(!now().includes("psv_")); assert.deepEqual(fs.readdirSync(dir), []);
  const two = setup(t); install(two.at); assert.equal(status(two.at), "on"); assert.ok(!two.now().includes("psv_"));
});
test("undone: as it was, to the letter; not over what somebody has written since", (t) => {
  for (const s of [text(MINE), "{}", null]) { const { at, file, now } = setup(t, s), undo = takeOver(at); undo(); assert.equal(fs.existsSync(file) ? now() : null, s); }
  const { at, now, file } = setup(t), undo = takeOver(at); fs.writeFileSync(file, now().replace("opus", "haiku")); undo(); assert.ok(now().includes("haiku"));
  const bad = setup(t, "{ oh"); assert.throws(() => takeOver(bad.at), /not as expected/); assert.equal(bad.now(), "{ oh");
});

/** A hub as a program, with a client. */
async function hub(t, { settings = "{}", env = {} } = {}) {
  const x = setup(t, settings), b = await fakeBroker(t); run(t, x.dir, env);
  const c = new HubClient({ dir: x.dir, name: "test" }); t.after(() => c.close()); let changes = 0; c.on("remote_changed", () => { changes++; }); c.connect(); await until("the hub", () => c.state === "up", 9000);
  return { ...x, b, c, broker: { host: "127.0.0.1", port: b.port, tls: false }, on: (what, f) => until(what, async () => f(await c.remote())), changes: () => changes };
}
test("the hub: tested, saved, on and off; no secret comes back", async (t) => {
  const { c, broker, b, dir, on, changes } = await hub(t); assert.deepEqual([(await c.remote()).broker, await c.testRemote()], [null, "no-broker"]); assert.deepEqual(await c.setRemote({ on: true }), { ok: false, why: "no-broker" }); assert.equal(await c.testRemote(broker), "ok"); assert.equal(await c.testRemote({ ...broker, port: 1 }), "address"); assert.equal(await c.testRemote({ ...broker, host: "" }), "bad-host");
  assert.deepEqual(await c.setRemote({ broker: { ...broker, user: "me", password: "S3cret" }, on: true }), { ok: true }); await on("up", (v) => v.state.broker === "up" && v.state.on); const v = await c.remote(); assert.ok(!JSON.stringify(v).includes("S3cret")); assert.deepEqual([v.broker, v.private, v.on], [{ ...broker, user: "me", password: true }, true, true]); assert.ok(b.topics.includes("claude/session/+/reply")); assert.ok(changes() > 0);
  assert.equal(fs.statSync(path.join(dir, "broker.json")).mode & 0o777, 0o600); assert.ok(!fs.readFileSync(path.join(dir, "hub.log"), "utf8").includes("S3cret")); assert.deepEqual(await c.setRemote({ on: false }), { ok: true }); await on("off", (x) => !x.state.on && !x.on);
});
test("a broker that others can write to needs a yes, once, for that broker", async (t) => {
  const { c } = await hub(t), far = { host: "192.0.2.1", port: 1883, tls: false }; assert.deepEqual(await c.setRemote({ broker: far, on: true }), { ok: false, why: "unpaired" }); assert.equal((await c.remote()).broker, null, "nothing is kept"); assert.deepEqual(await c.setRemote({ broker: far, on: true, unpaired: true }), { ok: true }); await c.setRemote({ on: false }); assert.deepEqual(await c.setRemote({ on: true }), { ok: true }); assert.deepEqual(await c.setRemote({ broker: { ...far, host: "192.0.2.2" } }), { ok: false, why: "unpaired" });
});
test("while the hub has not the remote, one that is there does not count: asks go to the office", async (t) => {
  const { c, broker, dir, on, b } = await hub(t); await standInRemote(t, broker.port); await c.setRemote({ broker, on: true }); await on("there", (v) => v.state.online); await c.setRemote({ on: false }); await on("off", (v) => !v.state.on && !v.state.online); await until("nobody of ours at the broker", () => b.sockets.size === 1);
  let asks = []; c.on("asks", (a) => { asks = a; }); const { hook } = await import("./hooks.js"), h = hook(t, dir, bash("ls")); await until("at the office", () => asks[0]?.at === "office"); h.kill("SIGTERM");
});
test("another broker: what is known of the sessions is shown there", async (t) => {
  const { c, broker, dir, on } = await hub(t), v1 = await standInRemote(t, broker.port), two = await fakeBroker(t), v2 = await standInRemote(t, two.port); await c.setRemote({ broker, on: true }); await on("up", (v) => v.state.broker === "up"); const { hook, event } = await import("./hooks.js"); await hook(t, dir, event("SessionStart"), { how: "event" }).done; await until("shown", () => v1.sessions.s?.status);
  await c.setRemote({ broker: { ...broker, port: two.port } }); await until("shown there", () => v2.sessions.s?.status); await until("gone here", () => !v1.sessions.s?.status); await c.setRemote({ on: false }); await until("gone there", () => !v2.sessions.s?.status);
});
