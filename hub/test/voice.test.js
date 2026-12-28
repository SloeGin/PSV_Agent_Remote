// Spoken messages: putting them together, choosing the computer, and running whisper-cli (a stand-in here).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Remote } from "../src/remote/index.js";
import { Mqtt } from "../src/remote/mqtt.js";
import { Pieces, Voice, chosen } from "../src/remote/voice.js";
import { MODEL, Whisper, downloadModel, findModel, findWhisper, rankOf } from "../src/remote/whisper.js";
import { fakeBroker } from "./fake-broker.js";
import { folder, until, wait } from "./hubs.js";
import { pairOf, sealedRemote } from "./sealed-remote.js";

const B = (s) => Buffer.from(s), end = (more) => B(JSON.stringify({ sid: "s1", chunks: 2, ms: 9, ...more }));
test("pieces of a recording", () => {
  let now = 0; const p = new Pieces(() => now), put = (id, n, s = "x") => p.take(`claude/voice/${id}/${n}`, B(s)), done = (id, more) => p.take(`claude/voice/${id}/end`, end(more));
  put("a", 1, "two"); put("a", 0, "one"); assert.deepEqual(done("a"), { id: "a", session: "s1", sound: B("onetwo") });
  put("b", 0); assert.equal(done("b").sound, null, "a missing one"); put("b", 0); put("b", 2); assert.equal(done("b").sound, null); assert.equal(done("never").sound, null);
  put("c", 0); put("c", 1); assert.equal(done("c", { cancel: true }), null); assert.equal(p.all.size, 0);
  put("d", 0); now += 10_001; put("e", 0); assert.deepEqual([...p.all.keys()], ["e"]); put("d", 1); assert.equal(done("d").sound, null);
  put("f", 0); put("f", 65); assert.equal(p.all.has("f"), false, "far beyond the last"); put("g", 0, "x".repeat(35 * 32000)); assert.equal(p.all.has("g"), true); put("g", 1); assert.equal(p.all.has("g"), false, "too long");
  for (const sid of ["a/b", "a+", "#", "", 5, "x".repeat(64)]) { put("h", 0); put("h", 1); assert.equal(done("h", { sid }), null); }
  for (const t of ["claude/voice/x", "claude/voice/x/y", "claude/voice/x/1/2", "claude/voice/x/-1"]) assert.equal(p.take(t, B("x")), null); assert.equal(p.take("claude/voice/x/end", B("{")), null);
  for (let i = 0; i < 20; i++) put(`m${i}`, 0); assert.ok(p.all.size <= 8);
});
test("the choice is the one the old transcriber makes", () => {
  const of = (o) => chosen(new Map(Object.entries(o))); assert.equal(of({}), null); assert.equal(of({ a: { rank: 1, score_ms: 5 }, b: { rank: 4, score_ms: 900 } }), "b"); assert.equal(of({ a: { rank: 4, score_ms: 5 }, b: { rank: 4, score_ms: 4 } }), "b"); assert.equal(of({ b: { rank: 4, score_ms: 5 }, a: { rank: 4, score_ms: 5 } }), "a"); assert.equal(of({ a: null, b: { rank: "4", score_ms: 1 }, c: { rank: 0, score_ms: 1 } }), "c");
  assert.deepEqual(["ggml-large-v3-turbo.bin", "ggml-medium.bin", "ggml-small.bin", "ggml-base.en.bin", "ggml-tiny.bin", "x.bin"].map(rankOf), [4, 3, 2, 1, 0, -1]);
});

/** A whisper-cli that notes how it was called; what: shell lines. */
function program(dir, what = 'printf " hello\\n there\\n"') {
  fs.mkdirSync(dir, { recursive: true }); const p = path.join(dir, "whisper-cli");
  fs.writeFileSync(p, `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/args'\nstat -c %a "$4" > '${dir}/mode' 2>/dev/null || stat -f %Lp "$4" > '${dir}/mode'\nwc -c < "$4" > '${dir}/size'\n${what}\n`, { mode: 0o755 }); return p;
}
test("whisper-cli: arguments, the sound file, the text", async (t) => {
  const dir = folder(t), p = program(path.join(dir, "bin")), w = (what, more) => new Whisper({ dir: path.join(dir, "voice"), program: what ? program(path.join(dir, "bin"), what) : p, model: "/m.bin", ...more }), left = () => fs.readdirSync(path.join(dir, "voice"));
  assert.equal(await w().write(Buffer.alloc(100)), "hello there"); const args = fs.readFileSync(path.join(dir, "bin/args"), "utf8").trim().split("\n"); assert.deepEqual([args.slice(0, 3), args.slice(4, 7), args.slice(8)], [["-m", "/m.bin", "-f"], ["-l", "auto", "--prompt"], ["-nt", "-np"]]);
  assert.deepEqual([fs.readFileSync(path.join(dir, "bin/mode"), "utf8").trim(), fs.readFileSync(path.join(dir, "bin/size"), "utf8").trim(), left()], ["600", "144", []]);
  assert.equal(await w('printf "你好\\n世界\\nOK\\n吗"').write(Buffer.alloc(2)), "你好世界 OK 吗"); assert.equal(await w("true").write(Buffer.alloc(2)), "");
  await assert.rejects(w("exit 3").write(Buffer.alloc(2)), /Transcription failed/); await assert.rejects(w("exec sleep 9", { longestMs: 300 }).write(Buffer.alloc(2)), /took too long/); await assert.rejects(new Whisper({ dir: path.join(dir, "voice"), program: "/none", model: "m" }).write(Buffer.alloc(2)), /Couldn't run/); assert.deepEqual(left(), []);
});
test("the program and the model are found where they are", (t) => {
  const home = folder(t), dir = path.join(home, "hub"), bin = path.join(home, "bin"), p = program(bin), old = path.join(home, ".cache/psv-agent-remote/models", MODEL), own = path.join(dir, "models", MODEL);
  assert.equal(findWhisper("", { home, dirs: ["/none", bin] }), p); assert.equal(findWhisper("~/bin/whisper-cli", { home, dirs: [] }), p); assert.equal(findWhisper("~/none", { home, dirs: [bin] }), null); assert.equal(findModel("", { dir, home }), null);
  for (const [f, now] of [[old, old], [own, own]]) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "x"); assert.equal(findModel("", { dir, home }), now); } assert.equal(findModel("~/none", { dir, home }), null);
});
test("the model is fetched whole, or not at all", async (t) => {
  const dir = folder(t), body = crypto.randomBytes(300_000), sha256 = crypto.createHash("sha256").update(body).digest("hex"), models = path.join(dir, "models"), left = () => fs.readdirSync(models);
  const s = http.createServer((q, r) => { if (q.url === "/no") { r.writeHead(404); r.end(); return; } r.writeHead(200, { "content-length": body.length }); if (q.url === "/hangs") r.write(body.subarray(0, 1000)); else if (q.url === "/breaks") { r.write(body.subarray(0, 1000)); setTimeout(() => r.destroy(), 30); } else r.end(body); });
  await new Promise((r) => s.listen(0, "127.0.0.1", r)); t.after(() => { s.closeAllConnections(); s.close(); }); const url = `http://127.0.0.1:${s.address().port}`, get = (u, more) => downloadModel(dir, () => {}, { url: url + u, sha256, ...more });
  await assert.rejects(get("/no"), /404/); await assert.rejects(get("/hangs", { quietMs: 150 })); await assert.rejects(get("/breaks")); await assert.rejects(get("/", { sha256: "0" }), /not the published/); const c = new AbortController(); setTimeout(() => c.abort(), 100); await assert.rejects(get("/hangs", { signal: c.signal })); assert.deepEqual(left(), []);
  const parts = []; await downloadModel(dir, (x) => parts.push(x), { url, sha256 }); assert.deepEqual([left(), parts.at(-1)], [[MODEL], 1]); assert.ok(fs.readFileSync(path.join(models, MODEL)).equals(body));
});

async function setup(t, what, more = {}) {
  const home = folder(t), dir = path.join(home, "hub"), bin = path.join(home, "bin"); if (what !== null) program(bin, what); const b = await fakeBroker(t), broker = { host: "127.0.0.1", port: b.port, tls: false };
  const model = () => { fs.mkdirSync(path.join(dir, "models"), { recursive: true }); fs.writeFileSync(path.join(dir, "models", MODEL), "m"); }; if (!more.bare) model();
  const v = new Voice({ dir, broker, settings: { on: true }, home, host: "mac", whisperDirs: [bin], retryMs: 100, ...more.voice }); t.after(() => v.stop());
  const m = new Mqtt({ broker, topics: ["claude/session/+/voice", "claude/transcriber/+"] }), got = [], seen = {}; await new Promise((r) => m.on("ready", r)); t.after(() => m.end());
  m.on("message", (topic, body) => { if (topic.startsWith("claude/transcriber/")) seen[topic.slice(19)] = String(body); else if (body.length) got.push(JSON.parse(String(body))); });
  const speak = (id, n = 2) => { for (let i = 0; i < n; i++) m.publish(`claude/voice/${id}/${i}`, "abcd"); return m.publish(`claude/voice/${id}/end`, JSON.stringify({ sid: "s1", chunks: 2, ms: 1 })); };
  return { home, dir, bin, b, broker, v, m, got, seen, speak, model };
}
test("announced, spoken to, written down, one after the other; taken away at the end", async (t) => {
  const { dir, bin, v, m, got, seen, speak, b } = await setup(t); fs.mkdirSync(path.join(dir, "voice")); v.start(); await until("active", () => v.state.state === "active"); await until("announced", () => seen.mac); const a = JSON.parse(seen.mac); assert.deepEqual([a.v, a.host, a.model, a.rank, typeof a.score_ms], [1, "mac", MODEL.slice(0, -4), 4, "number"]);
  await speak("r1"); await until("the text", () => got.length === 1); assert.deepEqual(got[0], { id: "r1", text: "hello there" }); assert.ok(b.retained.get?.("claude/session/s1/voice") ?? b.retained["claude/session/s1/voice"]); await speak("r2", 1); await until("incomplete", () => got.length === 2); assert.deepEqual(got[1], { id: "r2", error: "Audio incomplete — try again" });
  program(bin, "exec sleep 9"); v.longestMs = 200; v.ready.whisper.longestMs = 200; await speak("r3"); await speak("r4"); await until("both", () => got.length === 4); assert.deepEqual(got.slice(2).map((x) => [x.id, x.error]), [["r3", "Transcription took too long"], ["r4", "Transcription took too long"]]); program(bin); await speak("r5"); await until("works again", () => got.length === 5); assert.equal(got[4].text, "hello there"); program(bin, "true"); await speak("r6"); await until("nothing heard", () => got.length === 6); assert.match(got[5].error, /catch that/);
  m.publish("claude/transcriber/mac", "", { retain: true }); await until("said again", () => seen.mac !== ""); await wait(50); v.stop(); await until("taken away", () => seen.mac === ""); assert.deepEqual(v.state, { state: "off", why: "", by: null });
});
test("a better computer does it, until it goes; a lost connection takes the announcement away", async (t) => {
  const { v, m, got, seen, speak, b } = await setup(t); m.publish("claude/transcriber/big", JSON.stringify({ v: 1, host: "big", rank: 9, score_ms: 1 }), { retain: true }); v.start(); await until("the other", () => v.state.by === "big"); assert.equal(v.state.state, "standby"); await speak("r1"); await wait(150); assert.deepEqual(got, []);
  m.publish("claude/transcriber/big", "", { retain: true }); await until("ours", () => v.state.state === "active"); await speak("r2"); await until("the text", () => got.length === 1); v.link.socket?.destroy?.(); if (!v.link.socket) b.cut(); await until("back", () => v.state.state === "active" && seen.mac);
});
test("why it cannot: no program, no model, a program that fails; it comes by itself; off is off", async (t) => {
  const { v, bin, model } = await setup(t, null, { bare: true }); v.start(); assert.deepEqual([v.state.state, v.state.why], ["unavailable", "no-program"]); program(bin, "exit 1"); await until("no model", () => v.state.why === "no-model"); model(); await until("fails", () => v.state.why === "failed"); program(bin); await until("works", () => v.state.state === "active");
  v.set({ broker: null, settings: { on: true } }); await until("no broker", () => v.state.why === "no-broker"); v.set({ broker: null, settings: { on: false } }); assert.equal(v.state.state, "off");
});
test("what a killed hub has left is gone", (t) => {
  const dir = folder(t); for (const f of ["voice/a.wav", "models/m.bin.part", "models/m.bin"]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), "x"); } new Voice({ dir, broker: null, settings: { on: false } }); assert.deepEqual([fs.readdirSync(path.join(dir, "voice")), fs.readdirSync(path.join(dir, "models"))], [[], ["m.bin"]]);
});
test("a paired remote speaks through its line: written down here, or not at all", async (t) => {
  const b = await fakeBroker(t);
  const home = folder(t), dir = path.join(home, "hub"), bin = path.join(home, "bin"); program(bin); fs.mkdirSync(path.join(dir, "models"), { recursive: true });
  const pair = pairOf(), hub = "c".repeat(16), broker = { host: "127.0.0.1", port: b.port, tls: false }, r = new Remote({ dir, broker, on: true, pairs: [pair], hub, retryMs: 50 }); r.start(); t.after(() => r.stop());
  const w = new Voice({ dir, broker: null, settings: { on: false }, home, host: "mac", whisperDirs: [bin], retryMs: 50 }); t.after(() => w.stop()); w.on("change", (s) => r.setVoice(s.state === "active")); w.set({ broker, settings: { on: true }, through: r });
  r.session({ id: "s1", agent: "claude", cwd: "/w", client: "cli", state: "idle", summary: "", items: [], can: { approval: true, questions: true, reply: true, stop: true, photo: true } }, "s1");
  const m = await sealedRemote(t, b.port, pair, { hub }), can = () => m.sessions.s1?.status?.capabilities.voice; await until("shown", () => can() === false); assert.equal(w.state.why, "no-model");
  fs.writeFileSync(path.join(dir, "models", MODEL), "m"); await until("it can now", () => can() === true); assert.deepEqual(w.state, { state: "active", why: "", by: "mac" });
  const say = async (id, sid, n = 2, more = {}) => { for (let i = 0; i < n; i++) await m.say(`voice/${id}/${i}`, crypto.randomBytes(16_000)); await m.say(`voice/${id}/end`, { sid, chunks: 2, ms: 500, ...more }); };
  await say("v1", "s1"); await until("written", () => m.heard?.length); await say("v2", "s1", 1); await until("incomplete", () => m.heard.length === 2); await say("v3", "s1", 2, { cancel: true }); await say("v4", "other"); await wait(150);
  assert.deepEqual(m.heard, [{ id: "v1", text: "hello there" }, { id: "v2", error: "Audio incomplete — try again" }]); assert.ok(!b.published.some(([x]) => x.startsWith("claude/"))); assert.deepEqual(b.retained, {});
  w.stop(); await until("off", () => can() === false);
});
