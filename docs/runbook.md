# Operating pdf_katex

## Chrome dependency and startup

The image includes Chromium, its sandbox, fonts and procps. For a Linux
host install these alongside Node 22.18+ and set `CHROME_PATH` if Chrome
is outside `/usr/bin/chromium`. puppeteer-core uses that executable.
Run as a non-root user with writable temporary and home directories.
Supply nonblank `AUTH_KEY` and `PDF_HMAC_SECRET`. Before listening the service renders a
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
enabled. Provision Secret `pdf-katex` keys `AUTH_KEY` (backend `PDF_AUTH_KEY`)
and `PDF_HMAC_SECRET` from the backend's secret manager. Synchronize
clocks and verify the proxy preserves X-Timestamp, X-Nonce, X-Signature,
Authorization, the original path and the exact body. See the
[deployment prerequisites](../README.md#deployment-and-monitoring). The manifest runs one replica because jobs are local.
Recreate causes brief downtime. Pause submissions and drain before upgrades.

From the checked-out release commit with kubectl targeting staging:

```sh
sha=$(git rev-parse HEAD)
sed "s/RELEASE_SHA/$sha/" deploy/renderer.yaml | kubectl apply -f -
kubectl rollout status deployment/pdf-katex --timeout=120s
kubectl port-forward service/pdf-katex 13000:3000
```

In another terminal with AUTH_KEY and PDF_HMAC_SECRET injected, run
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

## Container isolation and escape hatches

Before rollout, verify the CNI enforces NetworkPolicy and check
`kubectl get pods -l app=website-backend --show-labels` in the renderer
namespace. The policy permits new connections only to those pods on any
port. Replies to incoming requests work without an egress rule. Rendering
needs no DNS or internet access. Check overlapping policies with
`kubectl get networkpolicy -o yaml` because allows are additive. If the
backend moves, update the label and test together. For another namespace,
add a namespaceSelector alongside podSelector in the **same** peer.
Reapply the previous policy separately during rollback.

- If Chromium fails at boot with namespace or sandbox errors, move to
  nodes whose RuntimeDefault profile and kernel allow unprivileged user
  namespaces. The setuid helper cannot elevate with this deployment.
  Keep ALL capabilities dropped and seccomp enabled. Roll back if the
  staging smoke fails. Never enable privileged mode or SYS_ADMIN.
- On a disposable Linux Docker host, `bash scripts/container-test.sh`
  runs the PDF and drain checks on an internal bridge with Docker's
  default seccomp filter. It sets CHROME_NO_SANDBOX=1 because Docker
  can block namespace creation. Keep this override confined to isolated
  CI with synthetic inputs. Run the staging smoke above to verify the
  actual cluster profile with Chromium sandboxing enabled.
- HOME points to /tmp for profiles, cache and crash reports. If it fills,
  inspect `kubectl exec deploy/pdf-katex -- df -h /tmp`. Drain and
  replace the pod to clear it. Increase the Memory emptyDir size and
  container memory budget together if needed. Keep the root read-only.
- Refresh both Node digests together and update CHROMIUM_VERSION for
  both Debian packages when security updates land. If apt retires a
  pin, select an available patched Bookworm version and rerun CI.
  Redeploy a previously tested image by SHA for immediate recovery.

## Render retention

Set RETENTION_DAYS to a whole number from 1 to 90 (default 90).
Each replica purges PDFs and their job IDs every 24 hours from startup.
Reads also expire entries older than the window. Hits never extend it.
Each sweep and each on-access deletion logs only the expiredRenders count.
PDFs live entirely in memory. There are no render files to unlink or retry,
and the purge leaves Chromium's temporary profiles alone.
