// The remote's side of pairing as docs/remote-protocol.md describes it.
import crypto from "node:crypto";
import net from "node:net";
import { Mqtt } from "../src/remote/mqtt.js";

const hmac = (key, ...x) => { const h = crypto.createHmac("sha256", key); for (const y of x) h.update(y); return h.digest(); };
export const readCode = (code) => JSON.parse(Buffer.from(code.replace(/^AR1\./, ""), "base64url").toString());
const b64 = (s) => Buffer.from(s, "base64url");

function keysOf(ec, hubKey, salt) {
  const s = ec.computeSecret(hubKey), all = Buffer.concat([salt, hubKey, ec.getPublicKey()]);
  const of = (info, n = 32) => Buffer.from(crypto.hkdfSync("sha256", s, all, `remote pair ${info}`, n));
  return { line: of("line"), offer: of("offer"), stored: of("stored"), check: String(of("check", 4).readUInt32BE() % 10_000).padStart(4, "0"), digits: String(of("digits", 4).readUInt32BE() % 1_000_000).padStart(6, "0") };
}
function openOffer(k, m) {
  const d = crypto.createDecipheriv("aes-256-gcm", k.offer, m.subarray(0, 12)); d.setAuthTag(m.subarray(-16));
  return JSON.parse(Buffer.concat([d.update(m.subarray(12, -16)), d.final()]).toString());
}
const ME = { far: "9f".repeat(8), n: "PS Vita", d: "vita" };

/** Scans the code. r.check once both have keys, r.offer once the office accepted; it answers "stored" unless told not to. */
export async function scan(t, code, { me = ME, secret, hubKey, store = true, broker } = {}) {
  const c = readCode(code), s = secret ?? b64(c.s), ec = crypto.createECDH("prime256v1"), r = { code: c, refused: 0 }; ec.generateKeys();
  const base = `remote/${c.id}/p`, m = new Mqtt({ broker: broker ?? { host: "127.0.0.1", port: c.b.p, tls: false }, topics: [`${base}/h`] });
  m.on("message", (_t, body) => {
    if (!r.keys) {
      const text = body.subarray(32); if (!hmac(s, "hub", text).equals(body.subarray(0, 32))) { r.refused++; return; }
      const k = b64(JSON.parse(text).k); if (crypto.createHash("sha256").update(k).digest("base64url") !== (hubKey ?? c.k)) { r.refused++; return; }
      r.keys = keysOf(ec, k, s); r.check = r.keys.check; return;
    }
    if (r.offer) { r.done = hmac(r.keys.stored, "done").equals(body); return; }
    try { r.offer = openOffer(r.keys, body); } catch { return; }
    if (store) m.publish(`${base}/r`, hmac(r.keys.stored, "stored"));
  });
  await new Promise((ok, no) => { m.on("ready", ok); m.on("end", no); }); t.after(() => m.end());
  const text = Buffer.from(JSON.stringify({ ...me, k: ec.getPublicKey("base64url") }));
  r.again = () => m.publish(`${base}/r`, Buffer.concat([hmac(s, "remote", text), text]));
  await r.again();
  return r;
}

/** Shows six digits. swap: what somebody in between makes of the hub's key; lie: opens another commitment than it made. */
export function digits(t, port, { me = ME, lie = false, store = true } = {}) {
  const ec = crypto.createECDH("prime256v1"), n = crypto.randomBytes(16), r = { ended: false }; ec.generateKeys();
  const mine = Buffer.from(JSON.stringify({ ...me, k: ec.getPublicKey("base64url"), r: n.toString("base64url") })), s = r.socket = net.connect(port, "127.0.0.1");
  const send = (x) => { const l = Buffer.alloc(4); l.writeUInt32BE(x.length); s.write(Buffer.concat([l, x])); };
  let buf = Buffer.alloc(0);
  s.on("error", () => {}); s.on("close", () => { r.ended = true; }); t.after(() => s.destroy());
  s.on("connect", () => send(crypto.createHash("sha256").update(mine).digest()));
  s.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE()) {
      const m = buf.subarray(4, 4 + buf.readUInt32BE()); buf = buf.subarray(4 + m.length);
      if (!r.keys) { const h = JSON.parse(m); r.keys = keysOf(ec, b64(h.k), Buffer.concat([b64(h.r), n])); r.digits = r.keys.digits; send(lie ? Buffer.from(String(mine).replace("PS Vita", "PS Vitb")) : mine); continue; }
      if (r.offer) { r.done = hmac(r.keys.stored, "done").equals(m); continue; }
      r.offer = openOffer(r.keys, m); if (store) send(hmac(r.keys.stored, "stored"));
    }
  });
  return r;
}
