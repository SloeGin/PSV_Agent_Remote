// @ts-check
// Photos that come with a message from the remote: kept for a day where the agent can open them.
import fs from "node:fs";
import path from "node:path";

const DAY_MS = 86_400_000;
const safe = (/** @type {string} */ s) => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "_";

/** @param {string} dir the hub's folder @param {string} session @param {string} id @param {Buffer} data @param {number} [now] @returns {string} */
export function savePhoto(dir, session, id, data, now = Date.now()) {
  const photos = path.join(dir, "photos"), file = path.join(photos, `${safe(session)}-${safe(id)}.jpg`), tmp = `${file}.${process.pid}`;
  fs.mkdirSync(photos, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(photos)) {
    const old = path.join(photos, f);
    try { if (now - fs.statSync(old).mtimeMs > DAY_MS) fs.unlinkSync(old); } catch { /* gone already */ }
  }
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
  return file;
}
