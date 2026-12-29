import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const base = new URL(process.argv[2]);
assert(process.env.AUTH_KEY?.trim());
const auth = { Authorization: "Bearer " + process.env.AUTH_KEY };
const signal = AbortSignal.timeout(35000);
const request = (path, options) => {
  if (options?.headers?.Authorization) {
    const ts = String(Math.floor(Date.now() / 1000)),
      nonce = randomUUID();
    options.headers = {
      ...options.headers,
      "x-timestamp": ts,
      "x-nonce": nonce,
      "x-signature": createHmac("sha256", process.env.PDF_HMAC_SECRET)
        .update(
          [options.method ?? "GET", path, ts, nonce, options.body ?? ""].join(
            "\n",
          ),
        )
        .digest("hex"),
    };
  }
  return fetch(new URL(path, base), { signal, redirect: "error", ...options });
};
async function health(status = 200) {
  const res = await request("/health");
  assert.equal(res.status, status);
  return (await res.json()).pool;
}
const before = await health();
assert.equal((await request("/ready")).status, 200);
assert.equal((await request("/live")).status, 200);
assert.match(
  await (await request("/metrics")).text(),
  /^pdf_render_queue_depth \d+$/m,
);
assert(before.ready && before.capacity >= 1 && before.browserRestarts >= 0);
assert.equal((await request("/v1/renders", { method: "POST" })).status, 401);
const nonce = randomUUID();
async function submit(html, status = 202) {
  const res = await request("/v1/renders", {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ html }),
  });
  assert.equal(res.status, status);
  const job = await res.json();
  if (status === 202)
    assert.equal(res.headers.get("location"), "/v1/renders/" + job.id);
  return job;
}
const html = "<p>" + nonce + " Solve $x^2=9$.</p>";
const job = await submit(html);
const path = "/v1/renders/" + job.id;
for (;;) {
  const res = await request(path, { headers: auth });
  assert.equal(res.status, 200);
  const result = await res.json();
  if (result.status === "succeeded") break;
  assert(["running", "queued"].includes(result.status));
  await sleep(100);
}
const pdf = await request(path, {
  headers: { ...auth, Accept: "application/pdf" },
});
assert.equal(pdf.headers.get("content-type"), "application/pdf");
assert.equal(
  Buffer.from(await pdf.arrayBuffer())
    .subarray(0, 5)
    .toString(),
  "%PDF-",
);
assert.equal((await submit(html)).id, job.id);
const after = await health();
assert(
  after.cacheHits > before.cacheHits &&
    after.cacheHitRatio > 0 &&
    after.cacheHitRatio <= 1,
);
if (process.argv[3] === "--ci-drain") {
  assert.equal(
    base.hostname,
    execFileSync(
      "docker",
      [
        "inspect",
        "-f",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
        "probe",
      ],
      { encoding: "utf8" },
    ).trim(),
  );
  assert.equal((await submit("<br>".repeat(8000) + nonce)).status, "running");
  execFileSync("docker", ["kill", "--signal=TERM", "probe"]);
  const draining = await health(503);
  assert(!draining.ready && draining.active === 1);
  await submit(html, 503);
  assert.equal(
    execFileSync("docker", ["wait", "probe"], {
      timeout: 35000,
      encoding: "utf8",
    }).trim(),
    "0",
  );
}
console.log("PDF smoke passed");
