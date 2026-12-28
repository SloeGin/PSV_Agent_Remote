// The remotes that are paired with this computer, on disk.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Pairs } from "../src/remote/pairs.js";
import { folder } from "./hubs.js";

const P = (pid, more = {}) => ({ pid, key: crypto.randomBytes(32), far: "f".repeat(16), name: "PS Vita", device: "vita", since: 1, seen: 1, ...more });
const A = "a".repeat(16), B = "b".repeat(16);

test("kept over a restart, readable by its owner alone, listed without keys", (t) => {
  const dir = folder(t); fs.mkdirSync(dir);
  const p = new Pairs(dir), a = P(A); assert.match(p.hub, /^[0-9a-f]{16}$/); assert.deepEqual(p.list(), []);
  p.add(a); p.add(P(B, { name: "Switch" }));
  const f = path.join(dir, "remotes.json"); assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  const again = new Pairs(dir); assert.equal(again.hub, p.hub); assert.ok(again.get(A).key.equals(a.key));
  assert.deepEqual(again.list().map((x) => [x.name, "key" in x]), [["PS Vita", false], ["Switch", false]]);
  again.rename(A, "  Mine\n"); again.seen(A, 5000); again.remove(B);
  assert.deepEqual(new Pairs(dir).list().map((x) => [x.name, x.seen]), [["Mine", 5000]]);
  again.rename(A, " "); assert.equal(again.get(A).name, "Mine", "never without a name");
});
test("a file that is broken holds no remote, and an entry that is wrong is left out", (t) => {
  const dir = folder(t), f = path.join(dir, "remotes.json"); fs.mkdirSync(dir);
  fs.writeFileSync(f, "{"); assert.deepEqual(new Pairs(dir).list(), []);
  new Pairs(dir).add(P(A)); const d = JSON.parse(fs.readFileSync(f, "utf8"));
  d.remotes.push({ ...d.remotes[0], pid: "../x" }, { ...d.remotes[0], pid: B, key: "AAAA" }, 5); fs.writeFileSync(f, JSON.stringify(d));
  assert.deepEqual(new Pairs(dir).list().map((x) => x.pid), [A]);
});
