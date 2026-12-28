// A paired remote control as docs/remote-protocol.md describes it.
import crypto from "node:crypto";
import { CALLING, isCall, Line, topics } from "../src/remote/line.js";
import { Mqtt } from "../src/remote/mqtt.js";

export const pairOf = (n = 1, more = {}) => ({ pid: String(n).repeat(16), key: crypto.randomBytes(32), far: `${n}f`.repeat(8), name: `Remote ${n}`, device: "vita", since: 1, seen: 0, ...more });

/** What it shows is as in stand-in-remote.js. told: every inner message; busy: who else holds the place. */
export async function sealedRemote(t, port, pair, { hub, mode = "sofa", broker = { host: "127.0.0.1", port, tls: false } }) {
  const T = topics(pair.pid), line = new Line({ pid: pair.pid, key: pair.key, side: "remote" });
  const r = { pair, line, sessions: {}, told: [], busy: null, removed: false, times: [], away: false }, at = (sid) => (r.sessions[sid] ??= { status: null, turn: null, requests: {}, replies: [] });
  const say = (topic, body) => m.publish(T.r, line.seal(topic, typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)));
  r.hello = () => m.publish(T.r, line.hello());
  const m = r.link = new Mqtt({ broker, topics: [T.h, `remote/${hub}/gone`], will: { topic: `remote/${pair.far}/gone`, body: "", retain: false } });
  m.on("message", (topic, body) => {
    if (topic === `remote/${hub}/gone`) { r.away = true; return; }
    if (isCall(body)) { r.hello(); return; }
    const got = line.open(topic, body);
    if (!got) { r.refused = (r.refused ?? 0) + 1; return; }
    if (got.welcome) { r.away = false; r.busy = null; r.sessions = {}; r.times.push(got.welcome.time); say("mode", mode); return; }
    const inner = got.message.topic, text = String(got.message.body), [, sid, what, id] = inner.match(/^session\/([^/]+)\/([a-z_]+)(?:\/(.+))?$/) ?? [];
    r.told.push([inner, text]);
    if (inner === "busy") r.busy = JSON.parse(text).by;
    if (inner === "removed") r.removed = true;
    if (inner === "broker") r.broker = JSON.parse(text);
    if (!sid) return;
    const s = at(sid);
    if (what === "status") { if (text) s.status = JSON.parse(text); else delete r.sessions[sid]; }
    if (what === "turn") s.turn = text ? JSON.parse(text).items : null;
    if (what === "reply_state" && text) s.replies.push(JSON.parse(text));
    if (what === "voice" && text) (r.heard ??= []).push(JSON.parse(text));
    if (what === "request") { if (text) s.requests[id] = JSON.parse(text); else delete s.requests[id]; }
  });
  await new Promise((ok, no) => { m.on("ready", ok); m.on("end", no); });
  r.hello();
  r.say = say;
  r.setMode = (x) => { mode = x; return say("mode", x); };
  r.requests = () => Object.entries(r.sessions).flatMap(([sid, s]) => Object.values(s.requests).map((q) => ({ sid, ...q })));
  r.answer = (q, a) => say(`session/${q.sid}/response/${q.rid}`, { rid: q.rid, ...a });
  r.send = (sid, reply) => say(`session/${sid}/reply`, reply);
  r.remove = (sid) => say(`session/${sid}/status`, "");
  r.leave = async () => { await m.publish(`remote/${pair.far}/gone`, ""); m.end(); };
  t.after(() => m.end());
  return r;
}
export { CALLING };
