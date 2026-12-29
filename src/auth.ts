import { createHmac, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

export function verifier(secret: string) {
  if (!secret?.trim()) throw Error("PDF_HMAC_SECRET required");
  const used = new Map<string, number>();
  return (req: Request, body: Buffer) => {
    const ts = req.get("x-timestamp") ?? "";
    const nonce = req.get("x-nonce") ?? "";
    const sig = req.get("x-signature") ?? "";
    const now = Math.floor(Date.now() / 1000);
    if (
      !/^\d{10}$/.test(ts) ||
      Math.abs(now - Number(ts)) > 60 ||
      !/^[a-f0-9-]{36}$/.test(nonce) ||
      !/^[a-f0-9]{64}$/.test(sig)
    )
      return false;
    const expected = createHmac("sha256", secret)
      .update([req.method, req.originalUrl, ts, nonce, ""].join("\n"))
      .update(body)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(sig, "hex"))) return false;
    for (const [id, expiry] of used) if (expiry < now) used.delete(id);
    if (used.has(nonce) || used.size >= 10000) return false;
    used.set(nonce, Number(ts) + 60);
    return true;
  };
}
