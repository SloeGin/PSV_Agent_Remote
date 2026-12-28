// The Vita app's network code and the hub with each other, over a real mosquitto. Skipped without the program (see vita-host.js).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { saveSettings } from "../src/settings.js";
import { Mqtt } from "../src/remote/mqtt.js";
import { bare, event, hook, nothing, woken } from "./hooks.js";
import { bash, folder, run, until, wait } from "./hubs.js";
import dgram from "node:dgram";
import { HubClient } from "../src/client.js";
import { run as cli } from "../src/cli/commands.js";
import { MODEL } from "../src/remote/whisper.js";
import { PSK, mosquitto, pairLine, picture, skip, vita } from "./vita-host.js";

const HUB = "a".repeat(16), said = (h) => JSON.parse(h.out).hookSpecificOutput;
/** A hub that is paired already. */
function pairedHub(dir, broker, pairs) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify(broker), { mode: 0o600 });
  fs.writeFileSync(path.join(dir, "remotes.json"), JSON.stringify({ hub: HUB, remotes: pairs.map((p) => ({ ...p, key: p.key.toString("base64"), device: "vita", since: 1, seen: 0 })) }), { mode: 0o600 });
  saveSettings(dir, { remote: true, paired: true });
}
const pairOf = (n, name) => ({ pid: String(n).repeat(16), key: crypto.randomBytes(32), far: `${n}e`.repeat(8), name });
/** Everything that goes through the broker, as somebody there sees it. */
async function spy(t, port) {
  const all = [], m = new Mqtt({ broker: { host: "127.0.0.1", port, tls: false }, topics: ["#"] }); t.after(() => m.end());
  m.on("message", (topic, body) => all.push(Buffer.concat([Buffer.from(`${topic} `), body]))); await until("the spy", () => m.ready); return () => Buffer.concat(all).toString("latin1");
}

test("the doors of a broker, and what is said when one stays shut", { skip, timeout: 90_000 }, async (t) => {
  const dir = path.dirname(folder(t)), q = await mosquitto(t, dir), key = crypto.randomBytes(32), y = Buffer.from(PSK, "hex").toString("base64url"); let n = 0;
  const open = async (b, more = {}) => {
    const v = await vita(t, path.join(dir, `v${n++}`), { lines: [pairLine({ pid: "1".repeat(16), hub: HUB, key, b: { h: ["127.0.0.1"], ...b }, ...more })] });
    await until("an end", () => v.net === "up" || v.err, 12_000); const r = v.net === "up" ? "up" : v.err; assert.equal(await v.quit(), 0, v.said); return r;
  };
  await until("the broker", async () => (await open({ p: q.plain, t: 0 })) === "up", 20_000);
  const cert = { h: ["localhost"], p: q.cert, t: 1, u: "me", w: "secret" };
  const found = Object.fromEntries(await Promise.all(Object.entries({
    login: open(cert, { ca: q.ca }), "by its address, for its name": open({ ...cert, h: ["127.0.0.1"], sn: "localhost" }, { ca: q.ca }), "wrong password": open({ ...cert, w: "x" }, { ca: q.ca }),
    "another authority": open(cert, { ca: q.other }), "another name": open({ ...cert, h: ["127.0.0.1"] }, { ca: q.ca }), psk: open({ p: q.psk, t: 2, i: "vita", y }),
    "wrong key": open({ p: q.psk, t: 2, i: "vita", y: y.replace(/^../, "zz") }), "the second address": open({ h: ["no-such-host.invalid", "127.0.0.1"], p: q.plain, t: 0 }), nobody: open({ p: 1, t: 0 }),
    "a certificate where there is none": open({ p: q.plain, t: 1 }, { ca: q.ca }),
  }).map(async ([k, v]) => [k, await v])));
  assert.deepEqual(found, { login: "up", "by its address, for its name": "up", "wrong password": "login", "another authority": "cert", "another name": "cert", psk: "up", "wrong key": "key", "the second address": "up", nobody: "unreachable", "a certificate where there is none": "tls" });
});

test("a day with the Vita", { skip, timeout: 90_000 }, async (t) => {
  const dir = folder(t), home = path.dirname(dir), q = await mosquitto(t, home), p = pairOf(1, "Sofa"), p2 = pairOf(2, "Bed"), here = { host: "127.0.0.1", port: q.plain, tls: false };
  const seen = await until("the broker", () => spy(t, q.plain).catch(() => wait(100).then(() => null)), 20_000);
  pairedHub(dir, here, [p, p2]); let hub = run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const line = (x) => pairLine({ ...x, hub: HUB, b: { h: ["127.0.0.1"], p: q.plain, t: 0 } }), v = await vita(t, path.join(home, "v"), { far: p.far, lines: [line(p)] });
  await until("here", () => v.links[0] === "here");
  const tell = (name, more) => hook(t, dir, event(name, more), { how: "event" }).done, state = () => v.sessions.s?.status?.state, asked = (title) => until(`"${title}"`, () => v.requests().find((r) => r.title.includes(title)), 15_000);
  await tell("SessionStart", { source: "startup" }); await until("the session", () => state() === "idle");

  let ear = bare(t, dir, event("SessionStart")); await wait(300); v.send("s", { id: "m1", kind: "text", text: "go on" }); await ear.done; woken(ear, "go on"); await until("delivered", () => v.sessions.s.replies.at(-1)?.state === "delivered");
  nothing(await tell("UserPromptSubmit", { prompt: "go on" })); const a = hook(t, dir, bash("npm run secret-thing")); v.answer(await asked("secret-thing"), { choice: "allow" }); await a.done; assert.equal(said(a).decision.behavior, "allow");
  assert.ok(!v.requests().length || await until("taken away", () => !v.requests().length));
  await tell("Stop"); await until("idle", () => state() === "idle"); ear = bare(t, dir, event("SessionStart")); await wait(300);
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(90_000), Buffer.from([0xff, 0xd9])]);
  v.send("s", { id: "m2", kind: "text", text: "look", photo: { mime: "image/jpeg", data: jpeg.toString("base64") } }); await ear.done; assert.match(ear.err, /look/); const file = /\[Photo from the remote control: (.*?) — /.exec(ear.err)?.[1]; assert.ok(fs.readFileSync(file).equals(jpeg));

  // the second remote is told who is here; the first one leaves and it comes in
  const w = await vita(t, path.join(home, "w"), { far: p2.far, lines: [line(p2)] }); await until("in use", () => w.links[0] === "busy:Sofa"); assert.deepEqual(w.sessions, {});
  assert.equal(await v.quit(), 0, v.said); await until("its turn", () => w.links[0] === "here", 8000); await until("told everything", () => w.sessions.s?.status);

  // the hub ends and starts with an ask open; a message meanwhile waits here
  const c = hook(t, dir, bash("make all")); const old = await asked2(w, "make all"); hub.kill("SIGKILL"); await c.done; nothing(c); await until("away", () => w.links[0] === "away", 8000); assert.equal(w.requests().length, 0);
  w.answer(old, { choice: "allow" }); w.send("s", { id: "m3", kind: "text", text: "still there?" }); hub = run(t, dir); await until("back", () => w.links[0] === "here", 15_000); await tell("UserPromptSubmit", { prompt: "x" }); await tell("Stop");
  ear = bare(t, dir, event("SessionStart")); await until("woken", () => ear.code !== null, 10_000); woken(ear, "still there?"); await until("said so", () => w.sessions.s?.replies.some((r) => r.id === "m3" && r.state === "delivered"));

  // the broker itself is away for a moment
  q.docker("kill"); await until("down", () => w.net === "down", 10_000); q.docker("start"); // its port may be another one now
  assert.equal(await w.quit(), 0, w.said);
  const all = seen(); for (const no of ["secret-thing", "make all", "still there", "go on", "/w/shop", "claude/session"]) assert.ok(!all.includes(no), no); assert.match(all, /remote\/1111111111111111\/r/);
});
const asked2 = (v, title) => until(`"${title}"`, () => v.requests().find((r) => r.title.includes(title)), 15_000);

/** A hub that nothing is paired with yet, its office, and a port for the search that is free. */
async function fresh(t, broker) {
  const dir = folder(t), home = path.dirname(dir), whisper = path.join(home, "bin/whisper-cli"); fs.mkdirSync(path.join(dir, "models"), { recursive: true }); fs.mkdirSync(path.join(home, "bin"));
  fs.writeFileSync(whisper, "#!/bin/sh\necho hello there\n", { mode: 0o755 }); fs.writeFileSync(path.join(dir, "models", MODEL), "m"); fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify(broker), { mode: 0o600 });
  saveSettings(dir, { remote: true, paired: true, voice: { on: true, program: whisper } });
  const u = dgram.createSocket("udp4"); await new Promise((r) => u.bind(0, r)); const search = String(u.address().port); await new Promise((r) => u.close(r));
  run(t, dir, { AGENT_REMOTE_NAME: "Studio", AGENT_REMOTE_SEARCH_PORT: search });
  const c = new HubClient({ dir, name: "office" }); c.steps = []; c.on("pairing", (x) => c.steps.push(x)); c.on("asks", (a) => { for (const x of a) if (x.at === "office") c.confirm(x.id); }); c.connect(); t.after(() => c.close());
  await until("the broker", async () => (await c.testRemote()) === "ok", 20_000);
  return { dir, home, c, env: { SEARCH_PORT: search }, here: () => until("here", async () => (await c.remote()).remotes.find((r) => r.here), 10_000) };
}
const last = (v) => v.steps.at(-1) ?? {}, at = (v, step) => until(`"${step}" (is "${last(v).step}", ${last(v).note})`, () => last(v).step === step && last(v), 15_000);
const DOORS = { plain: (q) => ({ host: "0.0.0.0", port: q.plain, tls: false }), login: (q) => ({ host: "0.0.0.0", port: q.cert, tls: { ca: q.ca }, user: "me", password: "secret" }), psk: (q) => ({ host: "0.0.0.0", port: q.psk, tls: { psk: { identity: "vita", key: PSK } } }) };

test("paired by the code in front of the camera: every kind of broker, then asked, answered, spoken", { skip, timeout: 90_000 }, async (t) => {
  const q = await mosquitto(t, path.dirname(folder(t)));
  await Promise.all(Object.entries(DOORS).map(async ([kind, door]) => {
    const { dir, home, c, here } = await fresh(t, door(q)), v = await vita(t, path.join(home, "v"));
    v.cmd("pair scan"); await at(v, "scan"); v.cmd(`look ${picture(path.join(home, "menu"), "https://example.org/menu")}`); await until("said so", () => last(v).note === "That is not a pairing code");
    const got = await c.pairStart(); assert.ok(got.ok, `${kind}: ${got.why}`); v.cmd(`look ${picture(path.join(home, "code"), got.code)}`);
    const seen = await at(v, "check"), asked = await until("asked", () => c.steps.at(-1)?.step === "asked" && c.steps.at(-1)); assert.equal(seen.check, asked.check); assert.equal(seen.name, "Studio"); assert.equal(asked.name, "PS Vita");
    assert.ok(!fs.existsSync(v.file), "nothing is kept before the yes"); c.pairAccept(true); await at(v, "done"); assert.equal(last(v).note, ""); await until("both", () => c.steps.at(-1).step === "done"); assert.ok((await here()).name === "PS Vita"); await until("linked", () => v.links[0] === "here");
    assert.ok(!v.said, v.said); const tell = (name, more) => hook(t, dir, event(name, more), { how: "event" }).done; await tell("SessionStart", { source: "startup" }); await tell("Stop"); await until("a session with voice", () => v.sessions.s?.status?.capabilities?.voice === true);
    const h = hook(t, dir, event("PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "Which?", header: "H", multiSelect: false, options: [{ label: "Red", description: "" }, { label: "Blue", description: "" }] }] } }));
    const r = await until("the question", () => v.requests()[0], 10_000); v.answer(r, { answers: [{ selected: [1] }] }); await h.done; assert.match(h.out, /Blue/);
    v.cmd("voice_for s"); v.cmd("sound r1 0 16000"); v.cmd("sound r1 1 16000"); v.cmd('pub claude/voice/r1/end {"sid":"s","chunks":2,"ms":1000}'); await until("the words", () => v.voice[0], 10_000); assert.deepEqual([v.voice[0].id, v.voice[0].text], ["r1", "hello there"]);
    if (kind !== "plain") return;
    const two = { ...DOORS.psk(q) }; const moved = await c.setRemote({ broker: two }); assert.deepEqual(moved, { ok: true, along: true }); await until("moved", () => v.news.includes("moved"), 10_000); await until("there", () => v.links[0] === "here" && v.net === "up", 15_000); assert.match(fs.readFileSync(v.file, "utf8"), new RegExp(`"p":${q.psk}`));
    c.removeRemote((await here()).pid); await until("told", () => v.news.includes("removed"), 10_000); assert.ok(!fs.readFileSync(v.file, "utf8").includes('"pid"'));
  }));
});

test("paired by six digits; nothing is kept without a yes on both sides", { skip, timeout: 90_000 }, async (t) => {
  const q = await mosquitto(t, path.dirname(folder(t))), { home, c, env, here } = await fresh(t, DOORS.login(q)), v = await vita(t, path.join(home, "v"), { env }), kept = () => fs.existsSync(v.file) && fs.readFileSync(v.file, "utf8").includes('"pid"');
  const open = async () => { assert.ok((await c.pairStart()).ok); }, digits = async () => { const d = await at(v, "digits"); assert.match(d.digits, /^\d{6}$/); return d.digits; };
  v.cmd("pair scan"); await at(v, "scan"); v.cmd("digits -"); await at(v, "search"); await open(); let d = await digits(); assert.equal(last(v).name, "Studio");
  assert.equal(await c.pairDigits(d.replace(/.$/, (x) => String((+x + 1) % 10))), "wrong"); v.cmd("digits -"); await at(v, "search"); const e = await digits(); assert.notEqual(e, d); // looks again: no other one is there, so the same
  assert.equal(await c.pairDigits(e), "ok"); c.pairAccept(false); await at(v, "failed"); assert.equal(last(v).note, "The computer ended it"); assert.ok(!kept());
  await open(); v.cmd("pair digits"); await c.pairDigits(await digits()); await until("asked", () => c.steps.at(-1).step === "asked"); v.cmd("close -"); await at(v, "off"); await until("left", () => c.steps.at(-1).step === "over"); assert.ok(!kept());
  await open(); v.cmd("pair digits"); assert.equal(await c.pairDigits(await digits()), "ok"); c.pairAccept(true); await at(v, "sure"); assert.ok(!kept(), "not before the person has seen it there"); await until("there", () => c.steps.at(-1).step === "done"); v.cmd("sure -"); await at(v, "done"); assert.ok(kept()); await until("linked", () => v.links[0] === "here", 10_000); assert.equal((await here()).name, "PS Vita");
  assert.equal(await v.quit(), 0, v.said); assert.ok(!v.said, v.said);
});

test("several computers and remotes: handed over, and each computer's own", { skip, timeout: 90_000 }, async (t) => {
  const q = await mosquitto(t, path.dirname(folder(t))), one = await fresh(t, DOORS.plain(q)), two = await fresh(t, DOORS.plain(q));
  const pair = async (v, x) => { const got = await x.c.pairStart(); v.cmd("pair scan"); v.cmd(`look ${picture(path.join(x.home, "code"), got.code)}`); await at(v, "check"); await until("asked", () => x.c.steps.at(-1)?.step === "asked"); x.c.pairAccept(true); await at(v, "done"); v.cmd("close -"); await at(v, "off"); };
  const v = await vita(t, path.join(one.home, "v")), w = await vita(t, path.join(one.home, "w"), { env: {} }); await pair(v, one); await pair(v, two); await until("both at the one broker", () => v.links.join() === "here,here", 10_000);
  const far = await fresh(t, DOORS.psk(q)); await pair(v, far); await until("at the other broker", () => v.links.join() === "elsewhere,elsewhere,here", 10_000); await until("the first two are left alone", async () => !(await one.c.remote()).state.online && !(await two.c.remote()).state.online, 10_000);
  v.cmd("use 0"); await until("switched by hand: all of that broker", () => v.links.join() === "here,here,elsewhere", 10_000); await until("the third is left alone", async () => !(await far.c.remote()).state.online, 10_000);
  await pair(w, one); const state = () => [v.links[0], w.links[0]].join(), one1 = ["here,busy:PS Vita", "busy:PS Vita,here"]; const was = await until("one of the two", () => one1.includes(state()) && state(), 10_000);
  const all = (await one.c.remote()).remotes; assert.equal(all.length, 2); assert.equal(await one.c.giveRemote(all.find((r) => !r.here).pid), true); await until("handed over", () => state() === one1.find((x) => x !== was), 10_000); assert.equal(v.links[1], "here", "the other computer has nothing to do with it");
  assert.notEqual(v.far, w.far);
});

test("set up from the command line, without the office", { skip, timeout: 90_000 }, async (t) => {
  const q = await mosquitto(t, path.dirname(folder(t))), dir = folder(t), home = path.dirname(dir), ca = path.join(home, "my ca.crt"), claude = path.join(home, ".claude/settings.json"); fs.writeFileSync(ca, q.ca);
  const u = dgram.createSocket("udp4"); await new Promise((r) => u.bind(0, r)); const search = String(u.address().port); await new Promise((r) => u.close(r));
  run(t, dir, { AGENT_REMOTE_NAME: "Studio", AGENT_REMOTE_SEARCH_PORT: search }); await until("the hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const v = await vita(t, path.join(home, "v"), { env: { SEARCH_PORT: search } }), said = [];
  const answers = [["Address", "0.0.0.0"], ["Encryption", "tls"], ["Port", String(q.cert)], ["File with", ca], ["User name", "me"], ["Password", "secret"], ["Write", true], ["login", false], ["Digits", async () => { v.cmd("pair digits"); return (await at(v, "digits")).digits; }], ["Pair with", true]];
  const next = async (question) => { const [word, a] = answers.shift() ?? []; assert.ok(word && question.includes(word), question); return typeof a === "function" ? a() : a; };
  const code = cli(["setup"], { env: { PATH: process.env.PATH, HOME: home, AGENT_REMOTE_DIR: dir }, login: { platform: "darwin", uid: 1, systemd: false, run: async () => assert.fail("nothing is registered here") }, asker: { line: next, secret: next, yes: next, say: (x) => said.push(x), check() {}, close() {} } });
  await at(v, "sure"); v.cmd("sure -"); await at(v, "done"); assert.equal(await code, 0, said.join("\n")); await until("linked", () => v.links[0] === "here", 10_000);
  assert.ok(fs.readFileSync(claude, "utf8").includes("# agent-remote")); assert.ok(!said.join("\n").includes("secret"));
  assert.equal(await v.quit(), 0, v.said);
});
