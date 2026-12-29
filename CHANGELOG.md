# Changelog

## 2026-12-29 · M4 and M5

- Added queue deadline checks at dispatch, browser recovery and cache
  counters on GET /health, and bounded shutdown on SIGTERM and SIGINT.
- Recorded the [100-question benchmark](docs/load.md) and verified
  timeout and memory failure recovery with pathological input.
- Added a container init process, readiness and shutdown smoke tests,
  SHA-tagged GHCR publishing, Kubernetes manifests and an
  [operations guide](docs/runbook.md).
- Job IDs remain process-local. Drain before replacing a replica.
