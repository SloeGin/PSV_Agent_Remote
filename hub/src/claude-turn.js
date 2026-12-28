// @ts-check
// The last exchange of a Claude Code session, out of its transcript (JSON lines): what the person asked last, and
// Claude's latest words. What Claude says between its tools, tools, subagents and notices are left out.
import fs from "node:fs";

/** @typedef {{ k: "you" | "assistant", t: string }} Item */

const TAIL = 4 << 20, WORDS = 4000, PROMPT = 2000;
/** Before a person's message that comes from the remote. The second is the PSV remote's own hook. */
export const FRAME = "Message from the user, sent from their remote control: ";
const FRAMES = [FRAME, "Message from the user, sent from their PS Vita remote: "];
const PHOTO = /\s*\[Photo from the (?:PS Vita camera|remote control): .*? — view it with the Read tool\]\s*$/;

/** @param {string} s @param {number} n */
export const clip = (s, n) => (s.length <= n ? s : `${s.slice(0, n)}…`);
/** @param {string} file */
export const photoLine = (file) => `[Photo from the remote control: ${file} — view it with the Read tool]`;

/** The person's words, when this is a message from the remote, however Claude Code has wrapped it. @param {string} text */
export function remoteWords(text) {
  for (const frame of FRAMES) {
    const at = text.indexOf(frame);
    if (at < 0) continue;
    const words = text.slice(at + frame.length).split("</system-reminder>", 1)[0].trim(), bare = words.replace(PHOTO, "");
    return (bare === words ? words : `${bare.trim()} [photo]`.trim()) || null;
  }
  return null;
}

/** What a person has typed, or null. @param {any} e */
function promptOf(e) {
  if (e?.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary) return null;
  const c = e.message?.content, human = e.origin?.kind === "human";
  let text = "";
  if (typeof c === "string") text = c.trim();
  else if (Array.isArray(c) && human) text = c.map((b) => (b?.type === "text" ? String(b.text ?? "").trim() : ["image", "document"].includes(b?.type) ? `[${b.type}]` : "")).filter(Boolean).join(" ");
  if (!text) return null;
  const words = remoteWords(text);
  if (words) return words;
  return (e.origin ? human : !text.startsWith("<")) ? text : null;
}

/** @param {string} file */
function tail(file) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch { return []; }
  try {
    const { size } = fs.fstatSync(fd), from = Math.max(0, size - TAIL), b = Buffer.alloc(size - from);
    const n = fs.readSync(fd, b, 0, b.length, from), lines = b.toString("utf8", 0, n).split("\n");
    return from > 0 ? lines.slice(1) : lines;   // the first is cut in half
  } catch { return []; } finally { fs.closeSync(fd); }
}

/** @param {string} file @returns {Item[]} */
export function currentTurn(file) {
  const lines = tail(file);
  let last = "";
  for (let i = lines.length - 1; i >= 0; i--) {   // from the end: no more is read than this turn
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    const prompt = promptOf(e);
    if (prompt !== null) return [{ k: "you", t: clip(prompt, PROMPT) }, ...(last ? [{ k: /** @type {const} */ ("assistant"), t: clip(last, WORDS) }] : [])];
    if (last || e?.type !== "assistant" || e.isSidechain || !Array.isArray(e.message?.content)) continue;
    for (const b of e.message.content) if (b?.type === "text" && String(b.text ?? "").trim()) last = b.text.trim();
  }
  return [];
}

/** Whether the last turn has ended, as far as the transcript tells. @param {string} file */
export function turnOver(file) {
  const lines = tail(file);
  for (let i = lines.length - 1; i >= 0; i--) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e?.isSidechain || e?.isMeta) continue;
    if (e?.type === "system" && e.subtype === "turn_duration") return true;
    if (e?.type === "assistant") return typeof e.message?.stop_reason === "string" && e.message.stop_reason !== "tool_use";
    if (e?.type === "user") return JSON.stringify(e.message?.content ?? "").includes("[Request interrupted by user");
  }
  return true;
}

/** With Claude's last words, which may not be in the file yet. @param {Item[]} items @param {string} text @returns {Item[]} */
export function finalTurn(items, text) {
  return items.length && text.trim() ? [items[0], { k: "assistant", t: clip(text.trim(), WORDS) }] : items;
}
