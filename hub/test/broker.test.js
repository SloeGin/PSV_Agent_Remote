// Which broker the remote is reached through.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkBroker, isPrivate, loadBroker, saveBroker, tryBroker } from "../src/remote/broker.js";
import { fakeBroker } from "./fake-broker.js";
import { folder } from "./hubs.js";

const plain = (more = {}) => ({ host: "10.0.0.2", port: 1883, tls: false, ...more });
function place(t) { const dir = folder(t); fs.mkdirSync(dir); return { dir, own: path.join(dir, "broker.json") }; }

test("kept for this person only", (t) => {
  const { dir, own } = place(t); assert.deepEqual(loadBroker(dir), { broker: null }); const b = plain({ host: "pi.local", user: "me", password: "secret" });
  saveBroker(dir, b); assert.deepEqual(loadBroker(dir), { broker: b }); assert.equal(fs.statSync(own).mode & 0o777, 0o600); assert.deepEqual(fs.readdirSync(dir), ["broker.json"]);
});
test("a file nobody can read is no broker, and is left as it is", (t) => {
  const { dir, own } = place(t);
  for (const bad of ["{", "null", '{"host":"a b","port":1}']) { fs.writeFileSync(own, bad); assert.deepEqual(loadBroker(dir), { broker: null }); assert.equal(fs.readFileSync(own, "utf8"), bad); }
});
test("what is secret and not typed again is kept for the same place and name only", (t) => {
  const { dir } = place(t), now = () => loadBroker(dir).broker;
  saveBroker(dir, plain({ user: "me", password: "secret" }));
  saveBroker(dir, plain({ user: "me", tls: {} })); assert.equal(now().password, "secret");
  for (const other of [{ host: "10.0.0.3" }, { port: 1884 }, { user: "you" }]) {
    saveBroker(dir, plain({ user: "me", password: "secret" })); saveBroker(dir, plain({ user: "me", ...other })); assert.equal(now().password, undefined, JSON.stringify(other));
  }
  saveBroker(dir, plain({ user: "me", password: "secret" })); saveBroker(dir, plain({ user: "me", password: "" })); assert.equal(now().password, undefined, "taken away");
  const psk = (key) => plain({ tls: { psk: { identity: "psv", ...(key && { key }) } } });
  saveBroker(dir, psk("00".repeat(16))); saveBroker(dir, psk()); assert.equal(now().tls.psk.key, "00".repeat(16));
});
test("which field is wrong", () => {
  assert.equal(checkBroker(plain()), null); assert.equal(checkBroker(plain({ host: "::1", user: "a", password: "b" })), null);
  for (const [more, field] of [[{ host: "" }, "host"], [{ host: "a b" }, "host"], [{ host: "mqtt://x" }, "host"], [{ port: 0 }, "port"], [{ port: 70000 }, "port"], [{ port: "1883" }, "port"], [{ password: "x" }, "user"],
    [{ tls: { ca: "no" } }, "ca"], [{ tls: { psk: { identity: "", key: "00".repeat(16) } } }, "identity"], [{ tls: { psk: { identity: "a:b", key: "00".repeat(16) } } }, "identity"], [{ tls: { psk: { identity: "a", key: "xyz" } } }, "key"], [{ tls: true }, "tls"]])
    assert.equal(checkBroker(plain(more)), field, JSON.stringify(more));
});
test("who else could reach it", () => {
  for (const yes of [{ host: "127.0.0.1" }, { host: "localhost" }, { host: "::1" }, { tls: { psk: { identity: "a", key: "00" } } }, { tls: {}, user: "a", password: "b" }]) assert.equal(isPrivate(plain(yes)), true, JSON.stringify(yes));
  for (const no of [{}, { tls: {} }, { user: "a", password: "b" }, { host: "127.evil.example" }, { host: "localhost.example" }]) assert.equal(isPrivate(plain(no)), false, JSON.stringify(no));
});
test("trying one", async (t) => {
  const b = await fakeBroker(t, { login: "me:x" }), at = { host: "127.0.0.1", port: b.port, tls: false };
  assert.equal(await tryBroker({ ...at, user: "me", password: "x" }), "ok"); assert.deepEqual(b.retained, {}, "it leaves nothing");
  assert.match(b.published[0][0], /^claude\/session\/hub-[0-9a-f]+\/check$/);
  assert.equal(await tryBroker({ ...at }), "login");
  await b.close(); assert.equal(await tryBroker(at), "address");
  const deaf = await fakeBroker(t, { drop: true }); assert.equal(await tryBroker({ ...at, port: deaf.port }, { waitMs: 200 }), "not-allowed", "it says yes and passes nothing on");
});
