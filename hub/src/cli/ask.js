// @ts-check
// Questions in a terminal.
import readline from "node:readline";
import { Writable } from "node:stream";

/** line: with a preset, enter takes it; ends with an AbortError when the signal says so. secret: nothing of it is shown.
 * check: throws Stopped after Ctrl+C, for a long wait between questions.
 * @typedef {{ line(q: string, o?: { preset?: string, signal?: AbortSignal }): Promise<string>, secret(q: string): Promise<string>, yes(q: string, preset: boolean): Promise<boolean>, say(text: string): void, check(): void, close(): void }} Asker */

/** Ctrl+C, or the terminal is gone. */
export class Stopped extends Error {}

/** @param {NodeJS.ReadStream} input @param {NodeJS.WriteStream} output @returns {Asker} */
export function terminal(input, output) {
  let quiet = false, gone = false;
  /** @type {((e: Error) => void) | null} */
  let give = null;
  const shown = new Writable({ write(chunk, _e, done) { if (!quiet) output.write(chunk); done(); } });
  const make = () => readline.createInterface({ input, output: shown, terminal: true, historySize: 0 });
  let rl = make();
  // between two questions nothing is cut in half: the next one finds out
  const stop = () => { gone = true; give?.(new Stopped()); };
  const listen = () => { rl.on("SIGINT", stop); rl.on("close", stop); };
  listen();
  /** After a password: what was typed there must not come back with the up key, or as what was cut out last (Ctrl+Y). */
  const forget = () => { rl.off("close", stop); rl.close(); rl = make(); listen(); };
  for (const s of /** @type {const} */ (["SIGTERM", "SIGHUP"])) process.on(s, stop);
  output.on("error", stop);
  /** @param {string} q @param {{ signal?: AbortSignal, hidden?: boolean }} o @returns {Promise<string>} */
  const ask = (q, { signal, hidden = false }) => new Promise((ok, no) => {
    if (gone) { no(new Stopped()); return; }
    signal?.throwIfAborted();
    const over = () => { quiet = false; give = null; signal?.removeEventListener("abort", cut); if (hidden) output.write("\n"); };
    const cut = () => { over(); output.write("\n"); no(signal?.reason); };
    give = (e) => { over(); if (!hidden) output.write("\n"); no(e); };
    signal?.addEventListener("abort", cut);
    rl.question(q, { ...(signal && { signal }) }, (a) => { over(); if (hidden) forget(); ok(hidden ? a : a.trim()); });
    quiet = hidden;
  });
  return {
    line: async (q, { preset, signal } = {}) => (await ask(`${q}${preset ? ` [${preset}]` : ""}: `, { signal })) || preset || "",
    secret: (q) => ask(`${q}: `, { hidden: true }),
    async yes(q, preset) {
      for (;;) {
        const a = (await ask(`${q} [${preset ? "Y/n" : "y/N"}] `, {})).toLowerCase();
        if (!a) return preset;
        if (/^(y|yes|n|no)$/.test(a)) return a[0] === "y";
      }
    },
    say: (text) => { output.write(`${text}\n`); },
    check() { if (gone) throw new Stopped(); },
    close() { rl.off("close", stop); rl.close(); },
  };
}
