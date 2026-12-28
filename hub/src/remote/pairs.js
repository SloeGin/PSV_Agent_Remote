// @ts-check
// The remotes that are paired with this computer (remotes.json), and the id under which it is known to them.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** @import { Pair } from "./types.d.ts" */

const ID = /^[0-9a-f]{16}$/, MAX_NAME = 40;
export const newId = () => crypto.randomBytes(8).toString("hex");
/** One line, or "". @param {unknown} s */
export const nameOf = (s) => (typeof s === "string" ? [...s.replace(/[\p{C}\s]+/gu, " ").trim()].slice(0, MAX_NAME).join("") : "");

/** @param {any} x @returns {Pair | null} */
function pairOf(x) {
  const key = typeof x?.key === "string" ? Buffer.from(x.key, "base64") : null;
  if (!key || key.length !== 32 || !ID.test(x.pid) || !ID.test(x.far)) return null;
  return { pid: x.pid, key, far: x.far, name: nameOf(x.name) || "Remote", device: nameOf(x.device), since: Number(x.since) || 0, seen: Number(x.seen) || 0 };
}

export class Pairs {
  /** @param {string} dir */
  constructor(dir) {
    this.file = path.join(dir, "remotes.json");
    /** @type {any} */
    let d = null;
    try { d = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { /* none yet, or not whole */ }
    /** @type {string} */
    this.hub = ID.test(d?.hub) ? d.hub : newId();
    /** @type {Map<string, Pair>} */
    this.all = new Map((Array.isArray(d?.remotes) ? d.remotes : []).map(pairOf).filter(Boolean).map((/** @type {Pair} */ p) => [p.pid, p]));
  }
  /** Without their keys. */
  list() { return [...this.all.values()].map(({ key, ...rest }) => rest); }
  /** @param {string} pid */
  get(pid) { return this.all.get(pid); }
  /** Throws when it cannot be kept. @param {Pair} p */
  add(p) { this.all.set(p.pid, p); try { this.#save(); } catch (e) { this.all.delete(p.pid); throw e; } }
  /** @param {string} pid @param {string} name */
  rename(pid, name) { const p = this.all.get(pid), to = nameOf(name); if (p && to) { p.name = to; this.#save(); } }
  /** @param {string} pid @param {number} [at] */
  seen(pid, at = Date.now()) { const p = this.all.get(pid); if (p) { p.seen = at; this.#save(); } }
  /** @param {string} pid */
  remove(pid) { if (this.all.delete(pid)) this.#save(); }
  #save() {
    const tmp = `${this.file}.${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify({ hub: this.hub, remotes: [...this.all.values()].map((p) => ({ ...p, key: p.key.toString("base64") })) }, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
