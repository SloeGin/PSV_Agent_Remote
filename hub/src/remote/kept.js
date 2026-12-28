// @ts-check
// What the remote layer must still know after a crash (remote.json): topics and ids, never a text.
import fs from "node:fs";

/** requests: the topics of those we may have left at the broker; hidden: sessions taken off the remote, with a mark of what they showed;
 * done: the last messages of each session that were dealt with;
 * ends: how the last of these went; shown: the sessions it shows. @typedef {{ requests: string[], hidden: Record<string, string>, done: Record<string, string[]>, ends: Record<string, string[]>, shown: string[] }} Data */

const MAX_DONE = 32, MAX_SESSIONS = 64;
const TOPIC = /^claude\/session\/[^/+#]+\/request\/[0-9a-f]{12}$/;

export class Kept {
  /** @param {string} file */
  constructor(file) {
    this.file = file;
    /** @type {any} */
    let d = null;
    try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none yet, or not whole */ }
    /** Whether something of ours may still lie open at the broker, from before a remote was paired. */
    this.open = d !== null && d.open !== false;
    /** @type {Set<string>} */
    this.requests = new Set((Array.isArray(d?.requests) ? d.requests : []).filter((/** @type {any} */ x) => typeof x === "string" && TOPIC.test(x)));
    /** @type {Map<string, string>} */
    this.hidden = new Map(Object.entries(d?.hidden ?? {}).filter(([, v]) => typeof v === "string"));
    /** @type {Map<string, string[]>} */
    this.done = new Map(Object.entries(d?.done ?? {}).filter(([, v]) => Array.isArray(v) && v.every((x) => typeof x === "string")));
    /** @type {Map<string, string[]>} */
    this.ends = new Map(Object.entries(d?.ends ?? {}).filter(([, v]) => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "string")));
    /** @type {Set<string>} */
    this.shown = new Set((Array.isArray(d?.shown) ? d.shown : []).filter((/** @type {any} */ x) => typeof x === "string" && x !== "" && !/[/+#]/.test(x)));
  }
  /** How it went, if that is known. @param {string} session @param {string} id @returns {string | null} */
  endOf(session, id) { const [last, state] = this.ends.get(session) ?? []; return last === id ? state : null; }
  /** @param {string} session @param {string} id @param {string} state */
  end(session, id, state) {
    this.finish(session, id);
    this.ends.delete(session); this.ends.set(session, [id, state]);
    for (const s of [...this.ends.keys()].slice(0, -MAX_SESSIONS)) this.ends.delete(s);
    this.save();
  }
  /** @param {string} session @param {string} id */
  isDone(session, id) { return this.done.get(session)?.includes(id) === true; }
  /** @param {string} session @param {string} id */
  finish(session, id) {
    if (this.isDone(session, id)) return;
    const ids = [...this.done.get(session) ?? [], id].slice(-MAX_DONE);
    this.done.delete(session); this.done.set(session, ids);   // the longest unused is first
    for (const s of [...this.done.keys()].slice(0, -MAX_SESSIONS)) this.done.delete(s);
    this.save();
  }
  save() {
    const tmp = `${this.file}.${process.pid}`;
    try {
      fs.writeFileSync(tmp, `${JSON.stringify({ open: this.open, requests: [...this.requests], hidden: Object.fromEntries(this.hidden), done: Object.fromEntries(this.done), ends: Object.fromEntries(this.ends), shown: [...this.shown] })}\n`, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch { /* a full disk: it is only for after a crash */ }
  }
}
