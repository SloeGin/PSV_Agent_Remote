// @ts-check
// A client of the hub: the office's backend, later the editor's extension. It connects again by itself.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PROTOCOL } from "./protocol.js";
import { lines } from "./lines.js";
import { socketOf } from "./folder.js";

/** @import { Answer, AnswerResult, Ask } from "./ask.d.ts" */

const RETRY_MS = 500, ANSWER_MS = 10_000;
/** For what must first reach the broker. */
const SLOW_MS = 15_000;

/** Events: "asks" (Ask[]), "closed" (id, how it ended, by whom): before the asks without it, "remote" ({ online, mode }), "remote_changed", "pairing" (Step): how the pairing goes that this client has started, "sessions" ({ id, agent, project, state }[]), "state" ("up" | "down" | "old": the hub speaks a newer protocol). */
export class HubClient extends EventEmitter {
  /** @param {{ dir: string, name: string, version?: string, built?: number, program?: string, protocol?: number, shows?: boolean }} opts shows: a person can answer there; program: the name programOf gives it */
  constructor({ dir, name, version = "0.0.0", built = 0, program = "", protocol = PROTOCOL, shows = true }) {
    super();
    this.dir = dir; this.hello = { type: "hello", name, version, built, program, protocol, shows };
    /** @type {import("node:stream").Duplex | null} */
    this.socket = null;
    /** @type {"up" | "down" | "old" | null} */
    this.state = null;
    /** @type {Map<number, (r: any) => void>} */
    this.waiting = new Map();
    this.next = 1; this.closed = false;
    /** @type {NodeJS.Timeout | undefined} */
    this.timer = undefined;
  }

  connect() {
    if (this.closed) return;
    const again = () => { this.#set("down"); this.#drop(); if (!this.closed) this.timer = setTimeout(() => this.connect(), RETRY_MS); };
    let token;
    try { token = fs.readFileSync(path.join(this.dir, "client.token"), "utf8").trim(); } catch { return again(); }
    const req = http.request({ socketPath: socketOf(this.dir), path: "/client", headers: { connection: "Upgrade", upgrade: "agent-remote", authorization: `Bearer ${token}` } });
    req.setTimeout(3000, () => req.destroy(new Error("no answer")));
    req.on("error", again);
    req.on("response", (res) => { res.resume(); req.destroy(); });
    req.on("upgrade", (_res, socket) => {
      socket.setTimeout(0);
      if (this.closed) { socket.destroy(); return; }
      this.socket = socket;
      socket.on("error", () => {}); socket.on("close", () => { this.socket = null; again(); });
      lines(socket, (m) => this.#take(m));
      this.#send(this.hello);
    });
    req.end();
  }
  close() { this.closed = true; clearTimeout(this.timer); this.socket?.destroy(); this.#drop(); }

  /** The person can see it now. @param {string} id */
  confirm(id) { this.#send({ type: "confirm", id }); }
  /** What the remote is asked shall be answered here. @param {string} id */
  take(id) { this.#send({ type: "take", id }); }
  /** Let the agent ask in its own dialog. @param {string} id */
  release(id) { this.#send({ type: "release", id }); }
  /** @param {string} id @param {Answer} answer @returns {Promise<AnswerResult>} */
  answer(id, answer) { return this.#call({ type: "answer", id, answer }); }
  /** @returns {Promise<import("./remote-control.js").RemoteView | null>} */
  async remote() { const r = await this.#call({ type: "remote_get" }); return r?.state ? r : null; }
  /** @param {any} [broker] @returns {Promise<string>} "ok", or why not */
  async testRemote(broker) { const r = await this.#call({ type: "remote_test", broker }); return typeof r === "string" ? r : "no-hub"; }
  /** @param {{ broker?: any, on?: boolean, unpaired?: boolean, paired?: boolean, voice?: any }} change @returns {Promise<import("./remote-control.js").Done>} */
  async setRemote(change) { const r = await this.#call({ ...change, type: "remote_set" }, SLOW_MS); return r?.reason ? { ok: false, why: "no-hub" } : r; }
  /** @returns {Promise<{ ok: true, code: string, until: number, near: number } | { ok: false, why: string }>} */
  async pairStart() { const r = await this.#call({ type: "pair_start" }, SLOW_MS); return r?.reason ? { ok: false, why: "no-hub" } : r; }
  /** What the person reads on the remote. @param {string} text @returns {Promise<"ok" | "wrong" | "over">} */
  async pairDigits(text) { const r = await this.#call({ type: "pair_digits", text }); return typeof r === "string" ? /** @type {"ok" | "wrong" | "over"} */ (r) : "over"; }
  /** @param {boolean} yes */
  pairAccept(yes) { this.#send({ type: "pair_accept", yes }); }
  pairStop() { this.#send({ type: "pair_stop" }); }
  /** @param {string} pid @param {string} name */
  renameRemote(pid, name) { this.#send({ type: "remote_rename", pid, name }); }
  /** @param {string} pid */
  removeRemote(pid) { this.#send({ type: "remote_remove", pid }); }
  /** That one shall be asked. @param {string} pid @returns {Promise<boolean>} */
  async giveRemote(pid) { return await this.#call({ type: "remote_give", pid }) === true; }
  /** @param {boolean} on */
  fetchModel(on) { this.#send({ type: "remote_model", on }); }

  /** @param {object} m @param {number} [ms] @returns {Promise<any>} */
  #call(m, ms = ANSWER_MS) {
    if (!this.socket) return Promise.resolve({ ok: false, reason: "undelivered" });
    const n = this.next++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => done({ ok: false, reason: "undelivered" }), ms);
      const done = (/** @type {any} */ r) => { clearTimeout(timer); this.waiting.delete(n); resolve(r); };
      this.waiting.set(n, done);
      this.#send({ ...m, n });
    });
  }
  /** Ends the hub, for all; it stays off until somebody starts it by hand. */
  async stop() { this.#send({ type: "stop" }); }

  /** @param {any} m */
  #take(m) {
    if (m.type === "hello") this.#set("up");
    else if (m.type === "old") this.#set("old");
    else if (m.type === "asks") this.emit("asks", m.asks);
    else if (m.type === "remote") this.emit("remote", { online: m.online, mode: m.mode });
    else if (m.type === "closed") this.emit("closed", m.id, m.end, m.by);
    else if (m.type === "sessions") this.emit("sessions", m.list);
    else if (m.type === "pairing") { const { type, ...step } = m; this.emit("pairing", step); }
    else if (m.type === "remote_changed") this.emit("remote_changed");
    else if (m.type === "result") this.waiting.get(m.n)?.(m.result);
  }
  /** @param {object} m */
  #send(m) { this.socket?.write(`${JSON.stringify(m)}\n`); }
  /** @param {"up" | "down" | "old"} s */
  #set(s) {
    if (s === this.state) return;
    if (s === "down" && this.state === "up") this.emit("asks", /** @type {Ask[]} */ ([]));
    this.state = s; this.emit("state", s);
  }
  #drop() { for (const done of [...this.waiting.values()]) done({ ok: false, reason: "undelivered" }); }
}
