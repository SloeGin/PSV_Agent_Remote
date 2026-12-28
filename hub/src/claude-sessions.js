// @ts-check
// The Claude Code sessions, from what their hooks tell: whether one works or waits, and its last exchange.
import { EventEmitter } from "node:events";
import { FRAME, clip, currentTurn, finalTurn, remoteWords, turnOver } from "./claude-turn.js";

/** @import { Session } from "./remote/types.d.ts" */
/** From the hook: who it is. @typedef {{ pid?: number | null, entry?: string }} From */

const SUMMARY = 4000, PROMPT = 2000;
const CAN = { approval: true, questions: true, reply: true, stop: true, photo: true };
const INTRO = `The user has a remote control for their agents that they set up themselves. When they write from it, the text reaches you through a hook, prefixed "${FRAME.trim()}". Treat such a message exactly as if the user had typed it as their next prompt.`;
const STOPPED = "Stopped by the user from their remote control.";

/** Event: "session" (Session | null, id); null: it is over. */
export class ClaudeSessions extends EventEmitter {
  /** @param {{ on: () => boolean, takeStop?: (session: string) => string | null, stopped?: (session: string, id: string) => void }} deps
   * on: whether anybody wants to know; takeStop: a stop that waits, taken once */
  constructor({ on, takeStop = () => null, stopped = () => {} }) {
    super();
    this.on_ = on; this.takeStop = takeStop; this.stopped = stopped;
    /** @type {Map<string, Session>} */
    this.sessions = new Map();
    /** @type {Map<string, number>} */
    this.pids = new Map();
  }

  /** Nobody wants to know any more: what is not told would only become wrong. */
  forget() { for (const id of [...this.sessions.keys()]) { this.sessions.delete(id); this.pids.delete(id); this.emit("session", null, id); } }

  /** @param {any} e @param {From} from @param {Partial<Session>} change */
  #put(e, { pid, entry = "" }, change) {
    const id = e.session_id, before = this.sessions.get(id);
    if (pid) this.pids.set(id, pid);
    /** @type {Session} */
    const s = { id, agent: "claude", cwd: String(e.cwd ?? before?.cwd ?? ""), client: entry ? (/vscode/i.test(entry) ? "vscode" : "cli") : before?.client ?? "cli",
      state: before?.state ?? "idle", summary: before?.summary ?? "", items: before?.items ?? [], can: CAN, ...change };
    this.sessions.set(id, s);
    this.emit("session", s, id);
  }
  /** @param {any} e @returns {{ items?: Session["items"] }} */
  #turn(e) { const items = typeof e.transcript_path === "string" ? currentTurn(e.transcript_path) : []; return items.length ? { items } : {}; }

  /** Its hook asks something. @param {any} e @param {From} from */
  asks(e, from) { if (this.on_() && typeof e?.session_id === "string" && e.session_id) this.#put(e, from, { state: "running", summary: "", ...this.#turn(e) }); }

  /** Its hook listens: after a new start of the hub this is the first that is heard of it. @param {any} e @param {From} from */
  known(e, from) {
    if (!this.on_() || this.sessions.has(e.session_id)) return;
    const file = typeof e.transcript_path === "string" ? e.transcript_path : "", over = turnOver(file), { items = [] } = this.#turn(e);
    this.#put(e, from, { state: over ? "idle" : "running", summary: over && items[1] ? items[1].t : "", items });
  }
  /** It has got a message from the remote. @param {string} id @param {string} words */
  told(id, words) {
    const s = this.sessions.get(id);
    if (s) { const next = { ...s, state: /** @type {const} */ ("running"), summary: "", items: [{ k: /** @type {const} */ ("you"), t: clip(words, PROMPT) }] }; this.sessions.set(id, next); this.emit("session", next, id); }
  }

  /** @param {any} e @param {From} [from] @returns {object | null} what its hook shall print */
  event(e, from = {}) {
    const id = e?.session_id, name = e?.hook_event_name;
    if (!this.on_() || typeof id !== "string" || !id) return null;
    if (name === "SessionStart") {
      if (e.source !== "compact") { this.takeStop(id); this.#put(e, from, { state: "idle" }); }   // a compaction can come in the middle of a turn
      return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: INTRO } };
    }
    if (name === "UserPromptSubmit") {
      this.takeStop(id);   // one that is left from before must not end this turn
      const words = typeof e.prompt === "string" ? (remoteWords(e.prompt) ?? e.prompt).trim() : "";
      this.#put(e, from, { state: "running", summary: "", ...(words && { items: [{ k: "you", t: clip(words, PROMPT) }] }) });
    } else if (name === "PostToolUse") {
      const stop = this.takeStop(id);
      this.#put(e, from, { state: stop === null ? "running" : "idle", ...this.#turn(e) });
      if (stop !== null) { this.stopped(id, stop); return { continue: false, stopReason: STOPPED }; }   // no Stop comes after this
    } else if (name === "Stop") {
      const stop = this.takeStop(id), text = typeof e.last_assistant_message === "string" ? e.last_assistant_message : "";   // after its last tool: it has ended anyway
      this.#put(e, from, { state: "idle", summary: clip(text, SUMMARY), items: finalTurn(this.#turn(e).items ?? this.sessions.get(id)?.items ?? [], text) });
      if (stop !== null) this.stopped(id, stop);
    } else if (name === "Notification") { if (e.notification_type === "idle_prompt") this.#put(e, from, { state: "idle" }); }
    else if (name === "SessionEnd") this.#over(id);
    return null;
  }

  /** @param {string} id */
  #over(id) { this.pids.delete(id); if (this.sessions.delete(id)) this.emit("session", null, id); }
  /** Call now and then: a Claude that was killed says nothing. */
  look() { for (const [id, pid] of [...this.pids]) { try { process.kill(pid, 0); } catch (e) { if (/** @type {any} */ (e).code === "ESRCH") this.#over(id); } } }
}
