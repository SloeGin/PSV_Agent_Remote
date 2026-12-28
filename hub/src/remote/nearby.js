// @ts-check
// Remotes without a camera find this computer in the local network, only while the person has the pairing window open.
import dgram from "node:dgram";
import { EventEmitter } from "node:events";
import net from "node:net";
import { isLocal } from "./broker.js";

export const SEARCH_PORT = 47800;
const ASK = "AR?1", MAX_FRAME = 8192, MAX_AT_ONCE = 4;

/** One remote's connection: whole messages. Events: "message" (Buffer), "close". */
export class Visitor extends EventEmitter {
  /** @param {net.Socket} s */
  constructor(s) {
    super();
    this.s = s;
    let buf = Buffer.alloc(0);
    s.on("error", () => {});
    s.on("close", () => this.emit("close"));
    s.on("data", (/** @type {Buffer} */ d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && !s.destroyed) {
        const n = buf.readUInt32BE();
        if (n > MAX_FRAME) { s.destroy(); return; }
        if (buf.length < 4 + n) return;
        const m = Buffer.from(buf.subarray(4, 4 + n));
        buf = buf.subarray(4 + n);
        this.emit("message", m);
      }
    });
  }
  /** @param {Buffer} m */
  send(m) { const n = Buffer.alloc(4); n.writeUInt32BE(m.length); this.s.write(Buffer.concat([n, m])); }
  end() { this.s.destroy(); }
}

/** Event: "visitor" (Visitor). */
export class Nearby extends EventEmitter {
  /** @param {{ name: string, searchPort?: number }} opts */
  constructor({ name, searchPort = SEARCH_PORT }) {
    super();
    this.name = name; this.searchPort = searchPort; this.port = 0;
    /** @type {Set<net.Socket>} */
    this.open = new Set();
    this.server = net.createServer((s) => {
      if (this.open.size >= MAX_AT_ONCE || !isLocal(s.remoteAddress ?? "")) { s.destroy(); return; }
      this.open.add(s); s.on("close", () => this.open.delete(s));
      this.emit("visitor", new Visitor(s));
    });
    this.udp = dgram.createSocket("udp4");
    this.udp.on("message", (m, from) => {
      if (String(m) === ASK && isLocal(from.address)) this.udp.send(JSON.stringify({ v: 1, n: this.name, p: this.port }), from.port, from.address);
    });
  }
  /** Rejects when the ports are not to be had. */
  async start() {
    try {
      await new Promise((ok, no) => { this.server.once("error", no); this.server.listen(0, "0.0.0.0", () => ok(null)); });
      this.port = /** @type {net.AddressInfo} */ (this.server.address()).port;
      await new Promise((ok, no) => { this.udp.once("error", no); this.udp.bind(this.searchPort, () => ok(null)); });
      this.searchPort = this.udp.address().port;
      this.server.on("error", () => {}); this.udp.on("error", () => {});
    } catch (e) { this.stop(); throw e; }
  }
  stop() {
    this.server.close();
    try { this.udp.close(); } catch { /* it was never open */ }
    for (const s of this.open) s.destroy();
  }
}
