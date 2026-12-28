// The script that Claude Code runs, with a real shell and a real curl. AGENT_REMOTE_TEST_SH names another shell.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { curls, hook, nothing, office } from "./hooks.js";
import { bash, folder, run, until, wait } from "./hubs.js";

test("no hub, no folder, no script, no curl: nothing, at once", async (t) => {
  const dir = folder(t);
  await hook(t, dir, bash("ls")).done;   // the first start of a program is slow
  for (let i = 0; i < 3; i++) { const h = await hook(t, dir, bash("ls")).done; nothing(h); assert.ok(h.ms < 1000, `${h.ms} ms`); }
  nothing(await hook(t, dir, bash("ls"), { script: "/nowhere/claude.sh" }).done);
  run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const bin = path.join(path.dirname(dir), "bin"); fs.mkdirSync(bin);
  for (const b of ["sh", "cat", "ps"]) fs.symlinkSync(execFileSync("/bin/sh", ["-c", `command -v ${b}`], { encoding: "utf8" }).trim(), path.join(bin, b));
  nothing(await hook(t, dir, bash("ls"), { env: { PATH: bin } }).done);
});

test("the answer arrives, and who asked", async (t) => {
  const dir = folder(t); run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const c = await office(t, dir), text = "printf '%s' \"$HOME\" `x` \\n 你好 %";
  const h = hook(t, dir, bash(text), { env: { HC_TERMINAL_ID: "t-7" } });
  const [ask] = await until("the ask", () => c.last.length && c.last);
  assert.equal(ask.runs[0].text, text);
  assert.deepEqual([ask.origin.terminal, ask.origin.pid], ["t-7", process.pid], "the nearest process that is no shell");
  c.confirm(ask.id);
  const [line] = curls(dir), token = fs.readFileSync(path.join(dir, "hook.token"), "utf8").trim().split(" ").at(-1);
  assert.ok(line); assert.ok(!line.includes(token) && !line.includes("printf"), "no secret and no command where ps shows it");
  await wait(1200);
  await c.answer(ask.id, { choice: "deny_note", note: "用 pnpm \\ \"x\" $HOME" });
  await h.done;
  assert.equal(h.code, 0); assert.equal(h.err, ""); assert.ok(h.out.startsWith("{"), JSON.stringify(h.out.slice(0, 20)));
  assert.ok(JSON.parse(h.out).hookSpecificOutput.decision.message.endsWith("用 pnpm \\ \"x\" $HOME"));
});

test("nothing it started keeps its output open once it has ended: Claude refuses such an answer", async (t) => {
  const dir = folder(t); run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const c = await office(t, dir), held = [];
  for (const ms of [200, 500, 800]) {
    const h = hook(t, dir, bash(`echo ${ms}`)), ask = await until("the ask", () => c.last.find((a) => a.runs[0].text === `echo ${ms}`));
    c.confirm(ask.id); await wait(ms); await c.answer(ask.id, { choice: "allow" }); await h.done;
    assert.ok(h.out.startsWith("{")); held.push(h.heldMs);
  }
  assert.ok(Math.max(...held) < 100, `${held} ms`);
});

test("a hub that hangs is given up after three seconds", async (t) => {
  const dir = folder(t), hub = run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const c = await office(t, dir);
  hub.kill("SIGSTOP"); const early = hook(t, dir, bash("ls"));
  await early.done; nothing(early); assert.ok(early.ms > 2000 && early.ms < 5000, `${early.ms} ms`);
  hub.kill("SIGCONT"); await wait(200);
  const h = hook(t, dir, bash("pwd"));
  const ask = await until("the ask", () => c.last.find((a) => a.runs[0].text === "pwd"));
  c.confirm(ask.id); await wait(300);
  hub.kill("SIGSTOP"); const t0 = Date.now();
  await h.done; nothing(h); assert.ok(Date.now() - t0 < 6000);
});

test("half an answer is none; a refusal's text is none", async (t) => {
  for (const reply of [(res) => { res.write('\n{"hookSpecificOutput":'); setTimeout(() => res.destroy(), 50); }, (res) => { res.statusCode = 500; res.end("{\"oops\":1}"); }]) {
    const dir = folder(t); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "hook.token"), "Authorization: Bearer x\n");
    const s = http.createServer((req, res) => { req.resume(); req.on("end", () => reply(res)); });
    await new Promise((r) => s.listen(path.join(dir, "hub.sock"), r)); t.after(() => { s.closeAllConnections(); s.close(); });
    nothing(await hook(t, dir, bash("ls")).done);
  }
});

test("a hook that Claude ends takes its curl along, and the ask is gone", async (t) => {
  const dir = folder(t); run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const c = await office(t, dir), h = hook(t, dir, bash("ls"));
  const [ask] = await until("the ask", () => c.last.length && c.last);
  c.confirm(ask.id); await wait(200);
  assert.equal(curls(dir).length, 1);
  const group = execFileSync("ps", ["-axo", "pgid=,ppid=,pid=,command="], { encoding: "utf8" }).split("\n").map((l) => l.trim().split(/\s+/)).filter((l) => Number(l[0]) === h.pid);
  const curl = group.find((l) => /(^|\/)curl$/.test(l[3]));
  process.kill(Number(curl[1]), "SIGTERM");   // the script alone, not its group
  await until("no curl", () => !curls(dir).length, 1500);
  await until("no ask", () => !c.last.length, 1500);
  await h.done; assert.equal(h.out, "");
});

test("when only the outer shell is ended, the ask goes as well", async (t) => {
  const dir = folder(t); run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock")));
  const c = await office(t, dir), h = hook(t, dir, bash("ls"));
  const [ask] = await until("the ask", () => c.last.length && c.last); c.confirm(ask.id);
  process.kill(h.pid, "SIGKILL");
  await until("no ask", () => !c.last.length, 3000); await until("no curl", () => !curls(dir).length, 1500);
  assert.deepEqual(await c.answer(ask.id, { choice: "allow" }), { ok: false, reason: "gone" });
});
