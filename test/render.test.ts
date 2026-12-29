import { test } from "node:test";
import assert from "node:assert/strict";
import { documentHtml } from "../src/document.js";
import { render, BrowserStats } from "../src/browser.js";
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

test("pathological pagination expires queued work, trips watchdog and recovers", async () => {
  const pathological = "<br>".repeat(8192);
  const lifecycle = new BrowserStats();
  let peak = 0;
  const jobs = new Jobs(
    (input) =>
      render(input, {
        lifecycle,
        memoryKB: input === pathological ? 65536 : 786432,
        onSample: (kb) => {
          peak = Math.max(peak, kb);
        },
      }),
    undefined,
    25,
  );
  const first = assert.rejects(
    jobs.submit(pathological),
    /Browser memory limit/,
  );
  const waiting = jobs.enqueue("waiting");
  await Promise.all([
    first,
    assert.rejects(jobs.submit("waiting"), /Queue timeout/),
  ]);
  assert.equal(jobs.lookup(waiting.id)?.failure, "Queue timeout");
  assert(peak > 65536);
  assert.equal(jobs.state().queued, 0);
  await jobs.submit("ok");
  assert.equal(lifecycle.restarts, 1);
  await jobs.submit("ok");
  assert.deepEqual(jobs.cacheStats(), {
    cacheRequests: 5,
    cacheHits: 1,
    cacheHitRatio: 0.2,
  });
});

test("completed Chrome render is reused byte for byte", async () => {
  let calls = 0;
  const jobs = new Jobs((input) => {
    calls++;
    return render(input);
  });
  const first = await jobs.submit("$x+1$");
  const second = await jobs.submit("$x+1$");
  assert.equal(calls, 1);
  assert.deepEqual(jobs.cacheStats(), {
    cacheHits: 1,
    cacheRequests: 2,
    cacheHitRatio: 0.5,
  });
  assert.deepEqual(second, first);
});

test(
  "deadline kills stalled pagination and frees the slot for queued work",
  { timeout: 25000 },
  async (t) => {
    const { default: puppeteer } = await import("puppeteer-core");
    const launch = puppeteer.launch.bind(puppeteer);
    let pid: number | undefined;
    // Freeze real Chrome at print time so even fast hosts exceed the deadline.
    t.mock.method(
      puppeteer,
      "launch",
      async (options: Parameters<typeof launch>[0]) => {
        const browser = await launch(options);
        const newPage = browser.newPage.bind(browser);
        t.mock.method(browser, "newPage", async () => {
          const page = await newPage();
          const pdf = page.pdf.bind(page);
          t.mock.method(page, "pdf", (opts: Parameters<typeof pdf>[0]) => {
            pid = browser.process()!.pid!;
            process.kill(pid, "SIGSTOP");
            return pdf(opts);
          });
          return page;
        });
        return browser;
      },
      { times: 1 },
    );
    const pathological = "<br>".repeat(4096);
    const ceiling = 4000;
    const jobs = new Jobs((input) =>
      render(input, input === pathological ? { timeout: ceiling } : {}),
    );
    const start = performance.now();
    const failed = assert.rejects(jobs.submit(pathological), /Render timeout/);
    const recovery = jobs.submit("$x$");
    await failed;
    const elapsed = performance.now() - start;
    assert(elapsed >= ceiling - 10 && elapsed < ceiling + 2000);
    assert(pid);
    assert.throws(() => process.kill(pid!, 0), { code: "ESRCH" });
    assert.equal((await recovery).pdf.subarray(0, 5).toString(), "%PDF-");
    assert.equal(jobs.state().active, 0);
  },
);

test("overlong documents fail without caching a partial PDF", async () => {
  const jobs = new Jobs(render);
  const input = "<br>".repeat(8000);
  const job = jobs.enqueue(input);
  await assert.rejects(jobs.submit(input), /Page limit exceeded/);
  assert.deepEqual(jobs.lookup(job.id, true), {
    id: job.id,
    kind: "render",
    status: "failed",
    failure: "Page limit exceeded",
  });
});
test("cancel interrupts Chromium and releases the slot", async () => {
  const controller = new AbortController();
  await assert.rejects(
    render("test", {
      signal: controller.signal,
      onSample: () => controller.abort(Error("Canceled")),
    }),
    /Canceled/,
  );
});
test("pool detects stuck render cleanup until the slot is released", async () => {
  const task = Promise.withResolvers<Buffer>();
  const jobs = new Jobs(() => task.promise);
  const job = jobs.enqueue("held");
  assert(jobs.live());
  jobs.cancel(job.id);
  assert(!jobs.live(performance.now() + 30000));
  task.resolve(Buffer.from("discard"));
  await jobs.drain();
  assert(jobs.live(performance.now() + 30000));
});
