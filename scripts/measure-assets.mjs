// Run after npm run build with node --import ./scripts/measure-assets.mjs -e ""
// The preload also runs in every render worker.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { isMainThread, threadId } from "node:worker_threads";

const read = fs.readFileSync;
let reads = 0;
let elapsed = 0;
fs.readFileSync = function (path, ...args) {
  if (!/katex\.min\.css$|\.woff2$/.test(String(path)))
    return read.call(this, path, ...args);
  const start = performance.now();
  const result = read.call(this, path, ...args);
  elapsed += performance.now() - start;
  console.log(JSON.stringify({ threadId, reads: ++reads, readMs: elapsed }));
  return result;
};
syncBuiltinESMExports();
if (isMainThread) {
  const { render } = await import("../dist/src/browser.js");
  for (let i = 1; i <= 5; i++) {
    await render(`<p>Question ${i}: $x^${i}$</p>`);
    console.log("Rendered", i);
  }
}
