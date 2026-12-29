import { execFileSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Jobs } from "../src/jobs.js";
import { render } from "../src/browser.js";

test(
  "100 distinct questions through two Chromium slots",
  { timeout: 300000 },
  async () => {
    // Production verifies Chromium before admitting any concurrent requests.
    const probe = await render("$x^2$");
    assert.equal(probe.toString("ascii", 0, 5), "%PDF-");
    const latency: number[] = [],
      memory: number[] = [];
    let calls = 0;
    const jobs = new Jobs(
      async (input) => {
        calls++;
        let peak = 0;
        const pdf = await render(input, {
          onSample: (kb) => {
            peak = Math.max(kb, peak);
          },
        });
        assert(peak > 0);
        memory.push(peak / 1024);
        return pdf;
      },
      undefined,
      undefined,
      undefined,
      2,
    );
    let index = 0;
    async function client() {
      while (index < 100) {
        const n = ++index;
        const input = `<p>Question ${n}. Evaluate $x^2 + ${n}$ for $x=3$.</p>`;
        const start = performance.now();
        const [first, replay] = await Promise.all([
          jobs.submit(input),
          jobs.submit(input),
        ]);
        latency.push(performance.now() - start);
        assert.equal(first.pdf.toString("ascii", 0, 5), "%PDF-");
        assert(first.pdf.equals(replay.pdf));
        assert(jobs.state().active <= 2);
      }
    }
    const start = performance.now();
    await Promise.all(Array.from({ length: jobs.state().capacity }, client));
    function summary(values: number[]) {
      values.sort((a, b) => a - b);
      return {
        mean: values.reduce((a, b) => a + b) / values.length,
        p50: values[49],
        p95: values[94],
        max: values[99],
      };
    }
    console.log(
      JSON.stringify({
        seconds: (performance.now() - start) / 1000,
        latencyMs: summary(latency),
        peakMiB: summary(memory),
      }),
    );
    assert.equal(calls, 100);
    assert.equal(jobs.state().active, 0);
  },
);

test("one worksheet containing 100 numbered math questions", async () => {
  const labels = Array.from(
    { length: 100 },
    (_, i) => "Q" + String(i + 1).padStart(3, "0"),
  );
  const html =
    "<p>Algebra paper</p>" +
    labels.map((label, i) => `<p>${label} Solve $x^2=${i + 1}$.</p>`).join("");
  const input = await render(html);
  const pages = execFileSync("pdftotext", ["-", "-"], {
    input,
    encoding: "utf8",
  }).split("\f");
  assert.equal(pages.pop(), "");
  assert.equal(pages.length, 5);
  assert.deepEqual(
    pages.flatMap((page) => page.match(/Q\d{3}/g) ?? []),
    labels,
  );
});
