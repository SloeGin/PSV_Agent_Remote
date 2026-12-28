// @ts-check
// Lets the hub have the remote control, and lets it go again. Every step is undone when a later one fails: there is never
// nobody, or two, who handle the remote. For the office and the command line.
import { giveBack, takeOver } from "./claude-settings.js";

/** @import { At } from "./claude-settings.js" */
/** @typedef {Pick<import("./client.js").HubClient, "testRemote" | "setRemote" | "remote">} Client */
/** @typedef {import("./remote-control.js").Done & { detail?: string }} Did detail: what is wrong with Claude Code's settings */

/** @param {unknown} e @returns {Did} */
const settings = (e) => ({ ok: false, why: "settings", detail: /** @type {Error} */ (e).message });

/** @param {Client} client @param {At} at @param {{ broker?: any, unpaired?: boolean, paired?: boolean }} how @returns {Promise<Did>} */
export async function remoteOn(client, at, { broker, unpaired, paired }) {
  const reached = await client.testRemote(broker);
  if (reached !== "ok") return { ok: false, why: reached };
  const kept = await client.setRemote({ broker, unpaired, on: false });
  if (!kept.ok) return kept;
  const now = await client.remote();
  if (!now?.private && !unpaired && !paired && !now?.paired && !now?.agreed) return { ok: false, why: "unpaired" };
  let undo;
  try { undo = takeOver(at); } catch (e) { return settings(e); }
  const done = await client.setRemote({ on: true, ...(paired && { paired }) });
  if (!done.ok) undo();
  return done;
}

/** @param {Client} client @param {At} at @returns {Promise<Did>} */
export async function remoteOff(client, at) {
  const done = await client.setRemote({ on: false });
  if (!done.ok) return done;
  try { giveBack(at); } catch (e) { await client.setRemote({ on: true }); return settings(e); }
  return done;
}
