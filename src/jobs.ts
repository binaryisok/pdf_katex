import { MAX_HTML_BYTES, MAX_PAGES } from "./limits.js";
import type { RenderReport } from "./browser.js";
import { createHash, randomUUID } from "node:crypto";
export const DAY_MS = 86_400_000;
const MAX_RETENTION_DAYS = 90;
export function retentionDays(value = String(MAX_RETENTION_DAYS)) {
  const days = Number(value);
  if (!/^\d+$/.test(value) || days < 1 || days > MAX_RETENTION_DAYS)
    throw Error("Invalid RETENTION_DAYS");
  return days;
}

type Job = {
  controller: AbortController;
  work: Promise<Buffer>;
  input: string;
  requestId: string | undefined;
  id: string;
  resolve: (pdf: Buffer) => void;
  reject: (err: unknown) => void;
  expires: number;
  timer?: NodeJS.Timeout;
};

export class Jobs {
  private ids = new Map<string, string>();
  private failures = new Map<string, string>();
  private cache = new Map<string, { pdf: Buffer; createdAt: number }>();
  private bytes = 0;
  private pending = new Map<string, Job>();
  private canceled = new Set<string>();
  private running = new Map<Job, number>();
  private queue: Job[] = [];
  private hits = 0;
  private requests = 0;
  cacheStats = () => ({
    cacheHits: this.hits,
    cacheRequests: this.requests,
    cacheHitRatio: this.requests ? this.hits / this.requests : 0,
  });
  private succeeded = 0;
  private failed = 0;
  renderCounts = () => ({ succeeded: this.succeeded, failed: this.failed });
  private active = 0;
  private ready = true;
  constructor(
    private render: (
      input: string,
      options: { signal: AbortSignal; report: RenderReport },
    ) => Promise<Buffer>,
    private budget = 16 * 1024 * 1024,
    private wait = 10000,
    private limit = 8,
    private capacity = 1,
    private readonly days = retentionDays(),
  ) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 8)
      throw Error("Invalid POOL_SIZE");
  }
  private remove(id: string) {
    this.bytes -= this.cache.get(id)!.pdf.length;
    this.cache.delete(id);
    this.ids.delete(id);
  }
  private fresh(id: string) {
    const entry = this.cache.get(id);
    if (entry && entry.createdAt < Date.now() - this.days * DAY_MS) {
      this.remove(id);
      console.log(JSON.stringify({ expiredRenders: 1 }));
      return;
    }
    return entry;
  }
  purge() {
    const cutoff = Date.now() - this.days * DAY_MS;
    let expiredRenders = 0;
    for (const [id, entry] of this.cache) {
      if (entry.createdAt < cutoff) {
        this.remove(id);
        expiredRenders++;
      }
    }
    console.log(JSON.stringify({ expiredRenders }));
    return expiredRenders;
  }
  schedulePurge() {
    return setInterval(() => this.purge(), DAY_MS).unref();
  }
  // Allow another render deadline for process teardown before declaring a stall.
  live(now = performance.now()) {
    return [...this.running.values()].every((start) => now - start < 30000);
  }
  state = () => ({
    ready: this.ready,
    active: this.active,
    queued: this.queue.length,
    capacity: this.capacity,
  });
  cancel(uuid: string) {
    const current = this.lookup(uuid);
    if (!current || current.status === "canceled") return current;
    for (const [id, job] of this.pending) {
      if (this.ids.get(id) !== uuid) continue;
      this.canceled.add(uuid);
      if (this.canceled.size > 256)
        this.canceled.delete(this.canceled.values().next().value!);
      this.ids.delete(id);
      this.pending.delete(id);
      const index = this.queue.indexOf(job);
      const reason = Error("Canceled");
      if (index >= 0) {
        this.queue.splice(index, 1);
        clearTimeout(job.timer);
        job.reject(reason);
      }
      job.controller.abort(reason);
      return this.lookup(uuid);
    }
    throw Error("Already finished");
  }
  lookup(uuid: string, download = false) {
    if (this.canceled.has(uuid))
      return { id: uuid, kind: "render", status: "canceled" };
    const failure = this.failures.get(uuid);
    if (failure) return { id: uuid, kind: "render", status: "failed", failure };
    for (const [id, value] of this.ids) {
      if (value !== uuid) continue;
      const pdf = this.fresh(id)?.pdf;
      if (!pdf && !this.pending.has(id)) return;
      const status = pdf
        ? "succeeded"
        : this.queue.some((job) => job.id === id)
          ? "queued"
          : "running";
      return {
        id: uuid,
        kind: "render",
        status,
        ...(download && pdf ? { pdf: Buffer.from(pdf) } : {}),
      };
    }
  }
  private fail(id: string, error: unknown) {
    const uuid = this.ids.get(id)!;
    this.ids.delete(id);
    const message = error instanceof Error ? error.message : "";
    this.failures.set(
      uuid,
      [
        "Queue timeout",
        "Render timeout",
        "Browser memory limit",
        "Invalid math",
        "Math limit",
        "Expansion limit exceeded",
        "Page limit exceeded",
        "PDF too large",
      ].includes(message)
        ? message
        : "Render failed",
    );
    if (this.failures.size > 256)
      this.failures.delete(this.failures.keys().next().value!);
  }
  async submit(input: string) {
    const { id, work } = this.start(input);
    return { id, pdf: Buffer.from(await work) };
  }
  enqueue(input: string, requestId?: string) {
    const { id } = this.start(input, requestId);
    return this.lookup(this.ids.get(id)!)!;
  }
  private start(input: string, requestId?: string) {
    if (!this.ready) throw Error("Closed");
    if (
      !input.trim() ||
      Buffer.byteLength(input) > MAX_HTML_BYTES ||
      !input.isWellFormed()
    )
      throw Error("Invalid markup");
    const id = createHash("sha256")
      .update("pdf-v1\0")
      .update(input)
      .digest("hex");
    this.requests++;
    const cached = this.fresh(id);
    if (cached) {
      this.hits++;
      this.cache.delete(id);
      this.cache.set(id, cached);
      return { id, work: Promise.resolve(cached.pdf) };
    }
    let work = this.pending.get(id)?.work;
    if (!work) {
      if (this.active >= this.capacity && this.queue.length >= this.limit)
        throw Error("Queue full");
      const task = Promise.withResolvers<Buffer>();
      work = task.promise;
      this.ids.set(id, randomUUID());
      void work.catch(() => {}); // HTTP clients poll failures separately.

      const job: Job = {
        work,
        controller: new AbortController(),
        expires: performance.now() + this.wait,
        input,
        requestId,
        id,
        resolve: task.resolve,
        reject: task.reject,
      };
      this.pending.set(id, job);
      this.queue.push(job);
      job.timer = setTimeout(() => {
        this.queue.splice(this.queue.indexOf(job), 1);
        this.pending.delete(id);
        const error = Error("Queue timeout");
        this.fail(id, error);
        job.reject(error);
      }, this.wait);
      void this.next();
    }
    return { id, work };
  }
  // One JSON line per browser render. Cache hits and shared work do not render.
  private async renderJob({ input, requestId, controller: { signal } }: Job) {
    const start = performance.now();
    const report: RenderReport = {};
    let outcome = "failed",
      capHit = false;
    try {
      signal.throwIfAborted();
      const pdf = await this.render(input, { signal, report });
      report.bytes ??= pdf.length;
      outcome = "succeeded";
      return pdf;
    } catch (error) {
      if (signal.aborted) outcome = "canceled";
      else this.failed++;
      capHit =
        error instanceof Error && error.message === "Page limit exceeded";
      throw error;
    } finally {
      console.log(
        JSON.stringify({
          event: "render",
          request_id: requestId ?? null,
          outcome,
          pages: report.pages ?? null,
          bytes: report.bytes ?? null,
          duration_ms: Math.round(performance.now() - start),
          page_cap_hit: capHit || (report.pages ?? 0) > MAX_PAGES,
        }),
      );
    }
  }
  private async next() {
    if (this.active >= this.capacity) return;
    const job = this.queue.shift();
    if (!job) return;
    clearTimeout(job.timer);
    this.active++;
    this.running.set(job, performance.now());
    try {
      if (performance.now() >= job.expires) throw Error("Queue timeout");
      const pdf = await Promise.resolve().then(() => this.renderJob(job));
      job.controller.signal.throwIfAborted();
      this.succeeded++;
      if (pdf.length <= this.budget) {
        while (this.bytes + pdf.length > this.budget) {
          const oldest = this.cache.keys().next().value!;
          this.remove(oldest);
        }
        this.cache.set(job.id, {
          pdf: Buffer.from(pdf),
          createdAt: Date.now(),
        });
        this.bytes += pdf.length;
      } else this.fail(job.id, Error("PDF too large"));
      job.resolve(pdf);
    } catch (error) {
      if (!job.controller.signal.aborted) this.fail(job.id, error);
      job.reject(job.controller.signal.reason ?? error);
    } finally {
      this.running.delete(job);
      if (this.pending.get(job.id) === job) this.pending.delete(job.id);
      this.active--;
      void this.next();
    }
  }
  async drain() {
    this.ready = false;
    await Promise.allSettled(
      [...this.running.keys(), ...this.queue].map((job) => job.work),
    );
  }
}
