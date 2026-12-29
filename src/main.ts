import { routes } from "./routes.js";
import { app, config } from "./app.js";
import { render } from "./browser.js";
import { Jobs } from "./jobs.js";
const port = config(process.env);
const jobs = new Jobs(
  render,
  undefined,
  undefined,
  undefined,
  Number(process.env.POOL_SIZE ?? 1),
);
const probe = await jobs.submit("$x^2$");
if (probe.pdf.toString("ascii", 0, 5) !== "%PDF-")
  throw Error("Browser probe failed");
const server = app(jobs.state)
  .use("/v1/renders", routes(jobs, process.env.AUTH_KEY!))
  .listen(port);
for (const event of ["SIGTERM", "SIGINT"])
  process.once(event, () => {
    server.close();
    void jobs.drain();
  });
