// @ts-check
// As much of an MQTT 3.1.1 client as we need: login, last will, subscribe, receive, publish with the broker's word for
// it, ping; plain, or with TLS. It ends when the broker does not answer; whoever uses it starts another.
import crypto from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { EventEmitter } from "node:events";

/** @import { Broker, Why } from "./types.d.ts" */

const MAX_PACKET = 1 << 20, ANSWER_MS = 5000;
/** The only suite with a pre-shared key that Electron has as well. */
const PSK_SUITE = "ECDHE-PSK-CHACHA20-POLY1305";

/** @param {string | Buffer} s */
function text(s) { const b = Buffer.from(s), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); }
/** @param {number} type @param {Buffer} body */
function packet(type, body) {
  const size = [];
  let n = body.length;
  do { size.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n);
  return Buffer.concat([Buffer.from([type, ...size]), body]);
}
/** The first whole packet, null when there is none yet. @param {Buffer} b */
function first(b) {
  let size = 0, at = 1, by = 1;
  for (;; by *= 128) {
    if (at >= b.length) return null;
    if (at > 4) throw new Error("not MQTT");
    size += (b[at] & 127) * by;
    if (!(b[at++] & 128)) break;
  }
  if (size > MAX_PACKET) throw new Error("too long");
  return b.length < at + size ? null : { head: b[0], body: b.subarray(at, at + size), end: at + size };
}

/** Those that come with Node and those this computer trusts. */
const authorities = () => [...tls.rootCertificates, ...(/** @type {any} */ (tls).getCACertificates?.("system") ?? [])];

/** @param {Broker} b @returns {net.Socket} */
function dial({ host, port, tls: how }) {
  if (!how) return net.connect({ host, port });
  /** @type {tls.ConnectionOptions} */
  const to = { host, port, minVersion: "TLSv1.2", ...(net.isIP(host) ? {} : { servername: host }) };
  if ("psk" in how) {
    const { identity, key } = how.psk;
    return tls.connect({ ...to, maxVersion: "TLSv1.2", ciphers: PSK_SUITE, pskCallback: () => ({ psk: Buffer.from(key, "hex"), identity }),
      checkServerIdentity: () => undefined });   // no certificate there: the key is the proof
  }
  return tls.connect({ ...to, ca: how.ca ? [how.ca] : authorities() });
}

/** @param {any} e @returns {Why} */
function whyOf(e) {
  const code = String(e?.code ?? "");
  if (/CERT|SIGNED|ISSUER|ALTNAME|VERIFY/.test(code)) return "certificate";
  return /^(ENOTFOUND|EAI_|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|EADDRNOTAVAIL)/.test(code) ? "address" : /TIMEDOUT/.test(code) ? "no-answer" : "broken";
}

/** The certificates of a broker as they were checked, its own first, the authority's last. Rejects with a Why. @param {Broker} broker @returns {Promise<Buffer[]>} */
export function chainOf(broker) {
  return new Promise((ok, no) => {
    const s = /** @type {tls.TLSSocket} */ (dial(broker)), timer = setTimeout(() => { s.destroy(); no(new Error("no-answer")); }, ANSWER_MS);
    s.on("error", (e) => { clearTimeout(timer); no(new Error(whyOf(e))); });
    s.on("secureConnect", () => {
      clearTimeout(timer);
      /** @type {Buffer[]} */
      const out = [];
      for (let c = s.getPeerCertificate(true); c?.raw && !out.some((x) => x.equals(c.raw)); c = c.issuerCertificate) out.push(c.raw);
      s.end();
      if (out.length) ok(out); else no(new Error("certificate"));
    });
  });
}

/** Events: "ready" (joined and subscribed), "message" (topic, Buffer, retained), "end" (Why), once. */
export class Mqtt extends EventEmitter {
  /** @param {{ broker: Broker, topics: string[], will?: { topic: string, body: string, retain?: boolean }, pingMs?: number, answerMs?: number }} opts will: is retained, unless it says no */
  constructor({ broker, topics, will, pingMs = 15_000, answerMs = ANSWER_MS }) {
    super();
    this.answerMs = answerMs; this.ready = false; this.over = false; this.next = 2;
    /** @type {Map<number, (ok: boolean) => void>} */
    this.waiting = new Map();
    let buf = Buffer.alloc(0), heard = Date.now();
    const s = this.socket = dial(broker);
    s.setNoDelay(true);
    this.late = setTimeout(() => this.#over("no-answer"), answerMs);
    // twice without a word: the broker or the network hangs
    this.timer = setInterval(() => {
      if (!this.ready) return;
      if (Date.now() - heard > pingMs * 2) this.#over("broken"); else s.write(packet(0xc0, Buffer.alloc(0)));
    }, pingMs);
    s.on("error", (e) => this.#over(whyOf(e)));
    s.on("close", () => this.#over("broken"));
    s.on(broker.tls ? "secureConnect" : "connect", () => {
      const keep = Buffer.alloc(2); keep.writeUInt16BE(Math.max(1, Math.ceil((pingMs * 2) / 1000)));
      const flags = 2 | (will ? (will.retain === false ? 0x0c : 0x2c) : 0) | (broker.user ? 0x80 : 0) | (broker.user && broker.password ? 0x40 : 0);
      s.write(packet(0x10, Buffer.concat([text("MQTT"), Buffer.from([4, flags]), keep, text(`agent-remote-${crypto.randomBytes(4).toString("hex")}`),
        ...(will ? [text(will.topic), text(will.body)] : []), ...(broker.user ? [text(broker.user), ...(broker.password ? [text(broker.password)] : [])] : [])])));
    });
    s.on("data", (/** @type {Buffer} */ d) => {
      heard = Date.now();
      buf = Buffer.concat([buf, d]);
      try {
        for (let p; !this.over && (p = first(buf)); buf = buf.subarray(p.end)) this.#take(p.head, p.body, topics);
      } catch { this.#over("broken"); }
    });
  }

  /** @param {number} head @param {Buffer} b @param {string[]} topics */
  #take(head, b, topics) {
    const type = head >> 4;
    if (type === 2) {
      if (b[1] !== 0) return this.#over(b[1] === 4 || b[1] === 5 ? "login" : "broken");
      this.socket.write(packet(0x82, Buffer.concat([Buffer.from([0, 1]), ...topics.map((t) => Buffer.concat([text(t), Buffer.from([1])]))])));
    } else if (type === 9) {
      if (b.subarray(2).includes(0x80)) return this.#over("not-allowed");
      clearTimeout(this.late); this.ready = true; this.emit("ready");
    } else if (type === 4) this.waiting.get(b.readUInt16BE(0))?.(true);
    else if (type === 3) {
      const n = b.readUInt16BE(0), qos = (head >> 1) & 3, at = 2 + n + (qos ? 2 : 0);
      if (qos) this.socket.write(packet(0x40, b.subarray(2 + n, at)));
      this.emit("message", b.toString("utf8", 2, 2 + n), Buffer.from(b.subarray(at)), (head & 1) === 1);
    }
  }

  /** true once the broker has it. @param {string} topic @param {string | Buffer} body @param {{ retain?: boolean }} [opts] @returns {Promise<boolean>} */
  publish(topic, body, { retain = false } = {}) {
    if (!this.ready || this.over) return Promise.resolve(false);
    let id = this.next;
    while (this.waiting.has(id)) id = id % 65535 + 1;
    this.next = id % 65535 + 1;
    const n = Buffer.alloc(2); n.writeUInt16BE(id);
    return new Promise((resolve) => {
      const timer = setTimeout(() => done(false), this.answerMs);
      const done = (/** @type {boolean} */ ok) => { clearTimeout(timer); this.waiting.delete(id); resolve(ok); };
      this.waiting.set(id, done);
      this.socket.write(packet(0x32 | (retain ? 1 : 0), Buffer.concat([text(topic), n, Buffer.from(body)])));
    });
  }

  /** Says goodbye: the last will is not published. */
  end() {
    if (this.over) return;
    if (this.ready) this.socket.end(packet(0xe0, Buffer.alloc(0)));
    this.#over("closed");
  }

  /** @param {Why} why */
  #over(why) {
    if (this.over) return;
    this.over = true;
    clearInterval(this.timer); clearTimeout(this.late);
    if (why === "closed" && this.ready) setTimeout(() => this.socket.destroy(), 500).unref(); else this.socket.destroy();
    for (const done of [...this.waiting.values()]) done(false);
    this.emit("end", why);
  }
}
