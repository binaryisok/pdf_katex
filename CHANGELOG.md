# Changelog

## v1.0.0 — 2026-12-29

First operational release for website_backend.

- Render sanitized question HTML and offline KaTeX with Chromium.
- Submit, poll and download PDFs through the authenticated, provisional
  `/v1/renders` API. Identical requests share work and cached results.
- Bound admission, render time and browser memory. Verify Chrome at boot.
- Promote the tested GHCR image by digest and smoke test the version tag.

- Added queue deadline checks at dispatch, browser recovery and cache
  counters on GET /health, and bounded shutdown on SIGTERM and SIGINT.
- Recorded the [100-question benchmark](docs/load.md) and verified
  timeout and memory failure recovery with pathological input.
- Added a container init process, readiness and shutdown smoke tests,
  SHA-tagged GHCR publishing, Kubernetes manifests and an
  [operations guide](docs/runbook.md).
- Job IDs remain process-local. Drain before replacing a replica.
- Added physics numerical, chemistry MCQ and maths mixed worksheet
  templates with a keyed answer page, running header and footer, and
  PDF golden tests. CI installs Liberation Sans to match the image.
- Added one JSON render report per Chromium render with outcome, pages,
  bytes, duration, page-cap hit and request ID.
