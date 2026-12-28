// @ts-check
// The remote control, as the hub uses it: it is asked, it is shown sessions, and it sends messages. This folder imports
// nothing of the hub and knows no agent; what goes over the wire is in docs/remote-protocol.md.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import path from "node:path";
import { checkTopic } from "./broker.js";
import { Kept } from "./kept.js";
import { Mqtt } from "./mqtt.js";
import { goneTopic, Sealed } from "./sealed.js";
import { fromWire, parseReply, toWire } from "./wire.js";

export { checkBroker, filled, isPrivate, loadBroker, saveBroker, tryBroker } from "./broker.js";
export { Voice } from "./voice.js";
export { downloadModel, findModel, findWhisper } from "./whisper.js";
export { brokerFor, Pairing } from "./pairing.js";
export { Pairs } from "./pairs.js";
export { titleOf } from "./wire.js";
/** @import { Broker, Pair, RemoteAsk, RemoteState, ReplyState, Session, Why } from "./types.d.ts" */

const ONLINE = "claude/psv/online", MODE = "claude/psv/mode", MINE = /^claude\/session\/([^/]+)\/(?:response\/([^/]+)|(reply|status))$/;
/** A remote has this long to say that it has the data of another broker. */
const MOVE_MS = 4000;
const MAX_REQUESTS = 8, MAX_EARLY = 32, SETTLE_MS = 300, CHECK_MS = 3000, GRACE_MS = 30_000;
/** After these a message is dealt with. @type {Set<ReplyState>} */
const DONE = new Set(["delivered", "stopped", "ignored", "cancelled", "failed"]);
/** @param {string} id */
const usable = (id) => Buffer.byteLength(id) < 64 && /^[^/+#\x00-\x1f]+$/.test(id);
/** @param {string} id @param {string} what */
const topic = (id, what) => `claude/session/${id}/${what}`;
/** @param {Session} s */
const markOf = (s) => crypto.createHash("sha256").update(JSON.stringify(s.items)).digest("hex").slice(0, 16);

/** Events: "change" (RemoteState), "answer" (askId, RemoteAnswer), "release" (askId): ask it at the computer, "reply" (session, Reply). */
export class Remote extends EventEmitter {
  /** @param {{ dir: string, broker: Broker | null, on: boolean, pairs?: Pair[], hub?: string, retryMs?: number, pingMs?: number, checkMs?: number, graceMs?: number, now?: () => number }} opts on: false: only watches whether a remote is there, and publishes nothing;
   * graceMs: sessions shown before this start that are not heard of by then are over */
  constructor({ dir, broker, on, pairs = [], hub = "", retryMs = 5000, pingMs = 15_000, checkMs = CHECK_MS, graceMs = GRACE_MS, now = Date.now }) {
    super();
    this.broker = broker; this.retryMs = retryMs; this.pingMs = pingMs; this.checkMs = checkMs; this.now = now;
    /** With any of these nobody else is heard. hub: our id towards them. */
    this.pairs = pairs; this.hub = hub;
    /** @type {Sealed | null} */
    this.sealed = null;
    /** Whether what is said to a paired remote can be written down here. */
    this.voice = false;
    this.kept = new Kept(path.join(dir, "remote.json"));
    /** @type {RemoteState} */
    this.state = { on, broker: broker ? "down" : "none", why: "", online: false, mode: "sofa", asleep: false, by: null };
    /** @type {Mqtt | null} */
    this.link = null;
    /** @type {NodeJS.Timeout | undefined} */
    this.timer = undefined;
    /** By the ask's id. @type {Map<string, { ask: RemoteAsk, rid: string, topic: string, timer: NodeJS.Timeout }>} */
    this.offers = new Map();
    /** ts: when its status last changed. @type {Map<string, { s: Session, ts: number, status: string, turn: string }>} */
    this.sessions = new Map();
    /** Messages for sessions we do not know, or not yet. @type {Map<string, Buffer>} */
    this.early = new Map();
    /** The message last taken, by session. @type {Map<string, string>} */
    this.replies = new Map();
    /** Sessions that are over; all that we do not know, once the others had time to come back. @type {Set<string>} */
    this.over = new Set();
    this.settled = false;
    setTimeout(() => { this.settled = true; this.#sweep(); }, graceMs).unref();
  }

  start() {
    clearTimeout(this.timer);
    if (!this.broker || this.link) return;
    if (this.state.on && this.pairs.length) { this.#startSealed(this.broker); return; }
    const { on } = this.state, check = checkTopic();
    const l = this.link = new Mqtt({ broker: this.broker, pingMs: this.pingMs,
      topics: [ONLINE, MODE, ...(on ? [topic("+", "response/+"), topic("+", "reply"), topic("+", "status"), check] : [])] });
    // the kept words of a remote come one after the other: nothing counts before both are there, or do not come
    /** @type {{ online?: boolean, mode?: "sofa" | "desk" } | null} */
    let first = {};
    let passes = !on, late = /** @type {NodeJS.Timeout | undefined} */ (undefined);
    const settle = () => { if (first && passes && this.link === l) { const got = first; first = null; this.#set({ online: false, mode: "sofa", ...got }); } };
    const up = () => { this.#set({ broker: "up", why: "" }); setTimeout(settle, SETTLE_MS); if (on) this.#tellAll(); };
    // some brokers say yes to a message that they then drop: nothing counts before one of ours has come back
    l.on("ready", () => { if (!on) { up(); return; } late = setTimeout(() => gone("not-allowed"), this.checkMs); l.publish(check, "1"); });
    l.on("message", (/** @type {string} */ t, /** @type {Buffer} */ body, /** @type {boolean} */ kept) => {
      if (t === check) { if (!passes) { passes = true; clearTimeout(late); up(); } return; }
      if (t !== ONLINE && t !== MODE) { this.#take(t, body, kept); return; }
      const word = t === ONLINE ? { online: String(body) === "1" } : { mode: /** @type {"sofa" | "desk"} */ (String(body) === "desk" ? "desk" : "sofa") };
      if (first) { Object.assign(first, word); if (first.online !== undefined && first.mode) settle(); } else this.#set({ ...word, ...(!kept && { asleep: false }) });
    });
    const gone = (/** @type {Why} */ why) => { clearTimeout(late); this.#broke(l, why); };
    l.on("end", gone);
    if (on && !this.kept.open) { this.kept.open = true; this.kept.save(); }
  }
  /** @param {Mqtt} l @param {Why} why */
  #broke(l, why) {
    if (this.link !== l) return;
    this.link = null; this.sealed?.end(); this.sealed = null;
    l.end();
    this.#forget();
    this.#set({ broker: "down", why, online: false, mode: "sofa", asleep: false, by: null });
    this.timer = setTimeout(() => this.start(), this.retryMs);
  }

  /** @param {Broker} broker */
  #startSealed(broker) {
    const check = checkTopic(this.hub);
    const sealed = this.sealed = new Sealed({ pairs: this.pairs, now: this.now, publish: (t, body) => l.publish(t, body) });
    const l = this.link = new Mqtt({ broker, pingMs: this.pingMs, topics: [...sealed.topics, check], will: { topic: goneTopic(this.hub), body: "", retain: false } });
    let passes = false, wait = /** @type {NodeJS.Timeout | undefined} */ (undefined);
    l.on("ready", () => { wait = setTimeout(() => this.#broke(l, "not-allowed"), this.checkMs); l.publish(check, "1"); });
    l.on("end", (/** @type {Why} */ why) => { clearTimeout(wait); this.#broke(l, why); });
    l.on("message", (/** @type {string} */ t, /** @type {Buffer} */ body) => {
      if (t !== check) { sealed.take(t, body); return; }
      if (passes) return;
      passes = true; clearTimeout(wait);
      this.#set({ broker: "up", why: "" });
      this.#tidy(l);
      sealed.call();
    });
    sealed.on("gone", () => this.#set({ online: false, mode: "sofa", asleep: false, by: null }));
    sealed.on("here", (/** @type {Pair} */ p, /** @type {boolean} */ again) => {
      for (const x of this.sessions.values()) x.status = x.turn = "";
      for (const id of this.sessions.keys()) this.#show(id);
      if (again) for (const o of this.offers.values()) this.#ask(o);
      this.#set({ by: { pid: p.pid, name: p.name } });
      this.emit("seen", p.pid);
    });
    sealed.on("message", (/** @type {string} */ t, /** @type {Buffer} */ body) => {
      if (t === "broker") this.emit("moved");
      else if (t.startsWith("voice/")) this.emit("sound", `claude/${t}`, body);
      else if (t === "mode") this.#set({ online: true, mode: String(body) === "desk" ? "desk" : "sofa", asleep: false });
      else this.#take(`claude/${t}`, body, false);
    });
  }
  /** What lies open at the broker from before a remote was paired is taken away, once. @param {Mqtt} l */
  async #tidy(l) {
    if (!this.kept.open) return;
    const all = [...this.kept.requests, ...[...this.kept.shown].flatMap((id) => ["turn", "reply", "reply_state", "voice", "status"].map((x) => topic(id, x)))];
    const done = await Promise.all(all.map((t) => l.publish(t, "", { retain: true })));
    if (!done.every(Boolean)) return;
    this.kept.requests.clear(); this.kept.open = false; this.kept.save();
  }

  /** Requests go from the remote, sessions stay on it. */
  stop() { for (const id of [...this.offers.keys()]) this.withdraw(id); this.#hangUp(); }
  #hangUp() {
    clearTimeout(this.timer);
    const l = this.link;
    if (this.sealed) l?.publish(goneTopic(this.hub), "");
    this.link = null; this.sealed?.end(); this.sealed = null;
    l?.end();
  }

  /** @param {{ broker: Broker | null, on: boolean, pairs?: Pair[], hub?: string }} to */
  set({ broker, on, pairs = [], hub = "" }) {
    if (this.state.on) { for (const id of [...this.sessions.keys()]) this.session(null, id); }
    this.stop();
    this.broker = broker; this.pairs = pairs; this.hub = hub;
    this.#set({ on, broker: broker ? "down" : "none", why: "", online: false, mode: "sofa", asleep: false, by: null });
    this.start();
  }

  /** @param {boolean} can */
  setVoice(can) { if (can === this.voice) return; this.voice = can; for (const id of this.sessions.keys()) this.#show(id); }
  /** What was said to a paired remote. @param {string} session @param {object} result */
  written(session, result) { if (this.sealed) this.#publish(topic(session, "voice"), JSON.stringify(result)); }

  /** @param {string} pid */
  give(pid) { return this.sealed?.give(pid) === true; }
  /** It is told that it is not paired any more. @param {string} pid */
  async dismiss(pid) { await this.sealed?.tell(pid, "removed", ""); }
  /** @param {string} pid @param {string} name */
  renamed(pid, name) { if (this.state.by?.pid === pid) this.#set({ by: { pid, name } }); }
  /** The remote that is here learns of another broker: whether it has it now. @param {object} data @returns {Promise<boolean>} */
  move(data) {
    if (!this.sealed?.holder) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (/** @type {boolean} */ ok) => { clearTimeout(timer); this.off("moved", yes); resolve(ok); }, yes = () => done(true);
      const timer = setTimeout(() => done(false), MOVE_MS);
      this.on("moved", yes);
      this.sealed?.say("broker", JSON.stringify(data));
    });
  }

  /** Whether it answers what is asked now. */
  answers() { const s = this.state; return s.on && s.online && s.mode === "sofa" && !s.asleep; }

  /** Whether this could be offered. @param {RemoteAsk} ask */
  takes(ask) {
    const { session } = ask.origin;
    return this.answers() && usable(session) && [...this.offers.values()].filter((o) => o.ask.origin.session === session).length < MAX_REQUESTS
      && toWire(ask, { rid: "0".repeat(12), now: this.now() }) !== null;
  }

  /** @param {RemoteAsk} ask */
  offer(ask) {
    if (this.offers.has(ask.id) || !this.takes(ask)) return false;
    const timer = setTimeout(() => {   // nobody is there: the next ones are not to wait for it as well
      this.withdraw(ask.id);
      this.#set({ asleep: true });
      this.emit("release", ask.id);
    }, Math.min(2 ** 31 - 1, ask.until - this.now()));
    const o = { ask, rid: "", topic: "", timer };
    this.offers.set(ask.id, o);
    this.#ask(o);
    return true;
  }
  /** @param {{ ask: RemoteAsk, rid: string, topic: string }} o */
  #ask(o) {
    const { ask } = o, rid = o.rid = crypto.randomBytes(6).toString("hex"), t = o.topic = topic(ask.origin.session, `request/${rid}`);
    if (!this.sealed) { this.kept.requests.add(t); this.kept.save(); }
    const wire = toWire(ask, { rid, now: this.now() });
    if (!wire) return;   // asked anew in its last second: it ends by itself
    this.#publish(t, JSON.stringify(wire)).then((ok) => { if (!ok && this.offers.get(ask.id)?.rid === rid) { this.withdraw(ask.id); this.emit("release", ask.id); } });
  }

  /** @param {string} askId */
  withdraw(askId) {
    const o = this.offers.get(askId);
    if (!o) return;
    clearTimeout(o.timer);
    this.offers.delete(askId);
    this.#clear(o.topic);
  }

  /** What it shows of a session; null: the session is over. @param {Session | null} s @param {string} id */
  session(s, id) {
    if (!usable(id)) return;
    if (s) {
      this.over.delete(id);
      const before = this.sessions.get(id);
      this.sessions.set(id, { s, ts: before && statusOf(before.s, 0) === statusOf(s, 0) ? before.ts : s.at ?? Math.floor(this.now() / 1000), status: before?.status ?? "", turn: before?.turn ?? "" });
      this.#show(id);
      const early = this.early.get(id);
      if (early) { this.early.delete(id); this.#reply(id, early); }
      return;
    }
    this.sessions.delete(id); this.over.add(id);
    if (this.kept.hidden.delete(id)) this.kept.save();
    if (this.state.on) this.#remove(id);
  }
  /** Without the broker's word it is done after the next connection. @param {string} id */
  #remove(id) {
    this.#publish(topic(id, "turn"), "");
    this.#publish(topic(id, "status"), "").then((ok) => { if (ok && !this.sessions.has(id) && this.kept.shown.delete(id)) this.kept.save(); });
  }
  /** @param {string} id */
  #isOver(id) { return this.over.has(id) || (this.settled && this.kept.shown.has(id)); }
  /** What we have left at the broker of sessions that are over. */
  #sweep() {
    if (!this.state.on || this.state.broker !== "up") return;
    for (const id of [...this.kept.shown]) if (!this.sessions.has(id) && this.#isOver(id)) {
      const early = this.early.get(id);
      this.over.add(id); this.early.delete(id); this.#remove(id);
      if (early) this.#tooLate(id, early);
    }
  }
  /** A message for a session that is over. @param {string} id @param {Buffer} body */
  #tooLate(id, body) {
    const r = parseReply(body);
    if (r && r.kind !== "cancel") this.replyState(id, r.id, this.#endOf(id, r.id) ?? "failed");
  }
  /** @param {string} session @param {string} id */
  #endOf(session, id) { return /** @type {ReplyState | null} */ (this.kept.endOf(session, id)); }

  /** The message is about to be handed over: it is not taken again, also not after a crash. @param {string} session @param {string} id */
  claim(session, id) { this.kept.finish(session, id); }

  /** How the message goes. @param {string} session @param {string} id @param {ReplyState} state */
  replyState(session, id, state) {
    if (!this.state.on || !usable(session)) return;
    if (DONE.has(state)) this.kept.end(session, id, state); else if (state === "stopping") this.kept.finish(session, id);
    this.#publish(topic(session, "reply_state"), JSON.stringify({ id, state }));
    if (DONE.has(state) && (this.replies.get(session) ?? id) === id) { this.replies.delete(session); this.#publish(topic(session, "reply"), ""); }
  }

  /** @param {string} t @param {string} body */
  #publish(t, body) {
    if (this.sealed) return this.sealed.say(t.slice("claude/".length), body);
    return this.link?.publish(t, body, { retain: true }) ?? Promise.resolve(false);
  }
  /** Without the broker's word it is done after the next connection. @param {string} t */
  #clear(t) { this.#publish(t, "").then((ok) => { if (ok && this.kept.requests.delete(t)) this.kept.save(); }); }

  /** The connection is gone, and with it what was asked. Its messages are taken away once there is another one. */
  #forget() {
    for (const o of this.offers.values()) clearTimeout(o.timer);
    this.offers.clear(); this.early.clear();
    for (const x of this.sessions.values()) x.status = x.turn = "";
  }
  #tellAll() {
    for (const t of this.kept.requests) this.#clear(t);
    for (const id of this.sessions.keys()) this.#show(id);
    this.#sweep();
  }

  /** @param {string} id */
  #show(id) {
    const x = this.sessions.get(id);
    if (!x || !this.state.on || this.state.broker !== "up") return;
    const hidden = this.kept.hidden.get(id);
    if (hidden !== undefined) {
      if (x.s.state === "idle" && hidden === markOf(x.s)) return;
      this.kept.hidden.delete(id); this.kept.save();
      x.status = x.turn = "";
    }
    const status = statusOf(x.s, x.ts, this.sealed ? { voice: this.voice } : {}), turn = JSON.stringify(x.s.items);
    if (turn !== x.turn && (x.s.items.length || x.turn)) this.#publish(topic(id, "turn"), JSON.stringify({ items: x.s.items, ts: x.ts }));
    if (status !== x.status) { this.#publish(topic(id, "status"), status); if (!this.kept.shown.has(id)) { this.kept.shown.add(id); this.kept.save(); } }
    x.status = status; x.turn = turn;
  }

  /** @param {string} t @param {Buffer} body @param {boolean} kept */
  #take(t, body, kept) {
    const [, id, rid, what] = t.match(MINE) ?? [];
    if (!id) return;
    if (rid) {
      if (kept) return;   // an answer counts once, when it is given
      const o = [...this.offers.values()].find((x) => x.rid === rid && x.ask.origin.session === id);
      if (!o) return;
      this.#set({ asleep: false });
      const a = fromWire(o.ask, rid, body);
      if (a === "release") { this.withdraw(o.ask.id); this.emit("release", o.ask.id); } else if (a) this.emit("answer", o.ask.id, a);
    } else if (what === "status") {
      const x = this.sessions.get(id);
      if (body.length || !x) return;   // ours are never empty while it is there
      this.#set({ asleep: false });
      this.kept.hidden.set(id, markOf(x.s)); this.kept.save();
      this.#show(id);
    } else if (body.length) {
      if (this.sessions.has(id)) { this.#reply(id, body); return; }
      if (this.#isOver(id)) { this.#tooLate(id, body); return; }
      if (this.early.size >= MAX_EARLY) this.early.delete([...this.early.keys()][0]);
      this.early.set(id, body);
    } else this.early.delete(id);
  }

  /** @param {string} id @param {Buffer} body */
  #reply(id, body) {
    const r = parseReply(body);
    if (!r) return;
    this.#set({ asleep: false });
    if (r.kind !== "cancel" && this.kept.isDone(id, r.id)) {   // it still lies there: how it went did not get through, or nobody knows
      if (this.replies.get(id) !== r.id) this.replyState(id, r.id, this.#endOf(id, r.id) ?? "failed");
      return;
    }
    this.replies.set(id, r.id);
    this.emit("reply", id, r);
  }

  /** @param {Partial<RemoteState>} change */
  #set(change) {
    const next = { ...this.state, ...change };
    if (Object.keys(next).every((k) => /** @type {any} */ (next)[k] === /** @type {any} */ (this.state)[k])) return;
    this.state = next;
    this.emit("change", { ...next });
  }
}

/** @param {Session} s @param {number} ts @param {{ voice?: boolean }} [more] */
function statusOf(s, ts, more = {}) {
  return JSON.stringify({ state: s.state, project: path.basename(s.cwd) || s.cwd, cwd: s.cwd, client: s.client, summary: s.summary.slice(0, 4000), ts, agent: s.agent, capabilities: { ...s.can, ...more } });
}
