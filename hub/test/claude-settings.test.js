// Our lines in ~/.claude/settings.json, which others write too.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { differences, install, preview, settingsFile, status, uninstall } from "../src/claude-settings.js";
import { HUB, folder } from "./hubs.js";

function setup(t, text) {
  const dir = folder(t), home = path.dirname(dir);
  const file = path.join(home, ".claude/settings.json");
  fs.mkdirSync(path.dirname(file)); if (text != null) fs.writeFileSync(file, text);
  const at = { file, dir, source: HUB };
  return { at, file, dir, read: () => fs.readFileSync(file, "utf8"), json: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}
const ours = (json, event) => (json.hooks?.[event] ?? []).filter((g) => g.hooks.some((h) => h.command.includes("# agent-remote")));
const OTHERS = `{
    "model": "opus",
    "hooks": {
        "PermissionRequest": [
            {"matcher": "", "hooks": [{"type": "command", "command": "python their_hook.py", "timeout": 130}]},
            {"matcher": "", "hooks": [{"type": "command", "command": "orca-hook"}]}
        ],
        "Stop": [ { "hooks": [ { "type": "command", "command": "x \\"}] y" } ] } ]
    },
    "permissions": { "allow": ["Bash(ls:*)"] }
}
`;

test("installed beside the others, which keep their bytes and their order", (t) => {
  const s = setup(t, OTHERS);
  assert.equal(status(s.at), "off");
  install(s.at);
  assert.equal(status(s.at), "on");
  const j = s.json();
  assert.deepEqual(j.hooks.PermissionRequest.slice(0, 2), JSON.parse(OTHERS).hooks.PermissionRequest);
  const F = path.join(s.dir, "claude.sh");
  const command = `[ -r '${F}' ] && sh '${F}' || : # agent-remote`;
  assert.deepEqual(j.hooks.PermissionRequest[2], { matcher: "", hooks: [{ type: "command", command, timeout: 250 }] });
  assert.deepEqual(j.hooks.PreToolUse, [{ matcher: "AskUserQuestion", hooks: [{ type: "command", command, timeout: 250 }] }]);
  for (const line of OTHERS.split("\n").filter((l) => /their_hook|"Stop"|"permissions"|"model"/.test(l))) assert.ok(s.read().includes(line), line);
  assert.equal(fs.readFileSync(F, "utf8"), fs.readFileSync(path.join(HUB, "hook/claude.sh"), "utf8"));
  const before = s.read(); install(s.at); assert.equal(s.read(), before, "twice is once");
  uninstall(s.at); assert.equal(s.read(), OTHERS); assert.equal(status(s.at), "off");
});

test("from nothing, from an empty file's object, and back", (t) => {
  for (const text of ["{}", "{}\n", '{ "a": 1 }', '{"a":1,"hooks":{"PreToolUse":[{"matcher":"Bash","hooks":[]}]}}', '{\n\t"a": [1, 2]\n}\n']) {
    const s = setup(t, text);
    install(s.at); assert.equal(status(s.at), "on", text);
    for (const e of ["PermissionRequest", "PreToolUse"]) assert.equal(ours(s.json(), e).length, 1);
    uninstall(s.at); assert.equal(s.read(), text);
  }
  const s = setup(t, null);
  assert.equal(status(s.at), "off"); install(s.at); assert.equal(status(s.at), "on"); assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  uninstall(s.at); assert.deepEqual(s.json(), {});
  const e = setup(t, "  \n"); install(e.at); assert.equal(status(e.at), "on");
});

test("what others wrote since stays, also inside our own group", (t) => {
  const s = setup(t, OTHERS); install(s.at);
  const j = s.json(); j.new = true; j.hooks.PreToolUse[0].hooks.push({ type: "command", command: "theirs" });
  fs.writeFileSync(s.file, JSON.stringify(j));
  uninstall(s.at);
  assert.equal(s.json().new, true);
  assert.deepEqual(s.json().hooks.PreToolUse, [{ matcher: "AskUserQuestion", hooks: [{ type: "command", command: "theirs" }] }]);
  assert.ok(!s.read().includes("agent-remote"));
});

test("a file that cannot be understood is left alone", (t) => {
  for (const text of ['{ "a": 1, }', "// hi\n{}", "[]", '{"hooks": []}', '{"hooks": {"PreToolUse": {}}}', "null"]) {
    const s = setup(t, text);
    assert.equal(status(s.at), "unreadable", text);
    assert.throws(() => install(s.at), /settings/); assert.throws(() => uninstall(s.at), /settings/);
    assert.equal(s.read(), text);
    assert.equal(fs.existsSync(s.file + ".before-agent-remote"), false);
  }
});

test("partly there, or hooks switched off", (t) => {
  const s = setup(t, OTHERS); install(s.at);
  const j = s.json(); delete j.hooks.PreToolUse; fs.writeFileSync(s.file, JSON.stringify(j, null, 2));
  assert.equal(status(s.at), "partly");
  install(s.at); assert.equal(status(s.at), "on");
  fs.writeFileSync(s.file, JSON.stringify({ ...s.json(), disableAllHooks: true }));
  assert.equal(status(s.at), "hooks-disabled");
  const moved = setup(t, OTHERS); install({ ...moved.at, dir: "/old/place" + path.basename(moved.dir), source: null });
  assert.equal(status(moved.at), "partly", "the hook of another folder");
  install(moved.at); assert.equal(status(moved.at), "on"); assert.equal(ours(moved.json(), "PreToolUse").length, 1);
});

test("a copy of the first state, links and modes kept", (t) => {
  const s = setup(t, OTHERS), real = path.join(path.dirname(s.file), "real.json");
  fs.renameSync(s.file, real); fs.symlinkSync("real.json", s.file); fs.chmodSync(real, 0o640);
  install(s.at);
  assert.ok(fs.lstatSync(s.file).isSymbolicLink()); assert.equal(fs.statSync(real).mode & 0o777, 0o640);
  const copy = s.file + ".before-agent-remote";
  assert.equal(fs.readFileSync(copy, "utf8"), OTHERS); assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  fs.writeFileSync(s.file, s.read().replace("opus", "haiku")); uninstall(s.at); install(s.at);
  assert.equal(fs.readFileSync(copy, "utf8"), OTHERS);
});

test("a change made between reading and writing is not lost", (t) => {
  const s = setup(t, OTHERS); let n = 0;
  install({ ...s.at, beforeWrite: () => { if (n++ === 0) fs.writeFileSync(s.file, OTHERS.replace("opus", "haiku")); } });
  assert.equal(s.json().model, "haiku"); assert.equal(status(s.at), "on"); assert.equal(n, 2);
  const b = setup(t, OTHERS); let k = 0;
  assert.throws(() => install({ ...b.at, beforeWrite: () => fs.writeFileSync(b.file, OTHERS.replace("opus", `m${k++}`)) }), /again/);
  assert.ok(!b.read().includes("agent-remote"));
});

test("what will be added can be shown first, and where the file is", (t) => {
  const s = setup(t, OTHERS), p = preview(s.at);
  assert.equal(p.file, s.file); assert.match(p.text, /PermissionRequest/); assert.match(p.text, /AskUserQuestion/); assert.match(p.text, /claude\.sh/);
  assert.equal(s.read(), OTHERS);
  assert.equal(settingsFile({ HOME: "/h" }), "/h/.claude/settings.json");
  assert.equal(settingsFile({ HOME: "/h", CLAUDE_CONFIG_DIR: "/c" }), "/c/settings.json");
});

test("a folder with a quote in its name", (t) => {
  const s = setup(t, "{}"), dir = path.join(path.dirname(s.dir), "it's $HOME"); fs.mkdirSync(dir);
  install({ ...s.at, dir });
  assert.match(s.json().hooks.PreToolUse[0].hooks[0].command, /it'\\''s \$HOME/);
});

test("with the remote control on there are more, and going back takes exactly these", (t) => {
  for (const text of [OTHERS, "{}", '{"permissions":{"deny":["x"]}}', '{"permissions":{"allow":[]},"b":1}']) {
    const s = setup(t, text), on = { ...s.at, dir: path.join(path.dirname(s.dir), "agent-remote"), remote: true }; fs.mkdirSync(on.dir);
    install(on); assert.equal(status(on), "on", text); assert.equal(status({ ...on, remote: false }), "partly");
    const { hooks, permissions } = s.json(), of = (e) => hooks[e].at(-1); assert.ok(permissions.allow.at(-1).endsWith("/agent-remote/photos/**)"));
    assert.deepEqual(["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "Notification", "SessionEnd"].map((e) => [of(e).matcher, of(e).hooks.map((h) => [h.command.match(/claude\.sh'( event| listen)/)[1], h.timeout, h.asyncRewake])]), [
      ["", [[" event", 5, undefined], [" listen", 43200, true]]], ["", [[" event", 5, undefined], [" listen", 43200, true]]], ["", [[" event", 5, undefined]]], ["", [[" event", 5, undefined]]], ["idle_prompt", [[" event", 5, undefined]]], ["", [[" event", 3, undefined]]]]);
    const before = s.read(); install(on); assert.equal(s.read(), before);
    install({ ...on, remote: false }); assert.equal(status({ ...on, remote: false }), "on"); assert.ok(!s.read().includes("listen") && !s.read().includes("photos"));
    install(on); uninstall(on); assert.equal(JSON.stringify(s.json()), JSON.stringify({ ...JSON.parse(text), ...(text.includes('"allow":[]') && { permissions: undefined }) }));
    if (!text.includes('"allow":[]')) assert.equal(s.read(), text);
  }
});
test("left out, the hub's own setting tells whether the remote is on", (t) => {
  const s = setup(t, "{}"); fs.mkdirSync(s.dir); fs.writeFileSync(path.join(s.dir, "settings.json"), '{"remote":true}'); assert.match(preview(s.at).text, /SessionStart/); install(s.at); assert.equal(status(s.at), "on"); assert.ok(s.json().hooks.Stop);
  const h = process.env.HOME; process.env.HOME = path.dirname(s.dir); t.after(() => { process.env.HOME = h; }); assert.match(preview(s.at).text, /"Read\(~\/h\/photos\/\*\*\)"/);
});
test("permissions that are not as expected: left alone", (t) => { for (const text of ['{"permissions":[]}', '{"permissions":{"allow":"x"}}']) { const s = setup(t, text); assert.throws(() => install({ ...s.at, remote: true }), /settings/); assert.equal(s.read(), text); } });

test("lines with an older time limit are not the right ones, and switching on again renews them", (t) => {
  const dir = folder(t), file = path.join(path.dirname(dir), "settings.json"), at = { file, dir, remote: true };
  install(at); assert.equal(status(at), "on");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll('"timeout": 250', '"timeout": 130')); assert.equal(status(at), "partly");
  install(at); assert.equal(status(at), "on"); assert.ok(!fs.readFileSync(file, "utf8").includes("130"));
});

test("which of our lines are not right, and how", (t) => {
  const dir = folder(t), file = path.join(path.dirname(dir), "settings.json"), at = { file, dir, remote: true };
  install(at); assert.deepEqual(differences(at), []);
  const j = JSON.parse(fs.readFileSync(file, "utf8")); j.hooks.PermissionRequest[0].hooks[0].timeout = 130; j.hooks.Other = j.hooks.Stop; delete j.hooks.Stop; delete j.permissions; fs.writeFileSync(file, JSON.stringify(j));
  assert.deepEqual(differences(at), [{ event: "PermissionRequest", what: "time", from: 130, to: 250 }, { event: "Stop", what: "missing" }, { event: "Other", what: "more" }, { event: "permissions.allow", what: "missing" }]);
  fs.writeFileSync(file, "{"); assert.deepEqual(differences(at), []);
});
