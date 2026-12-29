import { worksheet, WorksheetError, checkJsonDepth } from "./worksheet.js";
import { MAX_HTML_BYTES } from "./limits.js";
import { verifier } from "./auth.js";
import { createHash, timingSafeEqual } from "node:crypto";
import express, { type Response, type ErrorRequestHandler } from "express";
import type { Jobs } from "./jobs.js";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}
const codes = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  404: "NOT_FOUND",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  429: "CONFLICT",
  500: "INTERNAL_ERROR",
  503: "INTERNAL_ERROR",
};
function error(res: Response, status: keyof typeof codes, message: string) {
  res.status(status).json({
    code: codes[status],
    message,
    details: {},
    request_id: res.get("x-request-id"),
  });
}
export function routes(jobs: Jobs, key: string, secret: string) {
  const verify = verifier(secret);
  if (!key.trim()) throw Error("AUTH_KEY required");
  const expected = digest("Bearer " + key);
  const router = express.Router();
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!timingSafeEqual(expected, digest(req.get("authorization") ?? "")))
      return error(res, 401, "Unauthorized");
    next();
  });
  router.use(express.raw({ type: () => true, limit: "200kb", inflate: false }));
  router.use((req, res, next) => {
    if (!verify(req, req.body ?? Buffer.alloc(0)))
      return error(res, 401, "Missing, invalid or replayed HMAC signature");
    next();
  });
  router.post(
    "/",

    (req, res) => {
      if (!req.is("application/json"))
        return error(res, 415, "Expected application/json");
      let body;
      try {
        const json = new TextDecoder("utf-8", { fatal: true }).decode(req.body);
        checkJsonDepth(json);
        body = JSON.parse(json);
      } catch (err) {
        if (err instanceof WorksheetError) return error(res, 400, err.message);
        return error(res, 400, "Malformed request");
      }
      let html = body?.html;
      if (html === undefined) {
        try {
          html = worksheet(
            body?.worksheet !== undefined && Object.keys(body).length === 1
              ? body.worksheet
              : body,
          );
        } catch (err) {
          if (err instanceof WorksheetError)
            return error(res, 400, err.message);
          throw err;
        }
      } else if (typeof html !== "string" || Object.keys(body).length !== 1)
        return error(res, 400, "Expected html");
      if (Buffer.byteLength(html) > MAX_HTML_BYTES)
        return error(res, 413, "Markup too large");
      try {
        const job = jobs.enqueue(html, res.get("x-request-id"));
        res
          .location("/v1/renders/" + job.id)
          .status(202)
          .json(job);
      } catch (err) {
        if (err instanceof Error) {
          if (err.message === "Invalid markup")
            return error(res, 400, err.message);
          if (err.message === "Queue full") {
            res.set("Retry-After", "1");
            return error(res, 429, "Render queue full");
          }
          if (err.message === "Closed") return error(res, 503, "Renderer busy");
        }
        throw err;
      }
    },
  );
  router.param("id", (_req, res, next, id) => {
    if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id))
      return error(res, 400, "Invalid job id");
    next();
  });
  router.delete("/:id", (req, res) => {
    try {
      const job = jobs.cancel(req.params.id.toLowerCase());
      if (!job) return error(res, 404, "Job not found");
      res.json(job);
    } catch (err) {
      if (err instanceof Error && err.message === "Already finished")
        return error(res, 409, err.message);
      throw err;
    }
  });
  router.get("/:id/status", (req, res) => {
    const job = jobs.lookup(req.params.id.toLowerCase());
    if (!job) return error(res, 404, "Job not found");
    res.json(job);
  });
  router.get("/:id", (req, res) => {
    res.vary("Accept");
    const job = jobs.lookup(
      req.params.id.toLowerCase(),
      req.accepts(["json", "pdf"]) === "pdf",
    );
    if (!job) return error(res, 404, "Job not found");
    if ("pdf" in job && job.pdf) res.type("application/pdf").send(job.pdf);
    else res.json(job);
  });
  const handle: ErrorRequestHandler = (err, _req, res, _next) => {
    if (res.headersSent) return _next(err);
    if (err.status === 413)
      return error(res, 400, "Request body exceeds 200 KiB");
    if (err.status === 415) return error(res, 415, "Unsupported encoding");
    if (err.status === 400) return error(res, 400, "Malformed request");
    error(res, 500, "Internal error");
  };
  router.use(handle);
  return router;
}
