import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { worksheet } from "../src/worksheet.js";
import { render } from "../src/browser.js";
const sample = {
  topic: "Quadratics",
  questions: [
    {
      prompt: "Solve $x^2=4$.",
      options: ["Two roots", "One root"],
      answer: "A",
    },
    { prompt: "Explain your reasoning." },
    { prompt: "Find the larger root.", answer: "2" },
  ],
};
test("worksheet respects backend bounds and escapes literal markup", () => {
  const schema = JSON.parse(readFileSync("contracts/shared.json", "utf8"))
    .worksheet.properties.questions;
  const q = { prompt: "<b>literal</b>" };
  const sheet = (n: number) =>
    worksheet({ topic: "Practice", questions: Array(n).fill(q) });
  assert.throws(() => sheet(schema.minItems - 1));
  assert.throws(() => sheet(schema.maxItems + 1));
  assert.match(sheet(schema.maxItems), /&lt;b&gt;/);
  assert.doesNotMatch(sheet(1), /Answer key/);
});
test("printed worksheet matches page, word and position golden", async () => {
  const input = await render(worksheet(sample));
  const xml = execFileSync("pdftotext", ["-bbox", "-", "-"], {
    input,
    encoding: "utf8",
  });
  const layout = xml
    .split("<page ")
    .slice(1)
    .map((page) =>
      Array.from(
        page.matchAll(
          /<word xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>(.*?)<\/word>/g,
        ),
        (m) => ({ word: m[3], x: Math.round(+m[1]), y: Math.round(+m[2]) }),
      ),
    );
  const golden: [string, number, number][][] = JSON.parse(
    readFileSync("test/worksheet.golden.json", "utf8"),
  );
  assert.equal(layout.length, golden.length);
  golden.forEach((page, i) => {
    const words = layout[i].filter((w) =>
      page.some(([label]) => label === w.word),
    );
    assert.deepEqual(
      words.map((w) => w.word),
      page.map((w) => w[0]),
    );
    page.forEach(([word, x, y], j) =>
      assert(
        Math.abs(words[j].x - x) <= 3 && Math.abs(words[j].y - y) <= 4,
        JSON.stringify({ word, x, y, actual: words[j] }),
      ),
    );
  });
  assert.match(
    layout[1].map((w) => w.word).join(" "),
    /Answer key 1\. A 3\. 2/,
  );
});
