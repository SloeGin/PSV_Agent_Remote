// A stand-in for `codex app-server`: WebSocket on a Unix socket, with the messages the hub uses.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";

export async function fakeCodex(t, root, { shared = false, turns = [], starts = true, pane = "pane.abcdefgh", terminal = "t-1", threads = [{ id: "th1", cwd: "/w", source: "cli" }], mode = 0o700, silent = false } = {}) {
  const dir = shared ? root : path.join(root, pane), file = path.join(dir, shared ? "app-server-control.sock" : "control.sock");
  fs.mkdirSync(dir, { recursive: true }); fs.chmodSync(root, 0o700); fs.chmodSync(dir, mode);
  if (terminal && !shared) fs.writeFileSync(path.join(dir, "terminal"), `${terminal}\n`);
  const server = http.createServer(), wss = new WebSocketServer({ server });
  const f = { turns, starts, inputs: [], threads, calls: [], replies: [], sockets: new Set(), open: new Map(), dir, resolve: true };
  const all = (m) => { for (const s of f.sockets) s.send(JSON.stringify(m)); };
  wss.on("connection", (s) => {
    f.sockets.add(s); s.on("close", () => f.sockets.delete(s));
    s.on("message", (data) => {
      const m = JSON.parse(String(data));
      if (silent) return;
      if (!m.method) { f.replies.push(m); if (f.resolve && f.open.delete(m.id)) all({ method: "serverRequest/resolved", params: { threadId: "th1", requestId: m.id } }); return; }
      f.calls.push(m.method);
      if (m.id === undefined) return;
      const ok = (result) => s.send(JSON.stringify({ id: m.id, result }));
      if (m.method === "thread/loaded/list") ok({ data: f.threads.map((x) => x.id), nextCursor: null });
      else if (m.method === "thread/read") ok({ thread: f.threads.find((x) => x.id === m.params.threadId) });
      else if (m.method === "thread/resume") { ok({ thread: {}, cwd: "/w" }); for (const r of f.open.values()) s.send(JSON.stringify(r)); }
      else if (m.method === "thread/turns/list") ok({ data: f.turns.slice(-1) });
      else if (m.method === "turn/start") {
        f.inputs.push(m.params);
        if (f.starts === "silent") return;
        const turn = { id: `n${f.inputs.length}`, status: "inProgress", items: [{ type: "userMessage", content: m.params.input }] };
        ok({ turn }); if (f.starts) f.turn(turn);
      } else if (m.method === "turn/interrupt") { ok({}); f.turn({ ...f.turns.at(-1), status: "interrupted" }); }
      else ok({});
    });
  });
  await new Promise((r) => server.listen(file, r));
  f.ask = (r) => { f.open.set(r.id, r); all(r); };
  f.tell = all;
  /** The last turn is now so. */
  f.turn = (turn) => {
    if (f.turns.at(-1)?.id === turn.id) f.turns.pop();
    f.turns.push(turn); const active = turn.status === "inProgress";
    f.threads[0].status = active ? { type: "active", activeFlags: [] } : { type: "idle" };
    all({ method: active ? "turn/started" : "turn/completed", params: { threadId: f.threads[0].id, turn } });
  };
  f.close = () => { for (const s of f.sockets) s.terminate(); wss.close(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  t.after(f.close);
  return f;
}
export const command = (id, more = {}) => ({ id, method: "item/commandExecution/requestApproval", params: { threadId: "th1", turnId: "tu1", itemId: "i1", command: "npm i", cwd: "/w", reason: "Needs the packages", availableDecisions: ["accept", "acceptForSession", "cancel"], ...more } });
export const input = (id, more = {}) => ({ id, method: "item/tool/requestUserInput", params: { threadId: "th1", turnId: "tu1", itemId: "i2", isBlocking: true, questions: [
  { id: "q1", header: "DB", question: "Which?", isOther: false, isSecret: false, options: [{ label: "Postgres", description: "big" }, { label: "SQLite", description: "small" }] },
  { id: "q2", header: "Name", question: "Called?", isOther: true, isSecret: false, options: [{ label: "app", description: "" }] }], ...more } });
