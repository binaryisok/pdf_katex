import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";

test("five independent Chromium renders load KaTeX assets only once", () => {
  const output = execFileSync(
    process.execPath,
    ["--import", "./scripts/measure-assets.mjs", "-e", ""],
    { encoding: "utf8", timeout: 100000 },
  );
  const lines = output.trim().split("\n");
  assert.deepEqual(
    lines.slice(-5),
    Array.from({ length: 5 }, (_, i) => `Rendered ${i + 1}`),
  );
  const reads = lines.slice(0, -5).map((line) => JSON.parse(line));
  assert.equal(reads.length, 21);
  assert(reads.every((read) => read.threadId === 0));
  console.log(reads.at(-1));
});
