// @ts-check
// The sealed line between this computer and one paired remote (docs/remote-protocol.md): fresh keys at every connection, so that
// nothing said before counts again, and whoever has only the broker can neither read nor say anything.
import crypto from "node:crypto";

const CALL = 1, HELLO = 2, WELCOME = 3, SEALED = 4;
const WORD = 16, MAC = 32, NONCE = 12, TAG = 16, HEAD = 9 + NONCE;
/** @typedef {{ r: Buffer, h: Buffer }} Keys what the remote seals with, and what the hub does */

/** @param {string} pid */
export const topics = (pid) => ({ r: `remote/${pid}/r`, h: `remote/${pid}/h`, rGone: `remote/${pid}/r/gone`, hGone: `remote/${pid}/h/gone` });
/** Asks the remote to say hello. */
export const CALLING = Buffer.from([CALL]);
/** @param {Buffer} body */
export const isCall = (body) => body.length === 1 && body[0] === CALL;

/** @param {Buffer} a @param {Buffer} b */
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

export class Line {
  /** now: this computer's time in ms; random: only for the vectors.
   * @param {{ pid: string, key: Buffer, side: "hub" | "remote", now?: () => number, random?: (n: number) => Buffer }} opts */
  constructor({ pid, key, side, now = Date.now, random = crypto.randomBytes }) {
    const t = topics(pid);
    this.pid = pid; this.key = key; this.side = side; this.now = now; this.random = random;
    this.out = side === "hub" ? t.h : t.r;
    this.in = side === "hub" ? t.r : t.h;
    /** @type {Keys | null} */
    this.keys = null;
    this.sent = 0n; this.got = 0n;
    /** The hub's next keys: they count once the remote has shown that it has them. @type {Keys | null} */
    this.next = null;
    /** The word of the hello that waits for its answer. @type {Buffer | null} */
    this.word = null;
  }

  get up() { return this.keys !== null; }

  /** @param {string} what @param {Buffer[]} parts */
  #mac(what, ...parts) { return crypto.createHmac("sha256", this.key).update(what).update(this.pid).update(Buffer.concat(parts)).digest(); }
  /** @param {Buffer} r @param {Buffer} h @returns {Keys} */
  #keysOf(r, h) {
    const of = (/** @type {string} */ info) => Buffer.from(crypto.hkdfSync("sha256", this.key, Buffer.concat([r, h]), info, 32));
    return { r: of("remote v1 r"), h: of("remote v1 h") };
  }

  hello() {
    this.word = this.random(WORD);
    return Buffer.concat([Buffer.from([HELLO]), this.word, this.#mac("hello", this.word)]);
  }

  /** The answer to the last hello. */
  welcome() {
    if (!this.word) throw new Error("no hello");
    const h = this.random(WORD), time = Buffer.alloc(8);
    time.writeBigUInt64BE(BigInt(Math.floor(this.now() / 1000)));
    this.next = this.#keysOf(this.word, h);
    return Buffer.concat([Buffer.from([WELCOME]), h, time, this.#mac("welcome", this.word, h, time)]);
  }

  /** @param {string} topic @param {string | Buffer} body */
  seal(topic, body) {
    if (!this.keys) throw new Error("the line is not up");
    const head = Buffer.alloc(9), name = Buffer.from(topic), size = Buffer.alloc(2), nonce = this.random(NONCE);
    head[0] = SEALED; head.writeBigUInt64BE(++this.sent, 1);
    size.writeUInt16BE(name.length);
    const c = crypto.createCipheriv("aes-256-gcm", this.side === "hub" ? this.keys.h : this.keys.r, nonce);
    c.setAAD(Buffer.concat([Buffer.from(this.out), head]));
    const text = Buffer.concat([c.update(size), c.update(name), c.update(body), c.final()]);
    return Buffer.concat([head, nonce, text, c.getAuthTag()]);
  }

  /** What came, or null: not for us, changed, or said before. @param {string} topic @param {Buffer} m
   * @returns {{ hello?: true, welcome?: { time: number }, message?: { topic: string, body: Buffer } } | null} */
  open(topic, m) {
    if (topic !== this.in) return null;
    if (m[0] === SEALED) return this.#unseal(m);
    if (m[0] === HELLO && this.side === "hub") {
      const r = m.subarray(1, 1 + WORD);
      if (m.length !== 1 + WORD + MAC || !same(m.subarray(1 + WORD), this.#mac("hello", r))) return null;
      this.word = Buffer.from(r);
      return { hello: true };
    }
    if (m[0] === WELCOME && this.side === "remote" && this.word) {
      const h = m.subarray(1, 1 + WORD), time = m.subarray(1 + WORD, 9 + WORD);
      if (m.length !== 9 + WORD + MAC || !same(m.subarray(9 + WORD), this.#mac("welcome", this.word, h, time))) return null;
      this.keys = this.#keysOf(this.word, h); this.sent = this.got = 0n; this.word = null;
      return { welcome: { time: Number(time.readBigUInt64BE()) } };
    }
    return null;
  }

  /** @param {Buffer} m */
  #unseal(m) {
    if (m.length < HEAD + 2 + TAG) return null;
    const count = m.readBigUInt64BE(1);
    for (const keys of [this.next, this.keys]) {
      if (!keys) continue;
      const text = this.#text(m, this.side === "hub" ? keys.r : keys.h);
      if (!text) continue;
      if (keys === this.next) { this.keys = keys; this.next = null; this.sent = this.got = 0n; }
      const end = text.length < 2 ? Infinity : 2 + text.readUInt16BE(0);
      if (count <= this.got || end > text.length) return null;
      this.got = count;
      return { message: { topic: text.toString("utf8", 2, end), body: Buffer.from(text.subarray(end)) } };
    }
    return null;
  }
  /** @param {Buffer} m @param {Buffer} key */
  #text(m, key) {
    const d = crypto.createDecipheriv("aes-256-gcm", key, m.subarray(9, HEAD), { authTagLength: TAG });
    d.setAAD(Buffer.concat([Buffer.from(this.in), m.subarray(0, 9)]));
    d.setAuthTag(m.subarray(-TAG));
    try { return Buffer.concat([d.update(m.subarray(HEAD, -TAG)), d.final()]); } catch { return null; }
  }
}
