// Draws the codes that test_scan.c reads, with the encoder that the office uses.
//   node make_qr.mjs <the office's app/renderer/vendor/qrcode/qrcode.js> > qr-codes.txt
import path from "node:path";
import { pathToFileURL } from "node:url";
const { qrcode } = await import(pathToFileURL(path.resolve(process.argv[2])));
const b64 = (n, c) => Buffer.alloc(n, c).toString("base64url");
const code = (b, f) => `AR1.${Buffer.from(JSON.stringify({ v: 1, id: "0123456789abcdef", s: b64(16, 7), k: b64(32, 9), b, ...(f && { f: b64(32, 5) }), n: "Studio 中", at: 1800000000 })).toString("base64url")}`;
const all = [
  code({ h: ["192.168.1.20"], p: 1883, t: 0 }),
  code({ h: ["192.168.1.20", "100.64.0.9"], p: 8883, t: 1, sn: "localhost", u: "agent-remote", w: "correct horse battery staple 42" }, true),
  code({ h: ["mqtt.home.example.org", "192.168.1.20", "100.64.0.9"], p: 8884, t: 2, u: "agent-remote", w: "correct horse battery staple 42", i: "vita-of-somebody", y: b64(32, 3) }),
  "https://example.org/menu",
];
for (const text of all) {
  const q = qrcode(0, "L"); q.addData(text, "Byte"); q.make(); const n = q.getModuleCount();
  let bits = ""; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) bits += q.isDark(y, x) ? "1" : "0";
  console.log(`${text}\n${n} ${bits}`);
}
