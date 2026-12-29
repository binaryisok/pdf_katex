import { createHash, randomUUID } from "node:crypto";
type Job = {
  input: string;
  id: string;
  resolve: (pdf: Buffer) => void;
  reject: (err: unknown) => void;
  expires: number;
  timer?: NodeJS.Timeout;
};

export class Jobs {
  private ids = new Map<string, string>();
  private failures = new Map<string, string>();
  private cache = new Map<string, Buffer>();
  private bytes = 0;
  private pending = new Map<string, Promise<Buffer>>();
  private queue: Job[] = [];
  private hits = 0;
  private requests = 0;
  cacheStats = () => ({
    cacheHits: this.hits,
    cacheRequests: this.requests,
    cacheHitRatio: this.requests ? this.hits / this.requests : 0,
  });
  private active = 0;
  private ready = true;
  constructor(
    private render: (input: string) => Promise<Buffer>,
    private budget = 16 * 1024 * 1024,
    private wait = 10000,
    private limit = 8,
    private capacity = 1,
  ) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 8)
      throw Error("Invalid POOL_SIZE");
  }
  state = () => ({
    ready: this.ready,
    active: this.active,
    queued: this.queue.length,
    capacity: this.capacity,
  });
  lookup(uuid: string, download = false) {
    const failure = this.failures.get(uuid);
    if (failure) return { id: uuid, kind: "render", status: "failed", failure };
    for (const [id, value] of this.ids) {
      if (value !== uuid) continue;
      const pdf = this.cache.get(id);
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
  enqueue(input: string) {
    const { id } = this.start(input);
    return this.lookup(this.ids.get(id)!)!;
  }
  private start(input: string) {
    if (!this.ready) throw Error("Closed");
    if (
      !input.trim() ||
      Buffer.byteLength(input) > 32768 ||
      !input.isWellFormed()
    )
      throw Error("Invalid markup");
    const id = createHash("sha256")
      .update("pdf-v1\0")
      .update(input)
      .digest("hex");
    this.requests++;
    const cached = this.cache.get(id);
    if (cached) {
      this.hits++;
      this.cache.delete(id);
      this.cache.set(id, cached);
      return { id, work: Promise.resolve(cached) };
    }
    let work = this.pending.get(id);
    if (!work) {
      if (this.active >= this.capacity && this.queue.length >= this.limit)
        throw Error("Queue full");
      const task = Promise.withResolvers<Buffer>();
      work = task.promise;
      this.ids.set(id, randomUUID());
      void work.catch(() => {}); // HTTP clients poll failures separately.
      this.pending.set(id, work);
      const job: Job = {
        expires: performance.now() + this.wait,
        input,
        id,
        resolve: task.resolve,
        reject: task.reject,
      };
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
  private async next() {
    if (this.active >= this.capacity) return;
    const job = this.queue.shift();
    if (!job) return;
    clearTimeout(job.timer);
    this.active++;
    try {
      if (performance.now() >= job.expires) throw Error("Queue timeout");
      const pdf = await Promise.resolve().then(() => this.render(job.input));
      if (pdf.length <= this.budget) {
        while (this.bytes + pdf.length > this.budget) {
          const oldest = this.cache.keys().next().value!;
          this.bytes -= this.cache.get(oldest)!.length;
          this.cache.delete(oldest);
          this.ids.delete(oldest);
        }
        this.cache.set(job.id, Buffer.from(pdf));
        this.bytes += pdf.length;
      } else this.fail(job.id, Error("PDF too large"));
      job.resolve(pdf);
    } catch (error) {
      this.fail(job.id, error);
      job.reject(error);
    } finally {
      this.pending.delete(job.id);
      this.active--;
      void this.next();
    }
  }
  async drain() {
    this.ready = false;
    await Promise.allSettled(this.pending.values());
  }
}
