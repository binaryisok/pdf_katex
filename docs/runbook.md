# Operating pdf_katex

## Chrome dependency and startup

The image includes Chromium, its sandbox, fonts and procps. For a Linux
host install these alongside Node 22.18+ and set `CHROME_PATH` if Chrome
is outside `/usr/bin/chromium`. puppeteer-core uses that executable.
Run as a non-root user with writable temporary and home directories.
Supply a nonblank `AUTH_KEY`. Before listening the service renders a
probe PDF. If startup fails, check the executable and shared libraries
with `"${CHROME_PATH:-/usr/bin/chromium}" --version` as the service user,
then check sandbox permissions and memory limits. Reserve
`CHROME_NO_SANDBOX=1` for isolated CI.

## Pool sizing

Each active slot launches a fresh browser. Start with `POOL_SIZE=1` and 1536 MiB. Budget at least 1 GiB per slot
(768 MiB sampled browser cap, 96 MiB worker old space plus overhead)
and 512 MiB shared headroom. Load test before increasing to 2–8.
Enforce a container memory limit. See [measurements](load.md).

Increase by one slot when the queue stays busy at full capacity and
CPU and memory allow it. For two slots budget at least 2560 MiB.
Check peak memory and render latency under representative load.

## When a render hangs

1. Poll GET /health twice 15 seconds apart. Check pool.active against
   capacity, queued (maximum eight) and browserRestarts. Compare job status
   with the backend. A steady active count can also mean ongoing traffic.
2. Pause submissions. Waiting jobs expire after 10 s and active work has
   15 s. Inspect process age and group with
   `ps -eo pid,pgid,etime,rss,stat,comm` inside the affected container.
   Check cgroup memory.events and OOM exit status. Avoid logging HTML,
   PDFs, environment, request headers and command lines.
3. If jobs persist beyond 25 s without progress, terminate only the affected
   service instance with SIGTERM. Readiness becomes 503 and new submissions
   are refused during drain. Allow 35 s before forced container removal.
   The process has a 30 s shutdown watchdog. Replace the instance and verify
   readiness and the smoke test before resuming submissions.
4. Resubmit lost jobs from their original inputs. IDs and cache are local.
   Reduce pool size for memory pressure. For repeated crashes isolate the
   offending input and roll back if failures coincide with an image change.

## Check the cache hit ratio

With the service or port forward on localhost, run:

```sh
curl -fsS http://127.0.0.1:13000/health |
  jq '.pool | {cacheHits, cacheRequests, cacheHitRatio}'
```

Use port 3000 for a direct connection. A ratio of 0.75 means 75% hits.
For a time window divide the increase in hits by the increase in
requests on the same replica. Skip windows with no requests or a restart.
If reuse drops, check for restarts, changes in exact HTML and eviction
from the 16 MiB cache.

Health counters reset on process start. browserRestarts counts replacement
launches after a post-launch render failure. Normal fresh launches are free
of this count. cacheHitRatio is cacheHits divided by cacheRequests (zero
initially). All valid open-pool lookups count, including pending duplicates
and saturated misses. The boot probe bypasses the cache.

## Release and deploy

Each green main push publishes the smoke-tested Linux amd64 image to
GHCR as `ghcr.io/binaryisok/pdf_katex:sha-<full commit>`. Check the
Publish tested image step for the registry digest and record it with
the previous working SHA. Never promote a failed run.
After main CI succeeds, push the release tag on that exact commit.
The version tag workflow copies the SHA manifest, pulls the version
tag and runs the container tests. Verify matching digests and a successful
health response before publishing release notes with the digest.

Use a namespace restricted to the backend with encrypted transport,
GHCR pull credentials on the service account if private, and nodes that
support sandboxed Chromium (including Linux namespaces). Keep sandboxing
enabled. Provision Secret `pdf-katex` key `AUTH_KEY` from the backend's
secret manager. The manifest runs one replica because jobs are local.
Recreate causes brief downtime. Pause submissions and drain before upgrades.

From the checked-out release commit with kubectl targeting staging:

```sh
sha=$(git rev-parse HEAD)
sed "s/RELEASE_SHA/$sha/" deploy/renderer.yaml | kubectl apply -f -
kubectl rollout status deployment/pdf-katex --timeout=120s
kubectl port-forward service/pdf-katex 13000:3000
```

In another terminal with AUTH_KEY injected, run
`node scripts/smoke.mjs http://127.0.0.1:13000`. This creates a unique
job and verifies auth, polling, download and cache metrics. The destructive
drain check runs only in the disposable CI container. Confirm the staging
backend can submit and retrieve a worksheet before production promotion.
The render contract remains provisional. Repeat the rollout and smoke
with the same SHA in production.

For rollback pause submissions, run
`kubectl rollout undo deployment/pdf-katex`, wait for rollout and repeat
the smoke. If history is unavailable apply the prior release manifest
with its recorded SHA. For key rotation pause and drain, update the Secret
and backend credential together, run
`kubectl rollout restart deployment/pdf-katex`, check readiness and smoke
before resuming. Deployment rollback does not revert Secret values.
