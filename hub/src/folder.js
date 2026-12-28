// @ts-check
// The hub's folder: ~/.local/share/agent-remote, for the owner only, with a token for each side.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** @param {Record<string, string | undefined>} [env] */
export const hubDir = (env = process.env) => env.AGENT_REMOTE_DIR || path.join(env.HOME || os.homedir(), ".local/share/agent-remote");
/** @param {string} dir */
export const socketOf = (dir) => path.join(dir, "hub.sock");

/** Makes the folder and what is missing in it. @param {string} dir */
export function prepare(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  // the hook's as a header line, for curl's -H @file
  return { hook: token(path.join(dir, "hook.token"), "Authorization: Bearer "), client: token(path.join(dir, "client.token"), "") };
}

/** @param {string} file @param {string} before */
function token(file, before) {
  const tmp = `${file}.${process.pid}`;
  if (!fs.existsSync(file)) {
    fs.writeFileSync(tmp, `${before}${crypto.randomBytes(32).toString("hex")}\n`, { mode: 0o600 });
    try { fs.linkSync(tmp, file); } catch { /* another hub was first: its token counts */ }
    fs.unlinkSync(tmp);
  }
  fs.chmodSync(file, 0o600);
  const text = fs.readFileSync(file, "utf8").trim();
  if (!text.startsWith(before) || text.length < before.length + 32) throw new Error(`not a token: ${file}`);
  return text.slice(before.length);
}
