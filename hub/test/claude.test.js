// Claude Code's hook events as asks, and the answers as Claude wants them.
import test from "node:test";
import assert from "node:assert/strict";
import { claudeAsk, claudeReply } from "../src/claude.js";

const FROM = { terminal: "t1", pid: 42, now: 1000 };
const event = (tool_name, tool_input, more = {}) => ({
  session_id: "s1", cwd: "/work", permission_mode: "default", hook_event_name: "PermissionRequest", tool_name, tool_input, ...more });
const ask = (...a) => claudeAsk(event(...a), FROM);

test("a command: what runs, the agent's words and every other parameter are apart", () => {
  const a = ask("Bash", { command: "npm test\nrm x", description: "Run the tests", dangerouslyDisableSandbox: true, run_in_background: true });
  assert.deepEqual(a.runs, [{ label: "command", text: "npm test\nrm x" }]);
  assert.equal(a.says, "Run the tests");
  assert.deepEqual(a.more, [{ name: "dangerouslyDisableSandbox", value: "true" }, { name: "run_in_background", value: "true" }]);
  assert.deepEqual(a.origin, { terminal: "t1", chat: null, pid: 42, cwd: "/work", session: "s1" });
  assert.deepEqual([a.kind, a.app, a.cut, a.until, a.last, a.choices], ["approval", "claude-code", false, 121_000, 241_000, ["allow", "deny", "deny_note", "deny_stop"]]);
  assert.notEqual(a.id, ask("Bash", { command: "npm test" }).id);
});

test("files and other tools", () => {
  const e = ask("Edit", { file_path: "/a", old_string: "x", new_string: "y", replace_all: true });
  assert.deepEqual(e.runs, [{ label: "file", text: "/a" }, { label: "old", text: "x" }, { label: "new", text: "y" }]);
  assert.deepEqual(e.more, [{ name: "replace_all", value: "true" }]);
  assert.deepEqual(ask("Write", { file_path: "/a", content: "hi" }).runs, [{ label: "file", text: "/a" }, { label: "content", text: "hi" }]);
  const m = ask("mcp__mail__send", { to: "x@example.com", body: { a: 1 } });
  assert.deepEqual(m.runs, [{ label: "tool", text: "mcp__mail__send" }]);
  assert.deepEqual(m.more, [{ name: "to", value: "x@example.com" }, { name: "body", value: '{\n  "a": 1\n}' }]);
  assert.deepEqual(ask("Bash", { command: ["odd"] }).more, [{ name: "command", value: '[\n  "odd"\n]' }], "a parameter of another shape is shown, not dropped");
});

test("what cannot be seen is made visible", () => {
  const a = ask("Bash", { command: "a\u202eb\u0007c\u200bd\r\n\te\u2066\u{e0041}" });
  assert.equal(a.runs[0].text, "a\\u{202e}b\\u{7}c\\u{200b}d\\u{d}\n\te\\u{2066}\\u{e0041}");
  assert.equal(ask("Bash", { command: "echo 你好 👍" }).runs[0].text, "echo 你好 👍");
});

test("too long to show: cut, and said so", () => {
  const a = ask("Write", { file_path: "/a", content: "x".repeat(70_000) });
  assert.equal(a.cut, true);
  assert.ok(JSON.stringify(a).length < 70_000);
  const many = ask("mcp__x__y", Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${i}`, "y".repeat(400)])));
  assert.equal(many.cut, true);
  assert.equal(ask("Write", { file_path: "/a", content: "x".repeat(60_000) }).cut, false);
});

const RULES = [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "npm i" }, { toolName: "WebFetch" }], behavior: "allow", destination: "localSettings" },
  { type: "addDirectories", directories: ["/tmp/w"], destination: "session" }, { type: "setMode", mode: "acceptEdits", destination: "session" }];
test("the rules of 'for this session' are listed one by one, or it is not offered", () => {
  const a = ask("Bash", { command: "npm i" }, { permission_suggestions: RULES });
  assert.deepEqual(a.rules, [{ kind: "rule", text: "Bash(npm i)" }, { kind: "rule", text: "WebFetch" }, { kind: "folder", text: "/tmp/w" }, { kind: "mode", text: "acceptEdits" }]);
  assert.ok(a.choices.includes("allow_session"));
  for (const odd of [{ type: "somethingNew" }, { type: "setMode", mode: "bypassPermissions" }, { type: "addRules", rules: [{ toolName: "Bash" }], behavior: "deny" }, { type: "addRules", rules: [{}], behavior: "allow" }, null]) {
    const b = ask("Bash", { command: "npm i" }, { permission_suggestions: [...RULES, odd] });
    assert.ok(!b.choices.includes("allow_session"), JSON.stringify(odd));
    assert.deepEqual(b.rules, []);
  }
});

const QUESTIONS = { questions: [
  { question: "Which?", header: "Drink", multiSelect: false, options: [{ label: "Tea", description: "hot" }, { label: "Coffee", description: "" }] },
  { question: "Extras?", header: "With", multiSelect: true, options: [{ label: "Milk" }] }] };
const asking = (input) => ({ ...event("AskUserQuestion", input), hook_event_name: "PreToolUse" });
test("questions", () => {
  const a = claudeAsk(asking(QUESTIONS), FROM);
  assert.equal(a.kind, "question");
  assert.deepEqual(a.choices, []);
  assert.deepEqual(a.questions, [
    { header: "Drink", question: "Which?", multi: false, freeText: true, options: [{ label: "Tea", description: "hot" }, { label: "Coffee", description: "" }] },
    { header: "With", question: "Extras?", multi: true, freeText: true, options: [{ label: "Milk", description: "" }] }]);
  const twice = { questions: [QUESTIONS.questions[0], QUESTIONS.questions[0]] };
  for (const bad of [{}, { questions: [] }, { questions: "x" }, { questions: [{}] }, twice, { questions: [{ ...QUESTIONS.questions[0], question: "x".repeat(70_000) }] }])
    assert.equal(claudeAsk(asking(bad), FROM), null, "left to Claude's own dialog");
});

test("nothing else is an ask", () => {
  for (const e of [null, 5, {}, event("Bash", null), event("ExitPlanMode", { plan: "x" }), event("AskUserQuestion", QUESTIONS), { ...event("Bash", { command: "x" }), hook_event_name: "PreToolUse" }, { ...event("Bash", { command: "x" }), hook_event_name: "Stop" }])
    assert.equal(claudeAsk(e, FROM), null);
});

test("the answers, as Claude's hooks give them", () => {
  const e = event("Bash", { command: "npm i" }, { permission_suggestions: RULES });
  const out = (a) => claudeReply(e, a)?.hookSpecificOutput;
  assert.deepEqual(out({ choice: "allow" }), { hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
  assert.deepEqual(out({ choice: "allow_session" }).decision, { behavior: "allow", updatedPermissions: RULES.map((r) => ({ ...r, destination: "session" })) });
  assert.equal(RULES[0].destination, "localSettings", "the event itself is not changed");
  const deny = out({ choice: "deny" }).decision;
  assert.equal(deny.behavior, "deny"); assert.ok(deny.message); assert.ok(!("interrupt" in deny));
  assert.ok(out({ choice: "deny_note", note: "  use pnpm " }).decision.message.endsWith("use pnpm"));
  assert.equal(claudeReply(e, { choice: "deny_note", note: " " }), null);
  assert.equal(out({ choice: "deny_stop" }).decision.interrupt, true);
  assert.equal(claudeReply(e, { choice: "nope" }), null);
  assert.deepEqual(claudeReply(asking({ ...QUESTIONS, x: 1 }), { answers: [["Tea"], ["Milk", "oat"]] }), { hookSpecificOutput: {
    hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...QUESTIONS, x: 1, answers: { "Which?": "Tea", "Extras?": "Milk, oat" } } } });
});

test("nothing invisible stays unmarked, but emoji and words do", () => {
  const shown = (s) => ask("Bash", { command: s }).runs[0].text;
  for (const c of ["200c", "200d", "34f", "115f", "3164", "ffa0", "2800", "17b4", "180b", "1d173", "fe0f", "e0100", "a0", "2003", "3000", "202f"]) assert.equal(shown(`a${String.fromCodePoint(parseInt(c, 16))}b`), `a\\u{${c}}b`);
  for (const s of ["👩‍💻 ✔️ 👍🏽", "한국어 ไทย नमस्ते é", "a b\tc\nd"]) assert.equal(shown(s), s);
});
test("a long note arrives whole", () => {
  const note = "x".repeat(5000);
  assert.ok(claudeReply({ hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: {} }, { choice: "deny_note", note }).hookSpecificOutput.decision.message.endsWith(note));
});
