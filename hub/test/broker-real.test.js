// The connection against a real mosquitto, in a container: TLS, certificates, pre-shared keys, logins, access rules.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { authorityOf } from "../src/remote/broker.js";
import { Mqtt } from "../src/remote/mqtt.js";
import { folder, until } from "./hubs.js";

const IMAGE = "eclipse-mosquitto:2", KEY = "00112233445566778899aabbccddeeff";
const skip = spawnSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore", timeout: 10_000 }).status === 0 ? false : `no docker with ${IMAGE}`;

function certificates(dir) {
  const ssl = (...a) => execFileSync("openssl", a, { cwd: dir, stdio: "ignore" });
  for (const n of ["ca", "other"]) ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${n}.key`, "-out", `${n}.crt`, "-days", "2", "-subj", `/CN=test ${n}`);
  fs.writeFileSync(path.join(dir, "ext"), "subjectAltName=DNS:localhost\n");
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=localhost");
  ssl("x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "2", "-extfile", "ext");
}
/** What a connection comes to: "ready" and what it got back, or why it ended. */
async function result(t, broker, topic = "x/1") {
  const m = new Mqtt({ broker: { host: "localhost", tls: false, ...broker }, topics: [topic] });
  let end = null, got = null; m.on("end", (w) => { end = w; }); m.on("message", (_t, b) => { got = String(b); }); t.after(() => m.end());
  await until("an end", () => end || m.ready, 8000);
  if (end) return end;
  if (!await m.publish(topic, "hello")) return "not published";
  await until("it back", () => got, 1500).catch(() => {}); m.end();
  return got ?? "nothing back";
}
test("a real broker", { skip, timeout: 60_000 }, async (t) => {
  const dir = path.dirname(folder(t)), conf = path.join(dir, "conf"); fs.mkdirSync(conf); certificates(conf);
  fs.writeFileSync(path.join(conf, "psk"), `psv:${KEY}\n`);
  fs.writeFileSync(path.join(conf, "mosquitto.conf"), `per_listener_settings true
listener 1883
allow_anonymous true
listener 1884
password_file /tmp/pw
listener 8883
allow_anonymous true
cafile /conf/ca.crt
certfile /conf/server.crt
keyfile /conf/server.key
listener 8884
psk_hint t
psk_file /conf/psk
use_identity_as_username true
tls_version tlsv1.2
listener 1885
allow_anonymous true
acl_file /conf/acl
`);
  fs.writeFileSync(path.join(conf, "acl"), "topic read allowed\n");
  fs.chmodSync(conf, 0o755); for (const f of fs.readdirSync(conf)) fs.chmodSync(path.join(conf, f), 0o644);
  const inside = [1883, 1884, 8883, 8884, 1885];
  const id = execFileSync("docker", ["run", "-d", "--rm", ...inside.flatMap((p) => ["-p", `127.0.0.1::${p}`]), "-v", `${conf}:/conf:ro`, IMAGE,
    "sh", "-c", "mosquitto_passwd -c -b /tmp/pw me secret && chown mosquitto /tmp/pw && exec mosquitto -c /conf/mosquitto.conf"], { encoding: "utf8" }).trim();
  t.after(() => spawnSync("docker", ["rm", "-f", id], { stdio: "ignore" }));
  const port = Object.fromEntries(inside.map((p) => [p, Number(execFileSync("docker", ["port", id, String(p)], { encoding: "utf8" }).trim().split("\n")[0].split(":").pop())]));
  await until("the broker", async () => (await result(t, { port: port[1883] })) === "hello", 20_000);
  const ca = fs.readFileSync(path.join(conf, "ca.crt"), "utf8"), other = fs.readFileSync(path.join(conf, "other.crt"), "utf8");
  const psk = (key, identity = "psv") => ({ port: port[8884], tls: { psk: { identity, key } } });
  const found = {
    login: await result(t, { port: port[1884], user: "me", password: "secret" }), "wrong password": await result(t, { port: port[1884], user: "me", password: "x" }), "no login": await result(t, { port: port[1884] }),
    "own authority": await result(t, { port: port[8883], tls: { ca } }), "another authority": await result(t, { port: port[8883], tls: { ca: other } }),
    "only this computer's": await result(t, { port: port[8883], tls: {} }), "another name": await result(t, { host: "127.0.0.1", port: port[8883], tls: { ca } }),
    psk: await result(t, psk(KEY)), "psk, wrong key": await result(t, psk(KEY.replace("0", "f"))),
    "tls on a plain port": await result(t, { port: port[1883], tls: { ca } }), "plain on a tls port": await result(t, { port: port[8883] }),
    "may not publish": await result(t, { port: port[1885] }, "allowed"),
  };
  assert.deepEqual({ ...found, "tls on a plain port": "", "plain on a tls port": "", "psk, wrong key": "" }, {
    login: "hello", "wrong password": "login", "no login": "login", "own authority": "hello", "another authority": "certificate", "only this computer's": "certificate", "another name": "certificate",
    psk: "hello", "psk, wrong key": "", "tls on a plain port": "", "plain on a tls port": "",
    "may not publish": "nothing back" });   // the broker says yes all the same: only the message coming back tells
  const at = await authorityOf({ host: "localhost", port: port[8883], tls: { ca } }), own = new crypto.X509Certificate(fs.readFileSync(path.join(conf, "server.crt")));
  assert.deepEqual(at, { ca: new crypto.X509Certificate(ca).toString(), pin: crypto.createHash("sha256").update(own.publicKey.export({ type: "spki", format: "der" })).digest("base64url") });
  await assert.rejects(authorityOf({ host: "localhost", port: port[8883], tls: { ca: other } }), /certificate/);
  for (const k of ["tls on a plain port", "plain on a tls port", "psk, wrong key"]) assert.match(found[k], /^(broken|no-answer)$/, `${k}: ${found[k]}`);
});
