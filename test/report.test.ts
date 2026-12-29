import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { render } from "../src/browser.js";
import { Jobs } from "../src/jobs.js";
import { MAX_PAGES } from "../src/limits.js";

const KEYS = [
  "bytes",
  "duration_ms",
  "event",
  "outcome",
  "page_cap_hit",
  "pages",
  "request_id",
];
function reports(log: { mock: { calls: { arguments: unknown[] }[] } }) {
  return log.mock.calls
    .map(({ arguments: [line] }) => JSON.parse(String(line)))
    .filter((r) => r.event === "render");
}
function checkShape(r: Record<string, unknown>) {
  assert.deepEqual(Object.keys(r).sort(), KEYS);
  assert.equal(typeof r.outcome, "string");
  assert(r.request_id === null || typeof r.request_id === "string");
  for (const key of ["pages", "bytes"])
    assert(r[key] === null || Number.isInteger(r[key]), key);
  assert(Number.isInteger(r.duration_ms) && Number(r.duration_ms) >= 0);
  assert.equal(typeof r.page_cap_hit, "boolean");
}
const pages = (n: number) =>
  "<section>" +
  Array.from({ length: n }, (_, i) => `<h2>Page ${i + 1}</h2>`).join("") +
  "</section>";

test("Chromium renders log pages, bytes, duration and page-cap hits", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const jobs = new Jobs(render, undefined, undefined, undefined, 2);
  const two = jobs.enqueue(pages(2), "req-two");
  jobs.enqueue(pages(MAX_PAGES + 1), "req-cap");
  const { pdf } = await jobs.submit(pages(2));
  await jobs.drain();
  // The shared submission and later cache hit do not print again.
  assert.equal(jobs.lookup(two.id)?.status, "succeeded");
  const records = reports(log);
  records.forEach(checkShape);
  const byId = Object.fromEntries(records.map((r) => [r.request_id, r]));
  assert.equal(records.length, 2);
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 2);
  assert.deepEqual(
    { ...byId["req-two"], duration_ms: 0 },
    {
      event: "render",
      request_id: "req-two",
      outcome: "succeeded",
      pages: 2,
      bytes: pdf.length,
      duration_ms: 0,
      page_cap_hit: false,
    },
  );
  assert(byId["req-two"].duration_ms > 0);
  const cap = byId["req-cap"];
  assert.equal(cap.outcome, "failed");
  assert.equal(cap.page_cap_hit, true);
  assert.equal(cap.pages, MAX_PAGES + 1);
  assert(cap.bytes > 0);
});

test("every render outcome logs exactly one line with the same keys", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const gate = Promise.withResolvers<void>();
  const jobs = new Jobs(async (input, { signal, report }) => {
    if (input === "cap") {
      report.pages = MAX_PAGES + 1;
      throw Error("Page limit exceeded");
    }
    if (input === "fail") throw Error("Render timeout");
    if (input === "slow") {
      await gate.promise;
      signal.throwIfAborted();
    }
    return Buffer.from("%PDF-" + input);
  });
  const slow = jobs.enqueue("slow", "req-cancel");
  for (const [input, id] of [
    ["fail", "req-fail"],
    ["cap", "req-cap"],
    ["ok", undefined],
  ] as const)
    jobs.enqueue(input, id);
  await Promise.resolve();
  jobs.cancel(slow.id);
  gate.resolve();
  await jobs.drain();
  const records = reports(log);
  records.forEach(checkShape);
  assert.deepEqual(
    records.map(({ request_id, outcome, pages, bytes, page_cap_hit }) => ({
      request_id,
      outcome,
      pages,
      bytes,
      page_cap_hit,
    })),
    [
      {
        request_id: "req-cancel",
        outcome: "canceled",
        pages: null,
        bytes: null,
        page_cap_hit: false,
      },
      {
        request_id: "req-fail",
        outcome: "failed",
        pages: null,
        bytes: null,
        page_cap_hit: false,
      },
      {
        request_id: "req-cap",
        outcome: "failed",
        pages: MAX_PAGES + 1,
        bytes: null,
        page_cap_hit: true,
      },
      {
        request_id: null,
        outcome: "succeeded",
        pages: null,
        bytes: 7,
        page_cap_hit: false,
      },
    ],
  );
});
