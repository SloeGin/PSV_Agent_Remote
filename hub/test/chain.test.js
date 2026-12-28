// Everything at once: the hub alone, the hooks as Claude runs them, a real mosquitto with TLS and a login, and a remote.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { saveSettings } from "../src/settings.js";
import { MODEL } from "../src/remote/whisper.js";
import { bare, event, hook, nothing, office, woken } from "./hooks.js";
import { bash, folder, run, until, wait } from "./hubs.js";
import { standInRemote } from "./stand-in-remote.js";

const IMAGE = "eclipse-mosquitto:2";
const skip = spawnSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore", timeout: 10_000 }).status === 0 ? false : `no docker with ${IMAGE}`;
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => r(port)); }); });

test("the hub alone, over TLS with a login", { skip, timeout: 60_000 }, async (t) => {
  const dir = folder(t), home = path.dirname(dir), conf = path.join(home, "conf"), port = await freePort(); fs.mkdirSync(conf); fs.mkdirSync(path.join(dir, "models"), { recursive: true }); fs.mkdirSync(path.join(home, "bin"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "key", "-out", "crt", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { cwd: conf, stdio: "ignore" });
  fs.writeFileSync(path.join(conf, "mosquitto.conf"), "listener 8883\npassword_file /tmp/pw\ncafile /conf/crt\ncertfile /conf/crt\nkeyfile /conf/key\n"); fs.chmodSync(conf, 0o755); for (const f of fs.readdirSync(conf)) fs.chmodSync(path.join(conf, f), 0o644);
  const id = execFileSync("docker", ["run", "-d", "-p", `127.0.0.1:${port}:8883`, "-v", `${conf}:/conf:ro`, IMAGE, "sh", "-c", "rm -f /tmp/pw; mosquitto_passwd -c -b /tmp/pw me secret && chown mosquitto /tmp/pw && exec mosquitto -c /conf/mosquitto.conf"], { encoding: "utf8" }).trim();
  const docker = (what) => spawnSync("docker", [...what, id], { stdio: "ignore" }); t.after(() => docker(["rm", "-f"]));
  const broker = { host: "localhost", port, user: "me", password: "secret", tls: { ca: fs.readFileSync(path.join(conf, "crt"), "utf8") } }, join = () => until("the broker", () => standInRemote(t, 0, { broker }).catch(() => wait(100).then(() => null)), 10_000);
  let vita = await join();
  const whisper = path.join(home, "bin/whisper-cli"); fs.writeFileSync(whisper, "#!/bin/sh\necho hello there\n", { mode: 0o755 }); fs.writeFileSync(path.join(dir, "models", MODEL), "m");
  fs.writeFileSync(path.join(dir, "broker.json"), JSON.stringify(broker), { mode: 0o600 }); saveSettings(dir, { remote: true, voice: { on: true, program: whisper } });
  let hub = run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock"))); await wait(1200);
  const tell = (name, more) => hook(t, dir, event(name, more), { how: "event" }).done, shown = () => vita.sessions.s, state = () => shown()?.status?.state, asked = (title) => until(`"${title}"`, () => vita.requests().find((q) => q.title.includes(title))), said = (h) => JSON.parse(h.out).hookSpecificOutput;

  await tell("SessionStart", { source: "startup" }); await until("the session", () => state() === "idle");
  let ear = bare(t, dir, event("SessionStart")); await wait(300);
  await vita.send("s", { id: "m1", kind: "text", text: "go on" }); await ear.done; woken(ear, "go on"); await until("delivered", () => shown().replies.at(-1)?.state === "delivered");
  nothing(await tell("UserPromptSubmit", { prompt: "go on" })); ear = bare(t, dir, event("UserPromptSubmit")); await until("running", () => state() === "running");

  const a = hook(t, dir, bash("npm test")); await vita.answer(await asked("npm test"), { choice: "allow" }); await a.done; assert.equal(said(a).decision.behavior, "allow");
  const q = hook(t, dir, event("PreToolUse", { tool_name: "AskUserQuestion", tool_input: { questions: [{ header: "Drink", question: "Which drink?", options: [{ label: "Tea", description: "" }, { label: "Coffee", description: "" }], multiSelect: false }] } })); const one = await until("the question", () => vita.requests().find((x) => x.kind !== "approval"));
  assert.match(JSON.stringify(one), /Which drink\?/); await vita.answer(one, { answers: [{ selected: [1] }] }); await q.done; assert.match(q.out, /Coffee/);

  await vita.send("s", { id: "m2", kind: "stop" }); await until("told to stop", () => shown().replies.at(-1)?.state === "stopping"); assert.equal(JSON.parse((await tell("PostToolUse", { tool_name: "Bash", tool_input: { command: "x" } })).out).continue, false); await until("stopped", () => shown().replies.at(-1)?.state === "stopped");
  await until("idle", () => state() === "idle"); const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(60_000), Buffer.from([0xff, 0xd9])]);
  await vita.send("s", { id: "m3", kind: "text", text: "look", photo: { mime: "image/jpeg", data: jpeg.toString("base64") } }); await ear.done; const file = /\[Photo from the remote control: (.*?) — /.exec(ear.err)?.[1]; assert.ok(file, ear.err); assert.ok(fs.readFileSync(file.replace(/^~/, home)).equals(jpeg));
  await until("a listener for the voice", () => vita.writer); await vita.publish("claude/voice/v1/0", Buffer.alloc(3200)); await vita.publish("claude/voice/v1/end", JSON.stringify({ sid: "s", chunks: 1, ms: 100 })); await until("the text", () => vita.heard?.length); assert.deepEqual(vita.heard, [{ id: "v1", text: "hello there" }]);

  // with the office: to it, and back by the remote's mode
  const c = await office(t, dir); c.on("asks", (l) => { for (const x of l) if (x.at === "office") c.confirm(x.id); }); const b = hook(t, dir, bash("make")); const { rid } = await asked("make"); c.take(c.last[0].id); await until("here", () => c.last[0]?.at === "office" && !vita.requests().length); assert.ok(rid);
  await c.answer(c.last[0].id, { choice: "allow" }); await b.done; assert.equal(said(b).decision.behavior, "allow");
  const d = hook(t, dir, bash("ls -la")); await asked("ls -la"); await vita.setMode("desk"); await until("at the office", () => c.last[0]?.at === "office"); await vita.setMode("sofa"); await asked("ls -la");

  // the broker is killed with an ask open: to the office at once; the remote's late answer counts for nothing
  docker(["kill"]); await until("at the office again", () => c.last[0]?.at === "office", 8000); assert.equal(d.code, null); await c.answer(c.last[0].id, { choice: "deny" }); await d.done; assert.equal(said(d).decision.behavior, "deny");
  docker(["start"]); vita = await join(); await until("the session again", () => state(), 15_000); assert.equal(vita.requests().length, 0);

  // the hub is killed with an ask open: Claude is let go, and nothing of it is left at the remote
  await until("the remote is there again", async () => (await c.remote()).state.online); c.close(); ear = bare(t, dir, event("SessionStart")); const e = hook(t, dir, bash("pwd")); await asked("pwd"); hub.kill("SIGKILL"); await e.done; nothing(e); hub = run(t, dir); await until("taken away", () => vita.requests().length === 0, 10_000); assert.ok(state());
  await wait(1500); await vita.send("s", { id: "m4", kind: "text", text: "still there?" }); await until("woken", () => ear.code !== null, 10_000); woken(ear, "still there?");
  const log = fs.readFileSync(path.join(dir, "hub.log"), "utf8"); for (const no of ["secret", "npm test", "still there", "Coffee"]) assert.ok(!log.includes(no), no); assert.ok(!execFileSync("ps", ["-axo", "command"], { encoding: "utf8" }).split("\n").some((l) => l.includes(dir) && l.includes("secret")));
});
