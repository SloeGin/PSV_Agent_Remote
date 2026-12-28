// @ts-check
// Replaces a file's text by a rename, so that a crash leaves the old text whole. A link stays a link, a mode a mode.
// (The office has the same in backend/src/platform/; the hub imports nothing from it.)
import fs from "node:fs";
import path from "node:path";

/** @param {string} file @returns {string} */
function target(file) {
  for (let i = 0; i < 40; i++) {
    let to;
    try { to = fs.readlinkSync(file); } catch { return file; }
    file = path.resolve(fs.realpathSync(path.dirname(file)), to);
  }
  throw new Error(`too many links: ${file}`);
}

/** @param {string} file @param {string} text @param {number} [mode] for a new file */
export function replaceFile(file, text, mode = 0o600) {
  const real = target(file), tmp = path.join(path.dirname(real), `.${path.basename(real)}.${process.pid}.tmp`);
  const now = fs.statSync(real, { throwIfNoEntry: false });
  try {
    fs.rmSync(tmp, { force: true });
    fs.writeFileSync(tmp, text, { flag: "wx", mode: 0o600 });
    fs.chmodSync(tmp, now ? now.mode & 0o777 : mode);
    fs.renameSync(tmp, real);
  } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
}
