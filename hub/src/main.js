// @ts-check
// The hub: one background program for each user, between the agents that ask and the places where a person answers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CodexSay } from "./codex-say.js";
import { ClaudeListen } from "./claude-listen.js";
import { ClaudeSessions } from "./claude-sessions.js";
import { CodexServers } from "./codex.js";
import { Desk } from "./desk.js";
import { CHECK_MS } from "./protocol.js";
import { savePhoto } from "./photos.js";
import { joinRemote } from "./places.js";
import { RemoteControl } from "./remote-control.js";
import { Remote, Voice } from "./remote/index.js";
import { createServer } from "./server.js";
import { answers, programOf } from "./start.js";
import { hubDir, prepare, socketOf } from "./folder.js";
import { placeHook } from "./claude-settings.js";

const dir = hubDir(), sock = socketOf(dir), LOG_BYTES = 256 * 1024;
const here = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const tokens = prepare(dir);

const logFile = path.join(dir, "hub.log");
function log(/** @type {any[]} */ ...a) {
  try {
    if ((fs.statSync(logFile, { throwIfNoEntry: false })?.size ?? 0) > LOG_BYTES) fs.renameSync(logFile, `${logFile}.old`);
    fs.appendFileSync(logFile, `${new Date().toISOString()} [${process.pid}] ${a.join(" ")}\n`, { mode: 0o600 });
  } catch { /* a full disk must not end the hub */ }
}

if (await answers(dir)) process.exit(0);

const self = programOf(here), desk = new Desk();
const remote = new Remote({ dir, broker: null, on: false }), voice = new Voice({ dir, broker: null, settings: { on: false } });
const control = new RemoteControl({ dir, remote, voice,
  applied() { if (remote.state.on) places.again(); else claude.forget(); } });
/** @type {ReturnType<typeof createServer> | undefined} */
let hub;
const home = process.env.HOME || "";
const codex = new CodexServers({ desk, root: path.join(home, ".cache/agent-remote/codex"), shared: path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "app-server-control/app-server-control.sock"), shows: () => control.codex });
const places = joinRemote({ desk, remote, again: () => codex.offerAgain(), changed: () => hub?.sessionsChanged() });
const claude = new ClaudeSessions({ on: () => remote.state.on, takeStop: (s) => listen.takeStop(s), stopped: (s, id) => listen.stopped(s, id) });
/** @type {ClaudeListen} */
const listen = new ClaudeListen({ session: (id) => claude.sessions.get(id), savePhoto: (s, id, data) => savePhoto(dir, s, id, data), sent: (s, words) => claude.told(s, words) });
claude.on("session", (s, id) => {
  places.session(s, id);
  listen.changed(id);
});
listen.on("state", (s, id, state) => remote.replyState(s, id, state));
const say = new CodexSay({ line: codex.line, savePhoto: (s, id, data) => savePhoto(dir, s, id, data), claim: (s, id) => remote.claim(s, id) });
codex.on("session", (s, id) => { places.session(s, id); say.changed(id); });
say.on("state", (s, id, state) => remote.replyState(s, id, state));
remote.on("reply", (s, m) => (claude.sessions.has(s) ? listen : say).reply(s, m));
hub = createServer({
  desk, claude, listen, control, sessions: () => places.list(), tokens, self, log,
  onStop() { try { fs.writeFileSync(path.join(dir, "stopped"), "", { mode: 0o600 }); } catch { /* it stops all the same */ } end("stopped by hand"); },
  onNewer() { codex.stop(); leaveWhenIdle(); },
  onClient() { codex.offerAgain(); },
});

remote.on("change", (state) => hub?.setRemote(state));
control.on("change", () => hub?.remoteChanged());

// Bound under a name of its own and moved into place: the socket is never missing, and the last one to move wins.
const own = path.join(dir, `.${process.pid}.sock`);
fs.rmSync(own, { force: true });
await new Promise((resolve, reject) => { hub?.server.once("error", reject); hub?.server.listen(own, () => resolve(null)); });
fs.chmodSync(own, 0o600);
const { ino } = fs.lstatSync(own);
fs.renameSync(own, sock);
const isOurs = () => fs.lstatSync(sock, { throwIfNoEntry: false })?.ino === ino;

let ending = false;
function end(/** @type {string} */ why) {
  if (ending) return;
  ending = true;
  log(`ends: ${why}`);
  if (isOurs()) fs.rmSync(sock, { force: true });
  codex.stop();
  hub?.close();   // lets every ask go, also from the remote
  control.stop();
  voice.stop();
  remote.stop();
  setTimeout(() => process.exit(0), 400);
}
function leaveWhenIdle() {
  if (hub?.idle) return end("replaced by a newer one");
  desk.once("close", () => setImmediate(leaveWhenIdle));
}
const check = () => { if (!isOurs()) end("another hub has the socket"); };
setInterval(check, Number(process.env.AGENT_REMOTE_CHECK_MS) || CHECK_MS);
setInterval(() => desk.tick(), 100);
setInterval(() => claude.look(), 30_000);
for (const s of /** @type {const} */ (["SIGTERM", "SIGINT", "SIGHUP"])) process.on(s, () => end(s));
process.on("uncaughtException", (e) => { log(`error: ${e.stack}`); end("an error"); });

await new Promise((r) => setTimeout(r, 300));   // others that started at the same moment have moved theirs by now
check();
if (!ending) {
  placeHook(here, dir);
  await control.start();
  codex.start();
  log(`runs, ${self.name}`);
}
