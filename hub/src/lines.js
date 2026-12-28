// @ts-check
// JSON messages on a stream, one a line.
import { StringDecoder } from "node:string_decoder";
import { MAX_EVENT } from "./protocol.js";

/** Calls back for every object; what is no JSON is passed over. @param {import("node:stream").Duplex} from @param {(message: any) => void} on */
export function lines(from, on) {
  const decoder = new StringDecoder("utf8");   // a character may come in two pieces
  let buf = "";
  from.on("data", (d) => {
    buf += decoder.write(d);
    for (let nl; (nl = buf.indexOf("\n")) >= 0;) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m && typeof m === "object") on(m);
    }
    if (buf.length > MAX_EVENT) from.destroy();
  });
}
