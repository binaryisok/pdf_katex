# pdf_katex

Prints backend worksheets and question HTML as A4 PDFs with offline KaTeX. Called only by website_backend. Source: TotalEducationn/pdf_katex (read-only).

Stack: Node 22 / Express / puppeteer-core

See AGENTS.md for the rules agents follow here, and docs/plan.md for the milestone plan.

## Local operation

Use Node 22.18+ on Linux with Chromium, procps, poppler-utils and
fonts-liberation (for PDF tests). Run
`npm install --no-audit --no-fund` and `npm run check`. Supply nonblank
`AUTH_KEY` and `PDF_HMAC_SECRET` through the environment and run `npm start` after building.
`PORT` defaults to 3000 and `CHROME_PATH` to /usr/bin/chromium.
The process prints a probe PDF in memory before opening GET /health.
Run containers with a hard memory cap and support for the Chrome sandbox.
Only isolated CI runs should set CHROME_NO_SANDBOX=1.

## Internal job API

Create one `new Jobs(render)` per process using src/jobs.ts and src/browser.ts.
`await jobs.submit(questionHtml)` returns a versioned SHA-256 id and a private
PDF buffer named `pdf`. Input is limited to 32 KiB. Use $...$ or \\(...\\)
for inline math and $$...$$ or \\[...\\] for display math within a text node.
Malformed math rejects the job. The queue holds eight waiting jobs for up
to ten seconds each. Each render has a 15 second deadline
and a 768 MiB Chromium PSS watchdog (RSS fallback). Identical pending jobs share work.
The process caches up to 16 MiB of PDF bytes. Call `await jobs.drain()`
to stop admission and wait for accepted work.

## Render HTTP API

Every submission, poll, cancellation and download requires `Authorization: Bearer <AUTH_KEY>`
and a fresh signature. Use TLS between hosts. Match the backend's
[sign function](https://github.com/binaryisok/website_backend/blob/04748d72ac981ce565800418688ba5472def0d27/src/clients/services.ts)
with no owner argument. Send these headers on every attempt, including retries.

- `X-Timestamp` is Unix time in seconds, within 60 seconds of the renderer.
- `X-Nonce` is a fresh lowercase UUID. Each process tracks up to 10,000
  nonces until their signed timestamps expire and rejects replays.
- `X-Signature` is lowercase hex HMAC-SHA256 keyed by `PDF_HMAC_SECRET`.
  Sign the uppercase method, original path including query, timestamp,
  nonce and exact body bytes, separated by single LF bytes. For GET and DELETE the
  empty body leaves a final LF. See [the signed smoke client](scripts/smoke.mjs).

### Worksheets

Fetch the backend job with `Accept: application/vnd.study.worksheet+json`.
Send its completed `result` object directly to `POST /v1/renders`, or wrap
it as the only field named `worksheet`. For example, this is a direct result.

```json
{
  "topic": "Quadratics",
  "questions": [
    { "prompt": "Solve $x^2=4$.", "answer": "$x=2$ or $x=-2$" },
    { "prompt": "Explain your reasoning." }
  ]
}
```

Use a nonblank topic and 1–50 questions with nonblank prompts. The backend
allows an optional string `answer`. The renderer also accepts an optional
`options` array of 2–26 nonblank strings per question, such as
`{"prompt":"Which is even?","options":["3","4"],"answer":"B"}`.
This extension belongs only in the render request. All supplied text must
be nonblank. HTML is printed literally. KaTeX delimiters still work.
Unknown fields are rejected. The 32 KiB limit applies after escaping text
and generating markup. The same math limits apply to both input formats
(128 expressions, 1,024 UTF-16 units each). Invalid worksheets, JSON deeper
than five levels and request bodies over 200 KiB return 400. The body limit
applies before parsing for both formats. Jobs fail before Chromium starts if
the sanitized body including expanded math exceeds 2,000,000 UTF-8 bytes.

The renderer keeps each question with its lettered options when it fits,
leaves working space and starts the answer key on a fresh page. The key
preserves question numbers and skips missing answers. **Omit all answers
for a student copy.** The renderer never infers correct choices.

Every worksheet page carries "JEE Practice" at the top left and
"Page N of M" at the bottom left, including answer-key pages. Body text
and labels use Arial, which resolves to Liberation Sans in the image.
templates/ holds three exam samples: physics numerical response,
chemistry single correct option and maths mixed. Each prints its
questions on page 1 and a keyed answer page 2.

### Routes

- POST /v1/renders accepts uncompressed UTF-8 application/json (200 KiB body, 32 KiB markup). Supply a worksheet as above or a single HTML field, for
  example `{"html":"<p>Solve $x^2=9$.</p>"}`. It returns 202, a Location header
  and a JSON object with a UUID `id`, `kind` of `render` and `status`.
  Identical generated or supplied HTML returns the same job while pending or cached.
- GET /v1/renders/{id} returns 200 with the current job. Status is
  `queued`, `running`, `succeeded`, `failed` or `canceled`. Failed jobs include a safe
  `failure` message. Resubmit to retry. Once successful, request the same
  URL with `Accept: application/pdf` to download the bytes.
- GET /v1/renders/{id}/status always returns JSON, even with a PDF Accept header.
- DELETE /v1/renders/{id} cancels queued or running work and returns 200
  with `status` set to `canceled`. Repeating it returns the same status.
  Succeeded and failed jobs return 409. Cancellation affects **all callers
  sharing the ID**. The queue position is freed immediately. Active slots
  remain occupied through Chromium cleanup. Resubmission gets a new ID.
- Invalid input returns 400, invalid credentials 401, missing jobs 404,
  oversized raw HTML 413 and unsupported media 415. When all slots and eight
  queue positions are occupied, new distinct jobs receive 429 with
  `Retry-After: 1`. Wait at least one second before retrying. During drain,
  submissions receive 503. Jobs exceeding 50 A4 pages or 16 MiB fail
  asynchronously. The renderer never returns a truncated document.
  Results are local to the process. Use sticky routing. Restart or LRU
  eviction invalidates IDs. The last 256 failures and 256 cancellations are retained separately.

The in-memory cache expires PDFs and IDs older than `RETENTION_DAYS`
(1–90, default 90) at read time and on daily sweeps. Cache hits preserve
creation time. Copies downloaded elsewhere require their own retention policy.

### Deployment and monitoring

Map backend `PDF_AUTH_KEY` to renderer `AUTH_KEY` and provide the same
`PDF_HMAC_SECRET` to both processes. Startup fails if either key is missing.
**Before upgrading the Compose lane**, provide the signing secret to the
renderer and ensure `pdf_gateway` forwards all three signing headers with
the original target and body. The gateway at backend revision `71c5d77`
strips these headers. Alternatively route the backend directly to the
private renderer. Verify the complete backend path before promoting.

For Kubernetes, use [deploy/renderer.yaml](deploy/renderer.yaml) with a
tested GHCR SHA substituted for `RELEASE_SHA`. Provision the `pdf-katex`
Secret with both keys in the target namespace. The ClusterIP serves port
3000. Keep one replica with Recreate because jobs, cache and replay
protection are local. Pause submissions and finish downloads before an
upgrade. Expect downtime. Follow the [runbook](docs/runbook.md) for
apply, signed smoke and rollback commands. The Docker image still uses
`/health`.

Keep the following unauthenticated endpoints on a private network.

- `GET /ready` and `GET /health` return JSON `pool` with `ready`, `active`,
  `queued`, `capacity`, browser restarts and cache statistics. After the
  startup print succeeds they return 200, including under load so existing
  jobs remain reachable. They return 503 during drain or a pool stall.
- `GET /live` reports the same pool, including `live`. It stays healthy
  during normal drain. A render holding a slot for 30 seconds, including
  cleanup, makes the pool unhealthy. Kubernetes uses this endpoint for
  startup and liveness and `/ready` for traffic.
- `GET /metrics` exposes Prometheus counters `pdf_renders_total` by
  `status` (succeeded or failed) and gauges `pdf_render_queue_depth`,
  `pdf_render_active` and `pdf_render_capacity`. Counters reset on restart
  and count actual renderer calls, excluding the startup probe, cache hits,
  coalesced duplicates, cancellations and work that never started.

Each renderer call writes one JSON line to stdout. Cache hits and
coalesced duplicates do not render and write no line. A shared render
carries the request ID of the submission that started it.

```json
{"event":"render","request_id":"caller-42","outcome":"succeeded","pages":2,"bytes":31874,"duration_ms":612,"page_cap_hit":false}
```

`outcome` is `succeeded`, `failed` or `canceled`. `pages` and `bytes`
describe what Chromium printed and are `null` when printing never
finished. Printing stops at 51 pages, so a page-cap failure reports
`pages: 51` with `page_cap_hit: true` and returns no PDF. `request_id` is
`null` only for internal calls that bypass HTTP. The line never contains
HTML, PDF bytes or headers. test/report.test.ts pins the keys.

`POOL_SIZE` controls concurrency (1 through 8, default 1).
Allow memory for each concurrent browser and worker plus Node and the cache.
The watchdog samples Chromium memory. Use a container limit for hard enforcement.

### Contract status

[Backend OpenAPI](https://raw.githubusercontent.com/binaryisok/website_backend/main/openapi.json)
defines the worksheet result. The render input, kind, failure message, download
negotiation and service key semantics are provisional pending backend publication.
`contracts/shared.json` captures the shared fields and worksheet result from backend revision
`71c5d778447ef4c597633be532191583492e71ec`. CI compares them with main and
flags newly published render routes for reconciliation. To inspect a proposed
update run `node contracts/check.mjs openapi.json --print`.

See the [load baseline](docs/load.md) and [runbook](docs/runbook.md)
for health counters, sizing, GHCR releases, deployment and recovery.

The [backend YAML contract](https://github.com/binaryisok/website_backend/blob/b5a73b11d3200ca798a41da1c6a2c15e7809a26a/contracts/openapi.contract.yaml)
defines public `POST /pdf/exports` only for PDF creation. CI runs
`node contracts/export.mjs path/to/openapi.contract.yaml` against backend
main. The route tests reuse the pinned acceptance and unauthorized statuses,
Location header, job ID format and status vocabulary in `contracts/export.json`.
A new render path fails the drift check for review. Public JWTs, request
schemas and full Job responses do not describe the internal service.
