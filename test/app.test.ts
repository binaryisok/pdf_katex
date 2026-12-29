import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { app, config } from "../src/app.js";
test("reject invalid configuration before listening", () => {
  for (const AUTH_KEY of [undefined, "  "])
    assert.throws(() => config({ AUTH_KEY }), /AUTH_KEY/);
  for (const PORT of ["", "0", "65536", "1.5", "3x"])
    assert.throws(() => config({ AUTH_KEY: randomUUID(), PORT }), /PORT/);
  assert.equal(config({ AUTH_KEY: randomUUID() }), 3000);
  const result = spawnSync(process.execPath, ["dist/src/main.js"], {
    env: {},
    timeout: 5000,
  });
  assert.equal(result.status, 1);
  assert.match(String(result.stderr), /AUTH_KEY/);
});
test("probe reports current pool", async (t) => {
  const pool = { ready: false, active: 0, queued: 0, capacity: 1 };
  const server = app(
    () => pool,
    () => ({ succeeded: 0, failed: 0 }),
  ).listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  for (const ready of [false, true]) {
    pool.ready = ready;
    const res = await fetch(url + "/health");
    assert.equal(res.status, ready ? 200 : 503);
    assert.deepEqual(await res.json(), { pool });
  }
  assert.equal((await fetch(url + "/missing")).status, 404);
});

test("liveness tolerates saturation and drain but rejects stalled workers", async (t) => {
  const pool = { ready: true, live: true, active: 1, capacity: 1, queued: 8 };
  const server = app(
    () => pool,
    () => ({ succeeded: 0, failed: 0 }),
  ).listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
  });
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address === "object");
  for (const [ready, live] of [
    [true, true],
    [false, true],
    [true, false],
  ]) {
    Object.assign(pool, { ready, live });
    for (const path of ["/live", "/ready", "/health"]) {
      const response: Response = await fetch(
        "http://127.0.0.1:" + address.port + path,
      );
      assert.equal(
        response.status,
        live && (ready || path === "/live") ? 200 : 503,
      );
      assert.deepEqual(await response.json(), { pool });
    }
  }
});
