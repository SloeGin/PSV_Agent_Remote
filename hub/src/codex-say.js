// @ts-check
// Messages and stops from the remote for Codex. Nothing is sent twice: what Codex does not confirm has failed.
import { EventEmitter } from "node:events";

/** @import { Reply, ReplyState } from "./remote/types.d.ts" */
/** What is known of a session now; turn: its last one; ended: how that one ended. @typedef {{ state: string, turn: string | null, active: boolean, ended: string }} Now */
/** @typedef {{ now: (s: string) => Now | null, fresh: (s: string) => Promise<void>, start: (s: string, input: object[], id: string) => Promise<string>, stop: (s: string, turn: string) => Promise<void> }} Line */
/** @typedef {{ id: string, turn: string | null, timer: NodeJS.Timeout | undefined }} Sent */

/** Event: "state" (session, reply's id, ReplyState). */
export class CodexSay extends EventEmitter {
  /** @param {{ line: Line, savePhoto: (session: string, id: string, data: Buffer) => string, claim: (session: string, id: string) => void, confirmMs?: number }} deps */
  constructor({ line, savePhoto, claim, confirmMs = 10_000 }) {
    super();
    this.line = line; this.savePhoto = savePhoto; this.claim = claim; this.confirmMs = confirmMs;
    /** @type {Map<string, Exclude<Reply, { kind: "invalid" }>>} */
    this.queue = new Map();
    /** @type {Map<string, Sent>} */
    this.sent = new Map();
    /** @type {Map<string, Sent>} */
    this.stops = new Map();
  }
  /** @param {string} s @param {string} id @param {ReplyState} state */
  #tell(s, id, state) { this.emit("state", s, id, state); }

  /** @param {string} s @param {Reply} m */
  reply(s, m) {
    const waits = this.queue.get(s);
    if (m.kind === "invalid") { this.#tell(s, m.id, "failed"); return; }
    if (m.kind === "cancel") { if (waits?.id === m.id) this.#drop(s, "cancelled"); return; }
    if ([waits, this.sent.get(s), this.stops.get(s)].some((x) => x?.id === m.id)) return;
    this.#tell(s, m.id, "received");
    if (m.kind === "stop") { this.#drop(s, "cancelled"); this.#stop(s, m.id); return; }
    this.#drop(s, "cancelled");
    this.queue.set(s, m);
    if (this.line.now(s)?.state !== "idle" || this.sent.has(s)) this.#tell(s, m.id, "queued");
    this.#next(s);
  }

  /** Something about the session has changed, or it is gone. @param {string} s */
  changed(s) {
    const now = this.line.now(s);
    if (!now) { this.#drop(s, "failed"); for (const m of [this.sent, this.stops]) { const x = m.get(s); if (x) this.#end(m, s, x, "failed"); } return; }
    const x = this.sent.get(s), y = this.stops.get(s);
    if (x?.turn && x.turn === now.turn) this.#end(this.sent, s, x, "delivered");
    if (y?.turn && y.turn === now.turn && !now.active) this.#end(this.stops, s, y, now.ended === "interrupted" ? "stopped" : "ignored");
    this.#next(s);
  }

  /** @param {string} s @param {ReplyState} state */
  #drop(s, state) { const m = this.queue.get(s); if (m) { this.queue.delete(s); this.#tell(s, m.id, state); } }
  /** @param {Map<string, Sent>} from @param {string} s @param {Sent} x @param {ReplyState} state */
  #end(from, s, x, state) { clearTimeout(x.timer); if (from.get(s) !== x) return; from.delete(s); this.#tell(s, x.id, state); }

  /** @param {string} s */
  async #next(s) {
    const m = this.queue.get(s);
    if (!m || this.sent.has(s) || this.line.now(s)?.state !== "idle") return;
    this.queue.delete(s);
    /** @type {Sent} */
    const x = { id: m.id, turn: null, timer: undefined };
    this.sent.set(s, x);
    this.claim(s, m.id);   // whatever happens now, it is not sent again
    /** @type {object[]} */
    const input = m.text ? [{ type: "text", text: m.text, text_elements: [] }] : [];
    try { if (m.photo) input.push({ type: "localImage", path: this.savePhoto(s, m.id, m.photo) }); } catch { this.#end(this.sent, s, x, "failed"); return; }   // never the words without their photo
    x.timer = setTimeout(() => this.#end(this.sent, s, x, "failed"), this.confirmMs);
    try { x.turn = await this.line.start(s, input, `psv-${m.id}`); } catch { this.#end(this.sent, s, x, "failed"); }
    this.changed(s);
  }

  /** @param {string} s @param {string} id */
  async #stop(s, id) {
    /** @type {Sent} */
    const x = { id, turn: null, timer: undefined };
    this.stops.set(s, x);
    try { await this.line.fresh(s); } catch { /* as it was known */ }
    const now = this.line.now(s);
    if (!now?.active || !now.turn) { this.#end(this.stops, s, x, "ignored"); return; }
    x.turn = now.turn;
    this.claim(s, id);
    this.#tell(s, id, "stopping");
    x.timer = setTimeout(() => this.#end(this.stops, s, x, "failed"), this.confirmMs);
    try { await this.line.stop(s, now.turn); } catch { this.changed(s); this.#end(this.stops, s, x, "ignored"); }
  }
}
