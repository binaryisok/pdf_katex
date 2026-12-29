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
    let calls = 0;
    const jobs = new Jobs(
      async (input) => {
        calls++;
        return render(input);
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
        const [first, replay] = await Promise.all([
          jobs.submit(input),
          jobs.submit(input),
        ]);
        assert.equal(first.pdf.toString("ascii", 0, 5), "%PDF-");
        assert(first.pdf.equals(replay.pdf));
        assert(jobs.state().active <= 2);
      }
    }
    await Promise.all(Array.from({ length: jobs.state().capacity }, client));
    assert.equal(calls, 100);
    assert.equal(jobs.state().active, 0);
  },
);

test("one worksheet containing 100 numbered math questions", async () => {
  const html = Array.from(
    { length: 100 },
    (_, i) => `<p>${i + 1}. Solve $x^2=${i + 1}$.</p>`,
  ).join("");
  const pdf = await render(html);
  assert.equal(pdf.toString("ascii", 0, 5), "%PDF-");
  assert((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length > 1);
});
