// A stand-in for an MQTT 3.1.1 broker: retained messages, wildcards, QoS 1, last wills, logins.
import net from "node:net";

const str = (s) => { const b = Buffer.from(s), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
const packet = (type, body) => { const len = []; let n = body.length; do { len.push((n % 128) | (n > 127 ? 128 : 0)); n = Math.floor(n / 128); } while (n); return Buffer.concat([Buffer.from([type, ...len]), body]); };
const fits = (filter, topic) => {
  const f = filter.split("/"), t = topic.split("/");
  for (let i = 0; i < f.length; i++) { if (f[i] === "#") return true; if (i >= t.length || (f[i] !== "+" && f[i] !== t[i])) return false; }
  return f.length === t.length;
};
/**
 * login: "user:password" it wants. refuse: topics it lets nobody subscribe to. pieces: sends byte by byte. ack: false: takes
 * messages without a word. drop: says yes to messages and passes none on, as access rules do. What it holds and saw: retained, published ([topic, text, retain]), logins, wills, acks, topics.
 */
export async function fakeBroker(t, { retained = {}, port = 0, pieces = false, login = null, refuse = [], ack = true, drop = false } = {}) {
  const b = { retained: { ...retained }, sockets: new Set(), seen: [], topics: [], published: [], logins: [], wills: [], acks: 0, mute: false, ack };
  const send = (s, p) => { if (s.destroyed) return; if (!pieces) { s.write(p); return; } for (const x of p) s.write(Buffer.from([x])); };
  const message = (topic, body, qos, retain) => packet(0x30 | (qos << 1) | (retain ? 1 : 0), Buffer.concat([str(topic), qos ? Buffer.from([0, 9]) : Buffer.alloc(0), Buffer.from(body)]));
  const spread = (topic, body, qos) => { for (const s of b.sockets) if (s.filters?.some((f) => fits(f, topic))) send(s, message(topic, body, qos, false)); };
  const keep = (topic, body) => { if (body.length) b.retained[topic] = body; else delete b.retained[topic]; };
  const server = net.createServer((s) => {
    s.filters = []; b.sockets.add(s); s.on("error", () => {});
    s.on("close", () => { b.sockets.delete(s); if (s.will && !b.closed) { const { topic, body, retain } = s.will; if (retain) keep(topic, body); spread(topic, body, 1); } });
    let buf = Buffer.alloc(0);
    s.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        let size = 0, at = 1, by = 1, more = true;
        for (; more && at < buf.length; by *= 128) { size += (buf[at] & 127) * by; more = !!(buf[at++] & 128); }
        if (more || buf.length < at + size) return;
        const head = buf[0], type = head >> 4, body = buf.subarray(at, at + size); buf = buf.subarray(at + size);
        b.seen.push(type);
        if (b.mute) continue;
        if (type === 1) {
          const flags = body[7]; let i = 10;
          const next = () => { const n = body.readUInt16BE(i), v = body.subarray(i + 2, i + 2 + n); i += 2 + n; return v; };
          next();
          if (flags & 4) { s.will = { topic: String(next()), body: Buffer.from(next()), retain: !!(flags & 32) }; b.wills.push([s.will.topic, String(s.will.body), s.will.retain]); }
          const who = `${flags & 128 ? next() : ""}:${flags & 64 ? next() : ""}`; b.logins.push(who);
          const bad = login !== null && who !== login;
          send(s, packet(0x20, Buffer.from([0, bad ? 5 : 0]))); if (bad) { s.will = null; s.end(); }
        } else if (type === 12) send(s, packet(0xd0, Buffer.alloc(0)));
        else if (type === 14) s.will = null;
        else if (type === 4) b.acks++;
        else if (type === 3) {
          const n = body.readUInt16BE(0), topic = body.toString("utf8", 2, 2 + n), qos = (head >> 1) & 3, text = Buffer.from(body.subarray(2 + n + (qos ? 2 : 0)));
          b.published.push([topic, String(text), !!(head & 1)]);
          if (!drop && head & 1) keep(topic, text);
          if (qos && b.ack) send(s, packet(0x40, body.subarray(2 + n, 4 + n)));
          if (!drop) spread(topic, text, qos);
        } else if (type === 8) {
          const codes = [], asked = [];
          for (let i = 2; i < body.length;) { const n = body.readUInt16BE(i), topic = body.toString("utf8", i + 2, i + 2 + n); asked.push(topic); codes.push(refuse.includes(topic) ? 0x80 : 1); i += 3 + n; }
          b.topics.push(...asked); s.filters.push(...asked.filter((x) => !refuse.includes(x)));
          send(s, packet(0x90, Buffer.from([body[0], body[1], ...codes])));
          for (const [topic, text] of Object.entries(b.retained)) if (asked.some((f) => !refuse.includes(f) && fits(f, topic))) send(s, message(topic, text, 0, true));
        }
      }
    });
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  b.port = server.address().port;
  b.publish = (topic, text, qos = 0) => { keep(topic, text); spread(topic, text, qos); };
  /** Ends every connection as a network would, the wills are published. */
  b.cut = () => { for (const s of b.sockets) s.destroy(); };
  b.close = () => { b.closed = true; for (const s of b.sockets) s.destroy(); return new Promise((r) => server.close(r)); };
  t.after(b.close);
  return b;
}
