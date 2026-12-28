// The connection to a broker, on a stand-in.
import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { Mqtt } from "../src/remote/mqtt.js";
import { fakeBroker } from "./fake-broker.js";
import { until, wait } from "./hubs.js";

function join(t, port, more = {}, broker = {}) {
  const m = new Mqtt({ broker: { host: "127.0.0.1", port, tls: false, ...broker }, topics: ["a/+", "b"], ...more });
  m.got = []; m.ended = [];
  m.on("message", (topic, body, retained) => m.got.push([topic, String(body), retained]));
  m.on("ready", () => { m.ready = true; }); m.on("end", (why) => m.ended.push(why)); t.after(() => m.end());
  return m;
}
test("a message is published once the broker has it", async (t) => {
  const b = await fakeBroker(t), m = join(t, b.port);
  assert.equal(await m.publish("x", "early"), false, "not joined yet");
  await until("ready", () => m.ready);
  assert.equal(await m.publish("x/1", "hello"), true);
  assert.equal(await m.publish("x/2", Buffer.from("kept"), { retain: true }), true);
  assert.equal(await m.publish("x/2", "", { retain: true }), true);
  assert.deepEqual(b.published, [["x/1", "hello", false], ["x/2", "kept", true], ["x/2", "", true]]);
  const long = "界".repeat(60_000); assert.equal(await m.publish("x/3", long), true); assert.equal(b.published.at(-1)[1], long);
});
test("without the broker's word it is not published", async (t) => {
  const b = await fakeBroker(t, { ack: false }), m = join(t, b.port, { answerMs: 150 });
  await until("ready", () => m.ready);
  assert.equal(await m.publish("x", "1"), false, "no word in time");
  const p = m.publish("x", "2"); b.cut(); assert.equal(await p, false); await until("end", () => m.ended.length); assert.deepEqual(m.ended, ["broken"]);
  assert.equal(await m.publish("x", "3"), false);
});
test("messages come whole, in pieces or many at once, and are acknowledged", async (t) => {
  for (const pieces of [false, true]) {
    const b = await fakeBroker(t, { retained: { "a/1": "old" }, pieces }), m = join(t, b.port);
    await until("the retained one", () => m.got.length === 1); assert.deepEqual(m.got[0], ["a/1", "old", true]);
    b.publish("a/2", "x".repeat(300), 1); b.publish("b", "two", 1); b.publish("a/3", "", 0); b.publish("c", "not asked for", 1);
    await until("all", () => m.got.length === 4); assert.deepEqual(m.got.slice(1), [["a/2", "x".repeat(300), false], ["b", "two", false], ["a/3", "", false]]);
    await until("acks", () => b.acks === 2);
  }
});
test("login and last will", async (t) => {
  const b = await fakeBroker(t, { login: "me:p w" }), m = join(t, b.port, { will: { topic: "w", body: "0" } }, { user: "me", password: "p w" });
  await until("ready", () => m.ready); assert.deepEqual([b.logins, b.wills], [["me:p w"], [["w", "0", true]]]);
  b.cut(); await until("the will", () => String(b.retained.w) === "0");
  const again = join(t, b.port, { will: { topic: "w2", body: "0" } }, { user: "me", password: "p w" });
  await until("ready", () => again.ready); again.end(); await wait(100); assert.equal(b.retained.w2, undefined, "a farewell leaves no will");
  const wrong = join(t, b.port, {}, { user: "me", password: "x" }); await until("refused", () => wrong.ended.length); assert.deepEqual(wrong.ended, ["login"]);
});
test("why it ended", async (t) => {
  const closed = await fakeBroker(t); await closed.close();
  const none = join(t, closed.port); await until("no broker", () => none.ended.length); assert.deepEqual(none.ended, ["address"]);
  const name = join(t, 1883, {}, { host: "no-such-host.invalid" }); await until("no host", () => name.ended.length, 10_000); assert.deepEqual(name.ended, ["address"]);
  const b = await fakeBroker(t, { refuse: ["b"] }), m = join(t, b.port); await until("refused", () => m.ended.length); assert.deepEqual([m.ended, m.ready], [["not-allowed"], false]);
  const silent = net.createServer(() => {}); await new Promise((r) => silent.listen(0, "127.0.0.1", r)); t.after(() => silent.close());
  const s = join(t, silent.address().port, { answerMs: 150 }); await until("silence", () => s.ended.length); assert.deepEqual(s.ended, ["no-answer"]); 
});
test("a packet too long to be ours ends it", async (t) => {
  const server = net.createServer((s) => { s.on("error", () => {}); s.once("data", () => s.write(Buffer.from([0x30, 0xff, 0xff, 0xff, 0x7f]))); });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); t.after(() => server.close());
  const m = join(t, server.address().port); await until("end", () => m.ended.length); assert.deepEqual(m.ended, ["broken"]);
});
