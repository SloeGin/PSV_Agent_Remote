// @ts-check
// Starts the hub at login: a launch agent on macOS, a unit of the person's own systemd on Linux. It runs "start --login" once; the hub then goes on by itself.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { replaceFile } from "../replace-file.js";

/** needs: what has to be there for it to work. named: the file that starts it, whose name macOS lists. on, off: commands. @typedef {{ file: string, text: string, needs: string[], named?: string, on: string[][], off: string[][] }} Unit */
/** @typedef {(command: string[]) => Promise<boolean>} Run */

const LABEL = "io.github.sloegin.agent-remote", SERVICE = "agent-remote.service";
/** macOS lists what starts at login by the name of its first file: "node" would tell nobody what it is. */
const NAMED = "Agent Remote", STARTER = '#!/bin/sh\n# Starts the Agent Remote hub at login: runs what the launch agent gives it.\nexec "$@"\n';
const xml = (/** @type {string} */ s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const quoted = (/** @type {string} */ s) => `"${s.replace(/[\\"]/g, "\\$&").replace(/%/g, "%%")}"`;

/** @param {{ platform: string, home: string, uid: number, node: string, program: string, env: Record<string, string | undefined>, systemd: boolean }} o program: the hub's copy in its folder @returns {Unit | null} null: there is no way here */
export function unit({ platform, home, uid, node, program, env, systemd }) {
  const script = path.join(program, "bin/agent-remote.mjs"), needs = [node, script];
  const vars = ["PATH", "AGENT_REMOTE_DIR"].flatMap((k) => (env[k] ? [/** @type {[string, string]} */ ([k, env[k]])] : []));   // PATH: for whisper-cli
  if ([...needs, ...vars.map(([, v]) => v)].some((x) => /[\x00-\x1f]/.test(x))) return null;
  if (platform === "darwin") {
    const file = path.join(home, "Library/LaunchAgents", `${LABEL}.plist`), s = (/** @type {string} */ x) => `<string>${xml(x)}</string>`, named = path.join(path.dirname(program), NAMED);
    const text = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${s(LABEL)}
  <key>ProgramArguments</key><array>${[named, node, script, "start", "--login"].map(s).join("")}</array>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>EnvironmentVariables</key><dict>${vars.map(([k, v]) => `<key>${k}</key>${s(v)}`).join("")}</dict>
</dict>
</plist>
`;
    return { file, text, needs, named, on: [["launchctl", "bootstrap", `gui/${uid}`, file]], off: [["launchctl", "bootout", `gui/${uid}/${LABEL}`]] };
  }
  if (platform !== "linux" || !systemd) return null;
  const file = path.join(home, ".config/systemd/user", SERVICE);
  const text = `[Unit]
Description=Agent Remote: starts the hub

[Service]
Type=oneshot
KillMode=process
${vars.map(([k, v]) => `Environment=${quoted(`${k}=${v}`)}\n`).join("")}ExecStart=${[node, script].map((x) => quoted(x).replace(/\$/g, "$$$$")).join(" ")} start --login

[Install]
WantedBy=default.target
`;
  return { file, text, needs, on: [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", SERVICE]], off: [["systemctl", "--user", "disable", SERVICE]] };
}

/** What an installed file starts: the named file on macOS, node and the script. @param {string} text */
function startsOf(text) {
  const list = text.match(/<array>(.*?)<\/array>/s), line = text.match(/^ExecStart=(.*)$/m);
  if (list) return [...list[1].matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
  return [...(line?.[1] ?? "").matchAll(/"((?:[^"\\]|\\.)*)"/g)].slice(0, 2).map((m) => m[1].replace(/\$\$/g, "$").replace(/%%/g, "%").replace(/\\(.)/g, "$1"));
}
/** broken: what the file itself names is gone. other: it starts a copy of another version. @param {Unit} u @returns {"on" | "off" | "other" | "broken"} */
export function state(u) {
  let text;
  try { text = fs.readFileSync(u.file, "utf8"); } catch { return "off"; }
  const starts = startsOf(text);
  const files = starts.filter((f) => path.isAbsolute(f));
  if (files.length < 2 || !files.every((f) => fs.existsSync(f))) return "broken";
  return files.at(-1) === u.needs[1] && (!u.named || files[0] === u.named) ? "on" : "other";
}
/** @param {Unit} u @param {Run} [run] */
export async function install(u, run = command) {
  await run(u.off[0]);   // an older one; without one this fails, and nothing is wrong
  fs.mkdirSync(path.dirname(u.file), { recursive: true });
  if (u.named) { fs.mkdirSync(path.dirname(u.named), { recursive: true }); replaceFile(u.named, STARTER, 0o700); fs.chmodSync(u.named, 0o700); }
  replaceFile(u.file, u.text, 0o600);
  for (const c of u.on) if (!await run(c)) { gone(u); return false; }
  return true;
}
/** @param {Unit} u @param {Run} [run] */
export async function remove(u, run = command) {
  if (!fs.existsSync(u.file)) return;
  for (const c of u.off) await run(c);
  gone(u);
}
/** @param {Unit} u */
function gone(u) { for (const f of [u.file, u.named]) if (f) fs.rmSync(f, { force: true }); }
/** @type {Run} */
const command = ([file, ...args]) => new Promise((ok) => { execFile(file, args, { timeout: 15_000 }, (e) => ok(!e)); });

/** Folders that are gone after a restart, or with the shell. */
const PASSING = /\/fnm_multishells\/|^\/(var\/)?run\/|^\/(private\/)?tmp\//;
/** The node that runs, by the name in PATH: package managers put each version into a folder of its own. @param {string} exec @param {string} list */
export function nodeOf(exec, list) {
  const real = (/** @type {string} */ f) => { try { return fs.realpathSync(f); } catch { return ""; } };
  return list.split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, "node")).find((f) => !PASSING.test(f) && real(f) === real(exec)) ?? (PASSING.test(exec) ? real(exec) || exec : exec);
}
