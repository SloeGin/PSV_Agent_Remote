// @ts-check
// Changes a JSON file as text: what is not touched keeps its bytes, its order and its spaces.

/** @typedef {{ kind: "object" | "array" | "other", start: number, end: number, members: { key?: string, start: number, value: Node }[] }} Node */

/** Where everything in a valid JSON text is. @param {string} s @returns {Node} */
export function map(s) {
  let i = 0;
  const space = () => { while (/\s/.test(s[i] ?? "")) i++; };
  const string = () => { const from = i++; while (s[i] !== '"') i += s[i] === "\\" ? 2 : 1; i++; return s.slice(from, i); };
  /** @returns {Node} */
  function value() {
    space();
    const start = i, open = s[i];
    /** @type {Node["members"]} */
    const members = [];
    if (open !== "{" && open !== "[") {
      if (open === '"') string(); else while (i < s.length && !/[\s,\]}]/.test(s[i])) i++;
      return { kind: "other", start, end: i, members };
    }
    const close = open === "{" ? "}" : "]";
    i++; space();
    while (s[i] !== close) {
      if (s[i] === ",") { i++; space(); }
      const at = i;
      if (open === "{") {
        const key = JSON.parse(string());
        space(); i++;   // the colon
        members.push({ key, start: at, value: value() });
      } else members.push({ start: at, value: value() });
      space();
    }
    i++;
    return { kind: open === "{" ? "object" : "array", start, end: i, members };
  }
  return value();
}

/** The indentation of one level. @param {string} s */
const unit = (s) => s.match(/\n([ \t]+)\S/)?.[1] ?? "  ";

/** Appends a member (with a key) or an element to an object or array. @param {string} s @param {Node} node @param {any} value @param {string} [key] */
export function append(s, node, value, key) {
  const step = unit(s), lineStart = s.lastIndexOf("\n", node.start) + 1, base = s.slice(lineStart).match(/^[ \t]*/)?.[0] ?? "";
  const inner = base + step;
  const text = (key === undefined ? "" : `${JSON.stringify(key)}: `) + JSON.stringify(value, null, step).replace(/\n/g, `\n${inner}`);
  const last = node.members.at(-1);
  // the new one goes right behind the last: whatever stands between it and the closing bracket stays there
  if (last) return `${s.slice(0, last.value.end)},\n${inner}${text}${s.slice(last.value.end)}`;
  return `${s.slice(0, node.start + 1)}\n${inner}${text}\n${base}${s.slice(node.end - 1)}`;
}

/** Takes the n-th member out. @param {string} s @param {Node} node @param {number} n */
export function remove(s, node, n) {
  const m = node.members;
  if (m.length === 1) return s.slice(0, node.start + 1) + s.slice(node.end - 1);
  return n > 0 ? s.slice(0, m[n - 1].value.end) + s.slice(m[n].value.end) : s.slice(0, m[0].start) + s.slice(m[1].start);
}
