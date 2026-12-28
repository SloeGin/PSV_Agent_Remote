// @ts-check
// The open asks of all agents. One is at the office, held only while a client shows it, or
// at the remote; it can move between them. It ends by an answer, by going back to the
// agent's own dialog, or because the agent is gone. Nothing is ever allowed by time running out.
import { EventEmitter } from "node:events";
import { CONFIRM_MS, LAST_MS, MOVE_MS, WAIT_MS } from "./protocol.js";

/** @import { Ask, Answer, AnswerResult, Deliver, End, Place } from "./ask.d.ts" */
/** @typedef {{ ask: Ask, deliver: Deliver, shownBy: Set<string>, confirmBy: number, busy: boolean, chosen: boolean }} Held */

const isText = (/** @type {unknown} */ x) => typeof x === "string" && x.trim() !== "";

/** Whether this is an answer the ask offers. @param {Ask} ask @param {any} a */
export function offered(ask, a) {
  if (!a || typeof a !== "object") return false;
  if (ask.kind === "question") {
    if (!Array.isArray(a.answers) || a.answers.length !== ask.questions.length) return false;
    return ask.questions.every((q, i) => {
      const given = a.answers[i];
      if (!Array.isArray(given) || !given.length || !given.every(isText) || new Set(given).size !== given.length) return false;
      if (!q.multi && given.length > 1) return false;
      return q.freeText || given.every((g) => q.options.some((o) => o.label === g));
    });
  }
  if (!ask.choices.includes(a.choice) || (a.note !== undefined && typeof a.note !== "string")) return false;
  if (a.choice === "deny_note" && !isText(a.note)) return false;
  return !(ask.cut && (a.choice === "allow" || a.choice === "allow_session"));
}

/** Events: "open" (ask), "moved" (ask), "close" (id, end, who answered | null: a client's name, or "remote", ask). */
export class Desk extends EventEmitter {
  /** @param {{ now?: () => number, confirmMs?: number, lastMs?: number }} [opts] */
  constructor({ now = Date.now, confirmMs = CONFIRM_MS, lastMs = LAST_MS } = {}) {
    super();
    this.now = now; this.confirmMs = confirmMs; this.lastMs = lastMs;
    /** @type {Map<string, Held>} */
    this.held = new Map();
    /** Where a new ask goes; null: straight back to the agent. @type {(ask: Ask) => Place | null} */
    this.where = () => "office";
    /** Whether a client is there that shows asks. */
    this.someone = () => true;
  }

  /** @param {Ask} ask @param {Deliver} deliver */
  put(ask, deliver) {
    if (this.held.has(ask.id)) throw new Error(`an ask with the id ${ask.id} is open`);
    const at = this.where(ask);
    if (!at || (at === "office" && !this.someone())) { deliver(null).catch(() => {}); return; }
    const mine = { ...ask, at };
    this.held.set(ask.id, { ask: mine, deliver, shownBy: new Set(), confirmBy: this.now() + this.confirmMs, busy: false, chosen: false });
    this.emit("open", mine);
  }

  /** false: it stays where it is, or went back to the agent since nobody is there to show it. @param {string} id @param {Place} to @param {boolean} [chosen] a person wants it there */
  move(id, to, chosen = false) {
    const h = this.held.get(id);
    if (!h || h.busy || h.ask.at === to) return false;
    const until = Math.max(h.ask.until, Math.min(h.ask.last ?? 0, this.now() + WAIT_MS));   // time of its own there
    if (until - this.now() < MOVE_MS) return false;
    if (to === "office" && !this.someone()) { this.release(id); return false; }
    h.ask = { ...h.ask, at: to, until }; h.chosen = chosen;
    h.shownBy.clear(); h.confirmBy = this.now() + this.confirmMs;
    this.emit("moved", h.ask);
    return true;
  }

  /** Whether a person has put it where it is. @param {string} id */
  chosen(id) { return this.held.get(id)?.chosen === true; }

  /** A client shows it. @param {string} id @param {string} client */
  confirm(id, client) {
    const h = this.held.get(id);
    if (h?.ask.at !== "office") return false;
    h.shownBy.add(client);
    return true;
  }
  /** A client is gone: what only it showed goes back. @param {string} client */
  leave(client) {
    for (const [id, h] of [...this.held]) if (h.shownBy.delete(client) && !h.shownBy.size) this.release(id);
  }

  /** @param {string} id @param {Answer} a @param {string} client or "remote" @returns {Promise<AnswerResult>} */
  async answer(id, a, client) {
    this.tick();   // the computer may have slept past the end
    const h = this.held.get(id);
    if (!h || h.busy || (h.ask.at === "remote") !== (client === "remote")) return { ok: false, reason: "gone" };
    if (h.ask.until - this.now() <= this.lastMs) return { ok: false, reason: "late" };
    if (!offered(h.ask, a)) return { ok: false, reason: "not-offered" };
    h.busy = true;
    let taken = false;
    try { taken = await h.deliver(a); } catch { /* not taken */ }
    this.#end(id, taken ? "answered" : "gone", taken ? client : null);
    return taken ? { ok: true } : { ok: false, reason: "undelivered" };
  }

  /** Back to the agent's own dialog. @param {string} id */
  release(id, /** @type {End} */ end = "released") {
    const h = this.held.get(id);
    if (!h || h.busy) return;
    this.#end(id, end, null);
    try { h.deliver(null).catch(() => {}); } catch { /* it is gone already */ }   // at once: the hub may be about to end
  }
  /** @param {Place} [at] only those there */
  releaseAll(at) { for (const [id, h] of [...this.held]) if (!at || h.ask.at === at) this.release(id); }

  /** The agent does not wait any more; with an answer on its way, that tells how it went. @param {string} id */
  gone(id) { if (this.held.get(id)?.busy === false) this.#end(id, "gone", null); }

  list() { return [...this.held.values()].map((h) => h.ask); }

  /** Call often: ends what nobody shows and what has run out. */
  tick() {
    const now = this.now();
    for (const [id, h] of [...this.held]) if (now >= h.ask.until || (h.ask.at === "office" && !h.shownBy.size && now >= h.confirmBy)) this.release(id);
  }

  /** @param {string} id @param {End} end @param {string | null} client */
  #end(id, end, client) {
    const h = this.held.get(id);
    if (h && this.held.delete(id)) this.emit("close", id, end, client, h.ask);
  }
}
