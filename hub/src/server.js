// @ts-check
// The hub's socket. POST /ask/claude: an agent's hook, held until its ask ends. POST
// /event/claude: what a session does, answered at once. POST /listen/claude: held until
// a message for the session comes. GET /client, upgraded to a line of
// JSON each way: the office, later the editor's extension.
import crypto from "node:crypto";
import http from "node:http";
import { BEAT_MS, LISTEN_BEAT_MS, MAX_EVENT, MAX_STATUS, PROTOCOL, newer } from "./protocol.js";
import { claudeAsk, claudeReply } from "./claude.js";
import { lines } from "./lines.js";

/** @import { ClaudeListen } from "./claude-listen.js" */
/** @import { RemoteControl } from "./remote-control.js" */
/** @import { ClaudeSessions } from "./claude-sessions.js" */
/** @import { Desk } from "./desk.js" */

/** @param {{ headers: http.IncomingHttpHeaders }} req @param {string} token */
function allowed(req, token) {
  const a = Buffer.from(String(req.headers.authorization ?? "")), b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * @param {{ desk: Desk, claude: ClaudeSessions, listen: ClaudeListen, control: RemoteControl, sessions: () => object[], tokens: { hook: string, client: string }, self: { version: string, built: number, name?: string }, log: (...a: any[]) => void,
 *   onStop: () => void, onNewer: () => void, onClient: () => void }} deps
 */
export function createServer({ desk, claude, listen, control, sessions, tokens, self, log, onStop, onNewer, onClient }) {
  /** @type {Map<string, { name: string, shows: boolean, send(m: object): void, end(): void }>} */
  const clients = new Map();
  let told = "[]", nextId = 1, retiring = false, remote = /** @type {object} */ ({ online: false, mode: "sofa" });
  const all = (/** @type {object} */ m) => { for (const c of clients.values()) c.send(m); };
  // what is asked goes only to those who show it
  const asks = () => { for (const c of clients.values()) if (c.shows) c.send({ type: "asks", asks: desk.list() }); };
  const shown = () => [...clients.values()].some((c) => c.shows);
  desk.someone = shown;
  desk.on("open", asks);
  desk.on("moved", (ask) => { log(`ask ${ask.id} moved to the ${ask.at}`); asks(); });
  desk.on("close", (id, end, client) => {
    log(`ask ${id} ${end}${client ? ` by ${clients.get(client)?.name ?? client}` : ""}`);
    all({ type: "closed", id, end, by: client });
    asks();
  });

  /** The events behind the open asks of Claude, by the ask's id. @type {Map<string, any>} */
  const events = new Map();
  desk.on("close", (id) => events.delete(id));
  /** An ask can be answered in Claude's own dialog, which does not end the hook that waits: what comes after tells. @param {any} e */
  function overBy(e) {
    const name = e.hook_event_name, same = [...events].filter(([, x]) => x.session_id === e.session_id);
    if (name === "SessionEnd") for (const [id] of same) desk.release(id, "gone");
    else if (name === "PostToolUse") {
      const input = JSON.stringify(e.tool_input), one = same.find(([, x]) => x.tool_name === e.tool_name && JSON.stringify(x.tool_input) === input);
      if (one) desk.release(one[0], "gone");
    } else if ((name === "UserPromptSubmit" || name === "Stop") && !e.agent_id) for (const [id, x] of same) if (!x.agent_id) desk.release(id, "gone");   // its helpers may still ask
  }

  /** @param {http.IncomingMessage} req @param {number} max @param {(event: any) => void} then null: not one, or too long */
  function read(req, max, then) {
    /** @type {Buffer[]} */
    const parts = [];
    let size = 0;
    req.on("data", (d) => { size += d.length; if (size <= max) parts.push(d); else parts.length = 0; });
    req.on("error", () => {});
    req.on("end", () => {
      let event = null;
      if (size <= max) try { event = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { /* not an event */ }
      then(event && typeof event === "object" ? event : null);
    });
  }
  /** @param {http.IncomingMessage} req */
  function from(req) {
    const pid = Number(req.headers["x-pid"]);
    return { pid: Number.isSafeInteger(pid) && pid > 0 ? pid : null, entry: String(req.headers["x-entry"] ?? "") };
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function status(req, res) {
    read(req, MAX_STATUS, (event) => {
      if (event && !retiring) overBy(event);
      const out = event && !retiring ? claude.event(event, from(req)) : null;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(out ? `${JSON.stringify(out)}\n` : "");
    });
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function listening(req, res) {
    read(req, MAX_EVENT, (event) => {
      const who = from(req), id = event?.session_id;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      if (typeof id !== "string" || !id) { res.end(); return; }
      if (retiring) { res.destroy(); return; }   // broken, not ended: it comes again
      const alive = () => { if (!who.pid) return true; try { process.kill(who.pid, 0); return true; } catch (e) { return /** @type {any} */ (e).code !== "ESRCH"; } };
      let n = 0;
      const beat = () => { if (res.writableEnded) return; if (!alive()) res.end(); else if (n++ % 2 === 0) res.write("\n".repeat(64)); };
      beat();
      const timer = setInterval(beat, LISTEN_BEAT_MS / 2);
      const self = {
        end: () => { clearInterval(timer); res.end(); },
        text: (/** @type {string} */ s) => new Promise((/** @type {(ok: boolean) => void} */ resolve) => {
          clearInterval(timer);
          if (res.destroyed || res.writableEnded) return resolve(false);
          res.once("finish", () => resolve(true)); res.once("close", () => resolve(false));
          res.end(`${s}\n`);
        }),
      };
      res.on("close", () => { clearInterval(timer); listen.closed(id, self); });
      claude.known(event, who);
      listen.open(id, self);
    });
  }

  /** @param {http.IncomingMessage} req @param {http.ServerResponse} res */
  function hook(req, res) {
    const nothing = () => { if (!res.headersSent) res.writeHead(200); res.end(); };
    read(req, MAX_EVENT, (event) => {
      if (!event || retiring) return nothing();
      const who = from(req);
      /** @type {import("./ask.d.ts").Ask | null} */ let ask = null;
      try { ask = claudeAsk(event, { terminal: String(req.headers["x-terminal"] ?? "") || null, chat: String(req.headers["x-bot-chat"] ?? "") || null, pid: who.pid }); } catch { /* not as expected */ }
      if (!ask) return nothing();
      claude.asks(event, who);
      if (desk.where(ask) === null) return nothing();
      const { id } = ask;
      events.set(id, event);
      res.writeHead(200, { "content-type": "application/json" });
      const beat = () => { if (!res.writableEnded) res.write("\n".repeat(16)); };
      beat();
      const timer = setInterval(beat, BEAT_MS);
      res.on("close", () => { clearInterval(timer); desk.gone(id); });
      desk.put(ask, (answer) => new Promise((resolve) => {
        clearInterval(timer);
        const out = answer && claudeReply(event, answer);
        if (res.destroyed || (answer && !out)) { res.end(); return resolve(false); }
        res.once("finish", () => resolve(true)); res.once("close", () => resolve(false));
        res.end(out ? `${JSON.stringify(out)}\n` : "");
      }));
    });
  }

  const server = http.createServer((req, res) => {
    const what = req.method !== "POST" ? null : req.url === "/ask/claude" ? hook : req.url === "/event/claude" ? status : req.url === "/listen/claude" ? listening : null;
    if (!what) { req.resume(); res.writeHead(404); res.end(); return; }
    if (!allowed(req, tokens.hook)) { req.resume(); res.writeHead(401); res.end(); return; }
    what(req, res);
  });
  server.requestTimeout = 10_000;   // for the event to arrive, not for the answer
  server.on("upgrade", (req, socket) => {
    socket.on("error", () => {});
    socket.on("end", () => socket.destroy());   // an HTTP server keeps its half open otherwise, and the asks held
    if (req.url !== "/client" || !allowed(req, tokens.client)) { socket.end("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: agent-remote\r\n\r\n");
    const id = `c${nextId++}`;
    const send = (/** @type {object} */ m) => { if (!socket.destroyed) socket.write(`${JSON.stringify(m)}\n`); };
    socket.on("close", () => { if (clients.delete(id)) { control.pairStop(id); desk.leave(id); if (!shown()) desk.releaseAll("office"); } });
    lines(socket, (m) => {
      if (m.type === "hello") {
        if (Number(m.protocol) < PROTOCOL) { send({ type: "old", protocol: PROTOCOL }); return; }
        clients.set(id, { name: String(m.name ?? "?").slice(0, 40), shows: m.shows !== false, send, end: () => socket.destroy() });
        send({ type: "hello", protocol: PROTOCOL, version: self.version });
        send({ type: "remote", ...remote });
        if (m.shows !== false) send({ type: "asks", asks: desk.list() });
        send({ type: "sessions", list: sessions() });
        const same = !!m.program && m.program === self.name;   // the same files, however new they look
        if (!same && newer({ version: String(m.version), built: Number(m.built) || 0 }, self)) { log(`a newer client (${m.version}): this hub ends`); retiring = true; onNewer(); } else onClient();
        return;
      }
      if (!clients.has(id)) return;
      if (m.type === "confirm") { if (clients.get(id)?.shows) desk.confirm(String(m.id), id); }
      else if (m.type === "take") desk.move(String(m.id), "office", true);
      else if (m.type === "release") desk.release(String(m.id));
      else if (m.type === "answer") desk.answer(String(m.id), m.answer, id).then((result) => send({ type: "result", n: m.n, result }));
      else if (m.type === "remote_get") send({ type: "result", n: m.n, result: control.view() });
      else if (m.type === "remote_test") control.test(m.broker).then((result) => send({ type: "result", n: m.n, result }));
      else if (m.type === "remote_set") control.set(m).then((result) => send({ type: "result", n: m.n, result }));
      else if (m.type === "remote_model") control.fetchModel(m.on === true);
      else if (m.type === "pair_start") control.pairStart(id, (step) => send({ ...step, type: "pairing" })).then((result) => send({ type: "result", n: m.n, result }));
      else if (m.type === "pair_digits") send({ type: "result", n: m.n, result: control.pairDigits(id, String(m.text)) });
      else if (m.type === "pair_accept") control.pairAccept(id, m.yes === true);
      else if (m.type === "pair_stop") control.pairStop(id);
      else if (m.type === "remote_rename") control.rename(String(m.pid), String(m.name));
      else if (m.type === "remote_remove") control.forget(String(m.pid));
      else if (m.type === "remote_give") send({ type: "result", n: m.n, result: control.give(String(m.pid)) });
      else if (m.type === "stop") onStop();
    });
  });

  return {
    server,
    /** Told only when a client would see something else. */
    sessionsChanged() {
      const now = JSON.stringify(sessions());
      if (now !== told) { told = now; all({ type: "sessions", list: sessions() }); }
    },
    /** Something in Settings looks different now. */
    remoteChanged() { all({ type: "remote_changed" }); },
    /** @param {import("./remote/types.d.ts").RemoteState} r */
    setRemote(r) { remote = r; all({ type: "remote", ...r }); },
    get idle() { return !desk.list().length; },
    /** Lets every hook go, then every client. */
    close() { retiring = true; desk.releaseAll(); server.close(); setTimeout(() => { for (const c of clients.values()) c.end(); server.closeAllConnections(); }, 200); },
  };
}
