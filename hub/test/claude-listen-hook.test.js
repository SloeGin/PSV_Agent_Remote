// The hook that listens: messages of the remote reach a waiting Claude.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { SH, SCRIPT, bare, event, hook, withRemote, woken } from "./hooks.js";
import { HUB, until, wait } from "./hubs.js";

test("a message wakes Claude, whole, with several lines; a second listener ends the first; the end of the session ends it", async (t) => {
  const { vita, dir } = await withRemote(t), a = bare(t, dir, event("SessionStart")); await until("known", () => vita.sessions.s?.status?.state === "idle");
  const b = bare(t, dir, event("SessionStart")); await a.done; assert.deepEqual([a.code, a.err], [0, ""]);
  const words = "第一行 \"$HOME\" `x`\n\n%s \\n 你好"; await vita.send("s", { id: "m1", kind: "text", text: words }); await b.done; woken(b, words); await until("delivered", () => vita.sessions.s.replies.at(-1)?.state === "delivered");
  await vita.send("s", { id: "m1", kind: "text", text: words }); const c = bare(t, dir, event("UserPromptSubmit")); await wait(300); assert.equal(c.code, null, "the same one is not taken twice");
  await hook(t, dir, event("SessionEnd"), { how: "event" }).done; await c.done; assert.deepEqual([c.code, c.err], [0, ""]);
  assert.ok(!fs.readdirSync(dir).some((f) => f.startsWith(".answer")));
});
test("the listener ends with its Claude", async (t) => {
  const { vita, dir } = await withRemote(t), script = `const c=require("child_process").spawn(${JSON.stringify(SH)},["-c",${JSON.stringify(`${SH} '${SCRIPT}' listen`)}],{stdio:["pipe","ignore","ignore"],detached:true});c.stdin.end(${JSON.stringify(JSON.stringify(event("SessionStart")))});c.unref();console.log(c.pid);setInterval(()=>{},1000)`;
  const claude = spawn(process.execPath, ["-e", script], { env: { PATH: process.env.PATH, HOME: path.dirname(dir), AGENT_REMOTE_DIR: dir }, stdio: ["ignore", "pipe", "ignore"] }); let pid = 0; claude.stdout.on("data", (d) => { pid ||= Number(d); }); t.after(() => claude.kill("SIGKILL"));
  await until("known", () => vita.sessions.s?.status); claude.kill("SIGKILL"); const t0 = Date.now(); await until("ended", () => { try { process.kill(pid, 0); return false; } catch { return true; } }); assert.ok(Date.now() - t0 < 2500);
});
