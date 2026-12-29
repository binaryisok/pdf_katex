import assert from "node:assert/strict";
import { test } from "node:test";
import { documentHtml } from "../src/document.js";

function body(input: string) {
  return documentHtml(input).split("<body>")[1].split("</body>")[0];
}

test("equivalent delimiters preserve inline and display modes", () => {
  const inline = body("$x^2$");
  const display = body("$$x^2$$");
  assert.match(inline, /class="katex"/);
  assert.doesNotMatch(inline, /katex-display/);
  assert.match(display, /class="katex-display"/);
  assert.equal(body(String.raw`\(x^2\)`), inline);
  assert.equal(body(String.raw`\[x^2\]`), display);
});

test("caller watermark survives as text without positioning or repetition", () => {
  assert.equal(
    body(
      '<div class="watermark" style="position:fixed">DRAFT</div><p>Paper</p>',
    ),
    "<div>DRAFT</div><p>Paper</p>",
  );
});

test("question order and duplicates survive typesetting", () => {
  const questions = ["Q9", "Q1", "Q9", "Q3"];
  assert.deepEqual(
    body(questions.map((q) => `<p>${q} $x$</p>`).join("")).match(/Q\d/g),
    questions,
  );
});

test("literal markup stays escaped and active attributes are removed", () => {
  assert.equal(
    body('<p onclick="bad()">&lt;script&gt; &amp; a > b</p>'),
    "<p>&lt;script&gt; &amp; a &gt; b</p>",
  );
});

test("expanded math and escaped text share one byte budget", () => {
  const expression = "$" + "x^2+".repeat(80) + "x$";
  const math = expression.repeat(37);
  assert(Buffer.byteLength(body(math)) < 2_000_000);
  assert.throws(() => body(math + ">".repeat(10000)), /Expansion limit/);
  assert.throws(() => body(math + expression), /Expansion limit/);
});
