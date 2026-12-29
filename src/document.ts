import { wrapBody } from "./assets.js";
import { MAX_HTML_BYTES, MAX_EXPANDED_BYTES } from "./limits.js";
import { parentPort, workerData } from "node:worker_threads";
import katex from "katex";
import sanitize from "sanitize-html";

function documentBody(input: string) {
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
  return body;
}
export function documentHtml(input: string) {
  return wrapBody(documentBody(input));
}
if (parentPort) parentPort.postMessage(documentBody(workerData));
