# PDF renderer delivery plan

## Current hardening work

1. Implemented bearer and HMAC verification against website_backend src/clients/services.ts. Before rollout supply PDF_HMAC_SECRET and forward all signature headers through pdf_gateway or route directly. The existing lane strips signatures.
2. Bounded HTML (32 KiB), body (200 KiB), Chromium slots (1–8), queue (8), and output (50 A4 pages, 16 MiB). Full queue returns 429 with Retry-After. Drain returns 503.
3. Daily purge and read-time expiry use creation time. Enforced a 90-day maximum and tested exact cutoff, idempotence and deletion counts.
4. GET /metrics reports actual render outcomes and pool gauges. GET /ready reports pool state and returns 503 during drain. Kubernetes probes use it.
5. README and runbook cover signing, retries, limits, retention, probes and deployment.

## Release verification

Run `npm run check` and the signed smoke client. CI verifies the shared
contract, hardened container, drain and image publication. Promote only
after green CI and an end-to-end signed backend submission, poll and download.
The current backend Compose gateway needs the forwarding change in item 1
and the renderer needs both secrets. Keep the prior image until then.

## Original milestones and file map

### M0 — service foundation

Ship Node 22, strict TypeScript, Express, locked dependencies, ESLint, Prettier,
build and full checks on every push and pull request. Run a non-root image
with Chromium and a health probe. Validate environment before listening.
Expose GET /health with pool state and capacity. Initially report unavailable
until the browser is wired in M1.
Files include package manifests, tool configs, .github/workflows/ci.yml,
Dockerfile, ignore files, .env.example, src/app.ts and src/main.ts.
Test missing and blank keys, invalid ports, health status and JSON shape,
unknown routes and process refusal. Build the image in CI.

### M1 — offline PDF engine

Implement src/document.ts and src/browser.ts. Accept bounded question markup,
allow only safe formatting, typeset inline and display math with local KaTeX
and embedded fonts. Disable page scripts and external requests. Use one fresh
Chromium per operation with a heap cap, process memory watchdog, wall deadline
and cleanup on failure. Boot must print a probe PDF before listening.
Test hostile HTML, malformed math, size boundaries, font embedding, real
Chromium PDF output, failed browser launch and resource limits.

### M2 — bounded scheduling and reuse

Implement src/jobs.ts and connect live state in src/main.ts. Use bounded FIFO
admission, queue expiration, single-flight rendering and a byte-bounded LRU
indexed by versioned SHA-256 of exact input. Keep results process-local.
Drain on shutdown. Test ordering, saturation, expiry, failure recovery,
duplicate work, eviction, isolation of returned bytes, health transitions,
shutdown and real end-to-end rendering. Exercise the service in its container
with a hard memory limit in CI.

### M3 — backend integration

Import a pinned backend-owned contract into contracts/ with provenance once
available. Implement src/routes.ts and src/auth.ts for the specified versioned
operation, constant-time credential verification and prescribed error mapping.
Test successful PDF response and all documented error cases against the
contract, including absent or wrong credentials, wrong media type, malformed
body, size, overload and timeout. Block release on contract drift.

### M4 — print quality and resilience

Extend src/document.ts and add test/fixtures and test/print.test.ts for long
JEE questions, tables, page breaks, Unicode and dense equations. Add supported
assets only under explicit backend rules. Test extracted text, page count,
visual baselines, network isolation, browser crashes and repeated workloads
under container limits. Record throughput and peak memory in docs/load.md.

### M5 — operational release

Add metrics in src/app.ts, docs/runbook.md and deployment examples with resource
budgets, readiness, shutdown, key rotation and rollback. Test redaction,
metrics cardinality, termination under load, cold start and backend staging
compatibility. Gate promotion on green CI and smoke results.

## Risks and mitigations

- Browser HTML can leak data. Sanitize before typesetting, deny network and
  keep the browser sandbox enabled by default. Isolate any restricted CI host
  requiring a sandbox override.
- Heap limits exclude native allocations. Monitor process memory and deploy
  with a hard container cap and conservative concurrency.
- Math expansion and missing glyphs can exhaust resources or distort output.
  Bound inputs and expansion and maintain representative print fixtures.
- Cache memory and stale output can grow. Bound bytes, version keys and clear
  on restart. Replicas may repeat work. Revisit shared storage only if needed.
- Track backend contract changes in CI. Review any new render route before release.

## Commit order

Run the full local suite before each implementation commit, push main and
check CI. Keep tests beside each milestone in test/.

1. docs: plan PDF service delivery
2. feat: bootstrap PDF service and CI (M0)
3. feat: render offline KaTeX PDFs with bounded Chromium (M1)
4. feat: schedule and reuse bounded PDF renders (M2)
5. feat: expose backend PDF contract (M3)
6. test: harden print fidelity and resource handling (M4)
7. chore: prepare monitored deployment and rollback (M5)
