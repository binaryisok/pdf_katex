import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// Loaded once by the parent. Render workers return only the untrusted body.
function loadCss() {
  const path = createRequire(import.meta.url).resolve(
    "katex/dist/katex.min.css",
  );
  return readFileSync(path, "utf8").replace(
    /src:url\((fonts\/[\w-]+\.woff2)\)[^}]*/g,
    (_, file) =>
      "src:url(data:font/woff2;base64," +
      readFileSync(join(dirname(path), file), "base64") +
      ') format("woff2")',
  );
}
let css: string | undefined;
export function wrapBody(body: string) {
  css ??= loadCss();
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:"><style>${css}body{overflow-wrap:anywhere} @page{margin:16mm}
section{page:worksheet}
@page worksheet{ @top-left{content:"JEE Practice";font:bold 10pt Arial,sans-serif} @bottom-right{content:"Page " counter(page) " of " counter(pages);font:10pt Arial,sans-serif} }
section{font:12pt/1.5 Arial,sans-serif;color:#171717}
section h1,section h2{font-size:19pt;border-bottom:1pt solid;padding-bottom:3mm;margin:0 0 6mm;break-after:avoid}
section h2{break-before:page}
article,aside{break-inside:avoid;margin-bottom:4mm}
article{padding-bottom:7mm;border-bottom:.5pt solid #bbb}
article div{margin:2mm 0 0 7mm}</style><body>${body}</body>`;
}
