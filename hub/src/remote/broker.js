// @ts-check
// Which broker the remote is reached through: our own file.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { chainOf, Mqtt } from "./mqtt.js";

/** @import { Broker, Why } from "./types.d.ts" */

const WAIT_MS = 3000;
const word = (/** @type {unknown} */ x) => typeof x === "string" && x !== "" && !/[\s\x00-\x1f]/.test(x);

/** The field that is wrong, or null. @param {any} b */
export function checkBroker(b) {
  if (!b || !word(b.host) || b.host.length > 253 || /[/?#@]/.test(b.host)) return "host";
  if (!Number.isInteger(b.port) || b.port < 1 || b.port > 65535) return "port";
  if (b.user !== undefined && typeof b.user !== "string" || (b.password && !b.user)) return "user";
  if (b.password !== undefined && typeof b.password !== "string") return "password";
  if (b.tls === false) return null;
  if (!b.tls || typeof b.tls !== "object") return "tls";
  if ("psk" in b.tls) {
    const { identity, key } = b.tls.psk ?? {};
    if (!word(identity) || identity.includes(":")) return "identity";
    return typeof key === "string" && /^([0-9a-f]{2}){16,64}$/i.test(key) ? null : "key";
  }
  if (b.tls.ca === undefined) return null;
  try { new crypto.X509Certificate(b.tls.ca); return null; } catch { return "ca"; }
}

const fileOf = (/** @type {string} */ dir) => path.join(dir, "broker.json");

/** Without a broker: none was given yet, or the file cannot be read. @param {string} dir @returns {{ broker: Broker | null }} */
export function loadBroker(dir) {
  try { const b = JSON.parse(fs.readFileSync(fileOf(dir), "utf8")); return { broker: checkBroker(b) ? null : b }; } catch { return { broker: null }; }
}

/** With the saved secrets, where they were not given again and nothing about the place or the name has changed; a password kept for TLS is not
 * for a connection that anybody can read.
 * @param {string} dir @param {any} b @returns {any} */
export function filled(dir, b) {
  const { broker: was } = loadBroker(dir);
  /** @type {any} */
  const out = { host: b?.host, port: b?.port, tls: b?.tls };
  if (b?.user) out.user = b.user;
  if (b?.password) out.password = b.password;
  const same = was && was.host === out.host && was.port === out.port;
  if (same && !(was.tls && !out.tls) && b.password === undefined && was.user === out.user && was.password) out.password = was.password;
  const mine = out.tls?.psk, theirs = was && was.tls && "psk" in was.tls ? was.tls.psk : null;
  if (same && mine && theirs && !mine.key && theirs.identity === mine.identity) out.tls = { psk: { ...mine, key: theirs.key } };
  return out;
}

/** @param {string} dir @param {any} b password or key undefined: the saved one @returns {Broker} */
export function saveBroker(dir, b) {
  const out = filled(dir, b), wrong = checkBroker(out);
  if (wrong) throw new Error(`broker: ${wrong}`);
  const tmp = `${fileOf(dir)}.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, fileOf(dir));
  return out;
}

const HERE = /^(localhost|::1|127(\.\d{1,3}){3})$/;
const PRIVATE = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/;
/** An address of this computer or of the network it is in. @param {string} address */
export const isLocal = (address) => { const a = address.replace(/^::ffff:/, ""); return HERE.test(a) || PRIVATE.test(a); };

/** Where another device finds this host: for this computer its own addresses, those of the local network first. @param {string} host
 * @param {NodeJS.Dict<os.NetworkInterfaceInfo[]>} [nets] */
export function reachable(host, nets = os.networkInterfaces()) {
  if (!HERE.test(host)) return [host];
  const all = Object.values(nets).flatMap((x) => x ?? []).filter((x) => x.family === "IPv4" && !x.internal).map((x) => x.address);
  return [...all.filter((a) => PRIVATE.test(a)), ...all.filter((a) => !PRIVATE.test(a))].slice(0, 3);
}

/** For a broker with a certificate: the mark of its own key, and the authority that vouches for it (PEM). Rejects with a Why. @param {Broker} broker
 * @returns {Promise<{ pin: string, ca: string } | null>} */
export async function authorityOf(broker) {
  if (!broker.tls || "psk" in broker.tls) return null;
  const chain = await chainOf(broker), own = new crypto.X509Certificate(chain[0]);
  return { pin: crypto.createHash("sha256").update(own.publicKey.export({ type: "spki", format: "der" })).digest("base64url"), ca: new crypto.X509Certificate(chain[chain.length - 1]).toString() };
}

/** Whether only its owner's own devices can write to it, as far as its settings tell. @param {Broker} b */
export function isPrivate(b) {
  if (HERE.test(b.host)) return true;
  return !!b.tls && ("psk" in b.tls || (!!b.user && !!b.password));
}

/** Among the sessions, since a broker's rules may allow only these; a remote ignores it. @param {string} [hub] its id, for paired remotes */
export const checkTopic = (hub = "") => (hub ? `remote/${hub}/check` : `claude/session/hub-${crypto.randomBytes(8).toString("hex")}/check`);

/** Joins it and sends a message to itself: some brokers say yes to a message that they then drop.
 * @param {Broker} broker @param {{ waitMs?: number }} [opts] @returns {Promise<"ok" | Why>} */
export function tryBroker(broker, { waitMs = WAIT_MS } = {}) {
  const topic = checkTopic(), m = new Mqtt({ broker, topics: [topic] });
  return new Promise((resolve) => {
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    const done = (/** @type {"ok" | Why} */ r) => { clearTimeout(timer); resolve(r); m.end(); };
    m.on("end", done);
    m.on("message", () => done("ok"));
    m.on("ready", () => { timer = setTimeout(() => done("not-allowed"), waitMs); m.publish(topic, "test"); });
  });
}
