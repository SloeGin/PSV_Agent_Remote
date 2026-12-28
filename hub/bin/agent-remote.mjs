#!/usr/bin/env node
// Sets up the hub, the remote and Claude Code's hooks from a terminal. See agent-remote --help.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** From the folder the person is in, when it is below. @param {string} f */
const short = (f) => { const r = path.relative(process.cwd(), f); return r.startsWith("..") ? f : r; };

if (Number(process.versions.node.split(".")[0]) < 22) { console.error("agent-remote needs Node.js 22 or newer."); process.exit(1); }
const at = fileURLToPath(new URL("..", import.meta.url));
if (!fs.existsSync(new URL("../node_modules/ws", import.meta.url))) { console.error(`First run: npm --prefix ${at} ci --omit=dev`); process.exit(1); }
const { run } = await import("../src/cli/commands.js"), { terminal } = await import("../src/cli/ask.js");
const asker = process.stdin.isTTY && process.stdout.isTTY && ["setup", "pair", "remove", "voice", "off"].includes(process.argv[2]) ? terminal(process.stdin, process.stdout) : undefined;
const me = path.basename(process.argv[1]) === "agent-remote" ? "agent-remote" : `node ${/^[\w./@+-]+$/.test(process.argv[1]) ? short(process.argv[1]) : `"${process.argv[1]}"`}`;
const code = await run(process.argv.slice(2), { asker, call: me });
asker?.close();
process.exit(code);
