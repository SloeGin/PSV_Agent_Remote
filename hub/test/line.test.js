// The sealed line between hub and remote: what gets through, and what does not.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import test from "node:test";
import { Line, topics } from "../src/remote/line.js";
import { vectors } from "./vectors.mjs";

const pid = "0123456789abcdef", key = crypto.randomBytes(32), T = topics(pid);
/** A hub and a remote that have said hello. */
function pair() {
  const hub = new Line({ pid, key, side: "hub" }), remote = new Line({ pid, key, side: "remote" });
  assert.deepEqual(hub.open(T.r, remote.hello()), { hello: true });
  assert.ok(remote.open(T.h, hub.welcome()).welcome);
  hub.open(T.r, remote.seal("mode", "sofa"));
  return { hub, remote };
}
const text = (m) => m?.message && [m.message.topic, String(m.message.body)];

test("the topics of a pairing", () => {
  assert.deepEqual(T, { r: `remote/${pid}/r`, h: `remote/${pid}/h`, rGone: `remote/${pid}/r/gone`, hGone: `remote/${pid}/h/gone` });
});

test("both sides talk, and the remote learns the hub's time", () => {
  const hub = new Line({ pid, key, side: "hub", now: () => 1_800_000_000_500 }), remote = new Line({ pid, key, side: "remote" });
  assert.equal(hub.up, false);
  hub.open(T.r, remote.hello());
  assert.deepEqual(remote.open(T.h, hub.welcome()), { welcome: { time: 1_800_000_000 } });
  assert.equal(remote.up, true);
  assert.equal(hub.up, false, "not before the remote has shown that it has the keys");
  assert.deepEqual(text(hub.open(T.r, remote.seal("mode", "sofa"))), ["mode", "sofa"]);
  assert.equal(hub.up, true);
  assert.deepEqual(text(remote.open(T.h, hub.seal("session/a/status", "{\"é\":1}"))), ["session/a/status", "{\"é\":1}"]);
});

test("nothing that was changed gets through", () => {
  const { hub, remote } = pair(), m = remote.seal("session/a/response/b", "{\"choice\":\"allow\"}");
  for (let i = 0; i < m.length; i++) { const x = Buffer.from(m); x[i] ^= 1; assert.equal(hub.open(T.r, x), null, `byte ${i}`); }
  for (let n = 0; n < m.length; n++) assert.equal(hub.open(T.r, m.subarray(0, n)), null, `${n} bytes`);
  assert.deepEqual(text(hub.open(T.r, m)), ["session/a/response/b", "{\"choice\":\"allow\"}"], "the right one still does");
});

test("a message counts once, in its direction, and only in its connection", () => {
  const { hub, remote } = pair(), a = remote.seal("x", "1"), b = remote.seal("x", "2");
  assert.ok(hub.open(T.r, b));
  assert.equal(hub.open(T.r, b), null, "again");
  assert.equal(hub.open(T.r, a), null, "an earlier one after a later one");
  const c = remote.seal("x", "3");
  assert.equal(remote.open(T.h, c), null, "sent back");
  assert.equal(hub.open(T.h, c), null, "on the other topic");
  hub.open(T.r, remote.hello()); remote.open(T.h, hub.welcome()); assert.ok(hub.open(T.r, remote.seal("mode", "sofa")));
  assert.equal(hub.open(T.r, c), null, "from the connection before");
});

test("a hello that is repeated takes nothing away", () => {
  const hub = new Line({ pid, key, side: "hub" }), remote = new Line({ pid, key, side: "remote" }), old = remote.hello();
  hub.open(T.r, old); remote.open(T.h, hub.welcome()); hub.open(T.r, remote.seal("mode", "sofa"));
  assert.deepEqual(hub.open(T.r, old), { hello: true });
  const w = hub.welcome();
  assert.equal(remote.open(T.h, w), null, "it did not ask");
  assert.deepEqual(text(hub.open(T.r, remote.seal("x", "1"))), ["x", "1"]);
  assert.deepEqual(text(remote.open(T.h, hub.seal("y", "2"))), ["y", "2"]);
});

test("a hello or a welcome of somebody without the key is nothing", () => {
  const hub = new Line({ pid, key, side: "hub" }), remote = new Line({ pid, key, side: "remote" });
  const other = { pid, key: crypto.randomBytes(32) }, thief = new Line({ ...other, side: "remote" }), false_ = new Line({ ...other, side: "hub" });
  assert.equal(hub.open(T.r, thief.hello()), null);
  hub.open(T.r, remote.hello());
  false_.open(T.r, thief.hello());
  assert.equal(remote.open(T.h, false_.welcome()), null);
  assert.equal(remote.up, false);
});

test("a welcome belongs to the last hello", () => {
  const hub = new Line({ pid, key, side: "hub" }), remote = new Line({ pid, key, side: "remote" });
  hub.open(T.r, remote.hello());
  const w = hub.welcome();
  remote.hello();
  assert.equal(remote.open(T.h, w), null);
});

test("nonces do not repeat, and a large message passes", () => {
  const { hub, remote } = pair(), seen = new Set();
  for (let i = 0; i < 1000; i++) seen.add(remote.seal("x", "").subarray(9, 21).toString("hex"));
  assert.equal(seen.size, 1000);
  const body = crypto.randomBytes(131_072);
  assert.ok(hub.open(T.r, remote.seal("session/a/reply", body)).message.body.equals(body));
  assert.throws(() => new Line({ pid, key, side: "hub" }).seal("x", ""), /not up/);
});

test("the vectors for other remotes are what the code gives", () => {
  assert.deepEqual(JSON.parse(fs.readFileSync(new URL("../../docs/remote-vectors.json", import.meta.url), "utf8")), vectors());
});
