// Codex hired from the office: its private App Server as a source of asks.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CodexServers, codexAsk, codexReply } from "../src/codex.js";
import { Desk } from "../src/desk.js";
import { folder, until, wait } from "./hubs.js";
import { command, fakeCodex, input } from "./fake-codex.js";

const FROM = { terminal: "t-1", now: 1000 };
test("a command as an ask", () => {
  const a = codexAsk(command(5), FROM);
  assert.deepEqual([a.kind, a.app, a.runs, a.says], ["approval", "codex", [{ label: "command", text: "npm i" }], "Needs the packages"]);
  assert.deepEqual(a.choices, ["allow", "allow_session", "deny_stop"]);
  assert.deepEqual(a.rules, [{ kind: "rule", text: "npm i" }]);
  assert.deepEqual(a.origin, { terminal: "t-1", chat: null, pid: null, cwd: "/w", session: "th1" });
  assert.deepEqual(a.more, [{ name: "cwd", value: "/w" }]);
  assert.deepEqual(codexAsk(command(5, { availableDecisions: undefined }), FROM).choices, ["allow", "deny", "deny_stop"]);
  assert.deepEqual(codexAsk(command(5, { additionalPermissions: { network: true } }), FROM).more[1], { name: "additionalPermissions", value: '{\n  "network": true\n}' });
  assert.equal(codexAsk(command(5, { command: "x".repeat(70_000) }), FROM).cut, true);
  for (const [c, d] of [["allow", "accept"], ["allow_session", "acceptForSession"], ["deny", "decline"], ["deny_stop", "cancel"]]) assert.deepEqual(codexReply(command(5), { choice: c }), { decision: d });
});
test("a question as an ask", () => {
  const a = codexAsk(input(6), FROM);
  assert.equal(a.kind, "question");
  assert.deepEqual(a.questions.map((q) => [q.question, q.multi, q.freeText, q.options.length]), [["Which?", false, false, 2], ["Called?", false, true, 1]]);
  assert.deepEqual(codexReply(input(6), { answers: [["SQLite"], [" my app "]] }), { answers: { q1: { answers: ["SQLite"] }, q2: { answers: ["my app"] } } });
  assert.equal(codexAsk(input(6, { autoResolutionMs: 60_000 }), FROM).until, 61_000);
});
test("what stays in Codex's own dialog", () => {
  const secret = input(7); secret.params.questions[0].isSecret = true;
  for (const r of [secret, input(7, { isBlocking: false }), input(7, { questions: [] }), command(7, { networkApprovalContext: { host: "x" } }), command(7, { command: "" }), command(7, { availableDecisions: [{ acceptWithExecpolicyAmendment: {} }] }),
    { id: 7, method: "item/fileChange/requestApproval", params: { threadId: "th1" } }, { id: 7, method: "item/permissions/requestApproval", params: {} }, { id: 7, method: "x" }, null])
    assert.equal(codexAsk(r, FROM), null);
});

function setup(t) {
  const root = path.join(folder(t), "codex"); fs.mkdirSync(root, { recursive: true });
  const desk = new Desk(), servers = new CodexServers({ desk, root, scanMs: 50, takenMs: 400 }), closed = [];
  desk.on("open", (a) => desk.confirm(a.id, "office")); desk.on("close", (id, end) => closed.push(end));
  servers.start(); t.after(() => servers.stop());
  const only = () => until("the ask", () => desk.list().length === 1 && desk.list()[0]);
  return { root, desk, servers, closed, only };
}

test("asked, answered, and taken by Codex", async (t) => {
  const { root, desk, only, closed } = setup(t), f = await fakeCodex(t, root);
  await until("joined", () => f.calls.includes("thread/resume"));
  f.ask(command(11));
  const a = await only();
  assert.equal(a.origin.terminal, "t-1");
  assert.deepEqual(await desk.answer(a.id, { choice: "allow" }, "office"), { ok: true });
  assert.deepEqual(f.replies, [{ id: 11, result: { decision: "accept" } }]);
  assert.deepEqual(closed, ["answered"]);
  f.resolve = false; f.ask(command("12"));
  assert.deepEqual(await desk.answer((await only()).id, { choice: "allow" }, "office"), { ok: false, reason: "undelivered" });
});

test("answered in the terminal, its turn over, changed, or its pane closed: gone", async (t) => {
  const { root, desk, only, closed } = setup(t), f = await fakeCodex(t, root);
  await until("joined", () => f.calls.includes("thread/resume"));
  f.ask(command(1)); await only(); f.tell({ method: "serverRequest/resolved", params: { threadId: "th1", requestId: 1 } });
  await until("one", () => closed.length === 1);
  f.ask(command(2)); await only(); f.tell({ method: "turn/completed", params: { threadId: "th1", turn: { id: "tu1" } } });
  await until("two", () => closed.length === 2);
  f.ask(command(3)); const old = await only();
  f.ask(command(3, { command: "rm -rf x" }));
  const next = await until("the changed one", () => desk.list().find((a) => a.id !== old.id));
  assert.equal(next.runs[0].text, "rm -rf x");
  assert.deepEqual(await desk.answer(old.id, { choice: "allow" }, "office"), { ok: false, reason: "gone" });
  f.close();
  await until("no ask", () => !desk.list().length);
  assert.deepEqual([...new Set(closed)], ["gone"]); assert.deepEqual(f.replies, []);
});

test("asked before the hub came, and offered again after it was let go", async (t) => {
  const { root, desk, servers, only, closed } = setup(t), f = await fakeCodex(t, root, { pane: "pane.bbbbbbbb" });
  f.ask(command(1));
  const a = await only(); desk.release(a.id);
  assert.deepEqual(closed, ["released"]); assert.deepEqual(f.replies, [], "Codex is told nothing: its own dialog is open");
  await wait(200); assert.equal(desk.list().length, 0);
  servers.offerAgain();
  assert.notEqual((await only()).id, a.id);
});

test("panes come and go; a silent, a foreign and an unnamed one harm nobody", async (t) => {
  const { root, desk } = setup(t);
  const silent = await fakeCodex(t, root, { pane: "pane.silent00", silent: true });
  const open = await fakeCodex(t, root, { pane: "pane.open0000", mode: 0o777 });
  const nameless = await fakeCodex(t, root, { pane: "pane.nameless", terminal: null });
  const title = await fakeCodex(t, root, { pane: "pane.titles00", threads: [{ id: "th1", cwd: "/w", source: "cli", threadSource: "thread_title" }, { id: "th2", source: "exec" }] });
  const good = await fakeCodex(t, root, { pane: "pane.good0000", terminal: "t-9" });
  await until("joined", () => good.calls.includes("thread/resume"));
  await wait(200);
  assert.equal(open.sockets.size, 0); assert.equal(nameless.sockets.size, 0); assert.ok(!title.calls.includes("thread/resume")); assert.ok(silent.sockets.size <= 1);
  good.ask(command(1)); await until("the ask", () => desk.list()[0]?.origin.terminal === "t-9");
});

const asks = (id, questions = [{ title: "Which food?", options: ["Sushi", "Ramen"] }], status = "completed", after = []) => ({ id, status, items: [{ type: "userMessage", content: [{ type: "text", text: "ask me" }] },
  { type: "agentMessage", id: "c1", text: "Which food?\n- Sushi\n- Ramen", phase: "final_answer", delivery: "async", questions }, { type: "agentMessage", id: "m1", text: "", phase: "final_answer", delivery: null, questions: null }, ...after] });
test("a question Codex does not wait for: asked once its turn is over, and the answer is a message", async (t) => {
  const { root, desk, only, closed } = setup(t), f = await fakeCodex(t, root);
  await until("joined", () => f.calls.includes("thread/resume"));
  f.turn(asks("tu1", undefined, "inProgress")); await wait(300); assert.equal(desk.list().length, 0, "it still works");
  f.turn(asks("tu1"));
  const a = await only();
  assert.deepEqual([a.kind, a.app, a.later, a.origin.terminal, a.questions], ["question", "codex", true, "t-1", [{ header: "", question: "Which food?", multi: false, freeText: true, options: [{ label: "Sushi", description: "" }, { label: "Ramen", description: "" }] }]]);
  assert.deepEqual(await desk.answer(a.id, { answers: [["Ramen"]] }, "office"), { ok: true });
  assert.deepEqual(f.inputs.map((i) => [i.threadId, i.input]), [["th1", [{ type: "text", text: "Ramen", text_elements: [] }]]]);
  await wait(300); assert.equal(desk.list().length, 0); assert.deepEqual(closed, ["answered"]);
});
test("several such questions are answered in one message, each by its name", async (t) => {
  const { root, desk, only } = setup(t), f = await fakeCodex(t, root, { turns: [asks("tu1", [{ title: "Food?", options: ["Sushi"] }, { title: "Drink?", options: ["Tea"] }])], threads: [{ id: "th1", cwd: "/w", source: "cli", status: { type: "idle" } }] });
  const a = await only();   // asked before the hub came
  await desk.answer(a.id, { answers: [["Sushi"], ["just water"]] }, "office");
  assert.equal(f.inputs[0].input[0].text, "Food?\nSushi\n\nDrink?\njust water");
});
test("such a question is over when another message was sent; without options, interrupted or answered it is none", async (t) => {
  const { root, desk, only, closed } = setup(t), f = await fakeCodex(t, root);
  await until("joined", () => f.calls.includes("thread/resume"));
  f.turn(asks("tu1")); await only();
  f.turn({ id: "tu2", status: "inProgress", items: [] }); await until("over", () => closed.length === 1); assert.deepEqual(closed, ["gone"]);
  for (const turn of [asks("tu3", [{ title: "Name?", options: null }]), asks("tu4", undefined, "interrupted"), asks("tu5", undefined, "completed", [{ type: "userMessage", content: [{ type: "text", text: "Sushi" }] }])]) { f.turn(turn); await wait(300); assert.equal(desk.list().length, 0, turn.id); }
});
