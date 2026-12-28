// @ts-check
// The paired remotes behind one connection to the broker: each has a sealed line, and one of them holds the place.
import { EventEmitter } from "node:events";
import { CALLING, Line, topics } from "./line.js";

/** @import { Pair } from "./types.d.ts" */

/** Anybody can say that a remote is gone: it has this long to show that it is not. */
const GRACE_MS = 1000;
/** @param {string} id of a device */
export const goneTopic = (id) => `remote/${id}/gone`;

/** Events: "here" (Pair, again): it holds the place and knows nothing yet; again: what is asked is asked there anew. "gone": nobody holds it.
 * "message" (inner topic, Buffer): from the one that holds it. */
export class Sealed extends EventEmitter {
  /** @param {{ pairs: Pair[], publish: (topic: string, body: Buffer) => Promise<boolean>, now?: () => number }} opts */
  constructor({ pairs, publish, now }) {
    super();
    this.publish = publish;
    this.lines = new Map(pairs.map((p) => [p.pid, { pair: p, topic: topics(p.pid), line: new Line({ pid: p.pid, key: p.key, side: "hub", now }), mode: "sofa" }]));
    /** Who holds the place. @type {string | null} */
    this.holder = null;
    /** Said to be gone. @type {NodeJS.Timeout | undefined} */
    this.leaving = undefined;
  }
  get topics() { return [...new Set([...this.lines.values()].flatMap((x) => [x.topic.r, goneTopic(x.pair.far)]))]; }

  /** Asks those that are not here to say hello. */
  call() { for (const x of this.lines.values()) if (x.pair.pid !== this.holder) this.publish(x.topic.h, CALLING); }

  end() { clearTimeout(this.leaving); this.holder = null; }

  /** To the one that holds the place. @param {string} topic @param {string | Buffer} body */
  say(topic, body) { return this.holder ? this.tell(this.holder, topic, body) : Promise.resolve(false); }
  /** @param {string} pid @param {string} topic @param {string | Buffer} body */
  tell(pid, topic, body) {
    const x = this.lines.get(pid);
    return x?.line.up ? this.publish(x.topic.h, x.line.seal(topic, body)) : Promise.resolve(false);
  }

  /** @param {string} topic @param {Buffer} body */
  take(topic, body) {
    const gone = [...this.lines.values()].filter((x) => goneTopic(x.pair.far) === topic);
    if (gone.length) {   // not sealed, so it only ever takes away: whoever is still there says hello again
      const h = gone.find((x) => x.pair.pid === this.holder);
      for (const x of gone) if (x !== h) x.line.keys = null;
      if (h && !this.leaving) {
        this.publish(h.topic.h, CALLING);
        this.leaving = setTimeout(() => { this.leaving = undefined; h.line.keys = null; this.holder = null; this.emit("gone"); this.call(); }, GRACE_MS);
      }
      return;
    }
    const x = [...this.lines.values()].find((l) => l.topic.r === topic), before = x?.line.keys, got = x?.line.open(topic, body);
    if (!x || !got) return;
    if (got.hello) { this.publish(x.topic.h, x.line.welcome()); return; }
    if (!got.message) return;
    const { pid } = x.pair, { topic: inner, body: said } = got.message;
    if (inner === "mode") x.mode = String(said) === "desk" ? "desk" : "sofa";
    if (x.line.keys !== before) {   // it has just come
      if (this.holder && this.holder !== pid) this.#busy(pid);
      else { clearTimeout(this.leaving); this.leaving = undefined; const again = this.holder === pid; this.holder = pid; this.emit("here", x.pair, again); }
    }
    if (this.holder === pid) this.emit("message", inner, said);
  }
  /** @param {string} pid */
  #busy(pid) { this.tell(pid, "busy", JSON.stringify({ by: this.holder && this.lines.get(this.holder)?.pair.name })); }

  /** The place goes to another one that is there. @param {string} pid */
  give(pid) {
    const x = this.lines.get(pid), before = this.holder;
    if (!x?.line.up || before === pid) return false;
    clearTimeout(this.leaving); this.leaving = undefined;
    this.holder = pid;
    if (before) this.#busy(before);
    this.tell(pid, "busy", JSON.stringify({ by: null }));   // there may be no session to tell of
    this.emit("here", x.pair, before !== null);
    this.emit("message", "mode", Buffer.from(x.mode));
    return true;
  }
}
