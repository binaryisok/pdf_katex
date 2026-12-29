import { createHash } from "node:crypto";
type Job = {
  input: string;
  id: string;
  resolve: (pdf: Buffer) => void;
  reject: (err: unknown) => void;
  timer?: NodeJS.Timeout;
};

export class Jobs {
  private cache = new Map<string, Buffer>();
  private bytes = 0;
  private pending = new Map<string, Promise<Buffer>>();
  private queue: Job[] = [];
  private active = 0;
  private ready = true;
  constructor(
    private render: (input: string) => Promise<Buffer>,
    private budget = 16 * 1024 * 1024,
    private wait = 10000,
    private limit = 8,
  ) {}
  state = () => ({
    ready: this.ready,
    active: this.active,
    queued: this.queue.length,
    capacity: 1,
  });
  async submit(input: string) {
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
    const cached = this.cache.get(id);
    if (cached) {
      this.cache.delete(id);
      this.cache.set(id, cached);
      return { id, pdf: Buffer.from(cached) };
    }
    let work = this.pending.get(id);
    if (!work) {
      if (this.active && this.queue.length >= this.limit)
        throw Error("Queue full");
      const task = Promise.withResolvers<Buffer>();
      work = task.promise;
      this.pending.set(id, work);
      const job: Job = {
        input,
        id,
        resolve: task.resolve,
        reject: task.reject,
      };
      this.queue.push(job);
      job.timer = setTimeout(() => {
        this.queue.splice(this.queue.indexOf(job), 1);
        this.pending.delete(id);
        job.reject(Error("Queue timeout"));
      }, this.wait);
      void this.next();
    }
    return { id, pdf: Buffer.from(await work) };
  }
  private async next() {
    if (this.active) return;
    const job = this.queue.shift();
    if (!job) return;
    clearTimeout(job.timer);
    this.active = 1;
    try {
      const pdf = await this.render(job.input);
      if (pdf.length <= this.budget) {
        while (this.bytes + pdf.length > this.budget) {
          const oldest = this.cache.keys().next().value!;
          this.bytes -= this.cache.get(oldest)!.length;
          this.cache.delete(oldest);
        }
        this.cache.set(job.id, pdf);
        this.bytes += pdf.length;
      }
      job.resolve(pdf);
    } catch (error) {
      job.reject(error);
    } finally {
      this.pending.delete(job.id);
      this.active = 0;
      void this.next();
    }
  }
  async drain() {
    this.ready = false;
    await Promise.allSettled(this.pending.values());
  }
}
