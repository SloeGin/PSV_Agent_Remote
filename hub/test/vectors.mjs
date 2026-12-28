// Writes docs/remote-vectors.json: messages of the sealed line with fixed random values, to test another remote's code with.
import crypto from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Line, topics } from "../src/remote/line.js";

/** Always the same bytes, one after the other. */
function fixed(seed) {
  let n = 0;
  return (size) => crypto.createHash("sha256").update(`${seed} ${n++}`).digest().subarray(0, size);
}

export function vectors() {
  const pid = "0123456789abcdef", key = crypto.createHash("sha256").update("the key of the vectors").digest(), time = 1_800_000_000;
  const hub = new Line({ pid, key, side: "hub", now: () => time * 1000, random: fixed("hub") }), remote = new Line({ pid, key, side: "remote", random: fixed("remote") });
  const T = topics(pid), hex = (b) => b.toString("hex");
  const hello = remote.hello(), word = hex(remote.word);
  hub.open(T.r, hello);
  const welcome = hub.welcome();
  remote.open(T.h, welcome);
  const messages = [];
  const say = (from, to, topic, body) => {
    const m = from.seal(topic, body);
    if (!to.open(from.out, m)) throw new Error("does not open");
    messages.push({ from: from.side, topic, body: hex(Buffer.from(body)), nonce: hex(m.subarray(9, 21)), sealed: hex(m) });
  };
  say(remote, hub, "mode", "sofa");
  say(hub, remote, "session/a1/status", JSON.stringify({ state: "idle", project: "竹林" }));
  say(hub, remote, "session/a1/turn", "");
  say(remote, hub, "session/a1/response/00ff", JSON.stringify({ rid: "00ff", choice: "allow" }));
  return { pid, key: hex(key), time, word, hello: hex(hello), welcome: hex(welcome), keys: { r: hex(remote.keys.r), h: hex(remote.keys.h) }, messages };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(new URL("../../docs/remote-vectors.json", import.meta.url), `${JSON.stringify(vectors(), null, 2)}\n`);
}
