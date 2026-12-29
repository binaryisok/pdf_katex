# PDF renderer delivery and rollout

## Delivered API

The private renderer accepts signed requests from website_backend. See
[README](../README.md) for request examples, HMAC canonicalization and errors.
The backend OpenAPI worksheet media type on GET /v1/jobs/{id} supplies the
result schema. CI checks that schema in contracts/shared.json and checks
the backend YAML job conventions in contracts/export.json. Internal
render routes and per-question options remain renderer extensions.

| Request | Outcome |
| --- | --- |
| POST /v1/renders | 202 and Location for HTML or a worksheet result, direct or under worksheet |
| GET /v1/renders/{id}/status | JSON state, including safe failure text when applicable |
| GET /v1/renders/{id} | Same state or completed PDF with Accept application/pdf |
| DELETE /v1/renders/{id} | 200 canceled, including repeats, or 409 for completed success or failure |
| GET /ready and /health | 503 while draining or stalled |
| GET /live | 503 for a stalled pool, healthy during normal drain |
| GET /metrics | Prometheus outcomes and queue, active and capacity gauges |

Identical markup shares one UUID. Cancellation stops the shared job,
removes queued work or signals the active worker and browser, and prevents
late completion from populating the cache. Retries receive a fresh UUID.
Only the last 256 canceled and 256 failed records survive in memory.

## Operating limits

- Require AUTH_KEY and PDF_HMAC_SECRET. Reject replays and timestamps
  outside 60 seconds. Keep probes and metrics private.
- Accept 200 KiB uncompressed JSON and 32 KiB generated or supplied HTML.
  Print 1–50 questions, each optionally carrying 2–26 choices. Supplied
  answers form a separate numbered key. Remove answers for student copies.
- Reject JSON deeper than five containers, bodies over 200 KiB and invalid
  or oversized worksheets with 400. Raw HTML over 32 KiB within the body
  limit returns 413. Cap the sanitized body including typeset math at
  2,000,000 UTF-8 bytes in the worker before opening Chromium.
- Limit math to 128 expressions of up to 1,024 UTF-16 units each.
  Print offline with local fonts and scripts disabled. Reject output over
  50 A4 pages or 16 MiB.
- Use 1–8 slots, default one, and eight waiting positions with a 10 second
  deadline. Retry 429 after at least one second. Drain rejects new work
  with 503. Each render has 15 seconds and a 768 MiB browser watchdog.
  A slot held for 30 seconds fails liveness. Keep a hard container cap.
- The 16 MiB LRU can evict before RETENTION_DAYS (1–90, default 90).
  Daily purge and read-time checks use creation time. Restart loses jobs.

## Release gates

1. Run npm run check with Chromium, Poppler and Liberation fonts. Review
   changes to test/worksheet.golden.json and the physics, chemistry and
   maths goldens against their printed PDFs. Each records page membership
   and label positions in PDF points with 3 pt horizontal and 4 pt
   vertical tolerance. Without Liberation Sans, Arial falls back to other
   metrics and the goldens fail. Verify the 100-render test, cancellation
   races, manifest tests, backend drift checks and CI container smoke.
2. Promote only a green SHA. Supply both secrets and forward the exact
   signed path, body and headers. The backend Compose gateway inspected
   at 71c5d77 strips signature headers. Use direct private routing or
   correct the gateway before switching traffic.
3. Pause submissions and retrieve pending results. Follow the
   [runbook](runbook.md) to substitute the SHA in deploy/renderer.yaml.
   Keep one Recreate replica, 1536 MiB memory limit, sandbox support,
   writable temporary storage and 40 seconds for shutdown. Startup waits
   for a real PDF before listening. Check the ClusterIP and pool probes.
4. Run the signed smoke client. From staging, render a completed backend
   worksheet, poll and download both student and keyed variants. Cancel
   a separate job and check a retry. Monitor failures, queue depth and
   restarts. Roll back to the previous image and repeat smoke if any
   check fails. Resubmit lost jobs after rollback.

## Local measurements (2026-12-29)

The signed HTTP burst test admitted five distinct renders with two Chromium
slots and three waiting positions. The sixth submission returned 429. Peak
concurrency was two. Successful PDFs contained 1, 2, 3 and 50 pages, with
completion times of 1346, 1354, 1989 and 2033 ms in completion order from
burst start (including admission and the test barrier). The 51-page job
failed without returning a truncated file. Both slots and the queue emptied.

### Offline asset cache

Five distinct Chromium renders bypassing the PDF cache used 105 synchronous
asset reads at 6170166 (one CSS and 20 WOFF2 files per worker). With the
parent caching the embedded stylesheet, the same run used 21 reads on the
first render and zero on the next four, an 80% reduction. Cumulative time
inside those reads fell from 3.00 ms to 0.73 ms locally. These timings
measure Node file reads including decoding, not overall PDF latency or
physical disk I/O. The regression test checks counts without a time threshold.

After building, run `node --import ./scripts/measure-assets.mjs -e ""`
with the normal Chromium environment. The last read per thread reports
its cumulative count and milliseconds.

### Final local verification

At 1690373, `CHROME_NO_SANDBOX=1 npm run check` passed locally with
Node 22.23.3, Chromium 154, Poppler 25.03 and Liberation Sans. Lint,
formatting and TypeScript compilation passed. The suite passed 53 of 53
tests in 10 files with 0 failures, 0 cancellations, 0 skips and 0 todos.
CI run 52563555244 passed the same 53 tests on Node 22.24.0. CI run
52563550412 at d17c892 failed one test: the first Chromium render in
test/assets.test.ts hit the 15 second render timeout on a cold runner.
That commit only changed CI packages, and the next run passed unchanged.

| File | Tests |
| --- | ---: |
| test/app.test.ts | 3 |
| test/assets.test.ts | 1 |
| test/deployment.test.ts | 4 |
| test/document.test.ts | 5 |
| test/load.test.ts | 2 |
| test/render.test.ts | 11 |
| test/report.test.ts | 2 |
| test/retention.test.ts | 4 |
| test/routes.test.ts | 12 |
| test/worksheet.test.ts | 9 |
| Total | 53 |

The earlier load figures below come from two runs at 63291c1, when the
suite had 44 tests.

| Run | Test duration | 100 renders, two slots | Median | p95 | Max | Peak browser memory |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 50.08 s | 30.81 s | 609 ms | 695 ms | 753 ms | 333.37 MiB |
| 2 | 53.12 s | 34.43 s | 653 ms | 882 ms | 1077 ms | 357.32 MiB |

The load test submits each distinct question twice concurrently and verifies
100 browser calls for 200 submissions. Latencies include both responses
for each pair. Memory is the highest sampled value for one browser group.
