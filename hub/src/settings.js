// @ts-check
// What the hub itself is set to (settings.json in its folder). The broker has a file of its own.
import fs from "node:fs";
import path from "node:path";
import { replaceFile } from "./replace-file.js";

/** remote: the hub handles the remote control, not the old PSV hooks; voice: writing down what is said to it. unpaired: the broker for which
 * the person has agreed to go without pairing. paired: only paired remotes count, for good.
 * @typedef {{ remote: boolean, voice: VoiceSettings, unpaired: string, paired: boolean }} Settings */
/** @import { VoiceSettings } from "./remote/types.d.ts" */

/** @param {string} dir @returns {Settings} */
export function loadSettings(dir) {
  /** @type {any} */
  let s = null;
  try { s = JSON.parse(fs.readFileSync(path.join(dir, "settings.json"), "utf8")); } catch { /* none, or not whole: as at first */ }
  /** @type {VoiceSettings} */
  const voice = { on: s?.voice?.on !== false };
  for (const k of /** @type {const} */ (["program", "model", "language", "prompt"])) if (typeof s?.voice?.[k] === "string" && s.voice[k]) voice[k] = s.voice[k];
  return { remote: s?.remote === true, voice, unpaired: typeof s?.unpaired === "string" ? s.unpaired : "", paired: s?.paired === true };
}
/** @param {string} dir @param {Partial<Settings>} change */
export function saveSettings(dir, change) {
  const s = { ...loadSettings(dir), ...change };
  replaceFile(path.join(dir, "settings.json"), `${JSON.stringify(s, null, 2)}\n`);
  return s;
}
