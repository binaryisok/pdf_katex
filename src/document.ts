import { MAX_HTML_BYTES } from "./limits.js";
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
      "p br strong em b i u sub sup ol ul li table tr th td tbody thead div span".split(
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
          try {
            const html = katex.renderToString(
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
            size += html.length;
            if (size > 2000000) throw Error();
            return html;
          } catch {
            throw Error("Invalid math");
          }
        },
      );
    },
  });
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><style>${css}body{overflow-wrap:anywhere} @page{margin:16mm}</style><body>${body}</body>`;
}
if (parentPort) parentPort.postMessage(documentHtml(workerData));
