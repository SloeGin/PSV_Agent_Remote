// @ts-check
// Spoken messages: the remote sends the sound in pieces, one of the computers writes it down. All computers see the same
// announcements and choose in the same way, so they need not talk to each other. A paired remote speaks to one computer alone.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Mqtt } from "./mqtt.js";
import { RATE, Whisper, findModel, findWhisper, rankOf } from "./whisper.js";

/** @import { Broker, VoiceSettings, VoiceState } from "./types.d.ts" */
/** @typedef {{ parts: Map<number, Buffer>, last: number, bytes: number, at: number }} Recording */

const IDLE_MS = 10_000, MAX_BYTES = 35 * RATE * 2, AHEAD = 64, MAX_RECORDINGS = 8, PATIENCE_MS = 30_000, INCOMPLETE = "Audio incomplete — try again";

/** Puts the pieces of recordings together. */
export class Pieces {
  /** @param {() => number} [now] */
  constructor(now = Date.now) { this.now = now; /** @type {Map<string, Recording>} */ this.all = new Map(); }
  /** @param {string} topic @param {Buffer} body @returns {{ id: string, session: string, sound: Buffer | null } | null} sound: null: something is missing */
  take(topic, body) {
    const [, id, what] = topic.match(/^claude\/voice\/([^/]{1,64})\/(end|\d{1,6})$/) ?? [], now = this.now();
    for (const [k, r] of this.all) if (now - r.at > IDLE_MS) this.all.delete(k);
    if (!id) return null;
    const r = this.all.get(id);
    if (what !== "end") {
      const n = Number(what), to = r ?? { parts: new Map(), last: -1, bytes: 0, at: now }, bytes = to.bytes + body.length - (to.parts.get(n)?.length ?? 0);
      if (n > to.last + AHEAD || bytes > MAX_BYTES || (!r && this.all.size >= MAX_RECORDINGS)) { this.all.delete(id); return null; }   // its end finds it incomplete
      to.parts.set(n, body); to.last = Math.max(to.last, n); to.bytes = bytes; to.at = now;
      this.all.set(id, to);
      return null;
    }
    this.all.delete(id);
    let end;
    try { end = JSON.parse(String(body)); } catch { return null; }
    const session = end?.sid;
    if (typeof session !== "string" || !session || /[/+#\x00-\x1f]/.test(session) || Buffer.byteLength(session) > 63 || end.cancel) return null;
    const { chunks } = end, whole = Number.isInteger(chunks) && chunks > 0 && r?.parts.size === chunks && r.last === chunks - 1;
    return { id, session, sound: whole && r ? Buffer.concat(Array.from({ length: chunks }, (_, i) => /** @type {Buffer} */ (r.parts.get(i)))) : null };
  }
}

/** The best model, then the fastest, then the first by name. @param {Map<string, any>} all @returns {string | null} */
export function chosen(all) {
  const ok = [...all].filter(([, a]) => Number.isInteger(a?.rank) && typeof a.score_ms === "number");
  ok.sort(([x, a], [y, b]) => b.rank - a.rank || a.score_ms - b.score_ms || (x < y ? -1 : 1));
  return ok[0]?.[0] ?? null;
}

/** Event: "change" (VoiceState). */
export class Voice extends EventEmitter {
  /** @param {{ dir: string, broker: Broker | null, settings: VoiceSettings, home?: string, host?: string, whisperDirs?: string[], retryMs?: number, longestMs?: number, pingMs?: number }} opts dir: the hub's folder; settings.on: also false while the remote is not the hub's */
  constructor({ dir, broker, settings, home = os.homedir(), host = os.hostname(), whisperDirs, retryMs = 10_000, longestMs, pingMs = 15_000 }) {
    super();
    this.dir = dir; this.broker = broker; this.settings = settings; this.home = home; this.whisperDirs = whisperDirs; this.retryMs = retryMs; this.longestMs = longestMs; this.pingMs = pingMs;
    this.host = host.replace(/[/+#\x00-\x1f]/g, "-") || "computer";
    /** @type {VoiceState} */
    this.state = { state: "off", why: "", by: null };
    /** @type {Mqtt | null} */
    this.link = null;
    /** @type {NodeJS.Timeout | undefined} */
    this.timer = undefined;
    /** @type {{ whisper: Whisper, score: number, name: string, rank: number } | null} */
    this.ready = null;
    /** @type {Map<string, any>} */
    this.others = new Map();
    this.work = Promise.resolve();
    this.run = 0;
    /** The paired remotes, instead of a connection of our own. @type {import("./index.js").Remote | null} */
    this.through = null;
    /** What to do to be told nothing more. */
    this.leave = () => {};
    for (const sub of ["voice", "models"]) {   // what a killed hub has left
      const at = path.join(dir, sub);
      try { for (const f of fs.readdirSync(at)) if (/\.(wav|part)$/.test(f)) fs.rmSync(path.join(at, f), { force: true }); } catch { /* nothing yet */ }
    }
  }

  start() { this.#look(++this.run); }
  stop() {
    this.run++;
    clearTimeout(this.timer);
    this.ready?.whisper.stop(); this.ready = null;
    this.leave(); this.leave = () => {};
    const l = this.link;
    this.link = null; this.others.clear();
    if (l) { l.publish(this.#topic, "", { retain: true }); l.end(); }
    this.#set({ state: "off", why: "", by: null });
  }
  /** @param {{ broker: Broker | null, settings: VoiceSettings, through?: import("./index.js").Remote | null }} to */
  set({ broker, settings, through = null }) { this.stop(); this.broker = broker; this.settings = settings; this.through = through; this.start(); }

  get #topic() { return `claude/transcriber/${this.host}`; }

  /** Whether it can be done here; the program or the model may come later. @param {number} run */
  async #look(run) {
    if (!this.settings.on || run !== this.run) return;
    const { program: p, model: m, language, prompt } = this.settings;
    const program = findWhisper(p, { home: this.home, dirs: this.whisperDirs }), model = program && findModel(m, { dir: this.dir, home: this.home });
    const again = () => { if (run === this.run) this.timer = setTimeout(() => this.#look(run), this.retryMs); };
    if (!program || !model) { this.#set({ state: "unavailable", why: program ? "no-model" : "no-program", by: null }); again(); return; }
    this.#set({ state: "standby", why: "measuring", by: null });
    const whisper = new Whisper({ dir: path.join(this.dir, "voice"), program, model, language, prompt, longestMs: this.longestMs }), t0 = performance.now();
    this.ready = { whisper, score: 0, name: path.basename(model, ".bin"), rank: rankOf(model) };
    try { await whisper.write(Buffer.alloc(RATE * 2)); } catch { if (run === this.run) { this.ready = null; this.#set({ state: "unavailable", why: "failed", by: null }); again(); } return; }
    if (run !== this.run) return;
    this.ready.score = Math.round(performance.now() - t0);
    this.#join(run);
  }

  /** A connection of its own: a connection has one last will. @param {number} run */
  #join(run) {
    if (run !== this.run) return;
    if (this.through) {
      const from = this.through, pieces = new Pieces();
      const hear = (/** @type {string} */ topic, /** @type {Buffer} */ body) => { const got = pieces.take(topic, body); if (got && from.sessions.has(got.session)) this.#queue(got); };
      from.on("sound", hear);
      this.leave = () => from.off("sound", hear);
      this.#set({ state: "active", why: "", by: this.host });
      return;
    }
    this.#set({ state: "standby", why: "no-broker", by: null });
    if (!this.broker) return;
    const pieces = new Pieces(), l = this.link = new Mqtt({ broker: this.broker, pingMs: this.pingMs, topics: ["claude/transcriber/+", "claude/voice/#"], will: { topic: this.#topic, body: "" } });
    l.on("ready", () => this.#announce());
    l.on("message", (/** @type {string} */ topic, /** @type {Buffer} */ body) => {
      if (this.link !== l) return;
      if (topic.startsWith("claude/transcriber/")) { this.#heard(topic.slice(19), body); return; }
      const got = pieces.take(topic, body);
      if (got && chosen(this.others) === this.host) this.#queue(got);
    });
    l.on("end", () => {
      if (this.link !== l) return;
      this.link = null; this.others.clear();
      this.#set({ state: "standby", why: "no-broker", by: null });
      this.timer = setTimeout(() => this.#join(run), this.retryMs);
    });
  }
  #announce() {
    if (!this.ready) return;
    const mine = { v: 1, host: this.host, model: this.ready.name, rank: this.ready.rank, score_ms: this.ready.score };
    this.others.set(this.host, mine);
    this.link?.publish(this.#topic, JSON.stringify(mine), { retain: true });
    this.#choose();
  }
  /** @param {string} host @param {Buffer} body */
  #heard(host, body) {
    if (host === this.host) { if (!body.length) this.#announce(); return; }   // the late will of a connection before this one
    if (!body.length) this.others.delete(host);
    else { try { this.others.set(host, JSON.parse(String(body))); } catch { return; } }
    this.#choose();
  }
  #choose() { const by = chosen(this.others); this.#set({ state: by === this.host ? "active" : "standby", why: "", by }); }

  /** @param {{ id: string, session: string, sound: Buffer | null }} job */
  #queue({ id, session, sound }) {
    const at = Date.now(), run = this.run;
    const tell = (/** @type {object} */ result) => {
      if (this.through) this.through.written(session, { id, ...result });
      else this.link?.publish(`claude/session/${session}/voice`, JSON.stringify({ id, ...result }), { retain: true });
    };
    if (!sound) { tell({ error: INCOMPLETE }); return; }
    this.work = this.work.then(async () => {
      if (run !== this.run || !this.ready || Date.now() - at > PATIENCE_MS) return;   // nobody waits for it any more
      try { const text = await this.ready.whisper.write(sound); tell(text ? { text } : { error: "Didn't catch that — try again" }); } catch (e) { if (run === this.run) tell({ error: /** @type {Error} */ (e).message }); }
    });
  }

  /** @param {VoiceState} next */
  #set(next) { if (JSON.stringify(next) === JSON.stringify(this.state)) return; this.state = next; this.emit("change", { ...next }); }
}
