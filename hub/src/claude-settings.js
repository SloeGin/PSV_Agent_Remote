// @ts-check
// Our hooks in Claude Code's settings: two for what it asks; with the remote control on, more that tell what it does. The person, Claude and other programs write there too: only our own lines are
// added and taken out, and a file that cannot be understood is left alone.
import fs from "node:fs";
import path from "node:path";
import { prepare } from "./folder.js";
import { append, map, remove } from "./json-edit.js";
import { OLD } from "./old-name.js";
import { replaceFile } from "./replace-file.js";
import { loadSettings } from "./settings.js";

/** @typedef {{ file: string, dir: string, source?: string | null, remote?: boolean, beforeWrite?: () => void }} At file: the settings; dir: the hub's folder; source: the program, to put its script into dir;
 * remote: with the hooks for the remote control; as the hub is set when left out */

const MARK = "# agent-remote", TIMEOUT_S = 250, LISTEN_S = 43_200;
/** Event, matcher, seconds, and whether a listening hook goes with it. @type {[string, string, number, boolean?][]} */
const ASKS = [["PermissionRequest", "", TIMEOUT_S], ["PreToolUse", "AskUserQuestion", TIMEOUT_S]];
/** @type {typeof ASKS} */
const TELLS = [["SessionStart", "", 5, true], ["UserPromptSubmit", "", 5, true], ["PostToolUse", "", 5], ["Stop", "", 5], ["Notification", "idle_prompt", 5], ["SessionEnd", "", 3]];
const ALL = [...ASKS, ...TELLS];
/** @param {At} at */
const withRemote = ({ dir, remote }) => remote ?? loadSettings(dir).remote;
/** The hooks for this folder, by event. @param {At} at @returns {[string, { matcher: string, hooks: any[] }][]} */
function wanted(at) {
  const { dir } = at, one = (/** @type {string} */ how, /** @type {number} */ timeout, more = {}) => ({ type: "command", command: command(dir, how), ...more, timeout });
  return [...ASKS.map(([event, matcher, s]) => /** @type {any} */ ([event, { matcher, hooks: [one("", s)] }])),
    ...(withRemote(at) ? TELLS.map(([event, matcher, s, listens]) => /** @type {any} */ ([event, { matcher, hooks: [one("event", s), ...(listens ? [one("listen", LISTEN_S, { asyncRewake: true })] : [])] }])) : [])];
}
/** Lets Claude open the photos that come from the remote. @param {string} dir @param {string} [home] */
const photoRule = (dir, home = process.env.HOME || "") => `Read(${home && dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : `/${dir}`}/photos/**)`;
/** @param {any} r @param {string} dir */
const isRule = (r, dir) => r === photoRule(dir) || typeof r === "string" && ["agent-remote", OLD].some((n) => r.startsWith("Read(") && r.endsWith(`/${n}/photos/**)`));

/** @param {Record<string, string | undefined>} [env] */
export const settingsFile = (env = process.env) => path.join(env.CLAUDE_CONFIG_DIR || path.join(env.HOME || "", ".claude"), "settings.json");

/** @param {string} dir @param {string} how what the script shall do */
function command(dir, how) {
  const f = `'${path.join(dir, "claude.sh").replace(/'/g, "'\\''")}'`;
  if (how === "listen") return `[ ! -r ${f} ] || sh ${f} listen ${MARK}`;   // its 2 wakes Claude with a message
  return `[ -r ${f} ] && sh ${f}${how && ` ${how}`} || : ${MARK}`;   // ends with 0 also when the script is gone: 2 would block Claude
}
/** Also the lines of version 1 of the remote, whose programs are gone: python ends with 2 without its file, and that blocks Claude. @param {any} h */
const isOurs = (h) => typeof h?.command === "string" && (h.command.endsWith(MARK) || h.command.endsWith(`# ${OLD}`) || /\bpsv_(hook|listen)\.py\b/.test(h.command));

/** The script, under a path that no update changes. @param {string} source @param {string} dir */
export function placeHook(source, dir) {
  const text = fs.readFileSync(path.join(source, "hook/claude.sh"), "utf8"), to = path.join(dir, "claude.sh");
  /** @type {string | null} */
  let now = null;
  try { now = fs.readFileSync(to, "utf8"); } catch { /* not there yet */ }
  if (now === text) return;
  prepare(dir);   // it may come before the first hub
  replaceFile(to, text, 0o700);
}

/** @param {string} file @returns {{ text: string | null, json: any }} */
function read(file) {
  /** @type {string | null} */
  let text = null;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (/** @type {any} */ (e).code !== "ENOENT") throw new Error(`cannot read the settings: ${file}`); }
  if (!text?.trim()) return { text, json: {} };
  const bad = () => new Error(`the settings are not as expected, nothing was changed: ${file}`);
  let json; try { json = JSON.parse(text); } catch { throw bad(); }
  const isMap = (/** @type {any} */ x) => x && typeof x === "object" && !Array.isArray(x);
  if (!isMap(json) || (json.hooks !== undefined && !isMap(json.hooks))) throw bad();
  if (json.permissions !== undefined && (!isMap(json.permissions) || (json.permissions.allow !== undefined && !Array.isArray(json.permissions.allow)))) throw bad();
  for (const [event] of ALL) {
    const list = json.hooks?.[event];
    if (list !== undefined && (!Array.isArray(list) || !list.every((g) => isMap(g) && (g.hooks === undefined || Array.isArray(g.hooks))))) throw bad();
  }
  return { text, json };
}

/** @param {import("./json-edit.js").Node} node @param {string} key */
const member = (node, key) => node.members.find((m) => m.key === key)?.value;

/** @param {string} s @param {string} dir */
const without = (s, dir) => strip(s, isOurs, (r) => isRule(r, dir));
/** @param {string} s @param {(h: any) => boolean} isHook @param {(rule: any) => boolean} isRule */
function strip(s, isHook, isRule) {
  for (;;) {
    const root = map(s), hooks = member(root, "hooks");
    /** @type {string | null} */
    let next = /** @type {string | null} */ (null);
    for (const [e, event] of hooks?.members.entries() ?? []) {
      for (const [g, one] of event.value.members.entries()) {
        const list = member(one.value, "hooks");
        const n = list?.members.findIndex((h) => isHook(JSON.parse(s.slice(h.value.start, h.value.end)))) ?? -1;
        if (!list || n < 0) continue;
        // whatever our hook leaves empty goes with it
        next = list.members.length > 1 ? remove(s, list, n) : event.value.members.length > 1 ? remove(s, event.value, g)
          : hooks && hooks.members.length > 1 ? remove(s, hooks, e) : remove(s, root, root.members.findIndex((m) => m.key === "hooks"));
        break;
      }
      if (next !== null) break;
    }
    if (next === null) break;
    s = next;
  }
  for (;;) {
    const root = map(s), permissions = member(root, "permissions"), allow = permissions && member(permissions, "allow");
    const n = allow?.members.findIndex((r) => isRule(JSON.parse(s.slice(r.value.start, r.value.end)))) ?? -1;
    if (!permissions || !allow || n < 0) return s;
    s = allow.members.length > 1 ? remove(s, allow, n) : permissions.members.length > 1 ? remove(s, permissions, permissions.members.findIndex((m) => m.key === "allow"))
      : remove(s, root, root.members.findIndex((m) => m.key === "permissions"));
  }
}
/** @param {string} s @param {At} at */
const withOurs = (s, at) => withThese(s, wanted(at), withRemote(at) ? photoRule(at.dir) : null);
/** @param {string} s @param {[string, any][]} groups @param {string | null} rule */
function withThese(s, groups, rule) {
  for (const [event, g] of groups) {
    const root = map(s), hooks = member(root, "hooks"), list = hooks && member(hooks, event);
    s = list ? append(s, list, g) : hooks ? append(s, hooks, [g], event) : append(s, root, { [event]: [g] }, "hooks");
  }
  if (rule) {
    const root = map(s), permissions = member(root, "permissions"), allow = permissions && member(permissions, "allow");
    s = allow ? append(s, allow, rule) : permissions ? append(s, permissions, [rule], "allow") : append(s, root, { allow: [rule] }, "permissions");
  }
  return s;
}

/** @param {At} at @param {(text: string) => string} change */
function edit({ file, beforeWrite }, change) {
  for (let tries = 0; tries < 2; tries++) {
    const { text } = read(file), old = text?.trim() ? text : "{}\n", next = change(old);
    if (next === old) return null;
    JSON.parse(next);   // never write what Claude could not read
    beforeWrite?.();
    if (read(file).text !== text) continue;   // somebody wrote in between
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (text != null && next.includes(MARK)) { try { fs.writeFileSync(`${file}.before-agent-remote`, text, { flag: "wx", mode: 0o600 }); } catch (e) { if (/** @type {any} */ (e).code !== "EEXIST") throw e; } }
    replaceFile(file, next);
    return { before: text, after: next };
  }
  throw new Error("the settings changed again and again while they were being written; nothing was changed");
}

/** @param {At} at @returns {"on" | "off" | "partly" | "unreadable" | "hooks-disabled"} */
export function status(at) {
  const { file, dir } = at;
  let json;
  try { ({ json } = read(file)); } catch { return "unreadable"; }
  const all = Object.values(json.hooks ?? {}).flatMap((l) => (Array.isArray(l) ? l : [])).flatMap((g) => g?.hooks ?? []).filter(isOurs);
  if (!all.length) return "off";
  const want = wanted(at), rules = (json.permissions?.allow ?? []).filter((/** @type {any} */ r) => isRule(r, dir)), rule = withRemote(at) ? [photoRule(dir)] : [];
  const right = want.every(([event, w]) => (json.hooks[event] ?? []).some((/** @type {any} */ g) => (g.matcher ?? "") === w.matcher && w.hooks.every((x) => (g.hooks ?? []).some((/** @type {any} */ h) => h?.command === x.command && h.timeout === x.timeout))));
  if (!right || all.length !== want.flatMap(([, w]) => w.hooks).length || rules.join() !== rule.join()) return "partly";
  return json.disableAllHooks === true ? "hooks-disabled" : "on";
}

/** Which of our lines are not as they should be, for the person to see. from, to: seconds. @param {At} at
 * @returns {{ event: string, what: "time" | "missing" | "more", from?: number, to?: number }[]} */
export function differences(at) {
  let json;
  try { ({ json } = read(at.file)); } catch { return []; }
  /** @type {ReturnType<typeof differences>} */
  const out = [], right = new Set(), add = (/** @type {(typeof out)[number]} */ d) => { if (!out.some((x) => JSON.stringify(x) === JSON.stringify(d))) out.push(d); };
  for (const [event, w] of wanted(at)) for (const x of w.hooks) {
    const h = (json.hooks?.[event] ?? []).filter((/** @type {any} */ g) => (g.matcher ?? "") === w.matcher).flatMap((/** @type {any} */ g) => g.hooks ?? []).find((/** @type {any} */ h) => h?.command === x.command && !right.has(h));
    if (!h) { add({ event, what: "missing" }); continue; }
    right.add(h);
    if (h.timeout !== x.timeout) add({ event, what: "time", from: h.timeout, to: x.timeout });
  }
  for (const [event, l] of Object.entries(json.hooks ?? {})) for (const g of Array.isArray(l) ? l : []) for (const h of g?.hooks ?? []) if (isOurs(h) && !right.has(h)) add({ event, what: "more" });
  const rules = (json.permissions?.allow ?? []).filter((/** @type {any} */ r) => isRule(r, at.dir)), rule = withRemote(at) ? [photoRule(at.dir)] : [];
  if (rules.join() !== rule.join()) add({ event: "permissions.allow", what: rules.length < rule.length ? "missing" : "more" });
  return out;
}

/** @param {At} at */
export function install(at) {
  read(at.file);
  if (at.source) placeHook(at.source, at.dir);
  if (["on", "hooks-disabled"].includes(status(at))) return;
  edit(at, (s) => withOurs(without(s, at.dir), at));
}
/** @param {At} at */
export function uninstall(at) { edit(at, (s) => without(s, at.dir)); }

/** With the hooks for the remote, in one go. @param {At} at @returns {() => void} puts the file back as it was, if nobody has changed it since */
export function takeOver(at) {
  read(at.file);
  if (at.source) placeHook(at.source, at.dir);
  return change(at, true);
}
/** Without them; those for the office stay. @param {At} at @returns {() => void} */
export const giveBack = (at) => change(at, false);
/** @param {At} at @param {boolean} remote */
const change = (at, remote) => undoOf(at, edit(at, (s) => withOurs(without(s, at.dir), { ...at, remote })));
/** @param {At} at @param {{ before: string | null, after: string } | null} did */
function undoOf(at, did) {
  return () => { if (!did || read(at.file).text !== did.after) return; if (did.before === null) fs.rmSync(at.file, { force: true }); else replaceFile(at.file, did.before); };
}

/** What install adds, for the person to read first. @param {At} at */
export const preview = (at) => ({ file: at.file, text: JSON.stringify({ hooks: Object.fromEntries(wanted(at).map(([event, g]) => [event, [g]])), ...(withRemote(at) && { permissions: { allow: [photoRule(at.dir)] } }) }, null, 2) });
