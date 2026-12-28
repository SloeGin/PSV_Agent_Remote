// @ts-check
// The hub without the office: a broker, Claude Code's hooks and remotes, set up in a terminal. Like the office it is a client of
// the hub; it shows no asks, so what no remote answers is asked in the agent's own dialog.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HubClient } from "../client.js";
import { differences, install, preview, settingsFile, status as hooksOf, uninstall } from "../claude-settings.js";
import { hubDir } from "../folder.js";
import { answers, copy, ensureHub, programOf } from "../start.js";
import { remoteOff, remoteOn } from "../take-over.js";
import { visible } from "../words.js";
import { Stopped } from "./ask.js";
import { askBroker } from "./broker.js";
import { oldDir } from "../old-name.js";
import { install as startAtLogin, nodeOf, remove as notAtLogin, state as loginState, unit } from "./login.js";
import { OVER, USAGE, VOICE, WHY } from "./texts.js";

/** @import { Asker } from "./ask.js" */
/** @import { RemoteView } from "../remote-control.js" */
/** @typedef {{ env: Record<string, string | undefined>, ask: Asker | undefined, say: (text: string) => void, dir: string, at: import("../claude-settings.js").At, client: HubClient, leaving: boolean, login: Login }} Here */
/** How this computer starts things at login. @typedef {{ platform: string, uid: number, systemd: boolean, run?: import("./login.js").Run }} Login */

const SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** Said to the person, and nothing more is done. */
class Fail extends Error {}

/** Until the hub answers and stays: one that is older than we are ends when it hears of us, and ours is started. @param {Here} h @returns {Promise<RemoteView>} */
async function join(h) {
  const start = () => ensureHub({ source: SOURCE, dir: h.dir, env: h.env, force: true }).catch(() => "failed");
  const { client } = h;
  client.on("state", (s) => { if (s === "down" && !h.leaving) void start(); });
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    if (await start() === "failed") break;
    if (client.state === null) client.connect();
    for (let i = 0; i < 100 && client.state !== "up"; i++) { if (client.state === "old") throw new Fail("The background program that runs is newer than this one. Update this checkout, or run agent-remote stop."); await wait(20); }
    await wait(300);
    const view = client.state === "up" ? await client.remote() : null;
    if (view) return view;
  }
  throw new Fail(`The background program did not start. See ${path.join(h.dir, "hub.log")}`);
}
/** Without starting it. @param {Here} h @returns {Promise<RemoteView | null>} */
async function look(h) {
  if (!await answers(h.dir)) return null;
  Object.assign(h.client.hello, { version: "0.0.0", built: 0 });   // an older hub would end when it hears of a newer client
  h.client.connect();
  for (let i = 0; i < 100 && h.client.state !== "up"; i++) { if (h.client.state === "old") throw new Fail("The background program that runs is newer than this one. Update this checkout."); await wait(20); }
  return h.client.remote();
}

/** @param {Here} h @param {boolean} [make] the program's copy, when it is not there */
function atLogin({ env, dir, login: { run: _, ...how } }, make = false) {
  return unit({ ...how, home: env.HOME || "", node: nodeOf(process.execPath, env.PATH ?? ""), program: make ? copy(SOURCE, dir) : path.join(dir, programOf(SOURCE).name), env });
}

/** @param {{ ok: boolean, why?: string, detail?: string }} r */
const reason = (r) => [WHY[r.why ?? ""] ?? `It did not work: ${r.why}`, r.detail].filter(Boolean).join("\n");
/** @param {Here} h @returns {Asker} */
function person(h) { if (!h.ask) throw new Fail("This needs a terminal, for its questions."); return h.ask; }
/** @param {RemoteView} v */
const brokerLine = ({ broker: b }) => (b ? `${b.host.includes(":") ? `[${b.host}]` : b.host}:${b.port}${!b.tls ? "" : "psk" in b.tls ? ", TLS with a pre-shared key" : ", TLS"}${b.user ? `, as ${visible(b.user)}` : ""}` : "");

/** @param {RemoteView} v */
const voiceLine = ({ voiceState: s }) => (s.state === "active" ? "written down on this computer" : s.by ? `written down by ${visible(s.by)}` : s.state === "off" ? "off" : VOICE[s.why] ?? "not available");

/** @param {RemoteView} v @param {string} text */
function find(v, text) {
  const t = text.trim().toLowerCase(), all = v.remotes.filter((r) => r.name.toLowerCase() === t), some = all.length ? all : v.remotes.filter((r) => t.length > 1 && r.pid.toLowerCase().startsWith(t));
  if (some.length === 1) return some[0];
  throw new Fail(some.length ? `Several remotes are called "${text}". Use the beginning of the id:\n${some.map((r) => `  ${r.pid}  ${r.name}`).join("\n")}` : `There is no remote "${text}". See agent-remote remotes.`);
}

/** @param {Here} h @param {(v: RemoteView) => boolean} is */
async function until(h, is) {
  for (let i = 0; i < 100; i++) { const v = await h.client.remote(); if (v && is(v)) return; await wait(50); }
  throw new Fail(WHY["not-saved"]);
}

/** @param {Here} h @returns {Promise<number>} */
async function pair(h) {
  const ask = person(h), { client } = h, over = new AbortController();
  /** @type {import("../remote/types.d.ts").Step | null} */
  let step = null;
  /** @type {() => void} */
  let moved = () => {};
  const on = (/** @type {any} */ s) => { step = s; if (s.step === "over" || s.step === "done") over.abort(); moved(); };
  const down = (/** @type {string} */ s) => { if (s === "down") on({ step: "over", why: "no-hub" }); };
  client.on("pairing", on); client.on("state", down);
  const now = () => /** @type {any} */ (step);
  const failed = (/** @type {string} */ why) => { h.say(["Not paired.", OVER[why] ?? WHY[why] ?? why, why === "off" ? "" : "To try again: agent-remote pair"].filter(Boolean).join(" ")); return 1; };
  try {
    const r = await client.pairStart();
    if (!r.ok) return failed(r.why);
    if (!r.near) return failed("A remote in this network cannot find this computer: something here does not let the search through.");
    h.say("\nOn the remote, choose to pair by digits. On a PS Vita: START, Pair a computer, then □.\nIt has to be in the same network as this computer. It shows six digits, for two minutes.");
    while (now()?.step !== "asked") {
      let text;
      try { text = await ask.line("Digits on the remote", { signal: over.signal }); } catch (e) { if (over.signal.aborted) return failed(now()?.why ?? ""); throw e; }
      if (text.replace(/\D/g, "").length !== 6) { h.say("Six digits. Ctrl+C ends this."); continue; }
      const got = await client.pairDigits(text);
      if (got === "wrong") h.say("No remote shows these digits.");
      if (got === "over") { await wait(50); return failed(now()?.why ?? "digits"); }
      for (let i = 0; got === "ok" && i < 50 && now()?.step === "open"; i++) await wait(20);
    }
    const yes = await ask.yes(`Pair with "${now().name}"? It can then read what your agents ask, and approve commands.`, false);
    client.pairAccept(yes);
    const done = AbortSignal.timeout(10_000);
    while (!["done", "over"].includes(now()?.step) && !done.aborted) await new Promise((ok) => { moved = () => ok(null); setTimeout(ok, 200); });
    if (now()?.step !== "done") return failed(now()?.why ?? "left");
    h.say(`Paired with "${now().name}".`);
    return 0;
  } finally { client.off("pairing", on); client.off("state", down); client.pairStop(); }
}

/** @param {Here} h @returns {Promise<number>} */
async function setup(h) {
  const ask = person(h), at = { ...h.at, remote: true }, hooks = hooksOf(at);
  if (hooks === "unreadable") throw new Fail(`Claude Code's settings cannot be understood. Put this file right first; nothing was changed:\n${at.file}`);
  if (hooks === "hooks-disabled") throw new Fail(`Claude Code runs no hooks: "disableAllHooks" is on. Turn it off first:\n${at.file}`);
  const view = await join(h);
  /** @type {any} */
  let broker, was = view.broker;
  if (!was || !await ask.yes(`Use the broker ${brokerLine(view)}?`, true)) {
    for (;;) {
      broker = await askBroker(ask, was, h.env.HOME);
      h.say("Testing…");
      const r = await h.client.testRemote(broker);
      if (r === "ok") break;
      h.say(reason({ ok: false, why: r })); was = broker;
    }
    h.say("Connected.");
    if (view.on && !view.paired && !await ask.yes("The remote that is used here without pairing is no longer heard then. Go on?", false)) { h.say("Nothing was changed."); return 1; }
  } else { const r = await h.client.testRemote(); if (r !== "ok") throw new Fail(`${reason({ ok: false, why: r })}\nTo enter another one, run this again and answer no.`); }

  const unpaired = view.on && !view.paired && !broker;   // one that works goes on until another one is paired
  if (hooks !== "on") {
    const { file, text } = preview(at);
    h.say(`\nThese lines go into ${file}. Claude Code then tells what it asks and does:\n${text}`);
    if (!await ask.yes("Write them?", false)) { h.say("Nothing was changed."); return 1; }
  }
  if (view.on) {
    if (hooks !== "on") install(at);
    const r = await h.client.setRemote({ broker, ...(!unpaired && { paired: true }) });
    if (!r.ok) throw new Fail(reason(r));
  } else {
    const r = await remoteOn(h.client, h.at, { broker, ...(!unpaired && { paired: true }) });
    if (!r.ok) throw new Fail(reason(r));
  }
  if (unpaired) h.say("The remote that is used here without pairing is heard until one is paired.");
  const u = atLogin(h, true), now = u && loginState(u);
  if (!u) h.say("After a restart of this computer run agent-remote start: there is no systemd here that could do it.");
  else if (now !== "on") {
    h.say(`\nAfter a restart of this computer nothing reaches the remote until the background program runs. This file can start it:\n${u.file}`);
    if (await ask.yes("Start it at login?", true)) h.say(await startAtLogin(u, h.login.run).catch(() => false) ? "It starts at login." : "That did not work. After a restart run agent-remote start.");
  }
  const there = (await h.client.remote())?.remotes ?? [];
  const last = "A Claude Code that runs already uses the hooks after a restart.";
  if (there.length && !await ask.yes(`Paired already: ${there.map((r) => r.name).join(", ")}. Pair another one?`, false)) { h.say(last); return 0; }
  const code = await pair(h);
  h.say(last);
  return code;
}

/** @param {Here} h @returns {Promise<number>} */
async function status(h) {
  const v = await look(h), lines = [], hook = hooksOf(h.at);
  let right = !!v;
  const line = (/** @type {string} */ name, /** @type {string} */ text, ok = true) => { lines.push(`${`${name}:`.padEnd(12)}${text}`); right &&= ok; };
  line("Hub", v ? "runs" : `not running${fs.existsSync(path.join(h.dir, "stopped")) ? ", stopped by hand" : ""}. Run agent-remote start.`, !!v);
  if (v) {
    line("Broker", v.broker ? `${brokerLine(v)}${!v.on ? "" : v.state.broker === "up" ? ", connected" : `, not connected. ${WHY[v.state.why] ?? ""}`}` : "none. Run agent-remote setup.", !!v.broker && (!v.on || v.state.broker === "up" || !v.remotes.length));
    line("Remotes", !v.on ? "off. Run agent-remote setup." : !v.remotes.length ? "none paired. Run agent-remote pair." : v.remotes.map((r) => `${r.name}${r.here ? (v.state.mode === "sofa" ? " (here, is asked)" : " (here, in desk mode)") : ""}`).join(", "), v.on && v.remotes.length > 0);
    if (v.on) line("Voice", voiceLine(v));
  }
  const wrong = differences(h.at).map((d) => `${d.event} ${d.what === "missing" ? "is missing" : d.what === "more" ? "is there twice" : `waits ${d.from} s, not ${d.to} s`}`);
  line("Hooks", { on: "ok", off: "not in Claude Code's settings. Run agent-remote setup.", partly: `not as they should be (${wrong.join("; ")}). Run agent-remote setup.`, unreadable: `${h.at.file} cannot be understood.`, "hooks-disabled": `turned off by "disableAllHooks" in ${h.at.file}.` }[hook], hook === "on");
  const u = atLogin(h), start = u ? loginState(u) : "off";
  line("At login", { on: "starts by itself", other: "starts by itself, an older version. Run agent-remote start.", broken: "what it should start is gone. Run agent-remote start.", off: "does not start by itself" }[start], start !== "broken");
  h.say(lines.join("\n"));
  return right ? 0 : 1;
}

/** @type {Record<string, { args: number, does: (h: Here, a: string[]) => Promise<number> }>} */
const COMMANDS = {
  setup: { args: 0, does: setup },
  pair: { args: 0, does: async (h) => { person(h); await join(h); return pair(h); } },
  status: { args: 0, does: status },
  remotes: { args: 0, async does(h) {
    const v = await look(h);
    if (!v) throw new Fail("The background program does not run. Run agent-remote start.");
    h.say(v.remotes.length ? v.remotes.map((r) => `${r.pid.slice(0, 8)}  ${r.name}${r.here ? "  (here)" : `  last seen ${new Date(r.seen).toLocaleString("en-GB")}`}`).join("\n") : "No remote is paired. Run agent-remote pair.");
    return 0;
  } },
  rename: { args: 2, async does(h, [who, name]) {
    const { pid } = find(await join(h), who), to = name.trim();
    if (!to) throw new Fail("The new name is empty.");
    h.client.renameRemote(pid, to); await until(h, (v) => v.remotes.some((r) => r.pid === pid && to.startsWith(r.name)));
    h.say("Done."); return 0;
  } },
  remove: { args: 1, async does(h, [who]) {
    const ask = person(h), { pid, name } = find(await join(h), who);
    if (!await ask.yes(`Remove "${name}"? To use it again it has to be paired again.`, false)) { h.say("Nothing was changed."); return 1; }
    h.client.removeRemote(pid); await until(h, (v) => !v.remotes.some((r) => r.pid === pid));
    h.say("Removed. Remove this computer on the remote as well."); return 0;
  } },
  use: { args: 1, async does(h, [who]) {
    const { pid, name } = find(await join(h), who);
    if (!await h.client.giveRemote(pid)) throw new Fail(`"${name}" is not online.`);
    h.say(`"${name}" is asked now.`); return 0;
  } },
  voice: { args: 1, async does(h, [how]) {
    let v = await join(h);
    const r = await h.client.setRemote({ voice: { on: how === "on" } });
    if (!r.ok) throw new Fail(reason(r));
    if (how === "off") { h.say("Voice is off on this computer."); return 0; }
    if (!v.on) { h.say("Voice is on. It works once a remote is set up: agent-remote setup"); return 0; }
    const next = async () => { await wait(300); return await h.client.remote() ?? v; };
    for (let i = 0; i < 20 && ["", "measuring", "no-broker"].includes((v = await next()).voiceState.why) && v.voiceState.state !== "active"; i++);
    if (v.voiceState.why === "no-model") {
      if (!await person(h).yes("Fetch the speech model from huggingface.co? It has 550 MB.", false)) { h.say("Without it nothing is written down."); return 1; }
      h.client.fetchModel(true); h.say("Fetching. It goes on when you press Ctrl+C.");
      let told = 0;
      for (v = await next(); v.fetching !== null; v = await next(), person(h).check()) if (v.fetching >= told + 0.1) { told = v.fetching; h.say(`  ${Math.round(told * 100)} %`); }
      if (v.fetchFailed) throw new Fail(`That did not work: ${visible(v.fetchFailed)}`);
      for (let i = 0; i < 40 && v.voiceState.state !== "active" && ["", "no-model", "measuring"].includes(v.voiceState.why); i++) v = await next();
    }
    h.say(voiceLine(v)); return v.voiceState.state === "active" || v.voiceState.by ? 0 : 1;
  } },
  start: { args: 0, async does(h) {
    await join(h);
    const now = atLogin(h), u = now && loginState(now) !== "off" ? atLogin(h, true) : null;
    if (u && (loginState(u) !== "on" || fs.readFileSync(u.file, "utf8") !== u.text) && !await startAtLogin(u, h.login.run).catch(() => false)) h.say("The start at login could not be renewed.");
    h.say("The background program runs.");
    if (hooksOf(h.at) === "partly") h.say("Claude Code's hooks are of an older version. Run agent-remote setup.");
    return 0;
  } },
  stop: { args: 0, async does(h) {
    if (!await look(h)) { h.say("It does not run."); return 0; }
    await stop(h); h.say("Stopped, for every program that uses it. Agents ask in their own dialogs. To start it again: agent-remote start"); return 0;
  } },
  off: { args: 0, async does(h) {
    const ask = person(h), before = fs.existsSync(path.join(h.dir, "stopped"));
    if (!await ask.yes("Let go of the remote? It is asked nothing any more; it stays paired.", false)) { h.say("Nothing was changed."); return 1; }
    await join(h);
    const r = await remoteOff(h.client, h.at);
    if (!r.ok) throw new Fail(reason(r));
    const u = atLogin(h);
    if (u) await notAtLogin(u, h.login.run);
    if (await ask.yes("Does another app here also answer your agents through the hub? Then two hooks and the hub stay, for it.", true)) { if (before) await stop(h); h.say("The remote is off. Two hooks and the hub stay."); return 0; }
    try { uninstall(h.at); } catch (e) { throw new Fail(`The remote is off, but the hooks are still in ${h.at.file}: ${/** @type {Error} */ (e).message}`); }
    await stop(h);
    h.say("The remote is off, and the hooks are out of Claude Code's settings."); return 0;
  } },
};
/** @param {Here} h */
async function stop(h) {
  h.leaving = true; await h.client.stop();
  for (let i = 0; i < 100 && await answers(h.dir); i++) await wait(50);
}

/** @param {string[]} argv @param {{ env?: Record<string, string | undefined>, asker?: Asker, say?: (text: string) => void, login?: Login, call?: string }} [opts] asker: none without a terminal; call: how this was called, for the hints
 * @returns {Promise<number>} 0: done, 1: not done, 2: wrong use, 130: Ctrl+C */
export async function run(argv, { env = process.env, asker, say: tell = asker?.say ?? ((text) => { console.log(text); }), call = "agent-remote", login: how = { platform: process.platform, uid: process.getuid?.() ?? 0, systemd: fs.existsSync("/run/systemd/system") } } = {}) {
  const say = (/** @type {string} */ text) => tell(text.replace(/\bagent-remote (?=<command>|(?:setup|pair|status|remotes|voice|start|stop)\b)/g, () => `${call} `)), ask = asker && Object.assign(Object.create(asker), { say });
  const [name = "", ...rest] = argv, login = name === "start" && rest[0] === "--login", args = login ? rest.slice(1) : rest;
  if (["-h", "--help", "help"].includes(name)) { say(USAGE); return 0; }
  const c = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : null;
  if (!c || args.length !== c.args || args.some((a) => a.startsWith("-")) || (name === "voice" && !/^(on|off)$/.test(args[0]))) { say(USAGE); return 2; }
  const dir = hubDir(env);
  if (["status", "remotes", "stop"].includes(name) && oldDir(env)) { say("Its files are still in the folder of its older name. To move them, and to go on: agent-remote start"); return 1; }
  if (login) return ["running", "started", "stopped"].includes(await ensureHub({ source: SOURCE, dir, env })) ? 0 : 1;
  const { version, built, name: program } = programOf(SOURCE);
  /** @type {Here} */
  const h = { env, ask, say, dir, at: { file: settingsFile(env), dir, source: SOURCE }, client: new HubClient({ dir, name: "cli", version, built, program, shows: false }), leaving: false, login: how };
  try { return await c.does(h, args); } catch (e) {
    if (e instanceof Stopped) { say("Stopped."); return 130; }
    if (e instanceof Fail) { say(e.message); return 1; }
    say(`That did not work: ${/** @type {any} */ (e)?.message ?? e}`);   // a file that cannot be written
    return 1;
  } finally { h.leaving = true; h.client.close(); }
}
