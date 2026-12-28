// What Claude Code's hook tells the hub of a session.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { event, hook, nothing, office, withRemote } from "./hooks.js";
import { HubClient } from "../src/client.js";
import { bash, folder, run, until } from "./hubs.js";

test("status events: nothing without a hub, given up after a second when it hangs", async (t) => {
  const dir = folder(t), tell = (e) => hook(t, dir, e, { how: "event" }).done;
  await tell(event("Stop")); for (let i = 0; i < 3; i++) { const h = await tell(event("Stop")); nothing(h); assert.ok(h.ms < 1000, `${h.ms} ms`); }
  const c = run(t, dir); await until("a hub", () => fs.existsSync(path.join(dir, "hub.sock"))); nothing(await tell(event("SessionStart")));
  c.kill("SIGSTOP"); const h = await tell(event("Stop")); nothing(h); assert.ok(h.ms < 2500, `${h.ms} ms`);
});
test("with the remote on: Claude is told of it, its session is shown, and what its own dialog has answered goes from the remote", async (t) => {
  const { vita, dir } = await withRemote(t);
  const tell = (name, more) => hook(t, dir, event(name, more), { how: "event", env: { CLAUDE_CODE_ENTRYPOINT: "claude-vscode" } }).done, shown = () => vita.sessions.s?.status;
  const start = await tell("SessionStart", { source: "startup" }); assert.equal(JSON.parse(start.out).hookSpecificOutput.hookEventName, "SessionStart"); await until("idle", () => shown()?.state === "idle"); assert.equal(shown().client, "vscode");
  nothing(await tell("UserPromptSubmit", { prompt: "go" })); await until("running", () => shown().state === "running"); assert.deepEqual(vita.sessions.s.turn, [{ k: "you", t: "go" }]);
  const a = hook(t, dir, bash("ls")), other = hook(t, dir, bash("pwd")); await until("both", () => vita.requests().length === 2); assert.equal(shown().state, "waiting");
  nothing(await tell("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" }, tool_response: "x".repeat(5 << 20) })); nothing(await a.done); await until("one", () => vita.requests().length === 1); assert.equal(vita.requests()[0].title, "pwd"); assert.equal(shown().state, "waiting");
  nothing(await tell("Stop", { last_assistant_message: "Done." })); nothing(await other.done); await until("idle", () => shown().state === "idle"); assert.equal(shown().summary, "Done."); assert.equal(vita.requests().length, 0);
  nothing(await tell("SessionEnd")); await until("gone", () => !shown());
});
test("the office is told how each ask ended, before it is gone from the list", async (t) => {
  const { dir } = await withRemote(t), c = await office(t, dir), seen = []; c.on("closed", (id, end, by) => seen.push([end, by])); c.on("asks", (l) => seen.push(l.length));
  const a = hook(t, dir, bash("ls")); await until("asked", () => seen.at(-1) === 1); seen.length = 0;
  nothing(await hook(t, dir, event("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }), { how: "event" }).done); nothing(await a.done); await until("told", () => seen.length >= 2); assert.deepEqual(seen.slice(0, 2), [["gone", null], 0]);
});
test("a client that shows nothing hears of the sessions, and nothing of what is asked", async (t) => {
  const { dir } = await withRemote(t), c = new HubClient({ dir, name: "editor", shows: false }), heard = []; c.on("asks", (l) => heard.push(...l)); let list = null; c.on("sessions", (l) => { list = l; }); t.after(() => c.close()); c.connect(); await until("the list", () => list); assert.deepEqual(list, []);
  nothing(await hook(t, dir, event("UserPromptSubmit", { prompt: "a secret" }), { how: "event" }).done); await until("running", () => list.length); assert.deepEqual(list, [{ id: "s", agent: "claude", project: "shop", state: "running" }]);
  const a = hook(t, dir, { ...bash("ls secret"), cwd: "/w/shop" }); await until("waiting", () => list[0].state === "waiting"); assert.ok(!JSON.stringify([list, heard]).includes("secret")); assert.deepEqual(heard, []);
  await hook(t, dir, event("SessionEnd"), { how: "event" }).done; await a.done; await until("gone", () => !list.length);
});
