// @ts-check
// Codex, through its App Servers: every terminal hired from the office has one of its own (backend/src/services/codex-pane.sh),
// all others share one, which only the remote is told of. The hub joins them as a second client. Codex shows its own dialog
// all the time, so nothing waits for us here.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import WebSocket from "ws";
import { codexSid, view } from "./codex-turn.js";
import { Room } from "./words.js";

/** @import { Ask, Choice, Question } from "./ask.d.ts" */
/** @import { Desk } from "./desk.js" */
/** @import { Session } from "./remote/types.d.ts" */

const COMMAND = "item/commandExecution/requestApproval", INPUT = "item/tool/requestUserInput";
/** Not Codex's word: a question it does not wait for (its tool request_user_input_async). It is part of a turn that is over, and any message answers it. */
const LATER = "later";
const DAY_MS = 86_400_000, CALL_MS = 5000, MAX_NOTE = 10_000, SOON_MS = 150, MAX_SESSIONS = 16;
/** What changes how a thread looks. */
const TELLS = new Set(["turn/started", "turn/completed", "item/completed", "thread/status/changed", "serverRequest/resolved"]);
/** What begins or ends such a question. */
const BOUNDS = new Set(["turn/started", "turn/completed"]);
const CAN = { approval: true, questions: true, reply: true, stop: true, photo: true };
/** Our choice, and Codex's word for it. @type {[Choice, string][]} */
const DECISIONS = [["allow", "accept"], ["allow_session", "acceptForSession"], ["deny", "decline"], ["deny_stop", "cancel"]];
/** Not worth showing: names of things, or the command once more. */
const QUIET = new Set(["threadId", "turnId", "itemId", "approvalId", "startedAtMs", "command", "reason", "commandActions", "availableDecisions", "proposedExecpolicyAmendment", "networkApprovalContext"]);

/** File, network and permission approvals and secrets stay in Codex's own dialog. @param {any} r @param {{ terminal: string | null, now?: number }} from @returns {Ask | null} */
export function codexAsk(r, { terminal, now = Date.now() }) {
  const p = r?.params;
  if (!p || typeof p !== "object" || !["string", "number"].includes(typeof r.id)) return null;
  const room = new Room();
  /** @type {Ask} */
  const ask = {
    id: crypto.randomUUID(), at: "office", kind: "approval", app: "codex", tool: r.method === COMMAND ? "Bash" : "question", origin: { terminal, chat: null, pid: null, cwd: String(p.cwd ?? ""), session: String(p.threadId ?? "") },
    runs: [], says: "", more: [], rules: [], cut: false, choices: [], questions: [],
    until: now + (Number.isSafeInteger(p.autoResolutionMs) && p.autoResolutionMs > 0 ? p.autoResolutionMs : DAY_MS),
  };
  if (r.method === COMMAND) {
    if (typeof p.command !== "string" || !p.command.trim() || p.networkApprovalContext) return null;
    const offers = p.availableDecisions ?? ["accept", "decline", "cancel"];
    if (!Array.isArray(offers)) return null;
    ask.choices = DECISIONS.filter(([, d]) => offers.includes(d)).map(([c]) => c);
    if (!ask.choices.length) return null;
    ask.runs = [{ label: "command", text: room.text(p.command) }];
    if (ask.choices.includes("allow_session")) ask.rules = [{ kind: "rule", text: ask.runs[0].text }];
    if (typeof p.reason === "string") ask.says = room.text(p.reason);
    for (const [name, value] of Object.entries(p)) if (!QUIET.has(name) && value != null) ask.more.push({ name: room.text(name), value: room.text(value) });
    ask.cut = room.cut;
    return ask;
  }
  if (r.method === LATER) {
    ask.kind = "question"; ask.later = true;
    ask.questions = p.questions.map((/** @type {any} */ q) => ({ header: "", question: room.text(q.title), multi: false, freeText: true, options: q.options.map((/** @type {string} */ o) => ({ label: room.text(o), description: "" })) }));
    return room.cut ? null : ask;
  }
  if (r.method !== INPUT || p.isBlocking !== true || !Array.isArray(p.questions) || !p.questions.length) return null;
  /** @type {Question[]} */
  const questions = [];
  const ids = new Set();
  for (const q of p.questions) {
    if (!q || q.isSecret || typeof q.id !== "string" || !q.id || ids.has(q.id) || typeof q.question !== "string") return null;
    if (!Array.isArray(q.options) || !q.options.length || !q.options.every((/** @type {any} */ o) => typeof o?.label === "string" && o.label)) return null;
    ids.add(q.id);
    questions.push({ header: room.text(q.header ?? ""), question: room.text(q.question), multi: false, freeText: q.isOther === true,
      options: q.options.map((/** @type {any} */ o) => ({ label: room.text(o.label), description: room.text(o.description ?? "") })) });
  }
  return room.cut ? null : { ...ask, kind: "question", questions };
}

/** @param {any} r @param {any} a an Answer the desk has let through */
export function codexReply(r, a) {
  if (r.method === COMMAND) return { decision: DECISIONS.find(([c]) => c === a.choice)?.[1] };
  const shown = codexAsk(r, { terminal: "" })?.questions ?? [];
  return { answers: Object.fromEntries(r.params.questions.map((/** @type {any} */ q, /** @type {number} */ i) => {
    const n = shown[i].options.findIndex((o) => o.label === a.answers[i][0]);   // the label as Codex wrote it
    return [q.id, { answers: [n < 0 ? a.answers[i][0].trim().slice(0, MAX_NOTE) : q.options[n].label] }];
  })) };
}

/** The message that answers such questions. @param {any} r @param {any} a */
function laterReply(r, a) {
  const shown = codexAsk(r, { terminal: "" })?.questions ?? [], qs = r.params.questions;
  const said = qs.map((/** @type {any} */ q, /** @type {number} */ i) => {
    const n = shown[i].options.findIndex((o) => o.label === a.answers[i][0]);
    return n < 0 ? a.answers[i][0].trim().slice(0, MAX_NOTE) : q.options[n];
  });
  return qs.length === 1 ? said[0] : qs.map((/** @type {any} */ q, /** @type {number} */ i) => `${q.title}\n${said[i]}`).join("\n\n");
}

/** What a turn that is over has asked so; null: nothing, or something that has no options. @param {any} turn */
function laterOf(turn) {
  if (turn?.status !== "completed" || !Array.isArray(turn.items)) return null;
  const since = turn.items.slice(turn.items.findLastIndex((/** @type {any} */ i) => i?.type === "userMessage") + 1);
  const all = since.flatMap((/** @type {any} */ i) => (i?.type === "agentMessage" && i.delivery === "async" && Array.isArray(i.questions) ? i.questions : []));
  const text = (/** @type {any} */ x) => typeof x === "string" && x.trim() !== "";
  return all.length && all.every((/** @type {any} */ q) => text(q?.title) && Array.isArray(q.options) && q.options.length && q.options.every(text)) ? all : null;
}

/** A thread somebody may want to see. began: the turn last heard to begin. @typedef {{ id: string, cwd: string, client: string, updated: number, began?: string, seen: ReturnType<typeof view> | null, ended: string, timer?: NodeJS.Timeout }} Thread */

/** One server: its threads, and what they ask. */
class Server {
  /** @param {{ desk: Desk, socket: string, terminal: string | null, takenMs: number, shows: () => boolean, onThread: (id: string) => void }} opts terminal: null: the shared one; shows: whether the threads are to be read */
  constructor({ desk, socket, terminal, takenMs, shows, onThread }) {
    this.desk = desk; this.terminal = terminal; this.takenMs = takenMs; this.shows = shows; this.onThread = onThread;
    /** @type {Map<string, Thread>} */
    this.threads = new Map();
    /** @type {Map<string, { request: any, text: string, id: string | null, taken: (() => void) | null }>} */
    this.asked = new Map();
    /** @type {Map<number, (m: any) => void>} */
    this.calls = new Map();
    /** @type {Set<string>} */
    this.joined = new Set();
    this.next = 1; this.closed = false; this.ready = false; this.looking = false;
    this.ws = new WebSocket(`ws+unix:${socket}:/`, { perMessageDeflate: false, maxPayload: 64 << 20, handshakeTimeout: CALL_MS });
    this.ws.on("error", () => this.close());
    this.ws.on("close", () => this.close());
    this.ws.on("message", (d) => { let m; try { m = JSON.parse(String(d)); } catch { return; } this.#take(m); });
    this.ws.on("open", async () => {
      try {
        await this.#call("initialize", { clientInfo: { name: "agent_remote", title: "Agent Remote", version: "1" }, capabilities: { experimentalApi: true } });
        this.#send({ method: "initialized" });
        this.ready = true;
      } catch { this.close(); }
    });
  }

  /** Joins the threads that are new. */
  async look() {
    if (!this.ready || this.closed || this.looking) return;
    this.looking = true;
    try {
      /** @type {string[]} */
      const ids = [];
      for (let cursor = null, n = 0; n < 50; n++) {
        const { data, nextCursor } = await this.#call("thread/loaded/list", cursor ? { cursor } : {});
        ids.push(...(Array.isArray(data) ? data : []));
        if (!nextCursor || nextCursor === cursor) break;
        cursor = nextCursor;
      }
      for (const [id, x] of this.threads) if (!ids.includes(id)) { clearTimeout(x.timer); this.threads.delete(id); this.joined.delete(id); this.#gone(`${LATER}:${id}`); this.onThread(id); }
      if (this.shows()) for (const x of this.threads.values()) if (!x.seen) this.#soon(x.id);
      for (const id of ids) {
        if (this.joined.has(id)) continue;
        const { thread } = await this.#call("thread/read", { threadId: id });
        if (!["cli", "vscode"].includes(thread?.source) || thread.threadSource === "thread_title") { this.joined.add(id); continue; }
        // an empty thread cannot be joined yet: next time
        await this.#call("thread/resume", { threadId: id, excludeTurns: true }).then(() => {
          this.joined.add(id);
          this.threads.set(id, { id, cwd: String(thread.cwd ?? ""), client: thread.source, updated: 0, seen: null, ended: "" });
          this.#soon(id);
        }, () => {});
      }
    } catch { /* it answers no more, or not yet */ } finally { this.looking = false; }
  }

  /** @param {string} id */
  #soon(id) {
    const x = this.threads.get(id);
    if (x && !x.timer) x.timer = setTimeout(() => { x.timer = undefined; this.fresh(id).catch(() => {}); }, SOON_MS);
  }
  /** Reads how the thread is now. @param {string} id */
  async fresh(id) {
    const [{ thread }, { data }] = await Promise.all([this.#call("thread/read", { threadId: id }), this.#call("thread/turns/list", { threadId: id, limit: 1, sortDirection: "desc", itemsView: "full" })]);
    const x = this.threads.get(id);
    if (!x || this.closed) return;
    x.cwd = String(thread?.cwd ?? x.cwd);
    this.#later(x, data?.[0]);
    if (!this.shows()) return;
    x.seen = view(thread?.status, data?.[0]); x.ended = String(data?.[0]?.status ?? ""); x.updated = Number(thread?.updatedAt) || 0;
    this.onThread(id);
  }
  /** @param {Thread} x @param {any} turn its last one */
  #later(x, turn) {
    const key = `${LATER}:${x.id}`, questions = !x.began || x.began === turn?.id ? laterOf(turn) : null, before = this.asked.get(key);
    if (before && questions && before.text === turn.id) return;
    this.#gone(key);
    if (!questions) return;
    const a = { request: { id: key, method: LATER, params: { threadId: x.id, cwd: x.cwd, questions } }, text: String(turn.id), id: null, taken: null };
    this.asked.set(key, a);
    this.#offer(a);
  }
  /** @param {string} id @param {object[]} input @param {string} name @returns {Promise<string>} the turn */
  async start(id, input, name) {
    const { turn } = await this.#call("turn/start", { threadId: id, clientUserMessageId: name, input });
    if (typeof turn?.id !== "string") throw new Error("no turn");
    this.#soon(id);
    return turn.id;
  }
  /** @param {string} id @param {string} turn */
  async interrupt(id, turn) { await this.#call("turn/interrupt", { threadId: id, turnId: turn }); this.#soon(id); }

  /** What was let go but is still asked. */
  offerAgain() { for (const a of this.asked.values()) if (!a.id) this.#offer(a); }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.ws.terminate();
    for (const [key] of [...this.asked]) this.#gone(key);
    for (const x of this.threads.values()) clearTimeout(x.timer);
    this.threads.clear();
    for (const done of [...this.calls.values()]) done({ error: { message: "closed" } });
  }

  /** @param {any} m */
  #take(m) {
    if (m.id !== undefined && !m.method) { this.calls.get(m.id)?.(m); return; }
    const p = m.params ?? {};
    if (TELLS.has(m.method) && (this.shows() || BOUNDS.has(m.method))) this.#soon(p.threadId);
    if (m.method === "turn/started") { const x = this.threads.get(p.threadId); if (x) x.began = p.turn?.id; this.#gone(`${LATER}:${p.threadId}`); }
    if (m.id !== undefined) {
      const key = JSON.stringify(m.id), text = JSON.stringify(m), before = this.asked.get(key);
      if (before?.text === text) return;   // told again, after joining
      if (before) this.#gone(key);
      const a = { request: m, text, id: null, taken: null };
      this.asked.set(key, a);
      this.#offer(a);
    } else if (m.method === "serverRequest/resolved") this.#gone(JSON.stringify(p.requestId));
    else if (m.method === "turn/completed") for (const [key, a] of [...this.asked]) if (a.request.params?.turnId === p.turn?.id) this.#gone(key);
  }

  /** @param {{ request: any, text: string, id: string | null, taken: (() => void) | null }} a */
  #offer(a) {
    const ask = codexAsk(a.request, { terminal: this.terminal });
    if (!ask) return;
    ask.origin.session = codexSid(ask.origin.session);
    a.id = ask.id;
    this.desk.put(ask, (answer) => {
      if (!answer) { a.id = null; return Promise.resolve(true); }
      if (a.request.method === LATER) {
        return this.start(a.request.params.threadId, [{ type: "text", text: laterReply(a.request, answer), text_elements: [] }], crypto.randomUUID()).then(() => true, () => { a.id = null; return false; });
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => { a.taken = null; a.id = null; resolve(false); }, this.takenMs);
        a.taken = () => { clearTimeout(timer); resolve(true); };   // Codex says so itself
        this.#send({ id: a.request.id, result: codexReply(a.request, answer) });
      });
    });
  }
  /** @param {string} key */
  #gone(key) {
    const a = this.asked.get(key);
    if (!a) return;
    this.asked.delete(key);
    if (a.taken && !this.closed) a.taken();
    else if (a.id && !a.taken) this.desk.gone(a.id);
  }

  /** @param {object} m */
  #send(m) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  /** @param {string} method @param {object} params @returns {Promise<any>} */
  #call(method, params) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done({ error: { message: "no answer" } }), CALL_MS);
      const done = (/** @type {any} */ m) => { clearTimeout(timer); this.calls.delete(id); if (m.error) reject(new Error(String(m.error.message))); else resolve(m.result ?? {}); };
      this.calls.set(id, done);
      this.#send({ id, method, params });
    });
  }
}

/** Event: "session" (Session | null, id). */
export class CodexServers extends EventEmitter {
  /** @param {{ desk: Desk, root: string, shared?: string, shows?: () => boolean, scanMs?: number, takenMs?: number }} opts root: ~/.cache/agent-remote/codex; shared: the socket of the one all others use;
   * shows: whether the remote is to see the threads */
  constructor({ desk, root, shared = "", shows = () => false, scanMs = 1000, takenMs = 3000 }) {
    super();
    /** What was told of each session, by its id. @type {Map<string, { text: string, thread: string }>} */
    this.told = new Map();
    this.shared = shared; this.shows = shows;
    this.desk = desk; this.root = root; this.scanMs = scanMs; this.takenMs = takenMs;
    /** @type {Map<string, Server>} */
    this.servers = new Map();
    /** @type {NodeJS.Timeout | undefined} */
    this.timer = undefined;
  }
  start() { this.timer = setInterval(() => this.#scan(), this.scanMs); this.#scan(); }
  stop() { clearInterval(this.timer); for (const s of this.servers.values()) s.close(); this.servers.clear(); }
  offerAgain() { for (const s of this.servers.values()) s.offerAgain(); }

  #scan() {
    const found = this.#panes();
    if (this.shows() && this.#isShared()) found.set(this.shared, null);
    for (const [socket, s] of this.servers) if (s.closed || !found.has(socket)) { s.close(); this.servers.delete(socket); }
    for (const [socket, terminal] of found) if (!this.servers.has(socket)) this.servers.set(socket, new Server({ desk: this.desk, socket, terminal, takenMs: this.takenMs, shows: this.shows, onThread: () => this.#tell() }));
    this.#tell();
    for (const s of this.servers.values()) s.look();
  }
  /** Those that are open, each once: where it works, else the one hired here. @returns {Map<string, { server: Server, thread: Thread }>} by session id */
  #sessions() {
    const out = new Map();
    if (!this.shows()) return out;
    const all = [...this.servers.values()].flatMap((server) => [...server.threads.values()].filter((x) => x.seen).map((thread) => ({ server, thread })));
    const busy = (/** @type {{ thread: Thread }} */ x) => (x.thread.seen?.state === "idle" ? 0 : 1);
    all.sort((a, b) => busy(b) - busy(a) || Number(!!b.server.terminal) - Number(!!a.server.terminal) || b.thread.updated - a.thread.updated);
    for (const x of all) { const sid = codexSid(x.thread.id); if (!out.has(sid) && out.size < MAX_SESSIONS) out.set(sid, x); }
    return out;
  }
  #tell() {
    const now = this.#sessions();
    for (const [sid, { thread: { id, cwd, client, seen, updated } }] of now) {
      if (!seen) continue;
      /** @type {Session} */
      const s = { id: sid, agent: "codex", cwd, client, state: seen.state, summary: seen.items.find((i) => i.k === "assistant")?.t ?? "", items: seen.items, can: CAN, ...(seen.state === "idle" && updated && { at: updated }) };
      const text = JSON.stringify([s, seen.turn, seen.active]);
      if (this.told.get(sid)?.text === text) continue;
      this.told.set(sid, { text, thread: id });
      this.emit("session", s, sid);
    }
    for (const sid of [...this.told.keys()]) if (!now.has(sid)) { this.told.delete(sid); this.emit("session", null, sid); }
  }
  /** The line for messages, by session id. @returns {import("./codex-say.js").Line} */
  get line() {
    const at = (/** @type {string} */ sid) => { const x = this.#sessions().get(sid); if (!x) throw new Error("no such session"); return x; };
    return {
      now: (sid) => { const x = this.#sessions().get(sid), v = x?.thread.seen; return x && v ? { state: v.state, turn: v.turn, active: v.active, ended: x.thread.ended } : null; },
      fresh: async (sid) => { const { server, thread } = at(sid); await server.fresh(thread.id); },
      start: async (sid, input, name) => { const { server, thread } = at(sid); return server.start(thread.id, input, name); },
      stop: async (sid, turn) => { const { server, thread } = at(sid); await server.interrupt(thread.id, turn); },
    };
  }
  #isShared() {
    try { const s = fs.statSync(this.shared); return s.isSocket() && s.uid === process.getuid?.(); } catch { return false; }
  }
  /** Only folders that nobody else can have made or written to. @returns {Map<string, string | null>} socket -> terminal */
  #panes() {
    const out = new Map(), me = process.getuid?.();
    const mine = (/** @type {string} */ f, /** @type {number} */ bits) => { const s = fs.lstatSync(f); return s.isDirectory() && s.uid === me && !(s.mode & bits); };
    try {
      if (!mine(this.root, 0o022)) return out;
      for (const name of fs.readdirSync(this.root)) {
        if (!/^pane\.\w{8}$/.test(name)) continue;
        const dir = path.join(this.root, name), socket = path.join(dir, "control.sock");
        try {
          if (!mine(dir, 0o077)) continue;
          const s = fs.statSync(socket), terminal = fs.readFileSync(path.join(dir, "terminal"), "utf8").trim();
          if (s.isSocket() && s.uid === me && terminal) out.set(socket, terminal);
        } catch { /* a pane may close at any moment, or be of an older office */ }
      }
    } catch { /* no Codex was hired yet */ }
    return out;
  }
}
