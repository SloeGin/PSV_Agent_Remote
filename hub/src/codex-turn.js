// @ts-check
// A Codex thread as the remote shows it: whether it works, and its last exchange.
import crypto from "node:crypto";
import os from "node:os";

/** @import { Item } from "./remote/types.d.ts" */

const WORDS = 4000, PROMPT = 2000;
const clip = (/** @type {string} */ s, /** @type {number} */ n) => (s.length <= n ? s : `${s.slice(0, n)}…`);

/** A thread's name on the remote: Codex's own ids are the same on every computer that has copied them. @param {string} thread @param {string} [host] */
export const codexSid = (thread, host = os.hostname()) => `codex-${crypto.createHash("sha256").update(`["codex", ${JSON.stringify(host)}, ${JSON.stringify(thread)}]`).digest("hex").slice(0, 40)}`;

/** @param {any} content */
const words = (content) => (Array.isArray(content) ? content : []).map((b) => (b?.type === "text" ? String(b.text ?? "") : ["image", "localImage"].includes(b?.type) ? "[photo]" : "")).filter(Boolean).join("\n").trim();

/** @param {any} status the thread's @param {any} turn its last one, whole @returns {{ state: "idle" | "running" | "waiting", turn: string | null, active: boolean, items: Item[] }} */
export function view(status, turn) {
  const active = turn?.status === "inProgress", flags = status?.type === "active" && Array.isArray(status.activeFlags) ? status.activeFlags : [];
  /** @type {Item[]} */
  const items = [];
  const all = Array.isArray(turn?.items) ? turn.items : [];
  const prompt = all.filter((/** @type {any} */ i) => i?.type === "userMessage").map((/** @type {any} */ i) => words(i.content)).filter(Boolean).at(-1);
  if (prompt) items.push({ k: "you", t: clip(prompt, PROMPT) });
  const said = all.filter((/** @type {any} */ i) => i?.type === "agentMessage" && typeof i.text === "string" && i.text.trim());
  const last = said.filter((/** @type {any} */ i) => i.phase === "final_answer").at(-1) ?? said.at(-1);
  if (last) items.push({ k: "assistant", t: clip(last.text.trim(), WORDS) });
  return { state: flags.length ? "waiting" : active || status?.type === "active" ? "running" : "idle", turn: typeof turn?.id === "string" ? turn.id : null, active, items };
}
