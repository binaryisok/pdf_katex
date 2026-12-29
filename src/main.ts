import { routes } from "./routes.js";
import { app, config } from "./app.js";
import { render, BrowserStats } from "./browser.js";
import { Jobs, retentionDays } from "./jobs.js";
const port = config(process.env);
if (!process.env.PDF_HMAC_SECRET?.trim())
  throw Error("PDF_HMAC_SECRET required");
const lifecycle = new BrowserStats();
const jobs = new Jobs(
  (input, { signal, report }) => render(input, { lifecycle, signal, report }),
  undefined,
  undefined,
  undefined,
  Number(process.env.POOL_SIZE ?? 1),
  retentionDays(process.env.RETENTION_DAYS),
);
const probe = await render("$x^2$");
if (probe.toString("ascii", 0, 5) !== "%PDF-")
  throw Error("Browser probe failed");
const purgeTimer = jobs.schedulePurge();
const server = app(
  () => ({
    ...jobs.state(),
    live: jobs.live(),
    browserRestarts: lifecycle.restarts,
    ...jobs.cacheStats(),
  }),
  jobs.renderCounts,
)
  .use(
    "/v1/renders",
    routes(jobs, process.env.AUTH_KEY!, process.env.PDF_HMAC_SECRET),
  )
  .listen(port);
for (const event of ["SIGTERM", "SIGINT"])
  process.once(event, () => {
    clearInterval(purgeTimer);
    const watchdog = setTimeout(() => process.exit(1), 30000).unref();
    void jobs.drain().then(() => server.close(() => clearTimeout(watchdog)));
  });
