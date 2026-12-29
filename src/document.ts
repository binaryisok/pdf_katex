import { MAX_HTML_BYTES, MAX_EXPANDED_BYTES } from "./limits.js";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import katex from "katex";
import sanitize from "sanitize-html";

const path = createRequire(import.meta.url).resolve("katex/dist/katex.min.css");
const css = readFileSync(path, "utf8").replace(
  /src:url\((fonts\/[\w-]+\.woff2)\)[^}]*/g,
  (_, file) =>
    "src:url(data:font/woff2;base64," +
    readFileSync(join(dirname(path), file), "base64") +
    ') format("woff2")',
);

export function documentHtml(input: string) {
  if (!input.trim() || Buffer.byteLength(input) > MAX_HTML_BYTES)
    throw Error("Invalid markup");
  let count = 0,
    size = 0;
  const body = sanitize(input, {
    allowedTags:
      "section article aside h1 h2 p br strong em b i u sub sup ol ul li table tr th td tbody thead div span".split(
        " ",
      ),
    allowedAttributes: {},
    nestingLimit: 32,
    textFilter(text) {
      return text.replace(
        /\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g,
        (_, block, inline, paren, square) => {
          const math = block ?? inline ?? paren ?? square;
          if (++count > 128 || math.length > 1024) throw Error("Math limit");
          let html;
          try {
            html = katex.renderToString(
              math
                .replaceAll("&lt;", "<")
                .replaceAll("&gt;", ">")
                .replaceAll("&amp;", "&"),
              {
                displayMode: !!(block || square),
                trust: false,
                maxExpand: 100,
                maxSize: 20,
                output: "html",
              },
            );
          } catch {
            throw Error("Invalid math");
          }
          size += Buffer.byteLength(html);
          if (size > MAX_EXPANDED_BYTES)
            throw Error("Expansion limit exceeded");
          return html;
        },
      );
    },
  });
  if (Buffer.byteLength(body) > MAX_EXPANDED_BYTES)
    throw Error("Expansion limit exceeded");
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><style>${css}body{overflow-wrap:anywhere} @page{margin:16mm}
section{font:12pt/1.5 Arial,sans-serif;color:#171717}
section h1,section h2{font-size:19pt;border-bottom:1pt solid;padding-bottom:3mm;margin:0 0 6mm;break-after:avoid}
section h2{break-before:page}
article,aside{break-inside:avoid;margin-bottom:4mm}
article{padding-bottom:7mm;border-bottom:.5pt solid #bbb}
article div{margin:2mm 0 0 7mm}</style><body>${body}</body>`;
}
if (parentPort) parentPort.postMessage(documentHtml(workerData));
