// The Vita app's own network code, built as a program for this computer: `make -C vita/tests remote_host`,
// then AGENT_REMOTE_VITA_HOST=<that program>.
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { qrcode } from "./vendor/qrcode/qrcode.js";
import { until } from "./hubs.js";

export const VITA = process.env.AGENT_REMOTE_VITA_HOST ?? "";
const IMAGE = "eclipse-mosquitto:2";
export const skip = !VITA ? "no AGENT_REMOTE_VITA_HOST" : spawnSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore", timeout: 10_000 }).status === 0 ? false : `no docker with ${IMAGE}`;
export const PSK = "00112233445566778899aabbccddeeff".repeat(2);

/** A mosquitto with three doors: plain, with a certificate and a login, with a pre-shared key. */
export async function mosquitto(t, dir) {
  const conf = path.join(dir, "conf"), ssl = (...a) => execFileSync("openssl", a, { cwd: conf, stdio: "ignore" }); fs.mkdirSync(conf);
  for (const n of ["ca", "other"]) ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${n}.key`, "-out", `${n}.crt`, "-days", "2", "-subj", `/CN=test ${n}`);
  fs.writeFileSync(path.join(conf, "ext"), "subjectAltName=DNS:localhost,IP:0.0.0.0\n");
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost");
  ssl("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "2", "-extfile", "ext");
  fs.writeFileSync(path.join(conf, "psk"), `vita:${PSK}\n`);
  fs.writeFileSync(path.join(conf, "mosquitto.conf"), "per_listener_settings true\nlistener 1883\nallow_anonymous true\nlistener 8883\npassword_file /tmp/pw\ncafile /conf/ca.crt\ncertfile /conf/server.crt\nkeyfile /conf/server.key\nlistener 8884\npsk_hint t\npsk_file /conf/psk\nuse_identity_as_username true\ntls_version tlsv1.2\n");
  fs.chmodSync(conf, 0o755); for (const f of fs.readdirSync(conf)) fs.chmodSync(path.join(conf, f), 0o644);
  const id = execFileSync("docker", ["run", "-d", ...[1883, 8883, 8884].flatMap((p) => ["-p", `127.0.0.1::${p}`]), "-v", `${conf}:/conf:ro`, IMAGE, "sh", "-c", "rm -f /tmp/pw; mosquitto_passwd -c -b /tmp/pw me secret && chown mosquitto /tmp/pw && exec mosquitto -c /conf/mosquitto.conf"], { encoding: "utf8" }).trim();
  t.after(() => spawnSync("docker", ["rm", "-f", id], { stdio: "ignore" }));
  const port = (p) => Number(execFileSync("docker", ["port", id, String(p)], { encoding: "utf8" }).trim().split("\n")[0].split(":").pop()), read = (f) => fs.readFileSync(path.join(conf, f), "utf8");
  return { plain: port(1883), cert: port(8883), psk: port(8884), ca: read("ca.crt"), other: read("other.crt"), docker: (what) => spawnSync("docker", [what, id], { stdio: "ignore" }) };
}

/** The code as the camera sees it on the office's screen: 640x480 ABGR, a little turned. */
export function picture(file, text) {
  const q = qrcode(0, "L"); q.addData(text, "Byte"); q.make();
  const n = q.getModuleCount(), px = new Uint32Array(640 * 480), cell = 400 / n, c = Math.cos(0.04), s = Math.sin(0.04);
  for (let y = 0; y < 480; y++) for (let x = 0; x < 640; x++) {
    const dx = x - 320, dy = y - 240, i = Math.floor((dx * c + dy * s) / cell + n / 2), j = Math.floor((dy * c - dx * s) / cell + n / 2);
    px[y * 640 + x] = i >= 0 && j >= 0 && i < n && j < n && q.isDark(j, i) ? 0xff202020 : 0xffe0e0e0;
  }
  fs.writeFileSync(file, px); return file;
}

/** The line of pairs.txt for one computer. b: as in an offer. */
export const pairLine = ({ pid, hub, key, name = "Studio", b, ca }) => JSON.stringify({ pid, hub, k: key.toString("base64url"), n: name, a: 0, b, ...(ca && { ca }) });

/** Starts it in its own folder. links, net, err: what it shows; sessions as in sealed-remote.js. */
export async function vita(t, dir, { lines = [], far = "f".repeat(16), active = "", env = {} } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "pairs.txt");
  if (lines.length) fs.writeFileSync(file, `${JSON.stringify({ far, active })}\n${lines.join("\n")}\n`);
  const c = spawn(VITA, [dir], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const v = { c, file, net: "", err: "", links: [], sessions: {}, news: [], steps: [], voice: [], said: "", far: "" }; let buf = "";
  c.stderr.on("data", (d) => { v.said += d; }); c.stdin.on("error", () => {});
  c.stdout.on("data", (d) => {
    buf += d; const lines = buf.split("\n"); buf = lines.pop();
    for (const l of lines) {
      const m = JSON.parse(l); if (m.far) v.far = m.far; if (m.links) Object.assign(v, m); if (m.news) v.news.push(m.news); if (m.step) v.steps.push(m);
      const [, sid, what, id] = m.topic?.match(/^claude\/session\/([^/]+)\/([a-z_]+)(?:\/(.+))?$/) ?? []; if (!sid) continue;
      const s = (v.sessions[sid] ??= { status: null, turn: null, requests: {}, replies: [] });
      if (what === "status") { if (m.body) s.status = JSON.parse(m.body); else delete v.sessions[sid]; }
      if (what === "turn") s.turn = m.body ? JSON.parse(m.body).items : null;
      if (what === "reply_state" && m.body) s.replies.push(JSON.parse(m.body));
      if (what === "voice" && m.body) v.voice.push(JSON.parse(m.body));
      if (what === "request") { if (m.body) s.requests[id] = JSON.parse(m.body); else delete s.requests[id]; }
    }
  });
  v.done = new Promise((r) => c.on("exit", (code) => r(code)));
  t.after(async () => { c.kill("SIGKILL"); await v.done; });
  v.cmd = (l) => c.stdin.write(`${l}\n`);
  v.requests = () => Object.entries(v.sessions).flatMap(([sid, s]) => Object.values(s.requests).map((q) => ({ sid, ...q })));
  v.answer = (q, a) => v.cmd(`pub claude/session/${q.sid}/response/${q.rid} ${JSON.stringify({ rid: q.rid, ...a })}`);
  v.send = (sid, r) => v.cmd(`pub claude/session/${sid}/reply ${JSON.stringify(r)}`);
  v.quit = async () => { v.cmd("quit"); return v.done; };
  await until("its first word", () => v.far);
  return v;
}
