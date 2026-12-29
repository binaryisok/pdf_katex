import assert from "node:assert/strict";
import { test } from "node:test";
import { DAY_MS, Jobs, retentionDays } from "../src/jobs.js";

test("retention defaults to 90 days and requires positive whole days", () => {
  assert.equal(retentionDays(), 90);
  assert.equal(retentionDays("2"), 2);
  for (const value of ["", "0", "-1", "1.5", "NaN", "91", "1e9"])
    assert.throws(() => retentionDays(value), /RETENTION_DAYS/);
});

test("daily purge respects creation time, releases bytes and audits counts only", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] });
  const audit = t.mock.method(console, "log", () => {});
  const jobs = new Jobs(async (input) => Buffer.from(input), 6);
  const old = jobs.enqueue("old");
  await jobs.submit("old");
  t.mock.timers.tick(89 * DAY_MS + 1);
  const fresh = jobs.enqueue("new");
  await jobs.submit("new");
  t.mock.timers.tick(DAY_MS - 1);
  await jobs.submit("old");
  assert.equal(jobs.cacheStats().cacheHits, 1);
  const timer = jobs.schedulePurge();
  t.mock.timers.tick(DAY_MS);
  clearInterval(timer);
  jobs.purge();
  assert.deepEqual(
    audit.mock.calls
      .map((call) => call.arguments)
      .filter(([line]) => !String(line).includes('"event":"render"')),
    [['{"expiredRenders":1}'], ['{"expiredRenders":0}']],
  );
  assert.equal(jobs.lookup(old.id), undefined);
  const replacement = jobs.enqueue("old");
  assert.notEqual(replacement.id, old.id);
  await jobs.submit("old");
  const download = jobs.lookup(fresh.id, true);
  assert(download && "pdf" in download);
  assert.equal(download.pdf?.toString(), "new");
});

test("expired downloads and cache hits are blocked between sweeps", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.method(console, "log", () => {});
  const jobs = new Jobs(
    async (input) => Buffer.from(input),
    10,
    1000,
    8,
    1,
    retentionDays("2"),
  );
  const old = jobs.enqueue("a");
  await jobs.submit("a");
  await jobs.submit("b");
  t.mock.timers.tick(2 * DAY_MS + 1);
  assert.equal(jobs.lookup(old.id, true), undefined);
  await jobs.submit("b");
  assert.equal(jobs.cacheStats().cacheHits, 0);
});

test("purge removes only PDFs strictly older than 90 days and is idempotent", async (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  t.mock.method(console, "log", () => {});
  const jobs = new Jobs(async (input) => Buffer.from(input));
  const old = jobs.enqueue("old");
  await jobs.submit("old");
  t.mock.timers.tick(1);
  const boundary = jobs.enqueue("boundary");
  await jobs.submit("boundary");
  t.mock.timers.tick(90 * DAY_MS);
  assert.equal(jobs.purge(), 1);
  assert.equal(jobs.purge(), 0);
  assert.equal(jobs.lookup(old.id, true), undefined);
  assert.equal(jobs.lookup(boundary.id, true)?.status, "succeeded");
  t.mock.timers.tick(1);
  assert.equal(jobs.purge(), 1);
  assert.equal(jobs.lookup(boundary.id), undefined);
});
