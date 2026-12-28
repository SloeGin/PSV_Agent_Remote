// Asks as the remote's messages, and its answers back.
import test from "node:test";
import assert from "node:assert/strict";
import { fromWire, parseReply, toWire } from "../src/remote/wire.js";
import { offered } from "../src/desk.js";
import { claudeAsk } from "../src/claude.js";
import { codexAsk } from "../src/codex.js";

const NOW = 1_800_000_000_000, at = { rid: "0123456789ab", now: NOW };
const event = (tool_name, tool_input, more = {}) => ({ hook_event_name: "PermissionRequest", session_id: "s1", cwd: "/w/shop", tool_name, tool_input, ...more });
const claude = (...a) => claudeAsk(event(...a), { terminal: "t1", pid: 5, now: NOW });
const asks = (questions) => claudeAsk({ ...event("AskUserQuestion", { questions }), hook_event_name: "PreToolUse" }, { terminal: "t1", pid: 5, now: NOW });
const Q = (more = {}) => ({ question: "Which?", header: "H", multiSelect: false, options: [{ label: "A", description: "first" }, { label: "B" }], ...more });
const back = (ask, body) => fromWire(ask, at.rid, Buffer.from(typeof body === "string" ? body : JSON.stringify({ rid: at.rid, ...body })));

test("an approval with everything that is allowed by it", () => {
  const w = toWire(claude("Bash", { command: "rm -r build\nls", description: "clean up", run_in_background: true }, { permission_suggestions: [{ type: "addRules", behavior: "allow", rules: [{ toolName: "Bash", ruleContent: "rm:*" }] }] }), at);
  assert.deepEqual({ ...w, body: "" }, { rid: at.rid, kind: "approval", tool: "Bash", title: "rm -r build", body: "", cwd: "/w/shop", timeout_s: 120, ts: NOW / 1000,
    options: [{ id: "allow", label: "Allow" }, { id: "allow_always", label: "Allow for session" }, { id: "deny", label: "Deny" }, { id: "deny_note", label: "Deny with note…" }, { id: "deny_stop", label: "Deny and stop" }] });
  assert.equal(w.body, "rm -r build\nls\n\n# clean up\n\nrun_in_background: true\n\n\"Allow for session\" also allows:\nBash(rm:*)");
  const e = toWire(claude("Edit", { file_path: "/w/a.js", old_string: "1", new_string: "2", replace_all: true }), at);
  assert.equal(e.tool, "Edit"); assert.equal(e.title, "/w/a.js"); assert.equal(e.body, "--- file\n/w/a.js\n--- old\n1\n--- new\n2\n\nreplace_all: true");
  assert.deepEqual(e.options.map((o) => o.id), ["allow", "deny", "deny_note", "deny_stop"]);
  assert.equal([...toWire(claude("Bash", { command: "界".repeat(100) }), at).title].length, 80);
});
test("Codex offers fewer answers, and waits longer than the remote can count", () => {
  const ask = codexAsk({ id: 1, method: "item/commandExecution/requestApproval", params: { threadId: "th", command: "ls", cwd: "/w", availableDecisions: ["accept", "cancel"] } }, { terminal: "t", now: NOW });
  const w = toWire({ ...ask, until: NOW + 9e8 }, at); assert.deepEqual(w.options.map((o) => o.id), ["allow", "deny_stop"]); assert.equal(w.timeout_s, 86400); assert.equal(w.tool, "Bash");
});
test("questions; what the remote would cut is marked", () => {
  const w = toWire(asks([Q(), Q({ question: "How?", multiSelect: true })]), at);
  assert.deepEqual([w.kind, w.title, w.tool, w.timeout_s], ["question", "Which?", "AskUserQuestion", 120]);
  assert.deepEqual(w.questions[0], { header: "H", question: "Which?", multi: false, allow_other: true, options: [{ label: "A", description: "first" }, { label: "B", description: "" }] }); assert.equal(w.questions[1].multi, true);
  const label = "很".repeat(30), long = toWire(asks([Q({ question: "问".repeat(300), options: [{ label, description: "why" }, { label: "B", description: "x".repeat(400) }] })]), at).questions[0];
  const size = (s) => Buffer.byteLength(s);
  assert.ok(size(long.question) <= 511 && long.question.endsWith("…")); assert.ok(size(long.options[0].label) <= 63 && long.options[0].label.endsWith("…"));
  assert.equal(long.options[0].description, `${label} — why`); assert.ok(size(long.options[1].description) <= 159 && long.options[1].description.endsWith("…"));
});
test("what the remote cannot show whole is not for it", () => {
  assert.equal(toWire({ ...claude("Bash", { command: "ls" }), cut: true }, at), null);
  assert.equal(toWire(asks([1, 2, 3, 4, 5].map((n) => Q({ question: `${n}?` }))), at), null);
  assert.equal(toWire(asks([Q({ options: ["a", "b", "c", "d", "e"].map((label) => ({ label })) })]), at), null);
  assert.equal(toWire(claude("Bash", { command: "界".repeat(50_000) }), at), null, "over its longest message");
  assert.equal(toWire(claude("Bash", { command: "ls" }), { ...at, now: NOW + 120_000 }), null, "no time left");
});
test("answers to an approval", () => {
  const ask = claude("Bash", { command: "ls" }, { permission_suggestions: [{ type: "setMode", mode: "acceptEdits" }] });
  for (const [wire, ours] of [["allow", "allow"], ["allow_always", "allow_session"], ["deny", "deny"], ["deny_stop", "deny_stop"]]) assert.deepEqual(back(ask, { choice: wire }), { choice: ours });
  assert.deepEqual(back(ask, { choice: "deny_note", note: " no " }), { choice: "deny_note", note: "no" }); assert.equal(back(ask, { choice: "mac" }), "release");
  for (const bad of ["", "{", "null", "[]", { choice: "allow_session" }, { choice: "ALLOW" }, { choice: "deny_note" }, { choice: "deny_note", note: " " }, { choice: 1 }, { rid: "other", choice: "allow" }, { answers: [] }]) assert.equal(back(ask, bad), null, JSON.stringify(bad));
  assert.equal(back(claude("Bash", { command: "ls" }), { choice: "allow_always" }), null, "not offered");
});
test("answers to questions", () => {
  const ask = asks([Q(), Q({ question: "How?", multiSelect: true })]), good = back(ask, { answers: [{ selected: [1] }, { selected: [1, 0], other: " mine " }] });
  assert.deepEqual(good, { answers: [["B"], ["A", "B", "mine"]] }); assert.ok(offered(ask, good));
  assert.deepEqual(back(ask, { answers: [{ selected: [], other: "x" }, { selected: [0], other: "A" }] }), { answers: [["x"], ["A"]] }); assert.equal(back(ask, { choice: "mac" }), "release");
  for (const bad of [[{ selected: [0] }], [{ selected: [2] }, { selected: [0] }], [{ selected: [0, 1] }, { selected: [0] }], [{ selected: [0], other: "x" }, { selected: [0] }], [{ selected: [] }, { selected: [0] }], [{ selected: ["0"] }, { selected: [0] }], [{ selected: [0] }, { selected: [0, 0] }], [null, { selected: [0] }], "no"])
    assert.equal(back(ask, { answers: bad }), null, JSON.stringify(bad));
  const fixed = { ...ask, questions: ask.questions.map((q) => ({ ...q, freeText: false })) }; assert.equal(back(fixed, { answers: [{ other: "x" }, { selected: [0] }] }), null);
});
test("messages from the remote", () => {
  const of = (m) => parseReply(Buffer.from(typeof m === "string" ? m : JSON.stringify(m))), jpeg = Buffer.from([0xff, 0xd8, 0xff, 1, 2]), photo = { mime: "image/jpeg", data: jpeg.toString("base64") };
  assert.deepEqual(of({ id: "r1", kind: "text", text: " go on " }), { id: "r1", kind: "text", text: "go on", photo: null });
  assert.deepEqual(of({ id: "r1", kind: "stop" }), { id: "r1", kind: "stop", text: "", photo: null }); assert.equal(of({ id: "r1", kind: "cancel" }).kind, "cancel");
  assert.deepEqual(of({ id: "r1", kind: "text", text: "", photo }).photo, jpeg);
  for (const bad of [{ mime: "image/png", data: photo.data }, { mime: "image/jpeg", data: "@@" }, { mime: "image/jpeg", data: "AAAA" }, { mime: "image/jpeg", data: Buffer.concat([jpeg, Buffer.alloc(131072)]).toString("base64") }, "x", null]) assert.equal(of({ id: "r1", kind: "text", text: "look", photo: bad }).kind, "invalid");
  for (const none of ["", "{", "3", { kind: "text", text: "x" }, { id: "x".repeat(65), kind: "stop" }, { id: "r", kind: "run" }, { id: "r", kind: "text", text: " " }, { id: "r", kind: "text", text: 4 }]) assert.equal(of(none), null, JSON.stringify(none));
});
