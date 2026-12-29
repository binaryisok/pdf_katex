import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { worksheet } from "../src/worksheet.js";
import { render } from "../src/browser.js";

type Question = { prompt: string; options?: string[]; answer?: string };
type Sheet = { topic: string; questions: Question[] };
type Word = { word: string; x: number; y: number };

const original: Sheet = {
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
const template = (name: string): Sheet =>
  JSON.parse(readFileSync("templates/" + name + ".json", "utf8"));

async function layout(sheet: Sheet) {
  const xml = execFileSync("pdftotext", ["-bbox", "-", "-"], {
    input: await render(worksheet(sheet)),
    encoding: "utf8",
  });
  return xml
    .split("<page ")
    .slice(1)
    .map((page) =>
      Array.from(
        page.matchAll(
          /<word xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>(.*?)<\/word>/g,
        ),
        (m): Word => ({
          word: m[3],
          x: Math.round(+m[1]),
          y: Math.round(+m[2]),
        }),
      ),
    );
}
// Running labels: the first two words of the page header and the last four of the footer.
function runningLabels(pages: Word[][]) {
  pages.forEach((page, i) => {
    const text = page.map((w) => w.word).join(" ");
    assert.match(text, /^JEE Practice /);
    assert.match(text, new RegExp(` Page ${i + 1} of ${pages.length}$`));
  });
  const anchors = pages.map((page) => [
    ...page.slice(0, 2),
    page[page.length - 4],
  ]);
  for (const page of anchors) assert.deepEqual(page, anchors[0]);
  return anchors[0];
}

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

test("exam templates match their question formats", () => {
  const physics = template("physics").questions;
  const chemistry = template("chemistry").questions;
  const maths = template("maths").questions;
  for (const q of [...physics, ...chemistry, ...maths]) assert(q.answer);
  for (const q of physics) {
    assert.equal(q.options, undefined);
    assert.match(q.answer!, /^-?\d+(\.\d+)?$/);
  }
  for (const q of chemistry) {
    assert.equal(q.options?.length, 4);
    assert.match(q.answer!, /^[A-D]$/);
  }
  assert(maths.some((q) => q.options) && maths.some((q) => !q.options));
  for (const name of ["physics", "chemistry", "maths"])
    assert.doesNotThrow(() => worksheet(template(name)));
});

for (const name of ["worksheet", "physics", "chemistry", "maths"]) {
  const sample = name === "worksheet" ? original : template(name);
  test(name + " matches printed golden", async () => {
    const pages = await layout(sample);
    const golden: [string, number, number][][] = JSON.parse(
      readFileSync("test/" + name + ".golden.json", "utf8"),
    );
    assert.equal(pages.length, golden.length);
    golden.forEach((page, i) => {
      const words = pages[i].filter((w) =>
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
    const text = pages.map((page) => page.map((w) => w.word).join(" "));
    const answers = sample.questions.flatMap((q, i) =>
      q.answer ? [`${i + 1}. ${q.answer}`] : [],
    );
    assert.doesNotMatch(text[0], /Answer key/);
    assert.equal(
      text[1],
      `JEE Practice Answer key ${answers.join(" ")} Page 2 of 2`,
    );
    runningLabels(pages);
  });
}

for (const name of ["physics", "chemistry", "maths"]) {
  test(name + " student copy keeps labels and omits the key", async () => {
    const sheet = template(name);
    const keyed = runningLabels(await layout(sheet));
    const student = await layout({
      topic: sheet.topic,
      questions: sheet.questions.map((q) => ({
        prompt: q.prompt,
        ...(q.options ? { options: q.options } : {}),
      })),
    });
    assert.equal(student.length, 1);
    const text = student[0].map((w) => w.word).join(" ");
    assert.doesNotMatch(text, /Answer key/);
    assert.deepEqual(runningLabels(student), keyed);
  });
}
