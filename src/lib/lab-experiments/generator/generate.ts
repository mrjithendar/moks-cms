import { createHash } from "node:crypto";
import { ACTIVE_POLICY, type PolicyBundle, sourceDigest } from "@/lib/lab-cloud/infra-policy";
import { canonicalJson, digestOf, type ExperimentSpec } from "../spec";
import { harnessPy } from "./harness";
import {
  banner,
  buildSh,
  cellMainTf,
  GENERATOR_VERSION,
  gitignore,
  goHandler,
  goMod,
  MAX_ID_CHARS,
  MODULE_VERSION,
  moduleMainTf,
  moduleOutputsTf,
  moduleVariablesTf,
  PINS,
  pythonHandler,
  versionsTf,
  WORKLOAD_ROUNDS,
} from "./templates";

/**
 * The Lab experiment source generator (KAN-212, D-417). From an approved specification it produces, with no clock,
 * randomness or network: a versioned Terraform module and one root per cell, the Python and Go handlers, workload
 * fixtures with their expected outputs, the benchmark harness, a reproducible build script, a README and a manifest
 * with every file's hash. Cells the active infrastructure policy does not allow (a memory size above its limit) are
 * left out with the reason. The generator writes nothing anywhere and has no authority to apply infrastructure: its
 * output is source for review, a plan (Phase 30 approval) and the Lab Job (Phase 34).
 */

export type SourceFile = { path: string; content: string; mode?: "0644" | "0755" };
export type Excluded = { memoryMb: number; reason: string };
export type Manifest = {
  schema: "moks.lab.experiment-source/1";
  generator: string;
  module: string;
  experimentId: string;
  specDigest: string;
  recipe: ExperimentSpec["recipe"];
  policyVersion: string;
  pins: typeof PINS;
  cells: { memoryMb: number; dir: string }[];
  excluded: Excluded[];
  files: { path: string; sha256: string; bytes: number }[];
  /** Digest of every file but the manifest, as the Phase 30 approval binds it (infra-policy sourceDigest). */
  sourceDigest: string;
};
export type GeneratedSource = { files: SourceFile[]; manifest: Manifest; manifestFile: SourceFile };

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const TIMEOUT_SECONDS = 30;
const LOG_RETENTION_DAYS = 3;

/** Deterministic text of exactly `bytes` ASCII characters, from a SHA-256 chain over a versioned seed. */
export function fixtureText(name: string, bytes: number): string {
  let out = "";
  let block = sha(`moks-lab-fixture/v1:${name}`);
  while (out.length < bytes) {
    out += block;
    block = sha(block);
  }
  return out.slice(0, bytes);
}

/** The workload, as the oracle both handlers are compared against. Mirrors handle() in the templates. */
export function expectedOutput(event: unknown): Record<string, unknown> {
  const error = (message: string) => ({ ok: false, error: { code: "bad_request", message } });
  if (typeof event !== "object" || event === null || Array.isArray(event)) return error("event must be a JSON object");
  const e = event as Record<string, unknown>;
  if (typeof e.data !== "string") return error("data must be a string");
  const id = "id" in e ? e.id : "";
  if (typeof id !== "string" || [...id].length > MAX_ID_CHARS) return error(`id must be a string of at most ${MAX_ID_CHARS} characters`);
  const raw = Buffer.from(e.data, "utf8");
  let digest = createHash("sha256").update(raw).digest();
  for (let i = 1; i < WORKLOAD_ROUNDS; i++) digest = createHash("sha256").update(digest).digest();
  return { ok: true, id, bytes: raw.length, rounds: WORKLOAD_ROUNDS, digest: digest.toString("hex") };
}

const PAYLOAD_BYTES: Record<string, number> = { "small-1kib": 1024, "medium-64kib": 65536 };
/** Invalid inputs both handlers must answer identically. */
const ERROR_FIXTURES: Record<string, unknown> = {
  "error-not-object": [1, 2, 3],
  "error-null": null,
  "error-data-missing": { id: "missing" },
  "error-data-number": { id: "number", data: 42 },
  "error-id-too-long": { id: "x".repeat(MAX_ID_CHARS + 1), data: "abc" },
};

export function payloadEvent(name: string): Record<string, unknown> {
  const bytes = PAYLOAD_BYTES[name];
  if (bytes === undefined) throw new Error(`No fixture is defined for payload ${name}.`);
  return { id: name, data: fixtureText(name, bytes) };
}

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

/** Which memory sizes the policy allows for a function; the rest are excluded with the reason. */
export function cellsFor(spec: ExperimentSpec, policy: PolicyBundle = ACTIVE_POLICY): { allowed: number[]; excluded: Excluded[] } {
  const max = policy.resources.aws_lambda_function?.numbers?.memory_size?.max ?? Infinity;
  const min = policy.resources.aws_lambda_function?.numbers?.memory_size?.min ?? 0;
  const allowed: number[] = [];
  const excluded: Excluded[] = [];
  for (const m of [...spec.matrix.memoryMb].sort((a, b) => a - b)) {
    if (m > max || m < min) excluded.push({ memoryMb: m, reason: `${policy.version} allows memory_size ${min || 0} to ${max} MB for aws_lambda_function: ${m} MB is left out, not run.` });
    else allowed.push(m);
  }
  return { allowed, excluded };
}

export function readme(spec: ExperimentSpec, allowed: number[], excluded: Excluded[], specDigest: string): string {
  return `<!-- ${banner("", spec.experimentId).trim()} -->

# ${spec.title}

Experiment \`${spec.experimentId}\`, specification \`${specDigest}\`, recipe \`${spec.recipe.id}\` v${spec.recipe.version}.

**Question.** ${spec.researchQuestion}

**Hypothesis.** ${spec.hypothesis}

## What is here

- \`handlers/python/handler.py\` (${PINS.runtimes.python}) and \`handlers/go/main.go\` (${PINS.runtimes.go}, custom runtime): the same
  workload, ${WORKLOAD_ROUNDS} rounds of SHA-256 over the payload, with the same errors on the same invalid input. Standard libraries only.
- \`fixtures/payloads\` and \`fixtures/errors\`: the inputs; \`fixtures/expected\`: the output each handler must give.
- \`terraform/modules/${MODULE_VERSION}\`: one execution role, and a log group and a function per runtime.
- \`terraform/cells/<memory>\`: one root (one plan) per memory size: ${allowed.map((m) => `${m} MB`).join(", ")}.
${excluded.map((e) => `- Left out: ${e.memoryMb} MB. ${e.reason}`).join("\n")}
- \`harness/run.py\` and \`harness/matrix.json\`: the seeded, interleaved schedule and the run that keeps raw REPORT records.
- \`build.sh\`: builds both packages reproducibly into \`dist/\`. \`manifest.json\`: every file's SHA-256 and the source digest.

## Pins

Terraform ${PINS.terraform}; provider hashicorp/aws ${PINS.providers["registry.terraform.io/hashicorp/aws"]}; ${PINS.runtimes.python}; ${PINS.runtimes.go}; go.mod \`go ${PINS.goDirective}\`
(the toolchain used is recorded in \`dist/build-manifest.json\`); ${PINS.architecture}.

## Running it

Nothing here applies infrastructure. A plan is made in the Lab, checked against the Lab infrastructure policy and
approved by the owner (Phase 30); only the Lab Job applies an approved plan, under spend control (Phase 31), and always
destroys afterwards (Phase 34). Credentials, state, plans, built packages and the provider cache are never committed
(see \`.gitignore\`).

\`\`\`sh
./build.sh
python3 handlers/python/handler.py < fixtures/payloads/small-1kib.json
python3 harness/run.py plan
\`\`\`

Region ${spec.target.region}; budget cap $${spec.budget.capUsd}; teardown owner ${spec.teardownOwner}.
`;
}

/** Generates the whole source tree for a specification. Pure: the same input always gives the same bytes. */
export function generateSource(spec: ExperimentSpec, opts: { policy?: PolicyBundle } = {}): GeneratedSource {
  const policy = opts.policy ?? ACTIVE_POLICY;
  const specDigest = digestOf(spec);
  const id = spec.experimentId;
  const { allowed, excluded } = cellsFor(spec, policy);
  const boundary = spec.identity.boundary;
  const architecture = spec.matrix.architectures[0] ?? PINS.architecture;
  const concurrency = spec.matrix.concurrency[0] ?? 1;
  const files: SourceFile[] = [
    { path: ".gitignore", content: gitignore(id) },
    { path: "README.md", content: readme(spec, allowed, excluded, specDigest) },
    { path: "build.sh", content: buildSh(id), mode: "0755" },
    { path: "handlers/python/handler.py", content: pythonHandler(id) },
    { path: "handlers/go/main.go", content: goHandler(id) },
    { path: "handlers/go/go.mod", content: goMod(id) },
    { path: "harness/run.py", content: harnessPy(id), mode: "0755" },
    {
      path: "harness/matrix.json",
      content: json({
        experimentId: id,
        specDigest,
        seed: parseInt(specDigest.slice(0, 8), 16),
        runtimes: ["go", "py"],
        memoryMb: allowed,
        payloads: [...spec.matrix.payloads],
        concurrency,
        repeats: spec.repeats,
      }),
    },
    { path: `terraform/modules/${MODULE_VERSION}/versions.tf`, content: versionsTf(id) },
    { path: `terraform/modules/${MODULE_VERSION}/main.tf`, content: moduleMainTf(id) },
    { path: `terraform/modules/${MODULE_VERSION}/variables.tf`, content: moduleVariablesTf(id, allowed) },
    { path: `terraform/modules/${MODULE_VERSION}/outputs.tf`, content: moduleOutputsTf(id) },
  ];
  for (const m of allowed) {
    files.push({ path: `terraform/cells/${m}/versions.tf`, content: versionsTf(id) });
    files.push({
      path: `terraform/cells/${m}/main.tf`,
      content: cellMainTf({ experimentId: id, region: spec.target.region, memoryMb: m, boundary, architecture, timeoutSeconds: TIMEOUT_SECONDS, concurrency, logRetentionDays: LOG_RETENTION_DAYS }),
    });
  }
  for (const p of spec.matrix.payloads) {
    const event = payloadEvent(p);
    files.push({ path: `fixtures/payloads/${p}.json`, content: json(event) });
    files.push({ path: `fixtures/expected/${p}.json`, content: json(expectedOutput(event)) });
  }
  for (const [name, event] of Object.entries(ERROR_FIXTURES)) {
    files.push({ path: `fixtures/errors/${name}.json`, content: json(event) });
    files.push({ path: `fixtures/expected/${name}.json`, content: json(expectedOutput(event)) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest: Manifest = {
    schema: "moks.lab.experiment-source/1",
    generator: GENERATOR_VERSION,
    module: MODULE_VERSION,
    experimentId: id,
    specDigest,
    recipe: spec.recipe,
    policyVersion: policy.version,
    pins: PINS,
    cells: allowed.map((m) => ({ memoryMb: m, dir: `terraform/cells/${m}` })),
    excluded,
    files: files.map((f) => ({ path: f.path, sha256: sha(f.content), bytes: Buffer.byteLength(f.content) })),
    sourceDigest: sourceDigest(files),
  };
  return { files, manifest, manifestFile: { path: "manifest.json", content: json(JSON.parse(canonicalJson(manifest))) } };
}
