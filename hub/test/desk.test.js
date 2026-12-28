// The desk for asks: who may answer what, and for how long.
import test from "node:test";
import assert from "node:assert/strict";
import { Desk } from "../src/desk.js";

const T0 = 1_000_000;
function setup() {
  const clock = { t: T0 }, closed = [], opened = [], moved = [];
  const desk = new Desk({ now: () => clock.t });
  desk.on("moved", (a) => moved.push([a.id, a.at]));
  desk.on("open", (a) => opened.push(a.id));
  desk.on("close", (id, end, client) => closed.push([id, end, client]));
  const go = (ms) => { clock.t += ms; desk.tick(); };
  return { clock, closed, opened, moved, desk, go };
}
const approval = (id, more = {}) => ({
  id, kind: "approval", app: "claude-code", origin: { terminal: "t1", pid: 7, cwd: "/w", session: "s1" },
  runs: [{ label: "command", text: "ls" }], says: "", more: [], rules: [], cut: false,
  choices: ["allow", "deny", "deny_note"], questions: [], until: T0 + 120_000, ...more,
});
const question = (id, more = {}) => approval(id, {
  kind: "question", choices: [], runs: [], questions: [
    { header: "Drink", question: "Which?", multi: false, freeText: false, options: [{ label: "Tea", description: "" }, { label: "Coffee", description: "" }] },
    { header: "With", question: "Extras?", multi: true, freeText: true, options: [{ label: "Milk", description: "" }, { label: "Sugar", description: "" }] },
  ], ...more,
});
/** Puts an ask and records what was delivered. */
function put(desk, ask, ok = true) {
  const got = [];
  desk.put(ask, async (a) => { got.push(a); return ok; });
  return got;
}

test("an ask nobody confirms within a second goes back to the agent", () => {
  const { desk, go, closed, opened } = setup(), got = put(desk, approval("a"));
  assert.deepEqual(opened, ["a"]);
  go(999); assert.deepEqual(got, []);
  go(1); assert.deepEqual(got, [null]);
  assert.deepEqual(closed, [["a", "released", null]]);
  assert.deepEqual(desk.list(), []);
});

test("a confirmed ask stays until its time is up", () => {
  const { desk, go, closed } = setup(), got = put(desk, approval("a"));
  assert.equal(desk.confirm("a", "office"), true);
  assert.equal(desk.confirm("nope", "office"), false);
  go(119_999); assert.deepEqual(got, []);
  go(1); assert.deepEqual(got, [null]);
  assert.deepEqual(closed, [["a", "released", null]]);
});

test("the first answer is delivered, a second one finds nothing", async () => {
  const { desk, closed } = setup(), got = put(desk, approval("a"));
  desk.confirm("a", "office");
  const both = await Promise.all([desk.answer("a", { choice: "allow" }, "office"), desk.answer("a", { choice: "deny" }, "ext")]);
  assert.deepEqual(both, [{ ok: true }, { ok: false, reason: "gone" }]);
  assert.deepEqual(got, [{ choice: "allow" }]);
  assert.deepEqual(closed, [["a", "answered", "office"]]);
});

test("no answer in the last five seconds, nor after a sleep past the end", async () => {
  const { desk, clock } = setup(), got = put(desk, approval("a")), slept = put(desk, approval("b"));
  desk.confirm("a", "office"); desk.confirm("b", "office");
  clock.t = T0 + 115_000;
  assert.deepEqual(await desk.answer("a", { choice: "allow" }, "office"), { ok: false, reason: "late" });
  assert.deepEqual(got, []);
  clock.t = T0 + 9_000_000;   // no tick came in between
  assert.deepEqual(await desk.answer("b", { choice: "allow" }, "office"), { ok: false, reason: "gone" });
  assert.deepEqual(slept, [null]);
});

test("only what was offered can be answered", async () => {
  const { desk } = setup(), got = put(desk, approval("a", { choices: ["allow", "allow_session", "deny", "deny_note"], cut: true }));
  desk.confirm("a", "office");
  const no = { ok: false, reason: "not-offered" };
  for (const a of [{ choice: "allow" }, { choice: "allow_session" }, { choice: "deny_stop" }, { choice: "deny", note: 5 }, { choice: "deny_note" }, { choice: "deny_note", note: " " }, { answers: [["x"]] }, {}, null, "allow", { choice: "toString" }])
    assert.deepEqual(await desk.answer("a", a, "office"), no, JSON.stringify(a));
  assert.deepEqual(got, []);
  assert.deepEqual(await desk.answer("a", { choice: "deny" }, "office"), { ok: true });
});

test("a question wants an answer to each of its parts, from the options or in own words where allowed", async () => {
  const { desk } = setup(), got = put(desk, question("q"));
  desk.confirm("q", "office");
  const no = { ok: false, reason: "not-offered" };
  for (const answers of [[["Tea"]], [["Tea"], []], [["Tea", "Coffee"], ["Milk"]], [["Beer"], ["Milk"]], [["Tea"], ["  "]], [["Tea"], ["Milk", "Milk"]], [["Tea"], "Milk"], [["Tea"], ["Milk"], ["Milk"]]])
    assert.deepEqual(await desk.answer("q", { answers }, "office"), no, JSON.stringify(answers));
  assert.deepEqual(await desk.answer("q", { choice: "allow" }, "office"), no);
  assert.deepEqual(await desk.answer("q", { answers: [["Tea"], ["Milk", "oat"]] }, "office"), { ok: true });
  assert.deepEqual(got, [{ answers: [["Tea"], ["Milk", "oat"]] }]);
});

test("an answer the agent did not take is not called answered", async () => {
  const { desk, closed } = setup();
  put(desk, approval("a"), false);
  desk.put(approval("b"), async () => { throw new Error("socket gone"); });
  desk.confirm("a", "office"); desk.confirm("b", "office");
  for (const id of ["a", "b"]) assert.deepEqual(await desk.answer(id, { choice: "allow" }, "office"), { ok: false, reason: "undelivered" });
  assert.deepEqual(closed, [["a", "gone", null], ["b", "gone", null]]);
});

test("two asks of one session are apart, in the order they came", async () => {
  const { desk } = setup(), a = put(desk, approval("a")), b = put(desk, approval("b"));
  desk.confirm("a", "office"); desk.confirm("b", "office");
  assert.deepEqual(desk.list().map((x) => x.id), ["a", "b"]);
  await desk.answer("b", { choice: "deny" }, "office");
  assert.deepEqual([a, b], [[], [{ choice: "deny" }]]);
  assert.deepEqual(desk.list().map((x) => x.id), ["a"]);
});

test("released, gone, and all released at once", () => {
  const { desk, closed } = setup(), a = put(desk, approval("a")), b = put(desk, approval("b")), c = put(desk, approval("c"));
  desk.release("a"); desk.gone("b"); desk.gone("b"); desk.releaseAll();
  assert.deepEqual([a, b, c], [[null], [], [null]], "nobody is left to deliver to when an ask is gone");
  assert.deepEqual(closed.map((x) => x.slice(0, 2)), [["a", "released"], ["b", "gone"], ["c", "released"]]);
});

test("an id is used once", () => {
  const { desk } = setup();
  put(desk, approval("a"));
  assert.throws(() => put(desk, approval("a")), /id/);
});

test("the agent hangs up as it takes the answer: that is an answer", async () => {
  const { desk, closed } = setup();
  desk.put(approval("a"), async () => { desk.gone("a"); return true; }); desk.confirm("a", "office");
  assert.deepEqual(await desk.answer("a", { choice: "allow" }, "office"), { ok: true }); assert.deepEqual(closed, [["a", "answered", "office"]]);
});

test("an ask is where it is put, and only that place answers it", async () => {
  const { desk, go, closed } = setup(); let where = "remote"; desk.where = () => where;
  const r = put(desk, approval("r")); where = "office"; const o = put(desk, approval("o")); where = null; const none = put(desk, approval("n"));
  assert.deepEqual([desk.list().map((a) => [a.id, a.at]), none], [[["r", "remote"], ["o", "office"]], [null]]);
  assert.equal(desk.confirm("r", "office"), false); assert.equal(desk.confirm("o", "office"), true);
  go(60_000); assert.deepEqual([r, o], [[], []], "nobody has to confirm for the remote");
  const gone = { ok: false, reason: "gone" };
  assert.deepEqual(await desk.answer("r", { choice: "allow" }, "office"), gone); assert.deepEqual(await desk.answer("o", { choice: "allow" }, "remote"), gone);
  assert.deepEqual(await desk.answer("r", { choice: "allow" }, "remote"), { ok: true }); assert.deepEqual(closed, [["r", "answered", "remote"]]);
  go(60_000); assert.deepEqual(o, [null]);
});
test("an ask moves with the time it has left, and its old place has no say any more", async () => {
  const { desk, go, moved, closed } = setup(); desk.where = () => "remote"; const got = put(desk, approval("a")); const { until } = desk.list()[0];
  go(50_000); assert.equal(desk.move("a", "remote"), false, "it is there"); assert.equal(desk.move("a", "office"), true);
  assert.deepEqual([moved, desk.list()[0].until], [[["a", "office"]], until]);
  assert.deepEqual(await desk.answer("a", { choice: "allow" }, "remote"), { ok: false, reason: "gone" });
  go(999); desk.confirm("a", "office"); go(5000); assert.deepEqual(got, []);
  assert.equal(desk.move("a", "remote"), true); desk.leave("office"); go(5000); assert.deepEqual(got, [], "the office does not show it any more, and need not");
  assert.equal(desk.move("a", "office"), true); go(1000); assert.deepEqual([got, closed], [[null], [["a", "released", null]]], "nobody has confirmed it anew");
});
test("no move at the very end, while an answer is on its way, or to nobody", async () => {
  const { desk, clock } = setup(); desk.where = () => "remote"; const a = put(desk, approval("a"));
  clock.t = T0 + 111_000; assert.equal(desk.move("a", "office"), false); assert.equal(desk.list()[0].at, "remote"); clock.t = T0;
  let take; desk.put(approval("b"), () => new Promise((r) => { take = r; })); const answer = desk.answer("b", { choice: "allow" }, "remote");
  assert.equal(desk.move("b", "office"), false); take(true); assert.deepEqual(await answer, { ok: true });
  desk.someone = () => false; assert.equal(desk.move("a", "office"), false); assert.deepEqual(a, [null], "back to the agent");
  desk.where = () => "office"; assert.deepEqual(put(desk, approval("c")), [null]); assert.deepEqual(desk.list(), []); assert.equal(desk.move("nope", "office"), false);
});

test("an ask that moves has the full time again where it comes to, but not beyond what its agent waits", () => {
  const { desk, go, closed } = setup(); desk.where = () => "remote";
  put(desk, approval("a", { last: T0 + 240_000 })); put(desk, approval("b", { last: T0 + 150_000 }));
  go(115_000); assert.ok(desk.move("a", "office")); assert.ok(desk.move("b", "office")); desk.confirm("a", "c1"); desk.confirm("b", "c1");
  assert.deepEqual(desk.list().map((x) => x.until), [T0 + 235_000, T0 + 150_000]);
  go(35_000); assert.deepEqual(closed, [["b", "released", null]]); go(84_999); assert.equal(closed.length, 1); go(1); assert.deepEqual(closed[1], ["a", "released", null]);
});
