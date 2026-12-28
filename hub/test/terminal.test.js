// The command line as a program in a real terminal.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { fakeBroker } from "./fake-broker.js";
import { HUB, folder, run, until } from "./hubs.js";

const BIN = path.join(HUB, "bin/agent-remote.mjs"), skip = spawnSync("python3", ["-c", "import pty"]).status === 0 ? false : "no python3";
async function setup(t, login = null) {
  const dir = folder(t), home = path.dirname(dir), file = path.join(home, ".claude/settings.json"), b = await fakeBroker(t, { login }); fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, "{}");
  run(t, dir, { AGENT_REMOTE_SEARCH_PORT: "0" }); await until("the hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const env = { PATH: process.env.PATH, HOME: home, AGENT_REMOTE_DIR: dir, TERM: "xterm" };
  const go = (steps, ...args) => new Promise((ok) => execFile("python3", [path.join(HUB, "test/terminal.py"), JSON.stringify(steps), process.execPath, BIN, ...args], { env }, (_e, out) => ok(JSON.parse(out))));
  return { dir, b, env, go, now: () => fs.readFileSync(file, "utf8"), has: (f) => fs.existsSync(path.join(dir, f)) };
}
const broker = (b, user) => [["Address", "127.0.0.1\r"], ["Encryption", "\r"], ["Port", `${b.port}\r`], ["User name", `${user}\r`]];

test("the password is not shown, also not with the up key; Ctrl+C at the hooks changes nothing", { skip }, async (t) => {
  const { go, b, now, has } = await setup(t, "me:geheim-42"), r = await go([...broker(b, "me"), ["Password", "geheim-42\r"], ["Write them?", "\x1b[A\x03"]], "setup");
  assert.equal(r.left, 0, r.seen); assert.match(r.seen, /Connected/); assert.ok(!r.seen.includes("geheim"), r.seen); assert.equal(r.code, 130, r.seen); assert.equal(now(), "{}"); assert.equal(has("broker.json"), false);
});
test("a password that was cleared cannot be brought back at the next question", { skip }, async (t) => {
  const { go, b } = await setup(t, "me:geheim-42"), r = await go([...broker(b, "me"), ["Password", "geheim-43\x15geheim-42\r"], ["Write them?", "\x19\x1f"], ["", "\x03"]], "setup"); assert.match(r.seen, /Connected/); assert.ok(!r.seen.includes("geheim"), r.seen);
});
test("Ctrl+C at the password", { skip }, async (t) => {
  const { go, b, now } = await setup(t), r = await go([...broker(b, "me"), ["Password", "gehe\x03"]], "setup"); assert.equal(r.code, 130, r.seen); assert.ok(!r.seen.includes("gehe")); assert.equal(now(), "{}");
});
test("Ctrl+C while pairing, and a terminal that is closed: the pairing ends, what was set up stays whole", { skip }, async (t) => {
  const { go, b, now, dir } = await setup(t), r = await go([...broker(b, ""), ["Write them?", "y\r"], ["login?", "n\r"], ["Digits", "\x03"]], "setup"); assert.equal(r.code, 130, r.seen); assert.ok(now().includes("agent-remote")); assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")).remote, true);
  const c = await go([["Digits", null]], "pair"); assert.equal(c.left, 0, c.seen); assert.ok(c.code === 130 || c.code === 1 || c.code === 129, `${c.code}`);
  const d = await go([["Digits", "123456\r"], ["Digits", "\x04"]], "pair"); assert.match(d.seen, /No remote shows/); assert.equal(d.code, 130, d.seen);
});
test("without a terminal it says so and asks nothing", async (t) => {
  const { env } = await setup(t); for (const a of ["setup", "pair", "off"]) { const r = spawnSync(process.execPath, [BIN, a], { env, input: "y\n", encoding: "utf8" }); assert.equal(r.status, 1, a); assert.match(r.stdout, /terminal/); }
  const s = spawnSync(process.execPath, [BIN, "status"], { env, encoding: "utf8" }); assert.match(s.stdout, /Hub: +runs/);
});
