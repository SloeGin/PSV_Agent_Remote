// The start at login: as files only, nothing is registered with this computer.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { install, nodeOf, remove, state, unit } from "../src/cli/login.js";

const temp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "login-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const at = (home, more = {}) => ({ platform: "darwin", home, uid: 501, node: "/opt/n & m/node", program: `${home}/h "x"/0.3.0-ab`, env: { PATH: "/a:/b%c$d", OTHER: "no" }, systemd: true, ...more });
function works(home, more) { const a = at(home, more); fs.mkdirSync(path.join(a.program, "bin"), { recursive: true }); fs.writeFileSync(path.join(a.program, "bin/agent-remote.mjs"), ""); a.node = path.join(home, "node"); fs.writeFileSync(a.node, "", { mode: 0o755 }); return unit(a); }

test("macOS: an agent that runs start once", { skip: process.platform !== "darwin" && "plutil is on macOS" }, (t) => {
  const home = temp(t), u = unit(at(home, { env: { PATH: "/a:/b", AGENT_REMOTE_DIR: "/hub <1>" } })); assert.equal(u.file, path.join(home, "Library/LaunchAgents/io.github.sloegin.agent-remote.plist"));
  const p = JSON.parse(spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], { input: u.text, encoding: "utf8" }).stdout);
  assert.deepEqual(p, { Label: "io.github.sloegin.agent-remote", ProgramArguments: [`${home}/h "x"/Agent Remote`, "/opt/n & m/node", `${home}/h "x"/0.3.0-ab/bin/agent-remote.mjs`, "start", "--login"], RunAtLoad: true, AbandonProcessGroup: true, EnvironmentVariables: { PATH: "/a:/b", AGENT_REMOTE_DIR: "/hub <1>" } });
  assert.deepEqual(u.on, [["launchctl", "bootstrap", "gui/501", u.file]]); assert.deepEqual(u.off, [["launchctl", "bootout", "gui/501/io.github.sloegin.agent-remote"]]);
});
test("macOS lists it under its own name, not as node, and that file starts what it is given", { skip: process.platform !== "darwin" && "macOS only" }, async (t) => {
  const home = temp(t), u = works(home), run = async () => true, named = path.join(home, 'h "x"', "Agent Remote"); assert.equal(await install(u, run), true); assert.equal(state(u), "on");
  assert.equal(spawnSync(named, [process.execPath, "-p", "process.argv[1]", "a b"], { encoding: "utf8" }).stdout, "a b\n");
  fs.writeFileSync(u.file, u.text.replace(/<string>[^<]*Agent Remote<\/string>/, "")); assert.equal(state(u), "other", "one of before, which was listed as node");
  fs.writeFileSync(u.file, u.text); fs.rmSync(named); assert.equal(state(u), "broken"); await install(u, run); await remove(u, run); assert.equal(fs.existsSync(named), false);
});
test("Linux: a unit of the person's systemd, which leaves the hub alone when it is done", (t) => {
  const home = temp(t), u = unit(at(home, { platform: "linux" })); assert.equal(u.file, path.join(home, ".config/systemd/user/agent-remote.service"));
  assert.ok(u.text.includes(`ExecStart="/opt/n & m/node" "${home}/h \\"x\\"/0.3.0-ab/bin/agent-remote.mjs" start --login\n`), u.text); assert.match(u.text, /Type=oneshot\nKillMode=process\n/); assert.ok(u.text.includes('Environment="PATH=/a:/b%%c$d"\n')); assert.match(u.text, /WantedBy=default\.target/);
  assert.deepEqual(u.on.at(-1), ["systemctl", "--user", "enable", "agent-remote.service"]);
  assert.equal(unit(at(home, { platform: "linux", systemd: false })), null); assert.equal(unit(at(home, { platform: "win32" })), null); assert.equal(unit(at(home, { program: "/a\nb" })), null);
});
test("put there, seen, and taken out; one that cannot be registered leaves nothing", async (t) => {
  const home = temp(t), u = works(home), did = [], run = async (c) => { did.push(c.slice(0, 2).join(" ")); return true; };
  assert.equal(state(u), "off"); assert.equal(await install(u, run), true); assert.equal(state(u), "on"); assert.deepEqual(did, ["launchctl bootout", "launchctl bootstrap"]); assert.equal(fs.statSync(u.file).mode & 0o777, 0o600);
  const later = works(home, { program: `${home}/h/0.4.0-cd`, env: { PATH: "/other" } }); assert.equal(state(later), "other", "it starts an older copy"); assert.equal(state(works(home, { env: { PATH: "/other" } })), "on", "another terminal, another PATH");
  fs.rmSync(path.join(home, "node")); assert.equal(state(u), "broken"); assert.equal(state(later), "broken", "what the file names is gone, whatever would be written today");
  const l = works(home, { platform: "linux" }); fs.mkdirSync(path.dirname(l.file), { recursive: true }); fs.writeFileSync(l.file, l.text); assert.equal(state(l), "on"); fs.rmSync(path.join(home, "node")); assert.equal(state(l), "broken");
  await remove(u, run); assert.equal(state(u), "off"); assert.equal(await install(u, async (c) => c[1] !== "bootstrap"), false); assert.equal(fs.existsSync(u.file), false); did.length = 0; await remove(u, run); assert.deepEqual(did, [], "nothing there, nothing done");
});
test("node by the name that an update keeps", (t) => {
  const d = temp(t), real = path.join(d, "Cellar/26/node"), bin = path.join(d, "bin"); fs.mkdirSync(path.dirname(real), { recursive: true }); fs.mkdirSync(bin); fs.writeFileSync(real, "", { mode: 0o755 }); fs.symlinkSync(real, path.join(bin, "node"));
  assert.equal(nodeOf(real, `/nowhere:${bin}`), path.join(bin, "node")); assert.equal(nodeOf(real, "/nowhere"), real);
  const shell = path.join(d, "fnm_multishells/12_34/bin"); fs.mkdirSync(shell, { recursive: true }); fs.symlinkSync(real, path.join(shell, "node")); assert.equal(nodeOf(real, `${shell}:${bin}`), path.join(bin, "node"), "not one that lives as long as a shell"); assert.equal(nodeOf(real, shell), real);
});
