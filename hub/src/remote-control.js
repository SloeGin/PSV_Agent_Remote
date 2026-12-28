// @ts-check
// Whether the hub has the remote control, and through which broker.
import { EventEmitter } from "node:events";
import os from "node:os";
import { brokerFor, checkBroker, downloadModel, filled, isPrivate, loadBroker, Pairing, Pairs, saveBroker, tryBroker } from "./remote/index.js";
import { loadSettings, saveSettings } from "./settings.js";

/** @import { Broker, RemoteState, Step, VoiceSettings, VoiceState } from "./remote/types.d.ts" */
/** What a window may know of a broker: no secrets. @typedef {{ host: string, port: number, user: string, password: boolean, tls: false | { ca?: string } | { psk: { identity: string } } }} BrokerShown */
/** on: the hub is to have the remote; the state's own "on" is whether it has it now. fetching: how far the voice model is, 0 to 1.
 * @typedef {{ on: boolean, state: RemoteState, broker: BrokerShown | null, private: boolean, agreed: boolean, voice: VoiceSettings, voiceState: VoiceState, fetching: number | null, remotes: { pid: string, name: string, device: string, since: number, seen: number, here: boolean }[], paired: boolean, fetchFailed: string }} RemoteView */
/** along: the remote that was here has the data of the other broker. @typedef {{ ok: true, along?: boolean } | { ok: false, why: string }} Done */

/** @param {Broker} b @returns {BrokerShown} */
const shown = (b) => ({ host: b.host, port: b.port, user: b.user ?? "", password: !!b.password, tls: b.tls && "psk" in b.tls ? { psk: { identity: b.tls.psk.identity } } : b.tls });
/** @param {Broker} b */
const placeOf = (b) => JSON.stringify([b.host, b.port, !!b.tls]);

/** Event: "change". */
export class RemoteControl extends EventEmitter {
  /** @param {{ dir: string, remote: import("./remote/index.js").Remote, voice: import("./remote/index.js").Voice, applied?: () => void, model?: { url?: string, sha256?: string } }} deps
   * applied: the remote has another broker, or is on or off */
  constructor({ dir, remote, voice, applied = () => {}, model }) {
    super();
    this.dir = dir; this.remote = remote; this.voice = voice; this.applied = applied; this.model = model;
    this.pairs = new Pairs(dir);
    /** The pairing that goes on, and for whom. @type {{ of: string, p: Pairing } | null} */
    this.pairing = null;
    remote.on("seen", (pid) => { try { this.pairs.seen(pid); } catch { /* only when it was last here */ } });
    this.now = "";
    /** @type {AbortController | null} */
    this.fetch = null;
    this.part = 0; this.fetchFailed = "";
    voice.on("change", (v) => { remote.setVoice(v.state === "active"); this.emit("change"); }); remote.on("change", () => this.emit("change"));
  }
  start() { this.#apply(); }
  stop() { this.fetch?.abort(); this.pairing?.p.stop(); }

  /** Whether Codex may be shown on it. */
  get codex() { return this.remote.state.on; }

  #apply() {
    const s = loadSettings(this.dir), pairs = [...this.pairs.all.values()], none = s.paired && !pairs.length;
    const on = s.remote && !none, broker = on ? loadBroker(this.dir).broker : null;   // with none left, nobody is listened to; and nothing is joined that is not used
    const voice = { ...s.voice, on: s.voice.on && on }, next = JSON.stringify([broker, on, s.paired && pairs.map((p) => p.pid)]), nextVoice = JSON.stringify([broker, voice, s.paired]);
    const [was, wasVoice] = this.now.split("\n");
    this.now = `${next}\n${nextVoice}`;
    if (next !== was) { this.remote.set({ broker, on, pairs: s.paired ? pairs : [], hub: this.pairs.hub }); this.applied(); }
    if (nextVoice !== wasVoice) this.voice.set({ broker, settings: voice, through: s.paired ? this.remote : null });
  }

  /** @returns {RemoteView} */
  view() {
    const s = loadSettings(this.dir), { broker } = loadBroker(this.dir);
    return { on: s.remote, state: this.remote.state, broker: broker && shown(broker), private: !!broker && isPrivate(broker), agreed: !!broker && s.unpaired === placeOf(broker), paired: s.paired, remotes: this.pairs.list().map(({ far, ...r }) => ({ ...r, here: this.remote.state.by?.pid === r.pid })), voice: s.voice, voiceState: this.voice.state,
      fetching: this.fetch && this.part, fetchFailed: this.fetchFailed };
  }

  /** @param {any} [broker] without: the one it has @returns {Promise<string>} "ok", what is wrong with it, or why it cannot be used */
  async test(broker) {
    const b = broker ? filled(this.dir, broker) : loadBroker(this.dir).broker;
    if (!b) return "no-broker";
    const wrong = checkBroker(b);
    return wrong ? `bad-${wrong}` : tryBroker(b);
  }

  /** unpaired: the person knows that whoever can write to this broker can approve commands. paired: only remotes that are paired are to count.
   * @param {{ broker?: any, on?: boolean, unpaired?: boolean, paired?: boolean, voice?: Partial<VoiceSettings> }} change @returns {Promise<Done>} */
  async set({ broker, on, unpaired, paired, voice }) {
    const s = loadSettings(this.dir), b = broker ? filled(this.dir, broker) : loadBroker(this.dir).broker, will = on ?? s.remote, closed = s.paired || paired === true;
    if (broker) { const wrong = checkBroker(b); if (wrong) return { ok: false, why: `bad-${wrong}` }; }
    if (will && !b) return { ok: false, why: "no-broker" };
    const agreed = b && (closed || isPrivate(b) || unpaired === true || s.unpaired === placeOf(b));
    if (will && !agreed) return { ok: false, why: "unpaired" };
    const along = broker && this.pairs.all.size && this.remote.state.by && JSON.stringify(b) !== JSON.stringify(this.remote.broker) ? await brokerFor(b).then((x) => this.remote.move(x), () => false) : undefined;
    try {
      if (broker) saveBroker(this.dir, broker);
      saveSettings(this.dir, { remote: will, paired: closed, ...(b && unpaired === true && { unpaired: placeOf(b) }), ...(voice && { voice: { ...s.voice, ...voice } }) });
    } catch { return { ok: false, why: "not-saved" }; }
    this.#apply();
    this.emit("change");
    return { ok: true, ...(along !== undefined && { along }) };
  }

  /** For one client, which alone hears how it goes; another one's ends. The code is for its window only.
   * @param {string} of @param {(s: Step) => void} tell @returns {Promise<{ ok: true, code: string, until: number, near: number } | { ok: false, why: string }>} */
  async pairStart(of, tell) {
    this.pairing?.p.stop();
    const { broker } = loadBroker(this.dir);
    if (!loadSettings(this.dir).remote || !broker) return { ok: false, why: "off" };
    const search = Number(process.env.AGENT_REMOTE_SEARCH_PORT ?? NaN), name = process.env.AGENT_REMOTE_NAME || os.hostname().replace(/\.(local|lan|home)$/i, "");
    const p = new Pairing({ broker, name, pairs: this.pairs, ...(Number.isInteger(search) && { searchPort: search }) }), mine = this.pairing = { of, p };
    let near = false;
    p.on("change", (/** @type {Step} */ s) => {
      if (s.step === "open") { near = s.near; return; }
      if (this.pairing === mine && (s.step === "done" || s.step === "over")) this.pairing = null;
      if (s.step === "done") { try { saveSettings(this.dir, { paired: true }); } catch { /* the pairs are kept: said again below */ } this.#apply(); this.emit("change"); }
      tell(s);
    });
    try { return { ok: true, ...await p.start(), near: near ? p.near.port : 0 }; } catch (e) { if (this.pairing === mine) this.pairing = null; return { ok: false, why: /** @type {Error} */ (e).message }; }
  }
  /** @param {string} of @param {string} text */
  pairDigits(of, text) { return this.pairing?.of === of ? this.pairing.p.digits(text) : "over"; }
  /** @param {string} of @param {boolean} yes */
  pairAccept(of, yes) { if (this.pairing?.of === of) this.pairing.p.accept(yes); }
  /** @param {string} of */
  pairStop(of) { if (this.pairing?.of === of) this.pairing.p.stop(); }

  /** @param {string} pid @param {string} name */
  rename(pid, name) { this.pairs.rename(pid, name); const p = this.pairs.get(pid); if (p) this.remote.renamed(pid, p.name); this.emit("change"); }
  /** @param {string} pid */
  async forget(pid) { await this.remote.dismiss(pid); this.pairs.remove(pid); this.#apply(); this.emit("change"); }
  /** The place goes to this one. @param {string} pid */
  give(pid) { return this.remote.give(pid); }

  /** Fetches the voice model, or stops that. @param {boolean} on */
  fetchModel(on) {
    if (!on) { this.fetch?.abort(); return; }
    if (this.fetch) return;
    const stop = this.fetch = new AbortController();
    this.part = 0; this.fetchFailed = "";
    this.emit("change");
    downloadModel(this.dir, (x) => { if (x - this.part >= 0.01) { this.part = x; this.emit("change"); } }, { ...this.model, signal: stop.signal })
      .catch((e) => { if (!stop.signal.aborted) this.fetchFailed = String(e?.message ?? e); })
      .finally(() => { this.fetch = null; this.emit("change"); });   // voice looks for it by itself
  }
}
