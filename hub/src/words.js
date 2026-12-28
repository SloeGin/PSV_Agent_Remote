// @ts-check
// Texts of an ask: all of it to be seen, and no more than can be read.
const MAX_CHARS = 64 * 1024;
// Control characters, and all that shows nothing, looks like a plain space or turns text around: written out. New line,
// tab and the space stay, and what joins two emoji or colours one.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]|(?! )[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Z}\u2800]/gu;
const IN_EMOJI = /(?<=\p{Extended_Pictographic})\ufe0f|(?<=\p{Extended_Pictographic}[\ufe0f\u{1f3fb}-\u{1f3ff}]?)\u200d(?=\p{Extended_Pictographic})/gu;
/** @param {string} s */
export function visible(s) {
  const kept = new Set([...s.matchAll(IN_EMOJI)].map((m) => m.index));
  return s.replace(HIDDEN, (c, at) => (kept.has(at) ? c : `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`));
}

/** Texts for one ask, up to MAX_CHARS together. */
export class Room {
  left = MAX_CHARS; cut = false;
  /** @param {unknown} v */
  text(v) {
    const s = visible(typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? String(v));
    const out = s.length > this.left ? s.slice(0, this.left) : s;
    if (out.length < s.length) this.cut = true;
    this.left -= out.length;
    return out;
  }
}
