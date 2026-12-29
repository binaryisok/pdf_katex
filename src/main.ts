import { routes } from "./routes.js";
import { app, config } from "./app.js";
import { render, BrowserStats } from "./browser.js";
import { Jobs } from "./jobs.js";
const port = config(process.env);
const lifecycle = new BrowserStats();
const jobs = new Jobs(
  (input) => render(input, { lifecycle }),
  undefined,
  undefined,
  undefined,
  Number(process.env.POOL_SIZE ?? 1),
);
const probe = await render("$x^2$");
if (probe.toString("ascii", 0, 5) !== "%PDF-")
  throw Error("Browser probe failed");
const server = app(() => ({
  ...jobs.state(),
  browserRestarts: lifecycle.restarts,
  ...jobs.cacheStats(),
}))
  .use("/v1/renders", routes(jobs, process.env.AUTH_KEY!))
  .listen(port);
for (const event of ["SIGTERM", "SIGINT"])
  process.once(event, () => {
    const watchdog = setTimeout(() => process.exit(1), 30000).unref();
    void jobs.drain().then(() => server.close(() => clearTimeout(watchdog)));
  });
