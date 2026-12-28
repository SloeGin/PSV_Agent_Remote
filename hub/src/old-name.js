// @ts-check
// Before 0.5.0 the hub had another name. Its folder moves along once: the remotes stay paired, the settings stay.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { hubDir, socketOf } from "./folder.js";

export const OLD = "shinazabu-hub";
const ENDS_MS = 12_000;   // a hub looks every five seconds whether its socket is still there

/** The folder that waits to be moved, if there is one. @param {Record<string, string | undefined>} env */
export function oldDir(env) {
  if (env.AGENT_REMOTE_DIR) return null;
  const dir = hubDir(env), old = path.join(path.dirname(dir), OLD);
  return !fs.existsSync(dir) && fs.existsSync(old) ? old : null;
}
/** Moves it, and waits until the hub that ran there has ended: two would both answer the remote. @param {Record<string, string | undefined>} env */
export async function moveOld(env) {
  const old = oldDir(env), dir = hubDir(env);
  if (!old) return;
  const line = net.connect(socketOf(old)), ended = new Promise((r) => { line.once("close", r); line.on("error", () => {}); });
  await new Promise((r) => { line.once("connect", r); line.once("close", r); });
  try { fs.renameSync(old, dir); } catch (e) {
    line.destroy();
    if (/** @type {any} */ (e).code === "ENOENT" || fs.existsSync(dir)) return;   // another one was first
    throw e;
  }
  fs.rmSync(socketOf(dir), { force: true });   // it misses its socket, and ends
  /** @type {NodeJS.Timeout | undefined} */
  let late;
  await Promise.race([ended, new Promise((r) => { late = setTimeout(r, ENDS_MS); })]);
  clearTimeout(late); line.destroy();
  await new Promise((r) => setTimeout(r, 400));   // it ends its connections a moment before itself
}
