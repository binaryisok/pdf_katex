import { PDFDocument } from "pdf-lib";
import { MAX_PAGES } from "../src/limits.js";
import { test, type TestContext } from "node:test";
import { once } from "node:events";
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Jobs } from "../src/jobs.js";
import { routes } from "../src/routes.js";
import { app } from "../src/app.js";
import { render } from "../src/browser.js";

const backend = JSON.parse(readFileSync("contracts/export.json", "utf8"));
const shared = JSON.parse(readFileSync("contracts/shared.json", "utf8"));
async function fixture(t: TestContext, jobs: Jobs) {
  const secret = randomUUID();
  const key = randomUUID();
  const server = app(jobs.state, jobs.renderCounts)
    .use("/v1/renders", routes(jobs, key, secret))
    .listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await jobs.drain();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/v1/renders";
  const authorization = "Bearer " + key;
  function sign(
    method: string,
    path: string,
    body = "",
    ts = String(Math.floor(Date.now() / 1000)),
  ) {
    const nonce = randomUUID();
    return {
      "x-timestamp": ts,
      "x-nonce": nonce,
      "x-signature": createHmac("sha256", secret)
        .update([method, path, ts, nonce, body].join("\n"))
        .digest("hex"),
    };
  }
  function post(body: string, type = "application/json", auth = authorization) {
    return fetch(base, {
      method: "POST",
      headers: {
        ...sign("POST", "/v1/renders", body),
        authorization: auth,
        "content-type": type,
      },
      body,
    });
  }
  function get(id: string, accept = "application/json") {
    return fetch(base + "/" + id, {
      headers: { ...sign("GET", "/v1/renders/" + id), authorization, accept },
    });
  }
  return {
    sign,
    authorization,
    post,
    get,
    base,
    create: (html: string) => post(JSON.stringify({ html })),
  };
}
async function checkError(response: Response, status: number) {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), [...shared.error.required].sort());
  assert(shared.error.properties.code.enum.includes(body.code));
  assert.equal(typeof body.message, "string");
  assert.deepEqual(body.details, {});
  assert(body.request_id);
  assert.equal(response.headers.get("x-request-id"), body.request_id);
}
test("authenticated render, poll, PDF and cache replay", async (t) => {
  const jobs = new Jobs(render);
  const { get, create } = await fixture(t, jobs);
  const html = "<p>Solve $x^2=4$</p>";
  const response = await create(html);
  assert.equal(response.status, backend.accepted);
  const job = await response.json();
  assert.deepEqual(Object.keys(job).sort(), [...shared.job.required].sort());
  assert.equal(job.id.length, shared.job.properties.id.minLength);
  assert.equal(job.kind, "render");
  assert.equal(backend.id.format, "uuid");
  assert.match(job.id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  assert(backend.statuses.includes(job.status));
  assert.equal(backend.location, "#/components/headers/Location");
  assert(shared.job.properties.status.enum.includes(job.status));
  assert.equal(response.headers.get("location"), "/v1/renders/" + job.id);
  const { pdf } = await jobs.submit(html);
  const complete = await get(job.id);
  assert.equal(complete.status, 200);
  assert.deepEqual(await complete.json(), { ...job, status: "succeeded" });
  const download = await get(job.id, "application/pdf");
  assert.equal(download.headers.get("content-type"), "application/pdf");
  assert(pdf.equals(Buffer.from(await download.arrayBuffer())));
  assert.equal((await (await create(html)).json()).id, job.id);
});
test("request errors match backend envelope", async (t) => {
  const { post, base, get, create } = await fixture(t, new Jobs(render));
  await checkError(await fetch(base + "/" + randomUUID()), 401);
  await checkError(await post("{", "application/json", randomUUID()), 401);
  await checkError(await post("{}", "text/plain"), 415);
  for (const body of ["{", "{}", '{"html":3}', '{"html":"x","extra":0}'])
    await checkError(await post(body), 400);
  await checkError(await create(" "), 400);
  await checkError(await create("é".repeat(16385)), 413);
  await checkError(await create("x".repeat(210000)), 400);
  await checkError(await get("bad"), 400);
  await checkError(await get(randomUUID()), 404);
});
test("capacity, queue pressure, failure polling and retry", async (t) => {
  const task = Promise.withResolvers<Buffer>();
  const jobs = new Jobs(() => task.promise, 100, 10000, 1, 2);
  const { create, get, base } = await fixture(t, jobs);
  const first = await (await create("a")).json();
  await create("b");
  const queued = await (await create("c")).json();
  assert.equal(queued.status, "queued");
  assert.deepEqual(await (await fetch(new URL("/health", base))).json(), {
    pool: { ready: true, active: 2, queued: 1, capacity: 2 },
  });
  const rejected = await create("d");
  await checkError(rejected, 429);
  assert.equal(rejected.headers.get("retry-after"), "1");
  assert.equal(jobs.state().queued, 1);
  assert.equal((await (await create("a")).json()).id, first.id);
  task.reject(Error("Render timeout"));
  const result = await (await get(first.id)).json();
  assert.equal(result.status, "failed");
  assert.equal(result.failure, "Render timeout");
  assert.notEqual((await (await create("a")).json()).id, first.id);
});
test("expired queue entries and evicted PDFs", async () => {
  for (const capacity of [0, 1.5, 9, NaN])
    assert.throws(() => new Jobs(render, 1, 1, 1, capacity));
  const gate = Promise.withResolvers<Buffer>();
  const jobs = new Jobs(
    async (input) => (input === "a" ? gate.promise : Buffer.from(input)),
    1,
    10,
  );
  const a = jobs.enqueue("a");
  const b = jobs.enqueue("b");
  await assert.rejects(jobs.submit("b"), /Queue timeout/);
  assert.equal(jobs.lookup(b.id)?.status, "failed");
  gate.resolve(Buffer.from("a"));
  await jobs.submit("a");
  await jobs.submit("b");
  assert.equal(jobs.lookup(a.id), undefined);
});

test("wrong bearer key rejects valid input before scheduling", async (t) => {
  const jobs = new Jobs(render);
  const { post } = await fixture(t, jobs);
  const response = await post(
    JSON.stringify({ html: "$x$" }),
    "application/json",
    "Bearer " + randomUUID(),
  );
  await checkError(response, backend.unauthorized);
  assert.equal(response.status, 401);
  assert.equal(jobs.cacheStats().cacheRequests, 0);
});

test("request IDs cover health, auth errors and completed renders", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const jobs = new Jobs(async (input) => {
    if (input === "fail") throw Error("Render timeout");
    return Buffer.from("pdf");
  });
  const { base, authorization, sign } = await fixture(t, jobs);
  const headers = { "x-request-id": "caller-42" };
  for (const path of ["/health", "/unknown", "/v1/renders"]) {
    const response = await fetch(new URL(path, base), { headers });
    assert.equal(response.headers.get("x-request-id"), "caller-42");
    if (path === "/v1/renders") await checkError(response, 401);
  }
  for (const [html, id] of [
    ["ok", "first"],
    ["ok", "cached"],
    ["fail", "second"],
  ] as const) {
    const response = await fetch(base, {
      method: "POST",
      headers: {
        ...sign("POST", "/v1/renders", JSON.stringify({ html })),
        authorization,
        "content-type": "application/json",
        "x-request-id": id,
      },
      body: JSON.stringify({ html }),
    });
    assert.equal(response.status, 202);
    assert.equal(response.headers.get("x-request-id"), id);
  }
  await jobs.drain();
  const records = log.mock.calls.map(({ arguments: args }) =>
    JSON.parse(args[0]),
  );
  assert.deepEqual(
    records.map((r) => r.request_id),
    ["first", "second"],
  );
  for (const record of records) {
    assert.equal(record.event, "render");
    assert(Number.isFinite(record.duration_ms) && record.duration_ms >= 0);
  }
});

test("backend signatures bind exact bytes, target, method and freshness", async (t) => {
  const jobs = new Jobs(async () => Buffer.from("pdf"));
  const { base, authorization, sign } = await fixture(t, jobs);
  const path = "/v1/renders",
    body = ' { "html": "π" }';
  const send = (headers: Record<string, string>) =>
    fetch(base, {
      method: "POST",
      body,
      headers: {
        authorization,
        "content-type": "application/json",
        ...headers,
      },
    });
  for (const headers of [
    {},
    sign("GET", path, body),
    sign("POST", path + "?a", body),
    sign("POST", path, body.trim()),
    sign("POST", path, body, "1000000000"),
  ])
    await checkError(await send(headers), 401);
  assert.equal(jobs.cacheStats().cacheRequests, 0);
  const signed = sign("POST", path, body);
  const res = await send(signed);
  assert.equal(res.status, 202);
  await checkError(await send(signed), 401);
  await checkError(
    await fetch(base + "/" + (await res.json()).id, {
      headers: { authorization },
    }),
    401,
  );
});

test("readiness and metrics follow queue, deduplication, failures and drain", async (t) => {
  const gate = Promise.withResolvers<Buffer>();
  const jobs = new Jobs(async (input) => {
    if (input === "bad") throw Error("private");
    return gate.promise;
  });
  const { base } = await fixture(t, jobs);
  const read = (path: string) => fetch(new URL(path, base));
  const first = jobs.submit("private");
  const duplicate = jobs.submit("private");
  const failure = assert.rejects(jobs.submit("bad"), /private/);
  try {
    const ready = await read("/ready");
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), {
      pool: { active: 1, queued: 1, capacity: 1, ready: true },
    });
    const metrics = await read("/metrics");
    assert.match(metrics.headers.get("content-type")!, /^text\/plain/);
    const busy = await metrics.text();
    assert.match(busy, /^pdf_render_queue_depth 1$/m);
    assert.match(busy, /^pdf_render_active 1$/m);
    assert.match(busy, /^pdf_render_capacity 1$/m);
    assert.doesNotMatch(busy, /private/);
  } finally {
    gate.resolve(Buffer.from("pdf"));
  }
  await Promise.all([first, duplicate, failure]);
  await jobs.submit("private");
  await jobs.drain();
  const stopped = await read("/ready");
  assert.equal(stopped.status, 503);
  assert.deepEqual(await stopped.json(), { pool: jobs.state() });
  const idle = await (await read("/metrics")).text();
  assert.match(idle, /^pdf_render_queue_depth 0$/m);
  assert.match(idle, /^pdf_renders_total\{status="succeeded"\} 1$/m);
  assert.match(idle, /^pdf_renders_total\{status="failed"\} 1$/m);
});
test("signed backend worksheet and optional choices", async (t) => {
  const { post } = await fixture(
    t,
    new Jobs(async (input) => Buffer.from(input)),
  );
  const sheet = {
    topic: "Quadratics",
    questions: [{ prompt: "Solve x² = 4.", answer: "±2" }],
  };
  const first = await post(JSON.stringify(sheet));
  assert.equal(first.status, 202);
  assert.equal(
    (await (await post(JSON.stringify({ worksheet: sheet }))).json()).id,
    (await first.json()).id,
  );
  for (const options of [["only"], [1, 2], null])
    await checkError(
      await post(
        JSON.stringify({
          ...sheet,
          questions: [{ prompt: "Choose", options }],
        }),
      ),
      400,
    );
});
test("signed status and cancellation stop queued and active jobs without poisoning retries", async (t) => {
  const hold = Promise.withResolvers<Buffer>();
  const calls: AbortSignal[] = [];
  const jobs = new Jobs(async (input, { signal }) => {
    calls.push(signal);
    return calls.length === 1 ? hold.promise : Buffer.from(input);
  });
  t.after(() => hold.resolve(Buffer.from("late")));
  const { get, create, base, sign, authorization } = await fixture(t, jobs);
  const cancel = (id: string) =>
    fetch(base + "/" + id, {
      method: "DELETE",
      headers: { authorization, ...sign("DELETE", "/v1/renders/" + id) },
    });
  const active = await (await create("first")).json();
  const queued = await (await create("second")).json();
  try {
    await checkError(
      await fetch(base + "/" + active.id, {
        method: "DELETE",
        headers: { authorization },
      }),
      401,
    );
    await checkError(await cancel("bad"), 400);
    await checkError(await cancel(randomUUID()), 404);
    for (const job of [queued, active]) {
      assert.deepEqual(await (await get(job.id + "/status")).json(), job);
      const expected = { ...job, status: "canceled" };
      assert(backend.statuses.includes(expected.status));
      for (let i = 0; i < 2; i++)
        assert.deepEqual(await (await cancel(job.id)).json(), expected);
      assert.deepEqual(
        await (await get(job.id, "application/pdf")).json(),
        expected,
      );
    }
    assert(calls[0].aborted);
    assert.equal(jobs.state().queued, 0);
    assert.equal(jobs.state().active, 1);
    const retry = await (await create("first")).json();
    assert.notEqual(retry.id, active.id);
    hold.resolve(Buffer.from("late"));
    assert.equal((await jobs.submit("first")).pdf.toString(), "first");
    assert.equal(calls.length, 2);
    await checkError(await cancel(retry.id), 409);
    assert.equal(
      (await (await get(retry.id + "/status", "application/pdf")).json())
        .status,
      "succeeded",
    );
  } finally {
    hold.resolve(Buffer.from("late"));
  }
});

test("concurrent signed renders enforce slot, queue and PDF page limits", async (t) => {
  const k = 2,
    waiting = 3;
  const gate = Promise.withResolvers<void>();
  let active = 0,
    peak = 0;
  const jobs = new Jobs(
    async (input, options) => {
      peak = Math.max(peak, ++active);
      try {
        await gate.promise;
        return await render(input, options);
      } finally {
        active--;
      }
    },
    undefined,
    undefined,
    waiting,
    k,
  );
  const { create } = await fixture(t, jobs);
  const inputs = [1, 2, 3, MAX_PAGES, MAX_PAGES + 1].map(
    (n) =>
      "<section>" +
      Array.from(
        { length: n },
        (_, i) => `<h2>Page ${i + 1}</h2><p>$x^2$</p>`,
      ).join("") +
      "</section>",
  );
  const start = performance.now();
  try {
    const accepted = await Promise.all(inputs.map(create));
    const states = await Promise.all(
      accepted.map(async (r) => {
        assert.equal(r.status, 202);
        return (await r.json()).status;
      }),
    );
    assert.equal(states.filter((s) => s === "queued").length, waiting);
    assert.deepEqual(jobs.state(), {
      ready: true,
      capacity: k,
      active: k,
      queued: waiting,
    });
    await checkError(await create("overflow"), 429);
  } finally {
    gate.resolve();
  }
  const timings: number[] = [];
  await Promise.all(
    inputs.map(async (input, i) => {
      const result = jobs.submit(input);
      if (i === inputs.length - 1)
        return assert.rejects(result, /Page limit exceeded/);
      const { pdf } = await result;
      timings.push(Math.round(performance.now() - start));
      const pages = (await PDFDocument.load(pdf)).getPageCount();
      assert(pages <= MAX_PAGES);
      assert.equal(pages, i === 3 ? MAX_PAGES : i + 1);
    }),
  );
  assert.equal(peak, k);
  assert.deepEqual(jobs.renderCounts(), { succeeded: 4, failed: 1 });
  assert.deepEqual(jobs.state(), {
    ready: true,
    capacity: k,
    active: 0,
    queued: 0,
  });
  console.log({ peak, waiting, timings });
});

test("invalid worksheets fail before admission with actionable errors", async (t) => {
  const jobs = new Jobs(async (input) => Buffer.from(input));
  const { post } = await fixture(t, jobs);
  const sheet = (prompt: unknown) =>
    JSON.stringify({ worksheet: { topic: "T", questions: [{ prompt }] } });
  for (const [body, message] of [
    [sheet(null), "nonblank"],
    [sheet("é".repeat(16384)), "32 KiB"],
    [sheet("&".repeat(6600)), "32 KiB"],
    [sheet("a".repeat(210000)), "200 KiB"],
    [
      sheet("nested").replace(
        '"nested"',
        "[".repeat(20000) + "0" + "]".repeat(20000),
      ),
      "nesting",
    ],
    [sheet("bad").slice(0, -1), "Malformed"],
  ]) {
    const response = await post(body);
    await checkError(response.clone(), 400);
    assert.match((await response.json()).message, new RegExp(message));
  }
  assert.equal(jobs.cacheStats().cacheRequests, 0);
  const valid = {
    topic: '[[[[[[["{',
    questions: [{ prompt: "ok", options: ["A", "B"] }],
  };
  assert.equal((await post(JSON.stringify({ worksheet: valid }))).status, 202);
});
