// The command line, with a real hub and a stand-in for the broker, the remote and the person.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { HubClient } from "../src/client.js";
import { placeOf } from "../src/cli/broker.js";
import { Stopped } from "../src/cli/ask.js";
import { run as cli } from "../src/cli/commands.js";
import { fakeBroker } from "./fake-broker.js";
import { HUB, alive, folder, run, until, wait } from "./hubs.js";
import { standInRemote } from "./stand-in-remote.js";
import { digits } from "./pairing-remote.js";

/** The person: answers in this order, each to a question that fits; "" takes what is offered. An answer may be a function. */
function person(answers) {
  const said = [], asked = [], next = async (kind, q, preset) => {
    asked.push(q); const a = answers.shift(); if (!a) throw new Error(`nobody answers: ${q}`); assert.match(q, a[0]);
    const v = typeof a[1] === "function" ? await a[1]() : a[1]; if (kind === "secret") asked[asked.length - 1] += " (unseen)"; return v === "" && preset !== undefined ? preset : v;
  };
  return { said, asked, answers, get text() { return said.join("\n"); }, asker: { line: (q, o = {}) => next("line", q, o.preset), secret: (q) => next("secret", q), yes: async (q, preset) => { const v = await next("yes", q, preset); return typeof v === "boolean" ? v : v === "y"; }, say: (s) => said.push(s), check() { if (this.gone) throw new Stopped(); }, close() {} } };
}
async function setup(t, { login = null, hub = true, settings = "{}" } = {}) {
  const dir = folder(t), home = path.dirname(dir), file = path.join(home, ".claude/settings.json"), b = await fakeBroker(t, { login });
  fs.mkdirSync(path.dirname(file)); if (settings !== null) fs.writeFileSync(file, settings);
  const env = { PATH: process.env.PATH, HOME: home, AGENT_REMOTE_DIR: dir };
  if (hub) { run(t, dir, { AGENT_REMOTE_SEARCH_PORT: "0" }); await until("the hub", () => fs.existsSync(path.join(dir, "hub.sock"))); }
  let near = 0; const { pairStart } = HubClient.prototype; HubClient.prototype.pairStart = async function (...a) { const r = await pairStart.apply(this, a); near = r.near; return r; }; t.after(() => { HubClient.prototype.pairStart = pairStart; });
  /** A remote that shows its digits, and the person who reads them. */
  const read = async () => { await until("the search", () => near); const v = digits(t, near); await until("digits", () => v.digits); await wait(30); return v.digits; };
  const did = [], system = { platform: "darwin", uid: 501, systemd: false, run: async (c) => { did.push(c[1]); return true; } }, unit = path.join(home, "Library/LaunchAgents/io.github.sloegin.agent-remote.plist");
  const go = async (argv, answers = [], more = {}) => { const p = person(answers); const code = await cli(argv, { env, asker: p.asker, login: system, ...more }); assert.deepEqual(p.answers.map((a) => String(a[0])), [], "every question came"); return { code, ...p, text: p.text }; };
  return { dir, home, file, b, env, go, did, unit, read, now: () => fs.readFileSync(file, "utf8"), saved: () => JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")) };
}
const BROKER = (b, user = "") => [[/address/i, "127.0.0.1"], [/encryption/i, ""], [/port/i, String(b.port)], [/user name/i, user]];

test("where the broker is, as people write it", () => {
  for (const [text, want] of [["broker.lan", { host: "broker.lan" }], [" 10.0.0.2:1884 ", { host: "10.0.0.2", port: 1884 }], ["mqtt://h", { host: "h" }], ["mqtts://h:8884/", { host: "h", port: 8884, tls: true }], ["tls://h", { host: "h", tls: true }], ["ssl://h", { host: "h", tls: true }],
    ["fd00::1", { host: "fd00::1" }], ["[fd00::1]:1883", { host: "fd00::1", port: 1883 }], ["tcp://[::1]", { host: "::1" }], ["", null], ["a b", null], ["http://h", null], ["h:x", null], ["u:p@h", null], ["h:70000", null]]) assert.deepEqual(placeOf(text), want, text);
});

test("setup: from nothing to a paired remote", async (t) => {
  const { go, b, read, now, saved } = await setup(t);
  const r = await go(["setup"], [...BROKER(b), [/write/i, "y"], [/login/i, "n"], [/digits/i, read], [/pair with "PS Vita"/i, "y"]]);
  assert.equal(r.code, 0, r.text); assert.match(r.text, /connected/i); assert.match(r.text, /PermissionRequest/); assert.match(r.text, /settings\.json/); assert.match(r.text, /Pair a computer/); assert.match(r.text, /paired with "PS Vita"/i); assert.match(r.text, /restart/i);
  assert.ok(now().includes("# agent-remote") && now().includes("listen")); assert.deepEqual([saved().remote, saved().paired], [true, true]);
  const s = await go(["status"]); assert.equal(s.code, 0, s.text); assert.match(s.text, /127\.0\.0\.1/); assert.match(s.text, /PS Vita/); assert.match(s.text, /hooks.*ok/i);
  const l = await go(["remotes"]); assert.match(l.text, /PS Vita/);
  assert.equal((await go(["rename", "ps vita", "Sofa"])).code, 0); assert.match((await go(["remotes"])).text, /Sofa/);
  const use = await go(["use", "Sofa"]); assert.equal(use.code, 1); assert.match(use.text, /not (here|online)/i);
  assert.equal((await go(["remove", "Sofa"], [[/remove "Sofa"/i, ""]])).code, 1); assert.match((await go(["remotes"])).text, /Sofa/);
  assert.equal((await go(["remove", "Sofa"], [[/remove "Sofa"/i, "y"]])).code, 0); assert.match((await go(["remotes"])).text, /no remote/i);
});

test("a second time: what is there is kept unless told otherwise", async (t) => {
  const { go, b, read, now, dir } = await setup(t); await go(["setup"], [...BROKER(b), [/write/i, "y"], [/login/i, "n"], [/digits/i, read], [/pair with/i, "y"]]); const before = now(), conf = fs.readFileSync(path.join(dir, "broker.json"), "utf8");
  const r = await go(["setup"], [[/use .*127\.0\.0\.1/i, ""], [/login/i, "n"], [/another/i, ""]]); assert.equal(r.code, 0, r.text); assert.equal(now(), before); assert.equal(fs.readFileSync(path.join(dir, "broker.json"), "utf8"), conf);
});

test("a broker that cannot be used is said, and asked for again; the password is asked unseen and never said", async (t) => {
  const { go, b, dir, read } = await setup(t, { login: "me:s3 cr\"et$" });
  const again = [[/address/i, ""], [/encryption/i, ""], [/port/i, ""], [/user name/i, ""]];
  const r = await go(["setup"], [...BROKER(b, "me"), [/password/i, "wrong-one"], ...again, [/password/i, "s3 cr\"et$"], [/write/i, "y"], [/login/i, "n"], [/digits/i, read], [/pair with/i, "y"]]);
  assert.equal(r.code, 0, r.text); assert.match(r.text, /user name or (the )?password/i); assert.match(r.text, /unencrypted|not encrypted/i); assert.ok(!r.text.includes("s3 cr") && !r.text.includes("wrong-one")); assert.ok(r.asked.some((q) => q.endsWith("(unseen)")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "broker.json"), "utf8")).password, "s3 cr\"et$"); assert.ok(!fs.readFileSync(path.join(dir, "hub.log"), "utf8").includes("s3 cr"));
});

test("a no to the hooks changes nothing", async (t) => {
  const { go, b, now, dir } = await setup(t); const r = await go(["setup"], [...BROKER(b), [/write/i, ""]]); assert.equal(r.code, 1); assert.match(r.text, /nothing was changed/i); assert.equal(now(), "{}"); assert.ok(!fs.existsSync(path.join(dir, "broker.json")));
});

test("settings that cannot be understood are left alone", async (t) => {
  const { go, b, now, file } = await setup(t, { settings: "{ oh" }); const r = await go(["setup"]); assert.equal(r.code, 1); assert.ok(r.text.includes(file)); assert.equal(now(), "{ oh");
});

test("pair: digits that are wrong three times, a no, and nothing set up yet", async (t) => {
  const { go, b, read, dir } = await setup(t); const none = await go(["pair"]); assert.equal(none.code, 1); assert.match(none.text, /setup/);
  const shown = async () => { const d = await read(); return d === "000000" ? "111111" : "000000"; };
  const r = await go(["setup"], [...BROKER(b), [/write/i, "y"], [/login/i, "n"], [/digits/i, shown], [/digits/i, "000001"], [/digits/i, "000002"]]); assert.equal(r.code, 1); assert.match(r.text, /three/i); assert.match(r.text, /agent-remote pair/);
  const no = await go(["pair"], [[/digits/i, read], [/pair with/i, ""]]); assert.equal(no.code, 1); assert.match(no.text, /not paired/i); assert.ok(!fs.existsSync(path.join(dir, "remotes.json")) || !JSON.parse(fs.readFileSync(path.join(dir, "remotes.json"), "utf8")).remotes?.length);
  assert.equal((await go(["pair"], [[/digits/i, read], [/pair with/i, "y"]])).code, 0);
});

test("off: the hooks go, and the hub with them unless the office uses it", async (t) => {
  const { go, b, read, now, saved, dir } = await setup(t, { settings: '{ "model": "opus" }' }); const all = [...BROKER(b), [/write/i, "y"], [/login/i, "n"], [/digits/i, read], [/pair with/i, "y"]]; await go(["setup"], all);
  const keep = await go(["off"], [[/let go/i, "y"], [/another app/i, "y"]]); assert.equal(keep.code, 0); assert.equal(saved().remote, false); assert.ok(now().includes("# agent-remote") && !now().includes("listen"));
  const r = await go(["off"], [[/let go/i, "y"], [/another app/i, "n"]]); assert.equal(r.code, 0); assert.deepEqual(JSON.parse(now()), { model: "opus" }); await until("its end", () => !fs.existsSync(path.join(dir, "hub.sock")));
});

test("start and stop; status when nothing runs starts nothing", async (t) => {
  const { go, dir } = await setup(t, { hub: false }), sock = () => fs.existsSync(path.join(dir, "hub.sock"));
  const s = await go(["status"]); assert.equal(s.code, 1); assert.match(s.text, /not running/i); assert.equal(sock(), false);
  assert.equal((await go(["start"])).code, 0); t.after(() => go(["stop"]).catch(() => {})); assert.ok(sock()); assert.equal((await go(["stop"])).code, 0); await until("its end", () => !sock());
  assert.match((await go(["status"])).text, /stopped/i); assert.equal((await go(["start", "--login"])).code, 0); assert.equal(sock(), false, "at login a hub stopped by hand stays so"); assert.equal((await go(["start"])).code, 0); assert.ok(sock());
});

test("at login: offered once, taken along by an update, and gone with off", async (t) => {
  const { go, b, read, did, unit, dir } = await setup(t), all = [...BROKER(b), [/write/i, "y"], [/login/i, ""], [/digits/i, read], [/pair with/i, "y"]];
  const r = await go(["setup"], all); assert.equal(r.code, 0, r.text); assert.ok(r.text.includes(unit)); assert.deepEqual(did, ["bootout", "bootstrap"]); const text = fs.readFileSync(unit, "utf8");
  assert.ok(text.includes(`${dir}/`)); assert.ok(fs.existsSync(text.match(/<string>([^<]*agent-remote\.mjs)</)[1])); assert.match((await go(["status"])).text, /At login: +starts/);
  assert.equal((await go(["setup"], [[/use/i, ""], [/another/i, ""]])).code, 0);
  fs.writeFileSync(unit, "of an older version"); did.length = 0; assert.equal((await go(["start"])).code, 0); assert.equal(fs.readFileSync(unit, "utf8"), text); assert.deepEqual(did, ["bootout", "bootstrap"]);
  assert.equal((await go(["off"], [[/let go/i, "y"], [/another app/i, "y"]])).code, 0); assert.equal(fs.existsSync(unit), false);
});
test("voice: off and on, and the speech model only after a yes", async (t) => {
  const { go, saved, env } = await setup(t), { remote, fetchModel } = HubClient.prototype; t.after(() => Object.assign(HubClient.prototype, { remote, fetchModel }));
  assert.equal((await go(["voice", "off"])).code, 0); assert.equal(saved().voice.on, false); assert.equal((await go(["voice", "loud"])).code, 2);
  let part = null, state = "unavailable", why = "no-model", failed = ""; const asked = [];
  HubClient.prototype.remote = async function () { const v = await remote.call(this); if (part !== null && state !== "active") { part += 0.5; if (part >= 1) { part = null; if (!failed) { state = "active"; why = ""; } } } return v && { ...v, on: true, voiceState: { state, why, by: null }, fetching: part, fetchFailed: part === null ? failed : "" }; };
  HubClient.prototype.fetchModel = (on) => { asked.push(on); if (on) part = 0; };
  const no = await go(["voice", "on"], [[/550 MB/, ""]]); assert.equal(no.code, 1); assert.deepEqual(asked, []); assert.equal(saved().voice.on, true);
  HubClient.prototype.fetchModel = () => { part = -1000; }; const cut = person([[/550 MB/, "y"]]); setTimeout(() => { cut.asker.gone = true; }, 1500); assert.equal(await cli(["voice", "on"], { env, asker: cut.asker }), 130); part = null; HubClient.prototype.fetchModel = (on) => { asked.push(on); if (on) part = 0; };
  failed = "no space"; const bad = await go(["voice", "on"], [[/550 MB/, "y"]]); assert.equal(bad.code, 1); assert.match(bad.text, /no space/); failed = "";
  const r = await go(["voice", "on"], [[/550 MB/, "y"]]); assert.equal(r.code, 0, r.text); assert.match(r.text, /written down on this computer/);
  state = "unavailable"; why = "no-program"; const none = await go(["voice", "on"]); assert.equal(none.code, 1); assert.match(none.text, /whisper-cli/);
});
test("looking at an older hub leaves it running", async (t) => {
  const { go, dir, home } = await setup(t, { hub: false }), older = path.join(home, "older"); fs.cpSync(HUB, older, { recursive: true, filter: (f) => !/\/(test|node_modules\/(typescript|@))/.test(f) });
  const pkg = path.join(older, "package.json"); fs.writeFileSync(pkg, fs.readFileSync(pkg, "utf8").replace(/"version": "[^"]+"/, '"version": "0.0.9"')); const c = run(t, dir, {}, older); await until("the hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  await go(["status"]); await go(["remotes"]); await wait(900); assert.ok(alive(c)); assert.equal((await go(["stop"])).code, 0); await until("its end", () => !alive(c));
});
test("a remote that is used without pairing is heard until another one is paired", async (t) => {
  const { go, b, dir, read, saved } = await setup(t), c = new HubClient({ dir, name: "office" }); t.after(() => c.close()); c.connect(); await until("up", () => c.state === "up");
  const broker = { host: "127.0.0.1", port: b.port, tls: false }; assert.deepEqual(await c.setRemote({ broker, unpaired: true, on: true }), { ok: true }); await standInRemote(t, b.port); const online = async () => (await c.remote()).state.online; await until("online", online);
  const shown = async () => { const d = await read(); return d === "000000" ? "111111" : "000000"; };
  const r = await go(["setup"], [[/use/i, ""], [/write/i, "y"], [/login/i, "n"], [/digits/i, shown], [/digits/i, "000001"], [/digits/i, "000002"]]); assert.equal(r.code, 1); assert.equal(saved().paired, false); assert.equal(await online(), true); assert.match(r.text, /without pairing/);
  const no = await go(["setup"], [[/use/i, "n"], ...BROKER(b), [/no longer heard/i, ""]]); assert.equal(no.code, 1); assert.equal(saved().paired, false); assert.equal(await online(), true);
  assert.equal((await go(["pair"], [[/digits/i, read], [/pair with/i, "y"]])).code, 0); assert.equal(saved().paired, true);
});
test("files that cannot be written are said, and the rest goes on", { skip: process.getuid?.() === 0 && "root can write everywhere" }, async (t) => {
  const { go, b, read, home, file } = await setup(t); fs.mkdirSync(path.join(home, "Library")); fs.chmodSync(path.join(home, "Library"), 0o500);
  try {   // the folder can be removed only when it is as before
  const r = await go(["setup"], [...BROKER(b), [/write/i, "y"], [/login/i, "y"], [/digits/i, read], [/pair with/i, "y"]]); assert.equal(r.code, 0, r.text); assert.match(r.text, /did not work/);
  fs.chmodSync(path.dirname(file), 0o500); const off = await go(["off"], [[/let go/i, "y"]]); assert.equal(off.code, 1); assert.match(off.text, /EACCES/);
  } finally { fs.chmodSync(path.join(home, "Library"), 0o700); fs.chmodSync(path.dirname(file), 0o700); }
});
test("hints name the command as it was called", async (t) => {
  const { go } = await setup(t, { hub: false }); const r = await go(["status"], [], { call: "node hub/bin/agent-remote.mjs" }); assert.match(r.text, /Run node hub\/bin\/agent-remote\.mjs start\./); assert.ok(!/Run agent-remote/.test(r.text)); assert.match((await go(["--help"], [], { call: "node x.mjs" })).text, /Usage: node x\.mjs <command>/);
});
test("nothing here speaks of an app that uses the hub: they depend on it, not the other way", { skip: !fs.existsSync(path.join(HUB, "../.git")) && "no checkout" }, () => {
  const r = spawnSync("git", ["grep", "-liE", "shin ?azabu"], { cwd: path.join(HUB, ".."), encoding: "utf8" }); assert.deepEqual(r.stdout.split("\n").filter((f) => f && !["cli.test.js", "old-name.test.js"].includes(path.basename(f))), ["hub/src/old-name.js"], "only where the older name is recognised");
});
test("wrong use", async (t) => {
  const { go } = await setup(t, { hub: false }); for (const a of [["what"], ["rename"], ["rename", "x"], ["remove"], ["use"], ["setup", "--password", "x"], ["pair", "x"]]) { const r = await go(a); assert.equal(r.code, 2, a.join(" ")); assert.match(r.text, /usage/i); }
  assert.equal((await go(["--help"])).code, 0); assert.equal((await go([])).code, 2);
  const r = await go(["setup"], [], { asker: undefined, say: () => {} }).catch((e) => e); assert.equal(r.code ?? r, 1);
});
