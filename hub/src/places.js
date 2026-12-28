// @ts-check
// Where an ask is answered: at the remote while a person answers there, else at the office; and what the remote shows of
// the sessions, with their asks in it.
import path from "node:path";
import { LAST_MS } from "./protocol.js";
import { titleOf } from "./remote/index.js";

/** @import { Ask } from "./ask.d.ts" */
/** @import { Desk } from "./desk.js" */
/** @import { Remote } from "./remote/index.js" */
/** @import { Session } from "./remote/types.d.ts" */

const CAN = { approval: true, questions: true, reply: false, stop: false, photo: false };

/** again: what was given back but is still asked can be offered anew. @param {{ desk: Desk, remote: Remote, again?: () => void, changed?: () => void }} deps changed: a session came, went or does something else; */
export function joinRemote({ desk, remote, again = () => {}, changed = () => {} }) {
  /** As their agents tell them. @type {Map<string, Session>} */
  const sessions = new Map();
  /** Its answer must still reach the agent in time. @param {Ask} ask */
  const forRemote = (ask) => ({ ...ask, until: ask.until - LAST_MS });
  /** A Codex that was not hired here has nobody at the office. @param {Ask} ask */
  const hired = (ask) => ask.app !== "codex" || !!ask.origin.terminal;
  /** To the office, there to stay when a person wants it; else to the agent's own dialog. @param {string} id @param {boolean} [chosen] */
  const back = (id, chosen = true) => {
    const ask = desk.list().find((a) => a.id === id);
    if (ask?.at === "office") return;   // it went there when the remote fell asleep
    if (!ask || !hired(ask) || !desk.move(id, "office", chosen)) desk.release(id);
  };
  let answered = remote.answers();

  desk.where = (ask) => {
    if (!remote.state.on) return "office";
    return remote.takes(forRemote(ask)) ? "remote" : hired(ask) ? "office" : null;
  };
  /** @param {Ask} ask */
  const placed = (ask) => {
    if (ask.at === "office") remote.withdraw(ask.id); else if (!remote.offer(forRemote(ask))) { back(ask.id); return; }
    show(ask.origin.session, ask);
  };
  desk.on("open", placed);
  desk.on("moved", placed);
  desk.on("close", (id, _end, _by, /** @type {Ask} */ ask) => { remote.withdraw(id); show(ask.origin.session); });

  remote.on("answer", (id, answer) => { desk.answer(id, answer, "remote"); });
  remote.on("release", (id) => back(id));
  remote.on("change", () => {
    const now = remote.answers(), before = answered;
    answered = now;
    if (!remote.state.on) {
      if (remote.state.online && remote.state.mode === "sofa") desk.releaseAll();
      for (const ask of desk.list()) if (ask.at === "remote") back(ask.id, false);   // it was taken away in the middle of it
    } else if (now !== before) {
      for (const ask of desk.list()) {
        if (!now && ask.at === "remote") back(ask.id, false);
        if (now && ask.at === "office" && !desk.chosen(ask.id) && remote.takes(forRemote(ask))) desk.move(ask.id, "remote");
      }
    }
    for (const id of sessions.keys()) show(id);   // whether the computer or the remote is to answer
    again();
  });

  /** @param {string} id @param {Ask} [from] an ask of a session nobody has told us of */
  function show(id, from) {
    if (from && !sessions.has(id)) sessions.set(id, { id, agent: from.app === "codex" ? "codex" : "claude", cwd: from.origin.cwd, client: "cli", state: "running", summary: "", items: [], can: CAN });
    const s = sessions.get(id), ask = desk.list().find((a) => a.origin.session === id);
    if (!s) return;
    changed();
    if (!ask) { remote.session(s, id); return; }
    const title = titleOf(ask);
    remote.session({ ...s, state: "waiting", summary: ask.at === "remote" ? title : `请在电脑上处理：${title}` }, id);
  }
  return {
    /** Everything again, for another broker. */
    again() { for (const id of sessions.keys()) show(id); },
    /** @param {Session | null} s @param {string} id */
    session(s, id) { if (s) { sessions.set(id, s); show(id); } else { sessions.delete(id); remote.session(null, id); changed(); } },
    /** What a client may know of them: none of their words. */
    list: () => [...sessions.values()].map((s) => ({ id: s.id, agent: s.agent, project: path.basename(s.cwd) || s.cwd, state: desk.list().some((a) => a.origin.session === s.id) ? "waiting" : s.state })),
  };
}
