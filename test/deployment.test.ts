import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseAllDocuments } from "yaml";

const resources = parseAllDocuments(
  readFileSync("deploy/renderer.yaml", "utf8"),
).map((doc) => doc.toJS());
const pod = resources.find((r) => r.kind === "Deployment").spec.template;

test("renderer keeps the Chrome sandbox and a bounded writable home", () => {
  const [renderer] = pod.spec.containers;
  assert.deepEqual(renderer.securityContext, {
    runAsNonRoot: true,
    runAsUser: 1000,
    readOnlyRootFilesystem: true,
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    seccompProfile: { type: "RuntimeDefault" },
  });
  assert.deepEqual(pod.spec.volumes, [
    { name: "chrome-tmp", emptyDir: { medium: "Memory", sizeLimit: "256Mi" } },
  ]);
  assert.deepEqual(renderer.volumeMounts, [
    { name: "chrome-tmp", mountPath: "/tmp" },
  ]);
  const env = new Map(
    renderer.env.map((v: { name: string; value?: string }) => [
      v.name,
      v.value,
    ]),
  );
  assert.equal(env.get("HOME"), "/tmp");
  assert(!env.has("CHROME_NO_SANDBOX"));
});

test("only same-namespace backend pods are allowed for egress", () => {
  assert.equal(pod.metadata.labels.app, "pdf-katex");
  assert.deepEqual(
    resources.filter((r) => r.kind === "NetworkPolicy").map((r) => r.spec),
    [
      {
        podSelector: { matchLabels: { app: "pdf-katex" } },
        policyTypes: ["Egress"],
        egress: [
          {
            to: [{ podSelector: { matchLabels: { app: "website-backend" } } }],
          },
        ],
      },
    ],
  );
});

test("both stages and the browser and sandbox packages are pinned", () => {
  const file = readFileSync("Dockerfile", "utf8");
  const stages = file.match(/^FROM .+$/gm) ?? [];
  assert.equal(stages.length, 2);
  for (const stage of stages)
    assert.match(
      stage,
      /^FROM node:22-bookworm-slim@sha256:[a-f0-9]{64}( AS build)?$/,
    );
  assert.match(file, /^ARG CHROMIUM_VERSION=\d+(\.\d+){3}-\S+$/m);
  assert(
    file.includes(
      "chromium=$CHROMIUM_VERSION chromium-sandbox=$CHROMIUM_VERSION",
    ),
  );
});

test("ClusterIP, probes, secrets and shutdown match the single local pool", () => {
  const service = resources.find((r) => r.kind === "Service").spec;
  const deployment = resources.find((r) => r.kind === "Deployment").spec;
  const [renderer] = pod.spec.containers;
  assert.equal(deployment.replicas, 1);
  assert.equal(deployment.strategy.type, "Recreate");
  assert(pod.spec.terminationGracePeriodSeconds > 30);
  assert.equal(service.type, "ClusterIP");
  assert.deepEqual(service.selector, pod.metadata.labels);
  assert.deepEqual(deployment.selector.matchLabels, service.selector);
  const [port] = renderer.ports;
  assert.deepEqual(service.ports, [{ port: 3000, targetPort: port.name }]);
  assert.equal(port.containerPort, 3000);
  for (const [probe, path] of [
    [renderer.startupProbe, "/live"],
    [renderer.livenessProbe, "/live"],
    [renderer.readinessProbe, "/ready"],
  ]) {
    assert.deepEqual(probe.httpGet, { path, port: port.name });
    assert(probe.timeoutSeconds <= probe.periodSeconds);
  }
  for (const key of ["AUTH_KEY", "PDF_HMAC_SECRET"]) {
    assert.deepEqual(
      renderer.env.find((v: { name: string }) => v.name === key),
      { name: key, valueFrom: { secretKeyRef: { name: "pdf-katex", key } } },
    );
  }
});
