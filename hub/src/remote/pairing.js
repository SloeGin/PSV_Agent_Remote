// @ts-check
// Pairing a remote: it scans a code, or shows six digits that the person types here. Both ways end in a key that only it and this
// computer have; nothing is kept on either side before the person has said yes here.
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { authorityOf, reachable } from "./broker.js";
import { Mqtt } from "./mqtt.js";
import { Nearby } from "./nearby.js";
import { nameOf, newId } from "./pairs.js";

/** @import { Broker, Pair, Step } from "./types.d.ts" */
/** @import { Pairs } from "./pairs.js" */
/** @import { Visitor } from "./nearby.js" */
/** @typedef {{ line: Buffer, offer: Buffer, stored: Buffer, check: string, digits: string }} Keys */
/** One remote that wants to be paired. @typedef {{ keys: Keys, name: string, device: string, far: string, send: (m: Buffer) => void, end: () => void }} Guest */

const LIFE_MS = 120_000, TRIES = 3, POINT = 65;
/** How often a window gives the word that makes digits. A visitor sees them before it shows itself: with more, it could draw until they are
 * those that the person reads on another device. */
const DRAWS = 8;

/** @param {Buffer} key @param {...(string | Buffer)} parts */
function hmac(key, ...parts) { const h = crypto.createHmac("sha256", key); for (const p of parts) h.update(p); return h.digest(); }
/** @param {Buffer} a @param {Buffer} b */
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);
/** @param {unknown} s */
const bytes = (s) => (typeof s === "string" ? Buffer.from(s, "base64url") : Buffer.alloc(0));
/** @param {Buffer} b @returns {any} */
function read(b) { try { return JSON.parse(b.toString("utf8")) ?? {}; } catch { return {}; } }

/** Everything that both sides make of the one secret, each for one use. @param {crypto.ECDH} ec @param {Buffer} theirs @param {Buffer} salt @returns {Keys} */
function keysOf(ec, theirs, salt) {
  const secret = ec.computeSecret(theirs), all = Buffer.concat([salt, ec.getPublicKey(), theirs]);
  const of = (/** @type {string} */ info, n = 32) => Buffer.from(crypto.hkdfSync("sha256", secret, all, `remote pair ${info}`, n));
  const number = (/** @type {string} */ info, /** @type {number} */ n) => String(of(info, 4).readUInt32BE() % 10 ** n).padStart(n, "0");
  return { line: of("line"), offer: of("offer"), stored: of("stored"), check: number("check", 4), digits: number("digits", 6) };
}

/** What a remote says of itself, or null. @param {any} m @param {crypto.ECDH} ec @param {(k: Buffer) => Buffer} salt */
function guestOf(m, ec, salt) {
  const k = bytes(m.k), name = nameOf(m.n);
  if (k.length !== POINT || !name || typeof m.far !== "string" || !/^[0-9a-f]{16}$/.test(m.far)) return null;
  try { return { keys: keysOf(ec, k, salt(k)), name, device: nameOf(m.d), far: m.far }; } catch { return null; }   // not a point of the curve
}

/** What a paired remote must know of another broker. Rejects with a Why. @param {Broker} b */
export async function brokerFor(b) { const trust = await authorityOf(b); return { b: forRemote(b), ...(trust && { ca: trust.ca }) }; }

/** How the remote reaches the broker. @param {Broker} b */
function forRemote(b) {
  const h = reachable(b.host), psk = b.tls && "psk" in b.tls ? b.tls.psk : null;
  return { h, p: b.port, t: psk ? 2 : b.tls ? 1 : 0, ...(b.tls && !psk && !h.includes(b.host) && { sn: b.host }), ...(b.user && { u: b.user }), ...(b.password && { w: b.password }), ...(psk && { i: psk.identity, y: Buffer.from(psk.key, "hex").toString("base64url") }) };
}

/** Event: "change" (Step). */
export class Pairing extends EventEmitter {
  /** @param {{ broker: Broker, name: string, pairs: Pairs, lifeMs?: number, searchPort?: number }} opts name: this computer's */
  constructor({ broker, name, pairs, lifeMs = LIFE_MS, searchPort }) {
    super();
    this.broker = broker; this.name = nameOf(name) || "Computer"; this.pairs = pairs; this.lifeMs = lifeMs;
    this.id = newId(); this.secret = crypto.randomBytes(16);
    this.ec = crypto.createECDH("prime256v1"); this.ec.generateKeys();
    this.near = new Nearby({ name: this.name, ...(searchPort !== undefined && { searchPort }) });
    this.tries = 0; this.draws = 0; this.over = false; this.agreed = false; this.ca = "";
    /** Those that show digits. @type {Set<Guest>} */
    this.guests = new Set();
    /** The one the person is asked about. @type {Guest | null} */
    this.guest = null;
    /** @type {Mqtt | null} */
    this.link = null;
    /** @type {NodeJS.Timeout | undefined} */
    this.timer = undefined;
  }

  /** Rejects with the reason (Why) when the broker cannot be used. @returns {Promise<{ code: string, until: number }>} */
  async start() {
    const base = `remote/${this.id}/p`;
    const l = this.link = new Mqtt({ broker: this.broker, topics: [`${base}/r`] });
    const joined = new Promise((ok, no) => { l.on("ready", () => ok(null)); l.on("end", (why) => no(new Error(why))); });
    const [, trust, near] = await Promise.all([joined, authorityOf(this.broker), this.near.start().then(() => true, () => false)]).catch((e) => { this.stop(); throw e; });
    if (this.over) throw new Error("closed");
    this.ca = trust?.ca ?? "";
    l.on("end", () => this.#end("broker"));
    l.on("message", (/** @type {string} */ _t, /** @type {Buffer} */ m) => this.#scanned(m, (x) => l.publish(`${base}/h`, x)));
    this.near.on("visitor", (/** @type {Visitor} */ v) => this.#visit(v));
    this.timer = setTimeout(() => this.#end("time"), this.lifeMs);
    this.emit("change", { step: "open", near });
    const k = crypto.createHash("sha256").update(this.ec.getPublicKey()).digest("base64url");
    const code = { v: 1, id: this.id, s: this.secret.toString("base64url"), k, b: forRemote(this.broker), ...(trust && { f: trust.pin }), n: this.name, at: Math.floor(Date.now() / 1000) };
    return { code: `AR1.${Buffer.from(JSON.stringify(code)).toString("base64url")}`, until: Date.now() + this.lifeMs };
  }

  /** From one that has scanned the code. @param {Buffer} m @param {(m: Buffer) => void} send */
  #scanned(m, send) {
    if (this.guest) { this.#stored(this.guest, m); return; }
    const text = m.subarray(32);
    if (m.length < 34 || !same(m.subarray(0, 32), hmac(this.secret, "remote", text))) return;
    const g = guestOf(read(text), this.ec, () => this.secret);
    if (!g) return;
    this.#choose({ ...g, send, end() {} }, g.keys.check);
    const mine = Buffer.from(JSON.stringify({ k: this.ec.getPublicKey("base64url") }));
    send(Buffer.concat([hmac(this.secret, "hub", mine), mine]));
  }

  /** One in the local network: it is bound to its key before it sees ours, so that nobody in between can make the digits match. @param {Visitor} v */
  #visit(v) {
    const mine = crypto.randomBytes(16);
    /** @type {Buffer | null} */
    let bound = null;
    /** @type {Guest | null} */
    let guest = null;
    v.on("close", () => { if (guest) { this.guests.delete(guest); if (this.guest === guest) this.#end("left"); } });
    v.on("message", (/** @type {Buffer} */ m) => {
      if (guest) { if (this.guest === guest) this.#stored(guest, m); else v.end(); return; }
      if (!bound) {
        if (m.length !== 32 || this.guest || ++this.draws > DRAWS) { v.end(); return; }
        bound = m;
        v.send(Buffer.from(JSON.stringify({ k: this.ec.getPublicKey("base64url"), r: mine.toString("base64url") })));
        return;
      }
      const said = read(m), r = bytes(said.r);
      const g = r.length === 16 && same(crypto.createHash("sha256").update(m).digest(), bound) ? guestOf(said, this.ec, () => Buffer.concat([mine, r])) : null;
      if (!g || this.guest) { v.end(); return; }
      guest = { ...g, send: (x) => v.send(x), end: () => v.end() };
      this.guests.add(guest);
    });
  }

  /** What the person reads on the remote. "wrong" with fewer than six digits does not count as a try. @param {string} text @returns {"ok" | "wrong" | "over"} */
  digits(text) {
    if (this.over || this.guest) return "over";
    const d = String(text).replace(/\D/g, "");
    if (d.length !== 6) return "wrong";
    const g = [...this.guests].find((x) => same(Buffer.from(x.keys.digits), Buffer.from(d)));
    if (g) { this.#choose(g, ""); return "ok"; }
    if (++this.tries < TRIES) return "wrong";
    this.#end("digits");
    return "over";
  }
  /** @param {Guest} g @param {string} check */
  #choose(g, check) {
    this.guest = g;
    for (const x of this.guests) if (x !== g) x.end();
    this.emit("change", { step: "asked", name: g.name, device: g.device, check });
  }

  /** @param {boolean} yes */
  accept(yes) {
    const g = this.guest;
    if (this.over || !g || this.agreed) return;
    if (!yes) { this.#end("no"); return; }
    this.agreed = true;
    this.pid = newId();
    const text = JSON.stringify({ pid: this.pid, hub: this.pairs.hub, n: this.name, at: Math.floor(Date.now() / 1000), b: forRemote(this.broker), ...(this.ca && { ca: this.ca }) });
    const nonce = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", g.keys.offer, nonce);
    g.send(Buffer.concat([nonce, c.update(text), c.final(), c.getAuthTag()]));
  }
  /** The remote has kept its side: now we do. @param {Guest} g @param {Buffer} m */
  #stored(g, m) {
    if (!this.agreed || !this.pid || !same(m, hmac(g.keys.stored, "stored"))) return;
    const now = Date.now();
    /** @type {Pair} */
    const pair = { pid: this.pid, key: g.keys.line, far: g.far, name: g.name, device: g.device, since: now, seen: now };
    try { this.pairs.add(pair); } catch { this.#end("not-saved"); return; }
    g.send(hmac(g.keys.stored, "done"));
    this.#end("", { step: "done", pid: pair.pid, name: pair.name });
  }

  stop() { this.#end("closed"); }
  /** @param {string} why @param {Step} [last] */
  #end(why, last = { step: "over", why }) {
    if (this.over) return;
    this.over = true;
    clearTimeout(this.timer);
    const l = this.link; this.link = null; l?.end();
    this.near.stop();
    this.emit("change", last);
  }
}
