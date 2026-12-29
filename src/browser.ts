import { wrapBody } from "./assets.js";
import { PDFDocument } from "pdf-lib";
import { MAX_PAGES } from "./limits.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import puppeteer, { type Browser } from "puppeteer-core";

export class BrowserStats {
  restarts = 0;
  private lost = 0;
  launched() {
    if (this.lost) {
      this.lost--;
      this.restarts++;
    }
  }
  failed() {
    this.lost++;
  }
}

// Filled during a render so callers can log what Chromium printed.
export type RenderReport = { pages?: number; bytes?: number };

export async function render(
  input: string,
  {
    signal: external = undefined as AbortSignal | undefined,
    report = {} as RenderReport,
    onSample = undefined as undefined | ((kb: number) => void),
    lifecycle = new BrowserStats(),
    timeout = 15000,
    memoryKB = 786432,
    executablePath = process.env.CHROME_PATH || "/usr/bin/chromium",
  } = {},
) {
  external?.throwIfAborted();
  const worker = new Worker(new URL("./document.js", import.meta.url), {
    workerData: input,
    resourceLimits: { maxOldGenerationSizeMb: 96 },
  });
  const controller = new AbortController();
  const signal = external
    ? AbortSignal.any([external, controller.signal])
    : controller.signal;
  const deadline = setTimeout(
    () => controller.abort(Error("Render timeout")),
    timeout,
  );
  let browser: Browser | undefined;
  let monitor: NodeJS.Timeout | undefined;
  try {
    const body = await new Promise<string>((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    browser = await puppeteer.launch({
      executablePath,
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
      signal,
      timeout,
      args: [
        "--js-flags=--max-old-space-size=128",
        ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox"] : []),
      ],
    });
    lifecycle.launched();
    const pid = browser.process()!.pid!;
    signal.addEventListener(
      "abort",
      () => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          /* Already exited. */
        }
      },
      { once: true },
    );
    // Puppeteer launches a separate Linux process group for Chromium.
    function checkMemory() {
      try {
        const rows = execFileSync("ps", ["-eo", "pgid=,pid=,rss="], {
          encoding: "utf8",
          timeout: 1000,
        });
        let total = 0;
        for (const row of rows.trim().split("\n")) {
          const [group, child, rss] = row.trim().split(/\s+/).map(Number);
          if (group !== pid) continue;
          // Charge shared mappings proportionally when procfs permits it.
          let charge = rss;
          try {
            const rollup = readFileSync(`/proc/${child}/smaps_rollup`, "utf8");
            const match = /^Pss:\s+(\d+)/m.exec(rollup);
            if (match) charge = Number(match[1]);
          } catch {
            // Sandboxed children may deny smaps access. Retain the RSS bound.
          }
          total += charge;
        }
        onSample?.(total);
        if (!total || total > memoryKB)
          controller.abort(Error("Browser memory limit"));
      } catch {
        controller.abort(Error("Memory check failed"));
      }
    }
    checkMemory();
    signal.throwIfAborted();
    monitor = setInterval(checkMemory, 150);
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setOfflineMode(true);
    await page.setContent(wrapBody(body));
    checkMemory();
    signal.throwIfAborted();
    // Print one overflow page to detect excess without returning a truncated PDF.
    const pdf = await page.pdf({
      format: "A4",
      pageRanges: `1-${MAX_PAGES + 1}`,
      timeout,
    });
    report.bytes = pdf.length;
    checkMemory();
    signal.throwIfAborted();
    if (pdf.length > 16 * 1024 * 1024) throw Error("PDF too large");
    const document = await PDFDocument.load(pdf, { updateMetadata: false });
    report.pages = document.getPageCount();
    signal.throwIfAborted();
    if (report.pages > MAX_PAGES) throw Error("Page limit exceeded");
    return Buffer.from(pdf);
  } catch (error) {
    if (browser && !external?.aborted) {
      lifecycle.failed();
    }
    throw signal.reason ?? error;
  } finally {
    clearInterval(monitor);
    clearTimeout(deadline);
    await worker.terminate();
    await browser?.close();
  }
}
