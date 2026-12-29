// Loopback adapter keeps each autocannon connection occupied through PDF delivery.
import autocannon from "autocannon";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { Jobs } from "../dist/src/jobs.js";
import { render } from "../dist/src/browser.js";

await render("$x$");
const jobs = new Jobs(render, undefined, 30000, 20, 2);
let count = 0;
const times = [];
const server = createServer(async (_, res) => {
  const start = performance.now();
  res.once("finish", () => times.push(performance.now() - start));
  try {
    const { pdf } = await jobs.submit(
      `<p>Question ${++count}. Solve $x^2=${count}$.</p>`,
    );
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    res.writeHead(200, { "Content-Type": "application/pdf" }).end(pdf);
  } catch {
    res.writeHead(500).end();
  }
}).listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const result = await autocannon({
    url: "http://127.0.0.1:" + server.address().port,
    connections: 20,
    amount: 100,
    timeout: 50,
  });
  assert.equal(result.errors + result.non2xx, 0);
  assert.equal(times.length, 100);
  assert.equal(jobs.cacheStats().cacheHits, 0);
  console.log({
    seconds: result.duration,
    p95Ms: times.sort((a, b) => a - b)[94],
  });
} finally {
  server.close();
  await jobs.drain();
}
