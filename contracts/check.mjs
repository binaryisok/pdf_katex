// Extract only shared fields. Worksheet input and kind do not apply to PDF jobs.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const api = JSON.parse(readFileSync(process.argv[2], "utf8"));
const contract = {
  bearer: api.components.securitySchemes.bearerAuth.scheme,
  error: api.components.schemas.ApiError,
  job: api.paths["/v1/jobs/{id}"].get.responses[200].content["application/json"]
    .schema,
  renders: Object.fromEntries(
    Object.entries(api.paths).filter(([path]) =>
      path.startsWith("/v1/renders"),
    ),
  ),
};
// Optional worksheet output is private to that job type. Keep checking required fields.
if (contract.job.properties.kind.enum?.join() === "worksheet") {
  contract.worksheet =
    api.paths["/v1/jobs/{id}"].get.responses[200].content[
      "application/vnd.study.worksheet+json"
    ].schema.properties.result;
  delete contract.job.properties.result;
}
if (process.argv.includes("--print"))
  console.log(JSON.stringify(contract, null, 2));
else
  assert.deepEqual(
    contract,
    JSON.parse(readFileSync(new URL("./shared.json", import.meta.url))),
  );
