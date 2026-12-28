// @ts-check
// Asks for the broker.
import fs from "node:fs";
import path from "node:path";
import { WHY } from "./texts.js";

/** @import { Asker } from "./ask.js" */

/** An address as people write it. @param {string} text @returns {{ host: string, port?: number, tls?: true } | null} */
export function placeOf(text) {
  const m = text.trim().match(/^(?:(mqtt|tcp|mqtts|ssl|tls):\/\/)?(?:\[([0-9a-f:.]+)\]|([^\s/?#@:[\]]+)|([0-9a-f]*:[0-9a-f:.]*:[0-9a-f:.]*))(?::(\d+))?\/?$/i);
  if (!m) return null;
  const host = m[2] ?? m[3] ?? m[4], port = m[5] === undefined ? undefined : Number(m[5]);
  if (port !== undefined && (port < 1 || port > 65535)) return null;
  return { host, ...(port && { port }), ...(/^(mqtts|ssl|tls)$/i.test(m[1] ?? "") && { tls: /** @type {const} */ (true) }) };
}

/** @param {Asker} ask @param {any} [was] the answers of the last time, or what the hub has @param {string} [home] */
export async function askBroker(ask, was, home = process.env.HOME || "") {
  let place;
  while (!(place = placeOf(await ask.line("Address of the MQTT broker", { preset: was?.host })))) ask.say(`${WHY["bad-host"]} For example: 192.168.1.10`);
  const had = !was?.tls ? "none" : "psk" in was.tls ? "psk" : "tls";
  let how;
  while (!/^(none|tls|psk)$/.test(how = (await ask.line("Encryption: none, tls or psk", { preset: place.tls && had === "none" ? "tls" : had })).toLowerCase())) ask.say("none; tls: with a certificate; psk: with a pre-shared key.");
  const usual = how === "none" ? 1883 : 8883;
  /** @type {any} */
  const out = { host: place.host, tls: false };
  for (;;) {
    out.port = Number(await ask.line("Port", { preset: String(place.port ?? (how === had && was?.port || usual)) }));
    if (Number.isInteger(out.port) && out.port > 0 && out.port < 65536) break;
    ask.say(WHY["bad-port"]);
  }
  if (how === "psk") out.tls = { psk: { identity: await ask.line("Name of the pre-shared key", { preset: was?.tls?.psk?.identity }), key: (await ask.secret("The key, in hex digits (not shown)")).trim() } };
  if (how === "tls") {
    for (;;) {
      const file = await ask.line("File with the certificate of your own authority (empty: those this computer trusts)", { preset: "" });
      if (!file) { out.tls = {}; break; }
      try { out.tls = { ca: fs.readFileSync(path.resolve(file.replace(/^~(?=\/)/, home)), "utf8") }; break; } catch { ask.say("That file cannot be read."); }
    }
  }
  const user = await ask.line("User name (- for none)", { preset: was?.user || "-" });
  if (user && user !== "-") {
    out.user = user;
    if (how === "none") ask.say("Without TLS the login goes over the network unencrypted. What agents ask and you answer is encrypted all the same.");
    out.password = await ask.secret("Password (not shown)");
  }
  return out;
}
