// @ts-check
// Makes sure that a hub runs. Whoever comes first starts it, from a copy in the hub's folder: it goes on when the app
// that brought it is closed, updated or removed.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { hubDir, prepare, socketOf } from "./folder.js";
import { moveOld } from "./old-name.js";

/** What runs; of the libraries only those named in package.json, which need no others. */
const PARTS = ["package.json", "src", "hook", "bin"];

/** @param {string} dir @returns {Promise<boolean>} */
export const answers = (dir) => new Promise((resolve) => {
  const s = net.connect(socketOf(dir));
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
  s.on("connect", () => { s.destroy(); resolve(true); });
  s.on("error", () => resolve(false));
});

/** @param {string} root @param {string} [at] @returns {string[]} */
function files(root, at = "") {
  return fs.readdirSync(path.join(root, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? files(root, path.join(at, e.name)) : e.isFile() ? [path.join(at, e.name)] : []));
}

/** The program in a folder: its version, the time of its latest file, and a name for its copy. @param {string} source */
export function programOf(source) {
  const { version, dependencies = {} } = JSON.parse(fs.readFileSync(path.join(source, "package.json"), "utf8"));
  const list = [...PARTS, ...Object.keys(dependencies).map((d) => path.join("node_modules", d))].filter((p) => fs.existsSync(path.join(source, p))).flatMap((p) => (fs.statSync(path.join(source, p)).isDirectory() ? files(source, p) : [p]));
  const hash = crypto.createHash("sha256");
  let built = 0;
  for (const f of list) {
    const full = path.join(source, f);
    hash.update(`${f}\0`).update(fs.readFileSync(full)).update("\0");
    built = Math.max(built, Math.floor(fs.statSync(full).mtimeMs));
  }
  return { version: String(version), built, name: `${version}-${hash.digest("hex").slice(0, 8)}`, files: list };
}

/** Its copy in the hub's folder, made when it is not there. @param {string} source @param {string} dir */
export function copy(source, dir) {
  const p = programOf(source), to = path.join(dir, p.name);
  if (fs.existsSync(to)) {   // the same files, perhaps copied or checked out anew since
    if (programOf(to).built < p.built) for (const f of p.files) { const at = new Date(p.built); fs.utimesSync(path.join(to, f), at, at); }
    return to;
  }
  const tmp = fs.mkdtempSync(path.join(dir, ".new-"));
  for (const f of p.files) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
    fs.copyFileSync(path.join(source, f), path.join(tmp, f));
    const { atime, mtime } = fs.statSync(path.join(source, f));
    fs.utimesSync(path.join(tmp, f), atime, mtime);   // "built" has to be the same in the copy
  }
  try { fs.renameSync(tmp, to); } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); if (!fs.existsSync(to)) throw e; }
  return to;
}

/**
 * @param {{ source: string, dir?: string, exec?: string, env?: Record<string, string | undefined>, force?: boolean, waitMs?: number }} opts
 *   force: also after a stop by hand
 * @returns {Promise<"running" | "started" | "stopped" | "failed">}
 */
export async function ensureHub({ source, env = process.env, dir = hubDir(env), exec = process.execPath, force = false, waitMs = 5000 }) {
  if (dir === hubDir(env)) await moveOld(env);
  prepare(dir);
  const mark = path.join(dir, "stopped");
  if (force) fs.rmSync(mark, { force: true });
  else if (fs.existsSync(mark)) return "stopped";
  if (await answers(dir)) return "running";
  const program = copy(source, dir);
  const child = spawn(exec, [path.join(program, "src/main.js")], {
    cwd: dir, detached: true, stdio: "ignore",
    env: { PATH: env.PATH, HOME: env.HOME, LANG: env.LANG, TMPDIR: env.TMPDIR, AGENT_REMOTE_DIR: dir, ELECTRON_RUN_AS_NODE: "1" },
  });
  child.on("error", () => {});
  child.unref();
  for (const end = Date.now() + waitMs; Date.now() < end;) {
    if (await answers(dir)) return "started";
    await new Promise((r) => setTimeout(r, 50));
  }
  return "failed";
}
