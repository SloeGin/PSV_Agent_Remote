// A remote control as docs/remote-protocol.md describes it, and as strict as today's app.
import { Mqtt } from "../src/remote/mqtt.js";

/** What it shows: sessions[sid] = { status, turn, requests: { rid: request }, replies: [state] }. */
export async function standInRemote(t, port, { mode = "sofa", broker = { host: "127.0.0.1", port, tls: false } } = {}) {
  const r = { sessions: {}, log: [], writer: null }, at = (sid) => (r.sessions[sid] ??= { status: null, turn: null, requests: {}, replies: [] });
  const m = new Mqtt({ broker, topics: ["claude/session/#", "claude/transcriber/+"], will: { topic: "claude/psv/online", body: "0" } });
  m.on("message", (topic, body) => {
    const [, sid, what, id] = topic.match(/^claude\/session\/([^/]+)\/([a-z_]+)(?:\/(.+))?$/) ?? [];
    if (topic.startsWith("claude/transcriber/")) r.writer = String(body) || null;
    if (!sid || what === "check") return;   // as the app: a topic it does not know
    if (body.length > 131072 || Buffer.byteLength(sid) > 63) throw new Error(`too long: ${topic}`);
    const text = String(body), s = at(sid);
    r.log.push([topic, text]);
    if (what === "voice" && text) (r.heard ??= []).push(JSON.parse(text));
    if (what === "status") { if (text) s.status = JSON.parse(text); else delete r.sessions[sid]; }
    if (what === "turn") s.turn = text ? JSON.parse(text).items : null;
    if (what === "reply_state" && text) s.replies.push(JSON.parse(text));
    if (what === "request") {
      if (!text) { delete s.requests[id]; return; }
      const q = JSON.parse(text);
      if (q.rid !== id || id.length > 23 || !q.title || (q.kind === "approval" ? !q.body : !q.questions.length)) throw new Error(`not a request: ${text}`);
      s.requests[id] = q;
    }
  });
  await new Promise((ok, no) => { m.on("ready", ok); m.on("end", no); });
  m.publish("claude/psv/mode", mode, { retain: true }); await m.publish("claude/psv/online", "1", { retain: true });
  const send = (sid, what, body, retain) => m.publish(`claude/session/${sid}/${what}`, body && JSON.stringify(body), { retain });
  r.setMode = (x) => m.publish("claude/psv/mode", x, { retain: true });
  /** The requests it shows now, of all sessions. */
  r.requests = () => Object.entries(r.sessions).flatMap(([sid, s]) => Object.values(s.requests).map((q) => ({ sid, ...q })));
  r.answer = (q, a) => send(q.sid, `response/${q.rid}`, { rid: q.rid, ...a }, false);
  r.send = (sid, reply) => send(sid, "reply", reply, true);
  r.remove = (sid) => send(sid, "status", "", true);
  r.leave = async () => { await m.publish("claude/psv/online", "0", { retain: true }); m.end(); };
  r.publish = (topic, body, retain = false) => m.publish(topic, body, { retain });
  t.after(() => m.end());
  return r;
}
