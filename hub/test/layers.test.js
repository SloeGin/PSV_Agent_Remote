// The remote layer (src/remote/) can be taken out whole: it uses nothing of the hub.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HUB } from "./hubs.js";

const src = path.join(HUB, "src"), layer = path.join(src, "remote") + path.sep;
const files = fs.readdirSync(src, { recursive: true }).map(String).filter((f) => /\.(js|d\.ts)$/.test(f)).map((f) => path.join(src, f));
const uses = (f) => [...fs.readFileSync(f, "utf8").matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']*)["']/g)].map((m) => path.resolve(path.dirname(f), m[1]));

test("the remote layer imports nothing from the hub around it, types included", () => {
  const inside = files.filter((f) => f.startsWith(layer));
  assert.ok(inside.length > 0);
  for (const f of inside) for (const to of uses(f)) assert.ok(to.startsWith(layer), `${path.relative(src, f)} uses ${path.relative(src, to)}`);
});

test("the hub uses the layer through its index alone, and its types", () => {
  const allowed = [path.join(layer, "index.js"), path.join(layer, "types.d.ts")];
  for (const f of files.filter((x) => !x.startsWith(layer))) for (const to of uses(f)) if (to.startsWith(layer)) assert.ok(allowed.includes(to), `${path.relative(src, f)} uses ${path.relative(src, to)}`);
});
