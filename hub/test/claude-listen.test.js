// Messages and stops from the remote for Claude Code: when they are handed over, and what the remote hears of it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ClaudeListen } from "../src/claude-listen.js";
import { savePhoto } from "../src/photos.js";
import { folder, wait } from "./hubs.js";

const FRAME = "Message from the user, sent from their remote control: ";
function setup(more = {}) {
  const state = { s: "idle" }, told = [], sent = [];
  const l = new ClaudeListen({ session: () => (state.s ? { state: state.s } : undefined), savePhoto: () => "/p/a.jpg", sent: (s, w) => sent.push(w), unheardMs: 60, ...more }); l.on("state", (s, id, x) => told.push(`${id} ${x}`));
  const hook = (ok = true) => { const h = { got: [], ended: 0, text: async (x) => { h.got.push(x); return typeof ok === "function" ? ok() : ok; }, end: () => { h.ended++; } }; l.open("s1", h); return h; };
  const say = (id, text = "go", more = {}) => l.reply("s1", { id, kind: "text", text, photo: null, ...more }), be = (s) => { state.s = s; l.changed("s1"); };
  return { l, told, sent, hook, say, be, stop: (id) => l.reply("s1", { id, kind: "stop", text: "", photo: null }), cancel: (id) => l.reply("s1", { id, kind: "cancel", text: "", photo: null }), all: () => told.splice(0) };
}
test("idle: at once, and said only when the hook has it", async () => {
  const { hook, say, all, sent } = setup(); let done; const h = hook(() => new Promise((r) => { done = r; })); say("a"); assert.deepEqual([h.got, all()], [[FRAME + "go"], ["a received"]]);
  done(true); await wait(0); assert.deepEqual([all(), sent], [["a delivered"], ["go"]]); say("b"); assert.deepEqual(all(), ["b received", "b queued"], "the hook has ended"); const next = hook(); await wait(0); assert.deepEqual([next.got.length, all()], [1, ["b delivered"]]);
});
test("working: it waits for the end; a newer one takes its place; it can be taken back", async () => {
  const { hook, say, all, be, cancel } = setup(); be("running"); const h = hook(); say("a"); say("a"); say("b", "two"); assert.deepEqual(all(), ["a received", "a queued", "b received", "a cancelled", "b queued"]);
  cancel("a"); assert.deepEqual(all(), []); be("idle"); await wait(0); assert.deepEqual([h.got, all()], [[FRAME + "two"], ["b delivered"]]);
  be("running"); hook(); say("c"); cancel("c"); all(); be("idle"); await wait(0); assert.deepEqual(all(), []);
});
test("the connection breaks before the hook has it: it waits for the next one", async () => {
  const { l, hook, say, all } = setup(); const bad = hook(false); say("a"); await wait(0); assert.deepEqual(all(), ["a received", "a queued"]); l.closed("s1", bad); const h = hook(); await wait(0); assert.equal(h.got.length, 1); assert.deepEqual(all(), ["a delivered"]);
});
test("nobody listens in an idle session, or it is over: failed, not silence", async () => {
  const a = setup(); a.say("a"); assert.deepEqual(a.all(), ["a received", "a queued"]); await wait(100); assert.deepEqual(a.all(), ["a failed"]);
  const b = setup(); b.be("running"); const h = b.hook(); b.say("a"); b.all(); b.be(null); assert.deepEqual([b.all(), h.ended], [["a failed"], 1]);
  const c = setup(); c.be("running"); c.l.closed("s1", c.hook()); c.say("a"); c.all(); await wait(100); assert.deepEqual(c.all(), [], "it works: no hurry"); c.be("idle"); await wait(100); assert.deepEqual(c.all(), ["a failed"]);
  const d = setup(); d.be("running"); d.say("a"); d.all(); await wait(100); assert.deepEqual(d.all(), ["a failed"], "nobody has ever listened: its end may never be heard of either");
});
test("a second hook of the session ends the first", () => { const { l, hook } = setup(), a = hook(), b = hook(); assert.deepEqual([a.ended, b.ended], [1, 0]); l.closed("s1", a); assert.ok(l.hooks.has("s1")); });
test("stop: for the next tool while it works, nothing when idle; what waits goes", () => {
  const { l, say, stop, all, be } = setup(); stop("x"); assert.deepEqual(all(), ["x received", "x ignored"]); assert.equal(l.takeStop("s1"), null);
  be("running"); say("a"); all(); stop("y"); stop("y"); assert.deepEqual(all(), ["y received", "a cancelled", "y stopping"]); assert.equal(l.takeStop("s1"), "y"); assert.equal(l.takeStop("s1"), null); l.stopped("s1", "y"); assert.deepEqual(all(), ["y stopped"]);
});
test("a photo comes as a file; without it the words do not go", async () => {
  const photo = Buffer.from([0xff, 0xd8, 0xff]), a = setup(), h = a.hook(); a.say("a", "look", { photo }); await wait(0); assert.deepEqual([h.got, a.sent], [[`${FRAME}look\n\n[Photo from the remote control: /p/a.jpg — view it with the Read tool]`], ["look [photo]"]]);
  const b = setup({ savePhoto: () => { throw new Error("full"); } }), g = b.hook(); b.say("a", "look", { photo }); await wait(0); assert.deepEqual([g.got, b.all()], [[], ["a received", "a failed"]]); b.l.reply("s1", { id: "z", kind: "invalid" }); assert.deepEqual(b.all(), ["z failed"]);
});
test("a photo is for its owner alone, and gone after a day", (t) => {
  const dir = folder(t), old = savePhoto(dir, "s/1", "../a", Buffer.from("x")); assert.equal(path.dirname(old), path.join(dir, "photos")); assert.equal(fs.statSync(old).mode & 0o777, 0o600);
  fs.utimesSync(old, 1, 1); const f = savePhoto(dir, "s1", "b", Buffer.from("y")); assert.deepEqual(fs.readdirSync(path.dirname(f)), [path.basename(f)]);
});
