# Chromium load baseline

2026-12-29, Linux VM, four logical CPUs, 7.8 GiB RAM, Node 22.23.3,
Debian Chromium 154.0.8037.57. Isolated run with CHROME_NO_SANDBOX=1.
Reproduce after npm ci with
`npm run build && node --test dist/test/load.test.js`.
The test prints JSON. Only use the sandbox override on isolated test hosts.

Two closed-loop clients used two slots after a separate boot probe.
100 distinct short algebra questions plus a simultaneous duplicate each
produced exactly 100 browser renders in 30.75 s (3.25 questions/s).
Every pair returned matching PDF bytes. A separate 100-question worksheet
also printed across multiple pages.

| Per distinct question | Mean | Median | p95 | Max |
| --- | ---: | ---: | ---: | ---: |
| Submit through both results (ms) | 613.4 | 607.0 | 696.4 | 729.8 |
| Peak sampled Chromium group (MiB) | 302.5 | 314.7 | 327.6 | 359.7 |

Nearest-rank percentiles. Latency includes worker, browser launch and teardown,
excluding HTTP. Samples at launch, every 150 ms, after layout and after PDF
sum process PSS with RSS fallback. Short spikes and Node memory are excluded.
Size for the configured limits, not these averages.

The regression in test/render.test.ts fills the entire 32 KiB input with
8,192 line breaks. A single slot forces the next question past a shortened
25 ms queue deadline. A 64 MiB test ceiling trips even at browser startup.
The test requires an above-limit sample, both distinct failure reasons,
a successful replacement and a cache hit. This proves enforcement with
reduced budgets, not that this input exhausts the production 768 MiB budget.

## Twenty concurrent clients

On 2026-12-29 the same VM and Chromium version completed 100 distinct
single-question PDFs in 32.18 s with **p95 of 7,181 ms** and zero errors
or cache hits. Reproduce after `npm ci` with
`npm run build && node scripts/load.mjs` using the browser environment above.

Autocannon keeps 20 HTTP connections open with one outstanding request each.
A loopback server submits directly to Jobs and replies with the PDF. The
nearest-rank p95 uses the 95th of 100 server timings from request receipt
through response finish, including queue wait, printing and browser cleanup.
The boot probe is excluded. Production POST latency measures acceptance only.

Two Chromium slots run concurrently. The benchmark allows 20 waiting jobs
and a 30 s queue deadline so the initial burst fits. Production defaults
to one slot, eight waiting jobs and a 10 s queue deadline. An equivalent
burst at default capacity can receive 503s.
