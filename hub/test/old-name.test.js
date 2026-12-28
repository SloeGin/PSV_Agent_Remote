// The hub had another name and folder before 0.5.0: what is there moves along, once, and never while the hub before still runs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { hubDir, prepare } from "../src/folder.js";
import { answers, ensureHub } from "../src/start.js";
import { moveOld, oldDir } from "../src/old-name.js";
import { install, status, uninstall } from "../src/claude-settings.js";
import { run as cli } from "../src/cli/commands.js";
import { HUB, alive, folder, run, until } from "./hubs.js";

function setup(t) {
  const home = path.dirname(folder(t)), env = { HOME: home, PATH: process.env.PATH }, old = path.join(home, ".local/share/shinazabu-hub"), dir = hubDir(env);
  prepare(old); fs.writeFileSync(path.join(old, "remotes.json"), "[1]"); return { home, env, old, dir };
}
test("its files move, the hub before ends first, and the new one starts", async (t) => {
  const { env, old, dir } = setup(t), token = fs.readFileSync(path.join(old, "client.token"), "utf8"), c = run(t, old, { AGENT_REMOTE_CHECK_MS: "100" }); await until("the hub before", () => answers(old));
  let there = null; const seen = setInterval(() => { if (there === null && fs.existsSync(path.join(dir, "hub.sock")) && fs.readdirSync(dir).some((f) => /^\d/.test(f))) there = alive(c); }, 5); t.after(() => clearInterval(seen));
  try {
    assert.equal(await ensureHub({ source: HUB, env }), "started"); assert.equal(alive(c), false); assert.equal(there, false, "never two at once");
    assert.equal(fs.existsSync(old), false); assert.equal(fs.readFileSync(path.join(dir, "remotes.json"), "utf8"), "[1]"); assert.equal(fs.readFileSync(path.join(dir, "client.token"), "utf8"), token);
  } finally { const pid = await until("its line in the log", () => fs.existsSync(path.join(dir, "hub.log")) && [...fs.readFileSync(path.join(dir, "hub.log"), "utf8").matchAll(/\[(\d+)\] runs/g)].map((m) => Number(m[1])).find((p) => p !== c.pid)); process.kill(pid); await until("ended", async () => !await answers(dir)); }
});
test("left alone: a folder that is already there, and one that was named by hand", async (t) => {
  const { env, old, dir } = setup(t); assert.equal(oldDir({ ...env, AGENT_REMOTE_DIR: "/x" }), null); assert.equal(oldDir(env), old);
  prepare(dir); assert.equal(oldDir(env), null); await moveOld(env); assert.ok(fs.existsSync(path.join(old, "remotes.json"))); assert.equal(fs.existsSync(path.join(dir, "remotes.json")), false);
});
test("two who move at once: both go on", async (t) => {
  const { env, dir, old } = setup(t); await Promise.all([moveOld(env), moveOld(env)]); assert.equal(fs.existsSync(old), false); assert.ok(fs.existsSync(path.join(dir, "remotes.json")));
});
test("the command line: a look moves nothing and says what to do", async (t) => {
  const { env, old, dir } = setup(t); for (const c of ["status", "remotes", "stop"]) { const said = []; assert.equal(await cli([c], { env, say: (x) => said.push(x) }), 1); assert.match(said.join("\n"), /older name.*agent-remote start/is); }
  assert.ok(fs.existsSync(old)); assert.equal(fs.existsSync(dir), false);
});
test("Claude's settings: the lines of before are ours, are not right, and go when ours are written or taken out", (t) => {
  const { home, dir, old } = setup(t), file = path.join(home, "settings.json"), f = `${old}/claude.sh`, line = (how) => ({ type: "command", command: `[ -r '${f}' ] && sh '${f}'${how} || : # shinazabu-hub`, timeout: 250 });
  const before = { hooks: { PermissionRequest: [{ matcher: "", hooks: [line("")] }, { matcher: "", hooks: [{ type: "command", command: "mine" }] }], Stop: [{ matcher: "", hooks: [line(" event")] }] }, permissions: { allow: ["Read(~/.local/share/shinazabu-hub/photos/**)", "Bash(ls)"] } };
  for (const go of [install, uninstall]) {
    fs.writeFileSync(file, JSON.stringify(before, null, 2)); const at = { file, dir, source: HUB, remote: true }; assert.equal(status(at), "partly"); go(at);
    const text = fs.readFileSync(file, "utf8"); assert.ok(!text.includes("shinazabu"), text); assert.ok(text.includes('"mine"') && text.includes("Bash(ls)")); assert.equal(status(at), go === install ? "on" : "off");
  }
  assert.equal(spawnSync("/bin/sh", ["-c", line("").command]).status, 0, "without its script it does nothing");
});
