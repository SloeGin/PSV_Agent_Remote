// @ts-check
// The messages a remote understands (docs/remote-protocol.md): asks into them, answers and messages out of them.

/** @import { Choice, RemoteAnswer, RemoteAsk, Reply } from "./types.d.ts" */

const MAX_MESSAGE = 120_000, MAX_QUESTIONS = 4, MAX_OPTIONS = 4, MAX_TITLE = 80, MAX_WORDS = 1000, MAX_PHOTO = 131_072, DAY_S = 86_400;
/** Bytes a remote has room for. */
const QUESTION = 511, HEADER = 31, LABEL = 63, ABOUT = 159;
/** @type {[Choice, string, string][]} */
const CHOICES = [["allow", "allow", "Allow"], ["allow_session", "allow_always", "Allow for session"], ["deny", "deny", "Deny"], ["deny_note", "deny_note", "Deny with note…"], ["deny_stop", "deny_stop", "Deny and stop"]];

/** As much as fits, with a mark where it was cut. @param {string} s @param {number} bytes */
function fit(s, bytes) {
  if (Buffer.byteLength(s) <= bytes) return s;
  let out = "", left = bytes - 3;
  for (const c of s) { left -= Buffer.byteLength(c); if (left < 0) break; out += c; }
  return `${out}…`;
}

/** @param {RemoteAsk} ask */
function bodyOf({ runs, says, more, rules, choices }) {
  const parts = [runs.length === 1 ? runs[0].text : runs.map((r) => `--- ${r.label}\n${r.text}`).join("\n")];
  if (says) parts.push(`# ${says}`);
  if (more.length) parts.push(more.map((m) => `${m.name}: ${m.value}`).join("\n"));
  if (choices.includes("allow_session")) parts.push(`"Allow for session" also allows:\n${rules.map((r) => r.text).join("\n")}`);
  return parts.join("\n\n");
}

/** What is asked, in one line. @param {Pick<RemoteAsk, "kind" | "runs" | "questions">} ask */
export const titleOf = ({ kind, runs, questions }) => [...(kind === "question" ? questions[0].question : runs[0].text).split("\n", 1)[0]].slice(0, MAX_TITLE).join("");

/** null: a remote could not show all of it, or no time is left. @param {RemoteAsk} ask @param {{ rid: string, now: number }} at @returns {object | null} */
export function toWire(ask, { rid, now }) {
  const timeout_s = Math.min(DAY_S, Math.floor((ask.until - now) / 1000));
  if (ask.cut || timeout_s < 1) return null;
  const base = { rid, kind: ask.kind, tool: ask.tool, cwd: ask.origin.cwd, timeout_s, ts: Math.floor(now / 1000) };
  /** @type {object} */
  let out;
  if (ask.kind === "question") {
    const { questions } = ask;
    if (questions.length > MAX_QUESTIONS || questions.some((q) => q.options.length > MAX_OPTIONS)) return null;
    out = { ...base, title: titleOf(ask), questions: questions.map((q) => ({
      header: fit(q.header, HEADER), question: fit(q.question, QUESTION), multi: q.multi, allow_other: q.freeText,
      options: q.options.map((o) => {
        const label = fit(o.label, LABEL);   // a cut one is there whole below it
        return { label, description: fit(label === o.label ? o.description : [o.label, o.description].filter(Boolean).join(" — "), ABOUT) };
      }),
    })) };
  } else {
    out = { ...base, title: titleOf(ask), body: bodyOf(ask),
      options: CHOICES.filter(([c]) => ask.choices.includes(c)).map(([, id, label]) => ({ id, label })) };
  }
  return Buffer.byteLength(JSON.stringify(out)) < MAX_MESSAGE ? out : null;
}

/** @param {Buffer} body @returns {any} an object, or null */
function read(body) {
  try { const m = JSON.parse(body.toString("utf8")); return m && typeof m === "object" && !Array.isArray(m) ? m : null; } catch { return null; }
}

/** "release": it shall be answered at the computer. null: not an answer to this. @param {RemoteAsk} ask @param {string} rid @param {Buffer} body @returns {RemoteAnswer | "release" | null} */
export function fromWire(ask, rid, body) {
  const m = read(body);
  if (!m || m.rid !== rid) return null;
  if (m.choice === "mac") return "release";
  if (ask.kind === "approval") {
    const choice = CHOICES.find(([c, id]) => id === m.choice && ask.choices.includes(c))?.[0];
    if (!choice) return null;
    if (choice !== "deny_note") return { choice };
    const note = typeof m.note === "string" ? m.note.trim().slice(0, MAX_WORDS) : "";
    return note ? { choice, note } : null;
  }
  if (!Array.isArray(m.answers) || m.answers.length !== ask.questions.length) return null;
  /** @type {string[][]} */
  const answers = [];
  for (const [i, q] of ask.questions.entries()) {
    const { selected = [], other = "" } = m.answers[i] ?? {};
    if (!Array.isArray(selected) || typeof other !== "string" || new Set(selected).size !== selected.length) return null;
    if (!selected.every((n) => Number.isInteger(n) && n >= 0 && n < q.options.length)) return null;
    const words = other.trim().slice(0, MAX_WORDS);
    if ((words && !q.freeText) || (!q.multi && selected.length + (words ? 1 : 0) > 1)) return null;
    const given = [...new Set([...[...selected].sort((a, b) => a - b).map((n) => q.options[n].label), ...(words ? [words] : [])])];
    if (!given.length) return null;
    answers.push(given);
  }
  return { answers };
}

/** @param {any} p @returns {Buffer | null} */
function photoOf(p) {
  if (!p || p.mime !== "image/jpeg" || typeof p.data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(p.data) || p.data.length % 4) return null;
  const data = Buffer.from(p.data, "base64");
  return data.length <= MAX_PHOTO && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff ? data : null;
}

/** @param {Buffer} body @returns {Reply | null} */
export function parseReply(body) {
  const m = read(body);
  if (!m || typeof m.id !== "string" || !m.id || m.id.length > 64 || !["text", "stop", "cancel"].includes(m.kind)) return null;
  const { id, kind, text = "" } = m;
  if (typeof text !== "string") return null;
  if (kind !== "text") return { id, kind, text: text.trim(), photo: null };
  const photo = "photo" in m ? photoOf(m.photo) : null;
  if ("photo" in m && !photo) return { id, kind: "invalid" };   // never the words without their photo
  return text.trim() || photo ? { id, kind, text: text.trim(), photo } : null;
}
