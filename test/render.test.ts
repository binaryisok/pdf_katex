import { test } from "node:test";
import assert from "node:assert/strict";
import { documentHtml } from "../src/document.js";
import { render } from "../src/browser.js";
import { Jobs } from "../src/jobs.js";

test("offline sanitized math", () => {
  const html = documentHtml(
    '<script>alert(1)</script><img src="https://invalid"><p onclick="x">$x^2$ $$y$$</p>',
  );
  assert(!/alert|onclick|<img|url\(fonts/.test(html));
  assert(html.includes('class="katex-display"'));
  assert(html.includes("data:font/woff2"));
  assert.throws(() => documentHtml("$\\frac{$"), /Invalid math/);
  documentHtml("x".repeat(32768));
  assert.throws(() => documentHtml("x".repeat(32769)));
});
test("Chromium prints embedded math and enforces limits", async () => {
  const jobs = new Jobs(render);
  const { pdf } = await jobs.submit("<p>Find $x^2$</p>");
  assert.equal(pdf.toString("ascii", 0, 5), "%PDF-");
  assert(pdf.includes("/FontFile"));
  await assert.rejects(render("x", { timeout: 1 }), /timeout/);
  await assert.rejects(render("x", { memoryKB: 1 }), /memory limit/);
  await assert.rejects(render("x", { executablePath: "/nonexistent" }));
});
test("single flight, isolation, LRU and failure recovery", async () => {
  const calls: string[] = [];
  const jobs = new Jobs(async (input) => {
    calls.push(input);
    if (input === "fail") throw Error("failed");
    return Buffer.from(input);
  }, 2);
  const [a, b] = await Promise.all([jobs.submit("a"), jobs.submit("a")]);
  assert.equal(a.id, b.id);
  a.pdf.fill(0);
  assert.equal(b.pdf.toString(), "a");
  await jobs.submit("b");
  assert.equal((await jobs.submit("a")).pdf.toString(), "a");
  await jobs.submit("c");
  await assert.rejects(jobs.submit("fail"));
  await jobs.submit("b");
  assert.deepEqual(calls, ["a", "b", "c", "fail", "b"]);
});
test("bounded queue expires waiting jobs and drains", async () => {
  const task = Promise.withResolvers<Buffer>();
  const jobs = new Jobs(() => task.promise, 8, 30, 1);
  const first = jobs.submit("a");
  const second = jobs.submit("b");
  assert.deepEqual(jobs.state(), {
    ready: true,
    active: 1,
    queued: 1,
    capacity: 1,
  });
  await assert.rejects(jobs.submit("c"), /full/);
  await assert.rejects(second, /timeout/);
  const drain = jobs.drain();
  await assert.rejects(jobs.submit("d"), /Closed/);
  task.resolve(Buffer.from("a"));
  await Promise.all([first, drain]);
  assert.equal(jobs.state().active, 0);
});
test("waiting jobs run in submission order after failure", async () => {
  const order: string[] = [];
  const jobs = new Jobs(async (input) => {
    order.push(input);
    if (input === "first") throw Error("failed");
    return Buffer.from(input);
  });
  await Promise.all([
    assert.rejects(jobs.submit("first")),
    jobs.submit("second"),
    jobs.submit("third"),
  ]);
  assert.deepEqual(order, ["first", "second", "third"]);
});
