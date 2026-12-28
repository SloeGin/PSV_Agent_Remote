// The hook that listens outlives its hub.
import test from "node:test";
import { bare, event, withRemote, woken } from "./hooks.js";
import { until } from "./hubs.js";

test("the hub is killed and starts again: the listener comes back, and a message that waits arrives once", async (t) => {
  const { vita, dir, c, start } = await withRemote(t), h = bare(t, dir, event("SessionStart")); await until("known", () => vita.sessions.s?.status);
  c.kill("SIGKILL"); await c.done; await vita.send("s", { id: "m1", kind: "text", text: "still there?" }); await start(); await until("woken", () => h.code !== null, 9000); woken(h, "still there?");
});
