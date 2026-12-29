import { randomUUID } from "node:crypto";
import express from "express";
export function config(env: NodeJS.ProcessEnv) {
  if (!env.AUTH_KEY?.trim()) throw Error("AUTH_KEY required");
  const port = env.PORT ?? "3000";
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535)
    throw Error("Invalid PORT");
  return +port;
}
export function app(
  state: () => {
    ready: boolean;
    live?: boolean;
    active: number;
    queued: number;
    capacity: number;
  },
  counts: () => { succeeded: number; failed: number },
) {
  const server = express();
  server.disable("x-powered-by");
  server.use((req, res, next) => {
    res.set("x-request-id", req.get("x-request-id") || randomUUID());
    next();
  });
  server.get(["/health", "/ready", "/live"], (req, res) => {
    const pool = state();
    res.set("Cache-Control", "no-store");
    const live =
      pool.live !== false && pool.capacity > 0 && pool.active <= pool.capacity;
    res
      .status(live && (req.path === "/live" || pool.ready) ? 200 : 503)
      .json({ pool });
  });
  server.get("/metrics", (_, res) => {
    const { active, queued, capacity } = state();
    const { succeeded, failed } = counts();
    res
      .set("Cache-Control", "no-store")
      .set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
      .send(
        [
          "# TYPE pdf_renders_total counter",
          `pdf_renders_total{status="succeeded"} ${succeeded}`,
          `pdf_renders_total{status="failed"} ${failed}`,
          "# TYPE pdf_render_queue_depth gauge",
          `pdf_render_queue_depth ${queued}`,
          "# TYPE pdf_render_active gauge",
          `pdf_render_active ${active}`,
          "# TYPE pdf_render_capacity gauge",
          `pdf_render_capacity ${capacity}`,
          "",
        ].join("\n"),
      );
  });
  return server;
}
