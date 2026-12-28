// @ts-check
// Claude Code's hook events as asks, and answers in the form its hooks give them. What this cannot show whole or does
// not know gives null, or takes the "allow" away: Claude then asks in its own dialog.
import crypto from "node:crypto";
import { HOLD_MS, WAIT_MS } from "./protocol.js";
import { Room, visible } from "./words.js";

/** @import { Ask, Answer, Choice, Question } from "./ask.d.ts" */

const MAX_NOTE = 10_000;   // as much as the office lets one type
const DENIED = "The user denied this.";
/** Which parameters of a known tool say what will be done; the rest is listed below them. */
const SHOWN = /** @type {Record<string, [string, string][]>} */ ({
  Bash: [["command", "command"]],
  Edit: [["file_path", "file"], ["old_string", "old"], ["new_string", "new"]],
  Write: [["file_path", "file"], ["content", "content"]],
});

/** What the suggestions would allow, or null when one of them cannot be put into words. @param {any} list @param {Room} room */
function rulesOf(list, room) {
  if (!Array.isArray(list) || !list.length) return null;
  /** @type {Ask["rules"]} */
  const out = [];
  for (const s of list) {
    if (s?.type === "addRules" && s.behavior === "allow" && Array.isArray(s.rules) && s.rules.length) {
      for (const r of s.rules) {
        if (typeof r?.toolName !== "string" || !r.toolName) return null;
        out.push({ kind: "rule", text: room.text(r.ruleContent === undefined ? r.toolName : `${r.toolName}(${r.ruleContent})`) });
      }
    } else if (s?.type === "addDirectories" && Array.isArray(s.directories) && s.directories.length) {
      for (const d of s.directories) out.push({ kind: "folder", text: room.text(d) });
    } else if (s?.type === "setMode" && s.mode === "acceptEdits") out.push({ kind: "mode", text: s.mode });
    else return null;
  }
  return out;
}

/** @param {any} input @param {Room} room @returns {Question[] | null} */
function questionsOf(input, room) {
  const list = input.questions;
  if (!Array.isArray(list) || !list.length) return null;
  if (!list.every((q) => typeof q?.question === "string" && q.question && Array.isArray(q.options) && q.options.every((/** @type {any} */ o) => typeof o?.label === "string" && o.label))) return null;
  if (new Set(list.map((q) => q.question)).size !== list.length) return null;   // the answers go by the question's text
  const out = list.map((q) => ({
    header: room.text(q.header ?? ""), question: room.text(q.question), multi: q.multiSelect === true, freeText: true,
    options: q.options.map((/** @type {any} */ o) => ({ label: room.text(o.label), description: room.text(o.description ?? "") })),
  }));
  return room.cut ? null : out;
}

/** @param {any} e the hook's event @param {{ terminal: string | null, chat?: string | null, pid: number | null, now?: number }} from @returns {Ask | null} */
export function claudeAsk(e, { terminal, chat = null, pid, now = Date.now() }) {
  const input = e?.tool_input;
  if (!input || typeof input !== "object" || typeof e.tool_name !== "string") return null;
  const room = new Room();
  /** @type {Ask} */
  const ask = {
    id: crypto.randomUUID(), at: "office", kind: "approval", app: "claude-code", tool: visible(e.tool_name).slice(0, 60),
    origin: { terminal, chat, pid, cwd: String(e.cwd ?? ""), session: String(e.session_id ?? "") },
    runs: [], says: "", more: [], rules: [], cut: false, choices: [], questions: [], until: now + WAIT_MS, last: now + HOLD_MS,
  };
  if (e.tool_name === "AskUserQuestion") {
    const questions = e.hook_event_name === "PreToolUse" ? questionsOf(input, room) : null;
    return questions && { ...ask, kind: "question", questions };
  }
  if (e.hook_event_name !== "PermissionRequest" || e.tool_name === "ExitPlanMode") return null;   // a plan is answered in the chat

  const known = SHOWN[e.tool_name] ?? [], used = new Set();
  for (const [name, label] of known) if (typeof input[name] === "string") { used.add(name); ask.runs.push({ label, text: room.text(input[name]) }); }
  if (!ask.runs.length) ask.runs.push({ label: "tool", text: room.text(e.tool_name) });
  if (typeof input.description === "string" && e.tool_name === "Bash") { used.add("description"); ask.says = room.text(input.description); }
  for (const [name, value] of Object.entries(input)) if (!used.has(name)) ask.more.push({ name: room.text(name), value: room.text(value) });
  const rules = rulesOf(e.permission_suggestions, room);
  if (rules) ask.rules = rules;
  ask.cut = room.cut;
  ask.choices = /** @type {Choice[]} */ (["allow", ...(rules ? ["allow_session"] : []), "deny", "deny_note", "deny_stop"]);
  return ask;
}

/** What the hook prints for this answer, or null. @param {any} e @param {any} a an Answer the desk has let through */
export function claudeReply(e, a) {
  if (e.tool_name === "AskUserQuestion") {
    const answers = Object.fromEntries(e.tool_input.questions.map((/** @type {any} */ q, /** @type {number} */ i) => {
      // the label as Claude wrote it, not as it was made visible
      const real = a.answers[i].map((/** @type {string} */ g) => q.options.find((/** @type {any} */ o) => visible(o.label) === g)?.label ?? g.trim().slice(0, MAX_NOTE));
      return [q.question, real.join(", ")];
    }));
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: { ...e.tool_input, answers } } };
  }
  /** @type {object | null} */
  let decision = null;
  if (a.choice === "allow") decision = { behavior: "allow" };
  else if (a.choice === "allow_session") decision = { behavior: "allow", updatedPermissions: e.permission_suggestions.map((/** @type {any} */ s) => ({ ...s, destination: "session" })) };
  else if (a.choice === "deny") decision = { behavior: "deny", message: DENIED };
  else if (a.choice === "deny_note" && a.note?.trim()) decision = { behavior: "deny", message: `${DENIED} They wrote: ${a.note.trim().slice(0, MAX_NOTE)}` };
  else if (a.choice === "deny_stop") decision = { behavior: "deny", message: DENIED, interrupt: true };
  return decision && { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
}
