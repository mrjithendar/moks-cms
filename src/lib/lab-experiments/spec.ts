import { createHash } from "node:crypto";
import { z } from "zod";
import lambdaPythonVsGo from "./recipes/aws-lambda-python-vs-go.v1.json";

/**
 * Cloud experiment specifications for the Lab (KAN-211, D-416).
 *
 * A recipe (recipes/*.json, schema moks.lab.experiment-recipe/1) is versioned in Git and fixes what is compared and how:
 * research question, hypothesis, controls, test matrix, repeat counts, required tools, cloud capabilities, quotas and
 * the identity it needs. An experiment adds who owns it and where it runs: the sandbox account, region, budget,
 * deadline and teardown owner. The two together are the specification (schema moks.lab.experiment/1), stored with its
 * sha256 digest; the digest is what an approval binds, so any later change is drift and needs a new approval.
 *
 * Only real AWS accounts can be the target of a cloud experiment. An unsupported provider (Azure, GCP: D-413), a
 * custom endpoint or an emulator (moto, LocalStack, the Lab's emulator sidecars) cannot be written into a
 * specification: such checks are in-cluster Lab checks (D-231), never reported as cloud results.
 */

export const RECIPE_SCHEMA = "moks.lab.experiment-recipe/1";
export const SPEC_SCHEMA = "moks.lab.experiment/1";

const ID = /^[a-z0-9][a-z0-9-]{2,47}$/;
const AWS_REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

export const recipeSchema = z
  .object({
    schema: z.literal(RECIPE_SCHEMA),
    id: z.string().regex(ID),
    version: z.number().int().min(1),
    title: z.string().min(3).max(120),
    about: z.string().max(600),
    researchQuestion: z.string().min(10).max(600),
    hypothesis: z.string().min(10).max(800),
    controls: z.array(z.string().min(5).max(300)).min(1).max(20),
    matrix: z
      .object({
        runtimes: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9-]{0,19}$/), runtime: z.string().min(3).max(40), handler: z.string().min(1).max(80) }).strict()).min(2).max(4),
        architectures: z.array(z.enum(["arm64", "x86_64"])).min(1),
        memoryMb: z.array(z.number().int().min(128).max(10240)).min(1).max(8),
        payloads: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/)).min(1).max(6),
        concurrency: z.array(z.number().int().min(1).max(10)).min(1).max(4),
      })
      .strict(),
    repeats: z.object({ independentRounds: z.number().int().min(1).max(10), coldStartsPerCell: z.number().int().min(1).max(500), warmRequestsPerCell: z.number().int().min(1).max(5000) }).strict(),
    requiredTools: z.array(z.string().regex(/^[a-z0-9][a-z0-9+._-]{0,39}$/)).min(1).max(20),
    cloudCapabilities: z.array(z.object({ id: z.string().regex(/^[a-z][a-z0-9.-]{2,39}$/), about: z.string().max(300) }).strict()).max(12),
    quotas: z.array(z.object({ service: z.string().regex(/^[a-z0-9-]{2,30}$/), name: z.string().min(3).max(80), minimum: z.number().positive() }).strict()).max(12),
    identity: z.object({ provider: z.literal("aws"), federation: z.literal("workload-identity"), boundary: z.string().regex(/^[A-Za-z0-9+=,.@_-]{1,128}$/) }).strict(),
    defaults: z.object({ region: z.string().regex(AWS_REGION), budgetUsd: z.number().positive().max(100), deadlineDays: z.number().int().min(1).max(60) }).strict(),
    evidence: z.array(z.string().min(3).max(200)).min(1).max(20),
  })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;

/** Every recipe in Git, by `id@version`. A new version is a new entry; old ones stay so old experiments still resolve. */
export const RECIPES: Record<string, Recipe> = Object.fromEntries([lambdaPythonVsGo].map((r) => recipeSchema.parse(r)).map((r) => [`${r.id}@${r.version}`, r]));

export function latestRecipe(id: string): Recipe | null {
  const all = Object.values(RECIPES).filter((r) => r.id === id);
  return all.length ? all.reduce((a, b) => (b.version > a.version ? b : a)) : null;
}

/** What a person gives to make an experiment from a recipe. Strict: nothing else, in particular no endpoint. */
export const experimentInput = z
  .object({
    recipeId: z.string().regex(ID),
    recipeVersion: z.number().int().min(1).optional(),
    experimentId: z.string().trim().regex(ID, "experimentId: 3 to 48 lowercase letters, digits or hyphens"),
    title: z.string().trim().min(3).max(160).optional(),
    calendarItemId: z.string().trim().max(80).optional(),
    provider: z.literal("aws").default("aws"),
    accountId: z.string().uuid().optional(),
    region: z.string().trim().regex(AWS_REGION, "region: an AWS region such as eu-central-1").optional(),
    budgetUsd: z.number().positive().max(100).optional(),
    deadline: z.string().datetime({ offset: true }).optional(),
    teardownOwner: z.string().trim().min(3).max(120),
  })
  .strict();
export type ExperimentInput = z.input<typeof experimentInput>;

export type ExperimentSpec = {
  schema: typeof SPEC_SCHEMA;
  experimentId: string;
  title: string;
  recipe: { id: string; version: number; digest: string };
  calendarItemId: string | null;
  target: { kind: "real-cloud"; provider: "aws"; accountId: string | null; region: string };
  researchQuestion: string;
  hypothesis: string;
  controls: string[];
  matrix: Recipe["matrix"];
  repeats: Recipe["repeats"];
  requiredTools: string[];
  cloudCapabilities: Recipe["cloudCapabilities"];
  quotas: Recipe["quotas"];
  identity: Recipe["identity"];
  budget: { capUsd: number; currency: "USD" };
  deadline: string;
  evidence: string[];
  teardownOwner: string;
};

/** Keys and values that would turn a cloud experiment into an emulator or another provider's run. */
const EMULATOR_KEYS = ["endpoint", "endpointUrl", "endpoint_url", "emulator", "localstack", "moto", "awsEndpoint", "AWS_ENDPOINT_URL"];
const EMULATOR_VALUE = /(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|localstack|moto|minio|seaweed|azurite|\.svc\.cluster\.local|:4566\b|:5000\b)/i;

/**
 * Reasons this input cannot be a real cloud experiment, before schema checks so the person gets a plain answer:
 * an unsupported provider, an endpoint override, or anything pointing at an emulator.
 */
export function notRealCloud(raw: unknown): string[] {
  const out: string[] = [];
  if (!raw || typeof raw !== "object") return out;
  const o = raw as Record<string, unknown>;
  if (o.provider !== undefined && o.provider !== "aws") {
    out.push(`unsupported_provider: ${String(o.provider)} has no cloud adapter (only AWS is implemented, D-413); it cannot be a cloud experiment.`);
  }
  for (const k of Object.keys(o)) {
    if (EMULATOR_KEYS.some((e) => e.toLowerCase() === k.toLowerCase())) out.push(`emulator: "${k}" points the experiment away from the real cloud; emulator checks are in-cluster Lab checks, never cloud results.`);
  }
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "string" && EMULATOR_VALUE.test(v) && k !== "title") out.push(`emulator: ${k} names a local or emulated endpoint; a cloud experiment runs against the real provider only.`);
  }
  return [...new Set(out)];
}

/** JSON with sorted keys, so the same content always has the same digest. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
export const digestOf = (v: unknown) => sha256(canonicalJson(v));

export type CompileResult = { ok: true; spec: ExperimentSpec; digest: string } | { ok: false; problems: string[] };

/** Recipe + experiment input → specification and digest, or every problem in words. Nothing is probed or stored here. */
export function compileSpec(raw: unknown, now = new Date()): CompileResult {
  const blocked = notRealCloud(raw);
  if (blocked.length) return { ok: false, problems: blocked };
  const parsed = experimentInput.safeParse(raw);
  if (!parsed.success) return { ok: false, problems: parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`) };
  const input = parsed.data;
  const recipe = input.recipeVersion ? RECIPES[`${input.recipeId}@${input.recipeVersion}`] : latestRecipe(input.recipeId);
  if (!recipe) return { ok: false, problems: [`recipe: no recipe ${input.recipeId}${input.recipeVersion ? ` version ${input.recipeVersion}` : ""} in Git.`] };
  const deadline = input.deadline ? new Date(input.deadline) : new Date(now.getTime() + recipe.defaults.deadlineDays * 86_400_000);
  if (deadline.getTime() <= now.getTime()) return { ok: false, problems: ["deadline: the deadline has already passed."] };
  const spec: ExperimentSpec = {
    schema: SPEC_SCHEMA,
    experimentId: input.experimentId,
    title: input.title ?? recipe.title,
    recipe: { id: recipe.id, version: recipe.version, digest: digestOf(recipe) },
    calendarItemId: input.calendarItemId ?? null,
    target: { kind: "real-cloud", provider: "aws", accountId: input.accountId ?? null, region: input.region ?? recipe.defaults.region },
    researchQuestion: recipe.researchQuestion,
    hypothesis: recipe.hypothesis,
    controls: recipe.controls,
    matrix: recipe.matrix,
    repeats: recipe.repeats,
    requiredTools: recipe.requiredTools,
    cloudCapabilities: recipe.cloudCapabilities,
    quotas: recipe.quotas,
    identity: recipe.identity,
    budget: { capUsd: input.budgetUsd ?? recipe.defaults.budgetUsd, currency: "USD" },
    deadline: deadline.toISOString(),
    evidence: recipe.evidence,
    teardownOwner: input.teardownOwner,
  };
  return { ok: true, spec, digest: digestOf(spec) };
}

/** A stored specification read back: still a real-cloud AWS experiment with every field the planner needs. */
export function isRealCloudSpec(spec: unknown): spec is ExperimentSpec {
  const s = spec as ExperimentSpec | null;
  return !!s && s.schema === SPEC_SCHEMA && s.target?.kind === "real-cloud" && s.target.provider === "aws" && typeof s.teardownOwner === "string" && s.teardownOwner.length >= 3;
}
