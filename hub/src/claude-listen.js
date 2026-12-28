// @ts-check
// Messages and stops from the remote for Claude Code. A hook of every session listens in the background: ending it with a
// text wakes Claude with that text. A message waits until Claude has finished; a stop ends the turn at its next tool.
import { EventEmitter } from "node:events";
import { FRAME, photoLine } from "./claude-turn.js";

/** @import { Reply, ReplyState, Session } from "./remote/types.d.ts" */
/** text: true once the hook has all of it; end: it shall go. @typedef {{ text: (s: string) => Promise<boolean>, end: () => void }} Hook */
/** @typedef {Extract<Reply, { kind: "text" | "stop" | "cancel" }>} Message */

const UNHEARD_MS = 20_000;   // a hook that has lost the hub is back in 5 s

/** Event: "state" (session, reply's id, ReplyState). */
export class ClaudeListen extends EventEmitter {
  /** @param {{ session: (id: string) => Session | undefined, savePhoto: (session: string, id: string, data: Buffer) => string, sent?: (session: string, words: string) => void, unheardMs?: number }} deps
   * sent: Claude has it now */
  constructor({ session, savePhoto, sent = () => {}, unheardMs = UNHEARD_MS }) {
    super();
    this.session = session; this.savePhoto = savePhoto; this.sent = sent; this.unheardMs = unheardMs;
    /** @type {Map<string, Hook>} */
    this.hooks = new Map();
    /** Sessions in which one has listened. @type {Set<string>} */
    this.heard = new Set();
    /** The one message that waits; busy: it is on its way. @type {Map<string, { message: Message, busy: boolean, timer?: NodeJS.Timeout }>} */
    this.queue = new Map();
    /** @type {Map<string, string>} */
    this.stops = new Map();
  }

  /** @param {string} s @param {string} id @param {ReplyState} state */
  #tell(s, id, state) { this.emit("state", s, id, state); }

  /** The session's hook listens; one before it goes. @param {string} s @param {Hook} hook */
  open(s, hook) { this.hooks.get(s)?.end(); this.hooks.set(s, hook); this.heard.add(s); this.#deliver(s); }
  /** @param {string} s @param {Hook} hook */
  closed(s, hook) { if (this.hooks.get(s) === hook) { this.hooks.delete(s); this.#wait(s); } }

  /** Something has changed: whether it works, or that it is over. @param {string} s */
  changed(s) {
    if (this.session(s)) { this.#deliver(s); return; }
    this.hooks.get(s)?.end(); this.hooks.delete(s); this.stops.delete(s); this.heard.delete(s);
    this.#drop(s, "failed");
  }

  /** @param {string} s @param {Reply} m */
  reply(s, m) {
    const waiting = this.queue.get(s);
    if (m.kind === "invalid") { this.#tell(s, m.id, "failed"); return; }
    if (m.kind === "cancel") { if (waiting?.message.id === m.id && !waiting.busy) this.#drop(s, "cancelled"); return; }
    if (waiting?.message.id === m.id || this.stops.get(s) === m.id) return;
    this.#tell(s, m.id, "received");
    if (m.kind === "stop") {
      if (this.session(s)?.state === "idle") { this.#tell(s, m.id, "ignored"); return; }
      if (!waiting?.busy) this.#drop(s, "cancelled");   // it would start the agent again
      this.stops.set(s, m.id);
      this.#tell(s, m.id, "stopping");
      return;
    }
    if (waiting?.busy) { this.#tell(s, m.id, "failed"); return; }
    this.#drop(s, "cancelled");
    this.queue.set(s, { message: m, busy: false });
    if (this.#ready(s)) this.#deliver(s); else { this.#tell(s, m.id, "queued"); this.#wait(s); }
  }

  /** @param {string} s @returns {string | null} */
  takeStop(s) { const id = this.stops.get(s) ?? null; this.stops.delete(s); return id; }
  /** @param {string} s @param {string} id */
  stopped(s, id) { this.#tell(s, id, "stopped"); }

  /** @param {string} s */
  #ready(s) { return this.session(s)?.state === "idle" && this.hooks.has(s); }
  /** @param {string} s @param {ReplyState} state */
  #drop(s, state) {
    const q = this.queue.get(s);
    if (!q) return;
    clearTimeout(q.timer);
    this.queue.delete(s);
    this.#tell(s, q.message.id, state);
  }
  /** Idle, and nobody listens; or nobody ever has, as in a session from before the hooks were there, whose end is not heard of either. @param {string} s */
  #wait(s) {
    const q = this.queue.get(s);
    if (!q || q.busy) return;
    clearTimeout(q.timer);
    q.timer = setTimeout(() => { if (this.queue.get(s) === q && !q.busy && !this.hooks.has(s) && (this.session(s)?.state === "idle" || !this.heard.has(s))) this.#drop(s, "failed"); }, this.unheardMs);
  }

  /** @param {string} s */
  async #deliver(s) {
    const q = this.queue.get(s), hook = this.hooks.get(s);
    if (!q || q.busy) return;
    if (!hook || !this.#ready(s)) { this.#wait(s); return; }
    const { id, text, photo } = q.message;
    let words = text;
    if (photo) {
      try { const line = photoLine(this.savePhoto(s, id, photo)); words = text ? `${text}\n\n${line}` : line; } catch { this.#drop(s, "failed"); return; }   // never the words without their photo
    }
    q.busy = true; clearTimeout(q.timer);
    const ok = await hook.text(FRAME + words);
    if (this.hooks.get(s) === hook) this.hooks.delete(s);   // it has ended, one way or the other
    q.busy = false;
    if (!ok) { this.#tell(s, id, "queued"); this.#deliver(s); return; }
    this.queue.delete(s);
    this.#tell(s, id, "delivered");
    this.sent(s, photo ? `${text} [photo]`.trim() : text);
  }
}
