// @ts-check
// whisper.cpp on this computer: finding it and its model, fetching the model, and writing down one recording at a time.
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MODEL = "ggml-large-v3-turbo-q5_0.bin", RATE = 16_000;
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL}`, MODEL_SHA256 = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2";
// Simplified Chinese with English words in it: keeps whisper from translating the English or drifting into Traditional characters
const PROMPT = "以下是普通话的句子，中间夹杂一些English单词，比如commit、push、review、merge。";
const USUAL = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"], CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/, QUIET_MS = 30_000;

const wide = (/** @type {string} */ p, /** @type {string} */ home) => (p.startsWith("~/") ? path.join(home, p.slice(2)) : p);
const runs = (/** @type {string} */ p) => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } };

/** A program started from the Dock may not have Homebrew on its PATH. @param {string} [configured] @param {{ home?: string, dirs?: string[] }} [at] @returns {string | null} */
export function findWhisper(configured, { home = os.homedir(), dirs = [...(process.env.PATH ?? "").split(":").filter(path.isAbsolute), ...USUAL] } = {}) {
  if (configured) { const p = wide(configured, home); return path.isAbsolute(p) && runs(p) ? p : null; }
  return dirs.map((d) => path.join(d, "whisper-cli")).find(runs) ?? null;
}
/** @param {string} [configured] @param {{ dir: string, home?: string }} [at] dir: the hub's folder @returns {string | null} */
export function findModel(configured, { dir, home = os.homedir() } = { dir: "" }) {
  const all = configured ? [wide(configured, home)] : [path.join(dir, "models", MODEL), path.join(home, ".cache/psv-agent-remote/models", MODEL)];
  return all.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) ?? null;
}
/** How capable a model is, by its name. @param {string} file */
export function rankOf(file) { const at = ["tiny", "base", "small", "medium", "large"].findLastIndex((w) => path.basename(file).toLowerCase().includes(w)); return at; }

/** Fetches the model; it has its name only once it is whole and is the published one.
 * @param {string} dir the hub's folder @param {(part: number) => void} onProgress 0 to 1 @param {{ url?: string, sha256?: string, signal?: AbortSignal, quietMs?: number }} [from] */
export async function downloadModel(dir, onProgress, { url = MODEL_URL, sha256 = MODEL_SHA256, signal, quietMs = QUIET_MS } = {}) {
  const models = path.join(dir, "models"), file = path.join(models, MODEL), part = `${file}.part`;
  fs.mkdirSync(models, { recursive: true, mode: 0o700 });
  const quiet = new AbortController(), hash = crypto.createHash("sha256");
  let timer = setTimeout(() => quiet.abort(new Error("the connection is silent")), quietMs), got = 0;
  const out = await fs.promises.open(part, "w", 0o600);
  try {
    const res = await fetch(url, { signal: AbortSignal.any([quiet.signal, ...(signal ? [signal] : [])]) });
    if (!res.ok || !res.body) throw new Error(`the server answered ${res.status}`);
    const all = Number(res.headers.get("content-length")) || 0;
    for await (const piece of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (res.body))) {
      timer.refresh();
      hash.update(piece); await out.writeFile(piece); got += piece.length;
      if (all) onProgress(Math.min(1, got / all));
    }
    await out.close();
    if (hash.digest("hex") !== sha256) throw new Error("this is not the published model");
    fs.renameSync(part, file);
  } finally {
    clearTimeout(timer);
    await out.close().catch(() => {});
    fs.rmSync(part, { force: true });
  }
}

/** @param {Buffer} pcm */
function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
/** @param {string} out */
const joined = (out) => out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).reduce((a, l) => (a && !(CJK.test(/** @type {string} */ (a.at(-1))) && CJK.test(l[0])) ? `${a} ${l}` : a + l), "");

export class Whisper {
  /** @param {{ dir: string, program: string, model: string, language?: string, prompt?: string, longestMs?: number }} opts dir: for the sound files */
  constructor({ dir, program, model, language, prompt, longestMs = 25_000 }) {
    this.dir = dir; this.program = program; this.model = model; this.language = language || "auto"; this.prompt = prompt || PROMPT; this.longestMs = longestMs;
    /** @type {import("node:child_process").ChildProcess | null} */
    this.child = null;
  }
  /** One at a time. @param {Buffer} pcm @returns {Promise<string>} fails with words for the person at the remote */
  async write(pcm) {
    const file = path.join(this.dir, `${crypto.randomBytes(6).toString("hex")}.wav`);
    try {
      try { fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 }); fs.writeFileSync(file, wav(pcm), { mode: 0o600 }); } catch { throw new Error("Couldn't write the recording to a temporary file"); }
      return await new Promise((resolve, reject) => {
        this.child = execFile(this.program, ["-m", this.model, "-f", file, "-l", this.language, "--prompt", this.prompt, "-nt", "-np"], { timeout: this.longestMs, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 }, (e, out) => {
          if (e) reject(new Error(e.killed ? "Transcription took too long" : typeof e.code === "string" ? "Couldn't run whisper-cli" : "Transcription failed")); else resolve(joined(out));
        });
      });
    } finally { this.child = null; fs.rmSync(file, { force: true }); }
  }
  /** Ends what runs. */
  stop() { this.child?.kill("SIGKILL"); }
}
