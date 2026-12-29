// The public export operation shares HTTP and job conventions only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const api = parse(readFileSync(process.argv[2], "utf8"));
const responses = api.paths["/pdf/exports"].post.responses;
const accepted = Object.keys(responses).find(
  (code) => responses[code].$ref === "#/components/responses/JobAccepted",
);
const contract = {
  accepted: Number(accepted),
  unauthorized: Number(
    Object.keys(responses).find(
      (code) => responses[code].$ref === "#/components/responses/Unauthorized",
    ),
  ),
  location: api.components.responses.JobAccepted.headers.Location.$ref,
  id: api.components.schemas.Job.properties.id,
  statuses: api.components.schemas.JobStatus.enum,
  internalPaths: Object.keys(api.paths).filter((path) => /render/i.test(path)),
};
if (process.argv.includes("--print"))
  console.log(JSON.stringify(contract, null, 2));
else
  assert.deepEqual(
    contract,
    JSON.parse(readFileSync(new URL("./export.json", import.meta.url), "utf8")),
  );
