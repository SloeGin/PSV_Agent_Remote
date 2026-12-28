// Handing the remote control to the hub, step by step, and back.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { remoteOff, remoteOn } from "../src/take-over.js";

const OLD = JSON.stringify({ hooks: { Stop: [{ matcher: "", hooks: [{ type: "command", command: "say done" }] }] } });
function setup(t, { reached = "ok", fails = () => false, view = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "to-")), file = path.join(home, "settings.json"), log = []; t.after(() => fs.rmSync(home, { recursive: true, force: true })); fs.writeFileSync(file, OLD);
  const now = () => fs.readFileSync(file, "utf8");
  const client = { testRemote: async () => reached, remote: async () => ({ private: true, agreed: false, ...view }), setRemote: async (c) => { log.push([JSON.stringify(c), now().includes("listen") ? "new" : "old"]); return fails(c) ? { ok: false, why: "x" } : { ok: true }; } };
  return { client, at: { file, dir: path.join(home, "hub"), source: path.join(import.meta.dirname, "..") }, now, log, file };
}
test("on: the settings change before the hub has the remote; off: after", async (t) => {
  const { client, at, now, log } = setup(t); assert.deepEqual(await remoteOn(client, at, { broker: { host: "h" }, paired: true }), { ok: true });
  assert.deepEqual(log, [['{"broker":{"host":"h"},"on":false}', "old"], ['{"on":true,"paired":true}', "new"]]); assert.ok(now().includes("listen"));
  log.length = 0; assert.deepEqual(await remoteOff(client, at), { ok: true }); assert.deepEqual(log, [['{"on":false}', "new"]]); assert.ok(!now().includes("listen") && now().includes("claude.sh"));
});
test("on: a step that fails leaves everything as it was", async (t) => {
  for (const [opts, why, steps] of [[{ reached: "unreachable" }, "unreachable", 0], [{ fails: (c) => c.on === false }, "x", 1], [{ view: { private: false } }, "unpaired", 1], [{ fails: (c) => c.on === true }, "x", 2]]) {
    const { client, at, now, log } = setup(t, opts); assert.equal((await remoteOn(client, at, {})).why, why); assert.equal(now(), OLD); assert.equal(log.length, steps);
  }
  const x = setup(t); fs.writeFileSync(x.file, "{ oh"); const r = await remoteOn(x.client, x.at, {}); assert.equal(r.why, "settings"); assert.match(r.detail, /not as expected/); assert.equal(x.now(), "{ oh");
});
test("off: the settings cannot be written: the hub keeps the remote", async (t) => {
  const { client, at, file, log } = setup(t); await remoteOn(client, at, {}); fs.writeFileSync(file, "{ oh"); log.length = 0; assert.equal((await remoteOff(client, at)).why, "settings"); assert.deepEqual(log.map(([c]) => c), ['{"on":false}', '{"on":true}']);
});
