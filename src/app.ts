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
    active: number;
    queued: number;
    capacity: number;
  },
) {
  const server = express();
  server.disable("x-powered-by");
  server.use((req, res, next) => {
    res.set("x-request-id", req.get("x-request-id") || randomUUID());
    next();
  });
  server.get("/health", (_, res) => {
    const pool = state();
    res.status(pool.ready ? 200 : 503).json({ pool });
  });
  return server;
}
