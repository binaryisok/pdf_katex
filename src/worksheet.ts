function fields(
  value: unknown,
  allowed: string[],
): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => allowed.includes(k))
  );
}
function text(value: unknown) {
  if (typeof value !== "string" || !value.trim() || !value.isWellFormed())
    throw Error("Invalid worksheet");
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/\r\n?|\n/g, "<br>");
}
// website_backend GET /v1/jobs/{id} result, plus optional renderer choices.
export function worksheet(value: unknown) {
  if (
    !fields(value, ["topic", "questions"]) ||
    !Array.isArray(value.questions) ||
    !value.questions.length ||
    value.questions.length > 50
  )
    throw Error("Invalid worksheet");
  const answers: string[] = [];
  const questions = value.questions.map((q, i) => {
    if (!fields(q, ["prompt", "options", "answer"]))
      throw Error("Invalid question");
    const number = `<strong>${i + 1}.</strong> `;
    if (q.answer !== undefined)
      answers.push(`<aside>${number}${text(q.answer)}</aside>`);
    let choices = "";
    if (q.options !== undefined) {
      if (
        !Array.isArray(q.options) ||
        q.options.length < 2 ||
        q.options.length > 26
      )
        throw Error("Invalid options");
      choices = q.options
        .map((o, j) => `<div>(${String.fromCharCode(65 + j)}) ${text(o)}</div>`)
        .join("");
    }
    return `<article>${number}${text(q.prompt)}${choices}</article>`;
  });
  return `<section><h1>${text(value.topic)}</h1>${questions.join("")}${answers.length ? "<h2>Answer key</h2>" + answers.join("") : ""}</section>`;
}
