# pdf_katex

Renders question HTML with inline KaTeX to PDF. Called only by website_backend. Source: TotalEducationn/pdf_katex (read-only).

Stack: Node 22 / Express / puppeteer-core

See AGENTS.md for the rules agents follow here, and docs/plan.md for the milestone plan.

## Local operation

Use Node 22.18+ on Linux with Chromium, procps and poppler-utils (for PDF tests). Run
`npm install --no-audit --no-fund` and `npm run check`. Supply a nonblank
`AUTH_KEY` through the environment and run `npm start` after building.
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

Use `Authorization: Bearer <AUTH_KEY>` for both routes. The service treats the
key as an opaque secret. Use TLS between hosts.

- POST /v1/renders accepts application/json with exactly one field, for
  example `{"html":"<p>Solve $x^2=9$.</p>"}`. It returns 202, a Location header
  and a JSON object with a UUID `id`, `kind` of `render` and `status`.
  Identical HTML returns the same job while pending or cached.
- GET /v1/renders/{id} returns 200 with the current job. Status is
  `queued`, `running`, `succeeded` or `failed`. Failed jobs include a safe
  `failure` message. Resubmit to retry. Once successful, request the same
  URL with `Accept: application/pdf` to download the bytes.
- Invalid input returns 400, invalid credentials 401, missing jobs 404,
  oversized input 413, unsupported media 415 and saturation 503.
  Results are local to the process. Use sticky routing. Restart or LRU
  eviction invalidates IDs. Only the last 256 failures are retained.

GET /health is public and returns `pool` with `ready`, `active`, `queued` and
`capacity`. POOL_SIZE controls concurrency (1 through 8, default 1).
Allow memory for each concurrent browser and worker plus Node and the cache.
The watchdog samples Chromium memory. Use a container limit for hard enforcement.

### Contract status

[Backend OpenAPI](https://raw.githubusercontent.com/binaryisok/website_backend/main/openapi.json)
defines worksheet jobs only. The render input, kind, failure message, download
negotiation and service key semantics are provisional pending backend publication.
`contracts/shared.json` captures the shared fields from backend revision
`a9da1aba080e432e8949b57d437400679dc58535`. CI compares them with main and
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
