// Pairing: both ways whole, and everything that must not lead to a pair.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import net from "node:net";
import { reachable } from "../src/remote/broker.js";
import { Pairing } from "../src/remote/pairing.js";
import { Pairs } from "../src/remote/pairs.js";
import { fakeBroker } from "./fake-broker.js";
import { folder, until, wait } from "./hubs.js";
import { digits, readCode, scan } from "./pairing-remote.js";

async function setup(t, { lifeMs = 5000, broker = {} } = {}) {
  const b = await fakeBroker(t), dir = folder(t); fs.mkdirSync(dir, { recursive: true });
  const pairs = new Pairs(dir), p = new Pairing({ broker: { host: "127.0.0.1", port: b.port, tls: false, ...broker }, name: "Studio", pairs, lifeMs, searchPort: 0 }), steps = [];
  p.on("change", (x) => steps.push(x)); t.after(() => p.stop());
  const got = await p.start();
  return { b, pairs, p, steps, ...got, last: (step) => until(step, () => steps.at(-1)?.step === step && steps.at(-1)) };
}

test("by the code, the whole way", async (t) => {
  const { b, pairs, p, code, last, until: end } = await setup(t); assert.ok(end > Date.now()); assert.match(code, /^AR1\.[\w-]+$/); assert.ok(code.length < 700);
  const v = await scan(t, code), asked = await last("asked"); await until("a check", () => v.check);
  assert.deepEqual([asked.name, asked.device, asked.check], ["PS Vita", "vita", v.check]); await wait(50); assert.deepEqual([pairs.list(), v.offer], [[], undefined], "nothing before the yes");
  p.accept(true); const done = await last("done"), [pair] = pairs.list();
  assert.deepEqual([pair.pid, pair.name, pair.far], [done.pid, "PS Vita", "9f".repeat(8)]); assert.ok(pairs.get(pair.pid).key.equals(v.keys.line));
  assert.deepEqual([v.offer.pid, v.offer.hub, v.offer.n, v.offer.b.p, v.offer.b.t], [pair.pid, pairs.hub, "Studio", b.port, 0]); assert.ok(Math.abs(v.offer.at - Date.now() / 1000) < 5);
  assert.deepEqual(b.retained, {});
});
test("by six digits, the whole way", async (t) => {
  const { pairs, p, last } = await setup(t), v = digits(t, p.near.port); await until("digits", () => v.digits); await wait(30);
  assert.match(v.digits, /^\d{6}$/); assert.equal(p.digits(` ${v.digits.slice(0, 3)} ${v.digits.slice(3)} `), "ok"); assert.equal((await last("asked")).name, "PS Vita"); assert.deepEqual(pairs.list(), []);
  p.accept(true); await last("done"); assert.ok(pairs.get(pairs.list()[0].pid).key.equals(v.keys.line)); assert.equal(v.offer.n, "Studio");
});
test("a no, and a window that is closed at any step, leave nothing on either side", async (t) => {
  for (const at of ["open", "asked", "no", "yes"]) {
    const { pairs, p, code, last, steps } = await setup(t), v = at === "open" ? null : await scan(t, code, { store: false });
    if (v) await last("asked"); if (at === "yes") { p.accept(true); await until("offered", () => v.offer); }
    if (at === "no") p.accept(false); else p.stop();
    await wait(50); assert.deepEqual(pairs.list(), [], at); if (at !== "yes") assert.equal(v?.offer, undefined); assert.equal(steps.at(-1).step, "over", at);
  }
});
test("the code is for one, once, and for a while", async (t) => {
  const { pairs, p, code, last, steps } = await setup(t); await scan(t, code); await last("asked");
  const second = await scan(t, code, { me: { far: "8e".repeat(8), n: "Other", d: "x" } }); await wait(60); assert.equal(second.check, undefined); assert.equal(steps.filter((s) => s.step === "asked").length, 1);
  p.accept(true); await last("done"); const late = await scan(t, code); await wait(60); assert.equal(late.check, undefined); assert.equal(pairs.list().length, 1);
  const short = await setup(t, { lifeMs: 150 }); const over = await short.last("over"); assert.equal(over.why, "time"); const v = await scan(t, short.code); await wait(60); assert.equal(v.check, undefined);
});
test("without the code's secret, or with another hub's key, there is no pair", async (t) => {
  const { code, steps } = await setup(t); await scan(t, code, { secret: crypto.randomBytes(16) }); await wait(60); assert.ok(!steps.some((s) => s.step === "asked"));
  const v = await scan(t, code, { hubKey: "x" }); await until("refused", () => v.refused); assert.equal(v.check, undefined);
});
test("three wrong tries end it", async (t) => {
  const { p, pairs, last } = await setup(t), v = digits(t, p.near.port); await until("digits", () => v.digits); await wait(30);
  const wrong = v.digits === "000000" ? "000001" : "000000"; assert.equal(p.digits("12"), "wrong", "too short: said, and not counted");
  assert.deepEqual([p.digits(wrong), p.digits(wrong), p.digits(wrong)], ["wrong", "wrong", "over"]); assert.equal((await last("over")).why, "digits"); assert.equal(p.digits(v.digits), "over"); await until("hung up", () => v.ended); assert.deepEqual(pairs.list(), []);
});
test("somebody in between: the digits differ; and an opened word that is not the one given is refused", async (t) => {
  const { p } = await setup(t), other = await setup(t), a = digits(t, p.near.port), b = digits(t, other.p.near.port); await until("both", () => a.digits && b.digits); await wait(30);
  assert.notEqual(a.digits, b.digits); assert.equal(p.digits(b.digits), "wrong");
  const liar = digits(t, p.near.port, { lie: true }); await until("hung up", () => liar.ended);
  if (liar.digits !== a.digits) assert.equal(p.digits(liar.digits), "wrong");
});
test("nobody can draw digits until they fit: a window answers eight times in all, and who shows digits already keeps them", async (t) => {
  const { p, last } = await setup(t), me = digits(t, p.near.port); await until("digits", () => me.digits); await wait(30); const drawn = [];
  for (let i = 0; i < 12; i++) { const v = digits(t, p.near.port, { me: { far: "a".repeat(16), n: "X", d: "vita" } }); await until("an answer", () => v.digits || v.ended); if (v.digits) drawn.push(v.digits); v.socket.destroy(); await wait(10); }
  assert.equal(drawn.length, 7); assert.equal(p.digits(me.digits), "ok"); await last("asked");
});
test("the remote hears that the computer has stored it; not when that failed", async (t) => {
  for (const fails of [false, true]) {
    const { p, pairs, code, last } = await setup(t), v = await scan(t, code); await last("asked"); if (fails) pairs.add = () => { throw new Error("full"); };
    p.accept(true); await last(fails ? "over" : "done"); await wait(60); assert.equal(v.done === true, !fails);
  }
});
test("four may show digits at once, the typed ones choose", async (t) => {
  const { p, last } = await setup(t), all = ["A", "B", "C", "D"].map((n, i) => digits(t, p.near.port, { me: { far: String(i).repeat(16), n, d: "vita" } })); await until("digits", () => all.every((x) => x.digits)); await wait(30);
  const fifth = digits(t, p.near.port); await until("refused", () => fifth.ended); assert.equal(p.digits(all[2].digits), "ok"); assert.equal((await last("asked")).name, "C"); await until("the others are let go", () => all[0].ended && all[3].ended); assert.equal(all[2].ended, false);
});
test("found in the network only while the window is open", async (t) => {
  const { p } = await setup(t), u = dgram.createSocket("udp4"), got = []; t.after(() => u.close()); u.on("message", (m) => got.push(JSON.parse(m)));
  const { searchPort, port } = p.near; u.send("AR?1", searchPort, "127.0.0.1"); u.send("hello", searchPort, "127.0.0.1"); await until("found", () => got.length); await wait(30); assert.deepEqual(got, [{ v: 1, n: "Studio", p: port }]);
  p.stop(); await wait(50); u.send("AR?1", searchPort, "127.0.0.1"); await wait(50); assert.equal(got.length, 1);
  const s = net.connect(port, "127.0.0.1"); await new Promise((ok) => s.on("error", ok));
});
test("junk on the wire ends its connection, not the pairing", async (t) => {
  const { p, last, code } = await setup(t); for (const x of [Buffer.from([255, 255, 255, 255]), Buffer.concat([Buffer.from([0, 0, 0, 2]), Buffer.from("{}")]), Buffer.concat([Buffer.from([0, 0, 0, 32]), crypto.randomBytes(32), Buffer.from([0, 0, 0, 4]), Buffer.from("null")])]) {
    const s = net.connect(p.near.port, "127.0.0.1"); s.on("error", () => {}); s.on("data", () => {}); s.on("connect", () => s.write(x)); await new Promise((ok) => s.on("close", ok)); }
  await scan(t, code); await last("asked");
});
test("a broker on this computer is named by an address that the remote can reach", async (t) => {
  assert.deepEqual(reachable("10.1.2.3"), ["10.1.2.3"]); assert.deepEqual(reachable("broker.example.org"), ["broker.example.org"]);
  const nets = { lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }], en0: [{ family: "IPv6", address: "fe80::1", internal: false }, { family: "IPv4", address: "192.168.1.7", internal: false }], utun3: [{ family: "IPv4", address: "100.64.0.9", internal: false }] };
  for (const h of ["localhost", "127.0.0.1", "::1"]) assert.deepEqual(reachable(h, nets), ["192.168.1.7", "100.64.0.9"]);
  const { code } = await setup(t); const { b } = readCode(code); assert.ok(b.h.every((h) => !h.startsWith("127.")) );
});
test("the login goes into the code, and what cannot be reached says why", async (t) => {
  const b = await fakeBroker(t, { login: "me:pw" }), dir = folder(t); fs.mkdirSync(dir); const of = (user) => new Pairing({ broker: { host: "127.0.0.1", port: b.port, tls: false, ...user }, name: "S", pairs: new Pairs(dir), searchPort: 0 });
  const p = of({ user: "me", password: "pw" }); t.after(() => p.stop()); const { code } = await p.start(); assert.deepEqual([readCode(code).b.u, readCode(code).b.w], ["me", "pw"]);
  await assert.rejects(of({ user: "me", password: "no" }).start(), /login/);
});
