# Operating pdf_katex

Start with POOL_SIZE=1 and 1536 MiB. Budget at least 1 GiB per slot
(768 MiB sampled browser cap, 96 MiB worker old space plus overhead)
and 512 MiB shared headroom. Load test before increasing to 2–8.
Enforce a container memory limit. See [measurements](load.md).

## Stuck Chrome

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

Health counters reset on process start. browserRestarts counts replacement
launches after a post-launch render failure. Normal fresh launches are free
of this count. cacheHitRatio is cacheHits divided by cacheRequests (zero
initially). All valid open-pool lookups count, including pending duplicates
and saturated misses. The boot probe bypasses the cache.
