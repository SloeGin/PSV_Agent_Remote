// What Claude Code's status events make of its sessions, as the remote shows them.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ClaudeSessions } from "../src/claude-sessions.js";
import { currentTurn, finalTurn, remoteWords } from "../src/claude-turn.js";
import { folder } from "./hubs.js";

const user = (content, kind = "human", more = {}) => ({ type: "user", message: { role: "user", content }, ...(kind && { origin: { kind } }), ...more });
const says = (text, more = {}) => ({ type: "assistant", message: { content: [{ type: "text", text }] }, ...more });
const tool = { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "ls" } }] } }, result = { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } };
const you = (t) => ({ k: "you", t }), it = (t) => ({ k: "assistant", t });
function file(t, entries) { const dir = folder(t); fs.mkdirSync(dir); const f = path.join(dir, "t.jsonl"); fs.writeFileSync(f, entries.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n"); return f; }
const WOKEN = (frame, words) => `<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n<system-reminder>\nStop hook blocking error from command "SessionStart:startup": ${frame}${words}\n\n</system-reminder>`;
const OLD = "Message from the user, sent from their PS Vita remote: ", NEW = "Message from the user, sent from their remote control: ";

test("the last exchange: the last prompt a person typed, and Claude's last words", (t) => {
  assert.deepEqual(currentTurn(file(t, [user("old"), says("old answer"), user("do it"), says("First I look."), tool, result, user("[hand-back] report", "peer"), tool, result, says("chatter", { isSidechain: true }), says("Done.")])), [you("do it"), it("Done.")]);
  assert.deepEqual(currentTurn(file(t, [user("go"), tool])), [you("go")]);
  assert.deepEqual(currentTurn(file(t, [user("hello", null), says("hi")])), [you("hello"), it("hi")]);
  assert.deepEqual(currentTurn(file(t, [user("old"), says("x"), user([{ type: "text", text: "see" }, { type: "image", source: {} }]), says("seen")])), [you("see [image]"), it("seen")]);
  assert.deepEqual(currentTurn(file(t, ["not json", '{"type":"assistant"}', "5"])), []); assert.deepEqual(currentTurn("/nowhere"), []);
  assert.deepEqual(currentTurn(file(t, [user("real"), says("a"), user("This session is being continued", null, { isCompactSummary: true }), user("<task-notification>x</task-notification>", "task-notification"), user("meta", null, { isMeta: true }), says("b")])), [you("real"), it("b")], "a compaction is no prompt");
  const long = currentTurn(file(t, [user("p".repeat(3000)), says("x".repeat(5000))])); assert.deepEqual(long.map((x) => x.t.length), [2001, 4001]);
});
test("only the last 4 MB are read", (t) => {
  const f = file(t, [user("far away"), says("y".repeat(5 << 20)), says("end")]); assert.deepEqual(currentTurn(f), []);
  fs.appendFileSync(f, `${JSON.stringify(user("near"))}\n${JSON.stringify(says("yes"))}\n`); assert.deepEqual(currentTurn(f), [you("near"), it("yes")]);
});
test("a message from the remote is the person's prompt, in its old and its new wrapping", (t) => {
  for (const frame of [OLD, NEW]) {
    assert.deepEqual(currentTurn(file(t, [user("earlier"), says("x"), user(WOKEN(frame, "tell me a joke"), "task-notification"), says("Bugs.")])), [you("tell me a joke"), it("Bugs.")]);
    assert.equal(remoteWords(`${frame}look\n\n[Photo from the ${frame === OLD ? "PS Vita camera" : "remote control"}: /p/a.jpg — view it with the Read tool]`), "look [photo]");
  }
  assert.equal(remoteWords(`${NEW}[Photo from the remote control: /p/a.jpg — view it with the Read tool]`), "[photo]"); assert.equal(remoteWords("Message from somebody"), null);
});
test("the last words of a turn may not be in the file yet", () => {
  assert.deepEqual(finalTurn([you("go"), it("First I look.")], " All done. "), [you("go"), it("All done.")]); assert.deepEqual(finalTurn([you("go")], ""), [you("go")]); assert.deepEqual(finalTurn([], "x"), []);
});

function sessions(more = {}) {
  const c = new ClaudeSessions({ on: () => true, ...more }), seen = []; c.on("session", (s, id) => seen.push(s ? [id, s.state, s.summary, s.items] : [id, null]));
  const send = (hook_event_name, more = {}, headers = {}) => c.event({ hook_event_name, session_id: "s1", cwd: "/w/shop", ...more }, headers);
  return { c, seen, send, last: () => seen.at(-1) };
}
test("a session from its start to its end", (t) => {
  const { c, send, last, seen } = sessions(), f = file(t, [user("do it"), says("Looking.")]);
  assert.match(send("SessionStart", { source: "startup" }).hookSpecificOutput.additionalContext, /Message from the user, sent from their remote control:/); assert.deepEqual(last(), ["s1", "idle", "", []]);
  assert.equal(send("UserPromptSubmit", { prompt: " do it " }), null); assert.deepEqual(last(), ["s1", "running", "", [you("do it")]]);
  send("PostToolUse", { transcript_path: f, tool_name: "Bash" }); assert.deepEqual(last(), ["s1", "running", "", [you("do it"), it("Looking.")]]);
  send("SessionStart", { source: "compact" }); assert.equal(last()[1], "running", "a compaction can come in the middle of a turn");
  send("Stop", { transcript_path: f, last_assistant_message: "All done." }); assert.deepEqual(last(), ["s1", "idle", "All done.", [you("do it"), it("All done.")]]);
  send("Notification", { notification_type: "idle_prompt" }); assert.deepEqual(last(), ["s1", "idle", "All done.", [you("do it"), it("All done.")]]);
  const n = seen.length; send("Notification", { notification_type: "permission_prompt" }); send("SubagentStop"); send("Stop", { session_id: "" }); assert.equal(seen.length, n);
  send("UserPromptSubmit", { prompt: WOKEN(NEW, "and now?") }, { entry: "claude-vscode" }); assert.deepEqual(last()[3], [you("and now?")]); assert.equal(c.sessions.get("s1").client, "vscode");
  send("SessionEnd"); assert.deepEqual(last(), ["s1", null]);
});
test("a long last message is cut; one whose prompt is not in the file any more keeps it", () => {
  const { send, last } = sessions(); send("UserPromptSubmit", { prompt: "go" }); send("Stop", { last_assistant_message: "x".repeat(5000) }); assert.deepEqual([last()[2].length, last()[3][0], last()[3][1].t.length], [4001, you("go"), 4001]);
});
test("switched off: nothing is kept and Claude is told nothing; asked first: the session is known from there", (t) => {
  const off = sessions({ on: () => false }); assert.equal(off.send("SessionStart"), null); off.c.asks({ session_id: "s1", cwd: "/w" }, {}); assert.deepEqual(off.seen, []);
  const { c, last, seen } = sessions(); c.asks({ session_id: "s1", cwd: "/w", transcript_path: file(t, [user("do it")]) }, {}); assert.deepEqual(last(), ["s1", "running", "", [you("do it")]]); assert.equal(seen.length, 1);
});
test("a Claude that was killed: its session goes", () => {
  const { c, send, last } = sessions(); send("SessionStart", {}, { pid: process.pid }); c.look(); assert.equal(last()[1], "idle"); send("UserPromptSubmit", { prompt: "x" }, { pid: 2 ** 30 }); c.look(); assert.deepEqual(last(), ["s1", null]);
});
test("a stop from the remote ends the turn at the next tool; a new prompt forgets it", () => {
  const stops = new Map([["s1", "r1"]]), stopped = [], take = (s) => { const r = stops.get(s) ?? null; stops.delete(s); return r; }, { send, last } = sessions({ takeStop: take, stopped: (s, r) => stopped.push([s, r]) });
  send("UserPromptSubmit", { prompt: "go" }); assert.equal(send("PostToolUse"), null); stops.set("s1", "r2"); const out = send("PostToolUse"); assert.equal(out.continue, false); assert.ok(out.stopReason); assert.deepEqual([last()[1], stopped], ["idle", [["s1", "r2"]]]);
  stops.set("s1", "r3"); send("Stop", { last_assistant_message: "x" }); assert.deepEqual(stopped.at(-1), ["s1", "r3"]);
});
