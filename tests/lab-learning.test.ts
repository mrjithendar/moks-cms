import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { FIXTURE, commandDigest, envelopeFor, imageDigest, recipeDigest, replay, storeEvidence, type Replayed } from "./lab-learning-helpers";

/**
 * KAN-218 (D-423, migration 0132): learn from the Lab's execution history and propose recipe improvements. Replays
 * synthetic fixtures with consistent and intermittent failures and shows confidence and insufficient-data states;
 * refuses evidence reuse across sites, versions, stale signatures and modified commands; drafts one actionable recipe
 * proposal linked to reproducible failures without changing any recipe, target or evidence. No network, no cluster.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/settings", useSearchParams: () => new URLSearchParams() }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const KEY_SECRET = "k".repeat(40);
const { countersignKey } = await import("@/lib/lab/signed-evidence");
const KEY = countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: KEY_SECRET })!;
const { analyse, wilson } = await import("@/lib/lab-learning/analysis");
const { learningConfig } = await import("@/lib/lab-learning/config");
const { classifyRun, commandSetDigest, sanitizeInputs, sanitizeText, toolchainDigestOf, inputDigestOf } = await import("@/lib/lab-learning/outcomes");
const { checkReuse } = await import("@/lib/lab-learning/reuse");
const { createProposal, findReusableEvidence, learningAnalysis, listOutcomes, recordOutcome, reviewProposal } = await import("@/lib/lab-learning/store");
const listRoute = await import("@/app/api/admin/lab/learning/route");
const proposalsRoute = await import("@/app/api/admin/lab/learning/proposals/route");
const proposalRoute = await import("@/app/api/admin/lab/learning/proposals/[id]/route");
const { LabLearningView } = await import("@/app/admin/settings/sections/lab-learning");
const { renderToStaticMarkup } = await import("react-dom/server");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const WHO = { id: "admin", label: "admin@example.com" };
const req = (url: string, method = "GET", body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const base = learningConfig({});
const CFG = { ...base, suggestions: true, reuse: true, windowDays: 180 };
const NOW = new Date("2026-12-10T20:00:00Z");
const deps = (over: Partial<typeof CFG> = {}) => ({ db, cfg: { ...CFG, ...over }, now: NOW });

let db: Db;
let runs: Replayed[];
const series = (name: string) => FIXTURE.series.find((s) => s.name === name)!;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  currentUser = ADMIN;
  runs = await replay(db, KEY);
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("migration 0132 (KAN-218)", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0132_lab_learning.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0132_lab_learning.down.sql");
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;
  const D = `sha256:${"a".repeat(64)}`;
  const ins = (outcome: string, cls: string | null, digest = D) =>
    db.execute(sql`insert into lab_execution_outcome (run_id, site, recipe_id, recipe_version, recipe_digest, environment, toolchain_digest, input_digest, outcome, failure_class)
      values (${`r-${Math.random()}`}, 's', 'x', 1, ${digest}, 'e', ${D}, ${D}, ${outcome}, ${cls})`);

  it("refuses inconsistent outcomes and any proposal state but draft, reviewed or rejected; applies twice and rolls back", async () => {
    await expect(ins("passed", "exit:1:x")).rejects.toThrow(); // a pass has no failure class
    await expect(ins("failed", null)).rejects.toThrow(); // a failure has one
    await expect(ins("promoted", "x")).rejects.toThrow();
    await expect(ins("failed", "exit:1:x", "sha256:short")).rejects.toThrow();
    await ins("failed", "exit:1:x");
    const prop = (status: string, reviewed = "null") =>
      db.execute(sql.raw(`insert into lab_recipe_proposal (problem_key, recipe_id, recipe_version, recipe_digest, kind, failure_class, title, rationale, outcome_ids, status, reviewed_by, reviewed_at)
        values ('p-${Math.random()}', 'x', 1, '${D}', 'deterministic', 'exit:1:x', 't', 'r', '["a"]', '${status}', ${reviewed}, ${reviewed === "null" ? "null" : "now()"})`));
    for (const s of ["promoted", "applied", "merged"]) await expect(prop(s, "'a'")).rejects.toThrow();
    await expect(prop("reviewed")).rejects.toThrow(); // reviewed needs a reviewer and a time
    await expect(db.execute(sql`insert into lab_recipe_proposal (problem_key, recipe_id, recipe_version, recipe_digest, kind, failure_class, title, rationale, outcome_ids) values ('p', 'x', 1, ${D}, 'deterministic', 'c', 't', 'r', '[]')`)).rejects.toThrow(); // must link failing runs
    await prop("draft");
    await run(UP);
    await run(DOWN);
    for (const t of ["lab_execution_outcome", "lab_recipe_proposal"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("lab_signed_evidence")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0132_lab_learning.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_execution_outcome")).toBe(true);
  });
});

describe("replayed history: consistent and intermittent failures, confidence and insufficient data", () => {
  it("defaults every switch to the safe state", () => {
    expect(base).toMatchObject({ suggestions: false, reuse: false, reuseMaxAgeMs: 24 * 3600_000, minSample: 5, windowDays: 30 });
    expect(learningConfig({ LAB_LEARNING_SUGGESTIONS: "on", LAB_EVIDENCE_REUSE: "ON", LAB_EVIDENCE_REUSE_MAX_AGE_HOURS: "9999", LAB_LEARNING_MIN_SAMPLE: "1" })).toMatchObject({ suggestions: true, reuse: true, reuseMaxAgeMs: 168 * 3600_000, minSample: 3 });
  });

  it("computes the Wilson interval", () => {
    expect(wilson(8, 8).lower).toBeCloseTo(8 / (8 + 1.96 ** 2), 6);
    expect(wilson(0, 0)).toEqual({ lower: 0, upper: 1 });
    const w = wilson(5, 12);
    expect(w.lower).toBeGreaterThan(0.19);
    expect(w.lower).toBeLessThan(0.2);
    expect(w.upper).toBeGreaterThan(0.6);
  });

  it("classifies, scores and ranks the problems", async () => {
    const { analysis } = await learningAnalysis(deps());
    expect(analysis.runs).toBe(FIXTURE.series.reduce((n, s) => n + s.results.length, 0));
    expect(analysis.contexts).toBe(5);
    const by = (recipe: string, cls: string, tool?: string) =>
      analysis.problems.find((p) => p.context.recipeId === recipe && p.failureClass === cls && (!tool || p.context.inputDigest === inputDigestOf({ tool })))!;

    const consistent = by("cli-tool-version", "exit:1:version", "terraform");
    expect(consistent).toMatchObject({ kind: "deterministic", intermittent: false, state: "ok", frequency: 8, actionable: true, runs: { total: 8, decisive: 8, passed: 0, inconclusive: 0 } });
    expect(consistent.confidence).toBeCloseTo(8 / (8 + 1.96 ** 2), 6);

    const flaky = by("browser-screenshot", "exit:1:open");
    expect(flaky).toMatchObject({ kind: "transient", intermittent: true, state: "ok", frequency: 5, actionable: true, runs: { total: 12, decisive: 12, passed: 7 } });
    expect(flaky.confidence).toBeCloseTo(wilson(5, 12).lower, 6);
    expect(flaky.note).toContain("flaky");

    const few = by("cli-tool-version", "exit:2:version", "helm");
    expect(few).toMatchObject({ state: "insufficient_data", confidence: null, actionable: false, score: 0, frequency: 2 });
    expect(few.note).toBe("insufficient data: 3 decisive runs, 5 needed");

    const refused = by("browser-headed-check", "refused");
    expect(refused).toMatchObject({ kind: "inconclusive", state: "ok", actionable: false, frequency: 6, runs: { decisive: 0, inconclusive: 6 } });

    const slow = by("browser-screenshot", "timeout:open");
    expect(slow).toMatchObject({ kind: "transient", intermittent: true, frequency: 2, actionable: false });
    expect(slow.note).toBe("confidence 9.7 % is below 10 %");

    // frequency x confidence x impact: the consistent failure first, then the flaky one.
    expect(analysis.problems[0]!.key).toBe(consistent.key);
    expect(analysis.problems[1]!.key).toBe(flaky.key);
    expect(analysis.flakyRecipes).toEqual([{ recipeId: "browser-screenshot", recipeVersion: 1, contexts: 2 }]);

    // More of the same runs lift insufficient data to a confidence (no other change).
    const more = await listOutcomes(deps());
    const helm = more.filter((o) => o.failureClass === "exit:2:version");
    const grown = analyse([...more, ...helm.map((o, i) => ({ ...o, id: `x${i}`, runId: `x${i}` })), ...helm.map((o, i) => ({ ...o, id: `y${i}`, runId: `y${i}` }))], CFG);
    expect(grown.problems.find((p) => p.failureClass === "exit:2:version")).toMatchObject({ state: "ok", frequency: 6 });
  });

  it("stores outcomes sanitised and is idempotent per run attempt", async () => {
    const stored = await listOutcomes(deps());
    const all = JSON.stringify(stored);
    for (const leak of ["10.0.3.7", "fixtureToken0123", "/tmp/lab-run", "fixtureSession", "session="]) expect(all).not.toContain(leak);
    const shot = stored.find((o) => o.recipeId === "browser-screenshot" && String(o.inputs.url).includes("/docs"))!;
    expect(shot.inputs).toEqual({ url: "https://example.com/docs" });
    expect(shot.inputsRedacted).toBe(true);
    expect(shot.inputDigest).toBe(inputDigestOf(series("intermittent").inputs)); // the digest is of the real inputs
    const again = await replay(db, KEY, { ...FIXTURE, series: [series("consistent")] }); // no passes: no evidence rows to repeat
    expect(again.map((r) => r.outcomeId)).toEqual(runs.filter((r) => r.series === "consistent").map((r) => r.outcomeId));
    expect((await listOutcomes(deps())).length).toBe(stored.length);
    await expect(recordOutcome({ ...stored[0]!, runId: "bad", outcome: "passed", failureClass: "exit:1:x" }, { db })).rejects.toThrow(/failureClass/);
  });

  it("maps the runner's outcomes to failure classes", () => {
    expect(classifyRun({ outcome: "error", steps: [{ id: "setup", kind: "setup", status: "error", detail: "OSError: no display" }] })).toMatchObject({ outcome: "error", failureClass: "setup_error" });
    expect(classifyRun({ outcome: "paused", plan: { reasons: ["tool kubectl is not approved"] } })).toMatchObject({ outcome: "paused", failureClass: "paused" });
    expect(classifyRun({ outcome: "failed", steps: [{ id: "check", status: "failed", exitCode: 0, detail: "stdout did not match" }] })).toMatchObject({ failureClass: "output_mismatch:check" });
    expect(classifyRun({ outcome: "failed", steps: [], missingArtifacts: ["shot.png"] })).toMatchObject({ failureClass: "artifact_missing:shot-png" });
    expect(classifyRun({ outcome: "weird" })).toMatchObject({ outcome: "inconclusive", failureClass: "no_observation" });
    expect(sanitizeText("Authorization: Bearer abc.def.ghi to ops@example.com at seo-lab-run-1 on api.svc.cluster.local")).toBe("Authorization: Bearer [redacted] to <email> at <lab-run> on <cluster-service>");
    expect(sanitizeInputs({ url: "https://u:p@example.com/a?x=1#y", api_token: "s3cret", n: 3 })).toEqual({ inputs: { url: "https://example.com/a", n: 3 }, redacted: true });
  });
});

describe("evidence reuse needs exact compatibility, freshness and provenance", () => {
  const s = () => series("intermittent");
  const tc = () => ({ ...FIXTURE.toolchain, image: imageDigest(FIXTURE.toolchain.image) });
  const request = (over: Record<string, unknown> = {}) => ({
    site: FIXTURE.site,
    recipeId: s().recipe,
    recipeVersion: s().version,
    recipeDigest: recipeDigest(s().recipe, s().version),
    environment: s().environment,
    toolchainDigest: toolchainDigestOf(tc()),
    inputDigest: inputDigestOf(s().inputs),
    commandDigest: commandSetDigest([{ command_sha256: commandDigest(s()) }]),
    ...over,
  });
  const env = { LAB_EVIDENCE_COUNTERSIGN_KEY: KEY_SECRET };
  const lastPass = () => runs.filter((r) => r.series === "intermittent" && r.result === "P").at(-1)!;
  const fresh = () => new Date(lastPass().at.getTime() + 3600_000);

  it("reuses the latest matching pass when everything matches", async () => {
    const d = await findReusableEvidence(request(), { db, cfg: CFG, env, now: fresh() });
    expect(d).toMatchObject({ reuse: true, outcomeId: lastPass().outcomeId, evidenceId: lastPass().evidenceId });
  });

  it.each([
    ["reuse is off", { cfg: { ...CFG, reuse: false } }, {}],
    ["another site", {}, { site: "other-site.example" }],
    ["another recipe version", {}, { recipeVersion: 2 }],
    ["recipe changed", {}, { recipeDigest: recipeDigest("browser-screenshot", 99) }],
    ["another environment", {}, { environment: "linux-lab/sandbox/container" }],
    ["another toolchain", {}, { toolchainDigest: toolchainDigestOf({ ...FIXTURE.toolchain, image: imageDigest("other"), tools: { chromium: "132" } }) }],
    ["other inputs", {}, { inputDigest: inputDigestOf({ url: "https://example.com/other" }) }],
    ["command changed", {}, { commandDigest: `sha256:${"0".repeat(64)}` }],
    ["no earlier run", {}, { recipeId: "claude-code-sample" }],
  ])("refuses: %s", async (reason, over, reqOver) => {
    const d = await findReusableEvidence(request(reqOver), { db, cfg: CFG, env, now: fresh(), ...over });
    expect(d).toMatchObject({ reuse: false, reason });
  });

  it("refuses stale, expired and future signatures", async () => {
    expect(await findReusableEvidence(request(), { db, cfg: CFG, env, now: new Date(lastPass().at.getTime() + 25 * 3600_000) })).toMatchObject({ reuse: false, reason: "stale" });
    expect(await findReusableEvidence(request(), { db, cfg: { ...CFG, reuseMaxAgeMs: 90 * 86_400_000 }, env, now: new Date(lastPass().at.getTime() + 31 * 86_400_000) })).toMatchObject({ reuse: false, reason: "expired" });
    // An hour before the last pass, that pass is "signed in the future" (an earlier pass is still reusable then).
    const [o] = (await listOutcomes(deps())).filter((x) => x.id === lastPass().outcomeId);
    const row = (await (await import("@/lib/lab/evidence-ingest")).evidenceRows([lastPass().evidenceId!], db)).get(lastPass().evidenceId!)!;
    expect(checkReuse(request(), { outcome: o!, evidence: row }, { enabled: true, key: KEY, now: new Date(lastPass().at.getTime() - 3600_000), maxAgeMs: CFG.reuseMaxAgeMs })).toMatchObject({ reuse: false, reason: "signed in the future" });
  });

  it("trusts the signed envelope, not the outcome row: a modified command or another site's evidence is refused", async () => {
    const [o] = (await listOutcomes(deps())).filter((x) => x.id === lastPass().outcomeId);
    const ev = (await import("@/lib/lab/evidence-ingest")).evidenceRows;
    const row = (await ev([lastPass().evidenceId!], db)).get(lastPass().evidenceId!)!;
    const ctx = { enabled: true, key: KEY, now: fresh(), maxAgeMs: CFG.reuseMaxAgeMs };
    expect(checkReuse(request(), { outcome: o!, evidence: row }, ctx)).toMatchObject({ reuse: true });
    // The row claims a modified command, and the request asks for it: the envelope's commands disagree.
    const modified = `sha256:${"1".repeat(64)}`;
    expect(checkReuse(request({ commandDigest: modified }), { outcome: { ...o!, commandDigest: modified }, evidence: row }, ctx)).toMatchObject({ reuse: false, reason: "evidence for other commands" });
    // Evidence countersigned by another site's key never verifies here.
    const otherKey = countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: "o".repeat(40) })!;
    const foreign = await storeEvidence(db, envelopeFor(s(), "foreign-1", "P", lastPass().at), otherKey, lastPass().at);
    const foreignRow = (await ev([foreign], db)).get(foreign)!;
    expect(checkReuse(request(), { outcome: { ...o!, evidenceId: foreign }, evidence: foreignRow }, ctx)).toMatchObject({ reuse: false, reason: "countersignature does not match" });
    // A tampered envelope, a failed run and a quarantined session are refused too.
    expect(checkReuse(request(), { outcome: o!, evidence: { ...row, envelope: { ...(row.envelope as object), tools: { chromium: "999" } } } }, ctx)).toMatchObject({ reuse: false, reason: "envelope changed" });
    expect(checkReuse(request(), { outcome: { ...o!, session: "quarantined" }, evidence: row }, ctx)).toMatchObject({ reuse: false, reason: "not a pass" });
  });
});

describe("recipe proposals: drafted from history, linked to reproducible failures, never applied", () => {
  const recipesDir = path.resolve(import.meta.dirname, "..", "seo-agent", "app", "data", "lab_recipes");
  const recipeHashes = () => readdirSync(recipesDir).map((f) => `${f}:${createHash("sha256").update(readFileSync(path.join(recipesDir, f))).digest("hex")}`);
  const counts = async () => rowsOf(await db.execute(sql`select (select count(*) from lab_signed_evidence)::int as evidence, (select count(*) from lab_target)::int as targets, (select count(*) from lab_execution_outcome)::int as outcomes`))[0];

  it("drafts one actionable proposal for the consistent failure without changing any recipe, target or evidence", async () => {
    const before = { recipes: recipeHashes(), rows: await counts() };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const { analysis } = await learningAnalysis(deps());
    const problem = analysis.problems.find((p) => p.failureClass === "exit:1:version")!;
    await expect(createProposal(WHO, problem.key, deps({ suggestions: false }))).rejects.toThrow(/Suggestions are off/);
    const p = await createProposal(WHO, problem.key, deps());
    expect(p).toMatchObject({ status: "draft", kind: "deterministic", recipe: "cli-tool-version v1", failureClass: "exit:1:version" });
    // Linked to the eight failing runs, all with the same reproducer key: reproducible failures.
    const linked = (await listOutcomes(deps())).filter((o) => p.outcomeIds.includes(o.id));
    expect(linked).toHaveLength(8);
    expect(new Set(linked.map((o) => [o.recipeDigest, o.environment, o.toolchainDigest, o.inputDigest, o.failureClass].join("|"))).size).toBe(1);
    expect(linked.map((o) => o.id).sort()).toEqual(runs.filter((r) => r.series === "consistent").map((r) => r.outcomeId).sort());
    const repro = p.reproducer as { recipe: string; version: number; inputs: Record<string, unknown>; runs: unknown[]; replay: string; expect: string };
    expect(repro).toMatchObject({ recipe: "cli-tool-version", version: 1, inputs: { tool: "terraform" } });
    expect(repro.runs).toHaveLength(8);
    expect(repro.replay).toContain("python3 -m app.execution.lab_recipe_runner --recipe cli-tool-version --inputs '{\"tool\":\"terraform\"}'");
    expect(repro.expect).toBe("exits with exit:1:version on every replay");
    expect(p.tests).toHaveLength(3);
    expect(p.tests[0]).toContain("seo-agent/tests/test_lab_recipes.py");
    expect((p.change as { file: string; versionAfter: number }).file).toBe("seo-agent/app/data/lab_recipes/cli-tool-version.toml");
    expect(p.rationale).toContain("8 of 8 decisive runs");
    expect(JSON.stringify(p)).not.toMatch(/10\.0\.3\.7|fixtureToken0123|\/tmp\/lab-run/);
    // Nothing else changed: no recipe file, no target, no evidence, no history row, no network call.
    expect(recipeHashes()).toEqual(before.recipes);
    expect(await counts()).toEqual(before.rows);
    expect(fetchSpy).not.toHaveBeenCalled();
    const audit = (await db.select().from(schema.auditLog)).filter((a) => a.action.startsWith("lab.learning."));
    expect(audit.map((a) => a.action)).toEqual(["lab.learning.proposal.draft"]);
  });

  it("refuses a problem that is not actionable and a second open draft; review and reject are final", async () => {
    const { analysis } = await learningAnalysis(deps());
    const few = analysis.problems.find((p) => p.state === "insufficient_data")!;
    await expect(createProposal(WHO, few.key, deps())).rejects.toMatchObject({ status: 422 });
    const refused = analysis.problems.find((p) => p.kind === "inconclusive")!;
    await expect(createProposal(WHO, refused.key, deps())).rejects.toMatchObject({ status: 422 });
    await expect(createProposal(WHO, "p-0000000000000000", deps())).rejects.toMatchObject({ status: 404 });
    const flaky = analysis.problems.find((p) => p.failureClass === "exit:1:open")!;
    const p = await createProposal(WHO, flaky.key, deps());
    expect(p.kind).toBe("transient");
    expect((p.reproducer as { inputsRedacted: boolean }).inputsRedacted).toBe(true);
    await expect(createProposal(WHO, flaky.key, deps())).rejects.toMatchObject({ status: 409 });
    const done = await reviewProposal(WHO, p.id, "review", "Write it as v2 with a wait_for", deps());
    expect(done).toMatchObject({ status: "reviewed", reviewedBy: "admin@example.com", reviewNote: "Write it as v2 with a wait_for" });
    await expect(reviewProposal(WHO, p.id, "reject", "", deps())).rejects.toMatchObject({ status: 409 });
    const again = await createProposal(WHO, flaky.key, deps()); // a reviewed one no longer blocks a new draft
    expect((await reviewProposal(WHO, again.id, "reject", "", deps())).status).toBe("rejected");
    const rows = await db.select().from(schema.labRecipeProposal).where(eq(schema.labRecipeProposal.problemKey, flaky.key));
    expect(rows.map((r) => r.status).sort()).toEqual(["rejected", "reviewed"]);
  });

  it("serves the analysis and the proposals through admin-only routes", async () => {
    vi.stubEnv("LAB_LEARNING_SUGGESTIONS", "on");
    vi.stubEnv("LAB_LEARNING_WINDOW_DAYS", "180");
    currentUser = AUTHOR;
    expect((await listRoute.GET(req("/api/admin/lab/learning"))).status).toBe(403);
    currentUser = ADMIN;
    const res = await listRoute.GET(req("/api/admin/lab/learning"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { switches: { suggestions: boolean; reuse: boolean }; analysis: { problems: { key: string; actionable: boolean; kind: string }[] } };
    expect(body.switches).toMatchObject({ suggestions: true, reuse: false });
    const key = body.analysis.problems.find((p) => p.actionable && p.kind === "deterministic")!.key;
    expect((await proposalsRoute.POST(req("/api/admin/lab/learning/proposals", "POST", { problemKey: "nope" }))).status).toBe(400);
    const created = await proposalsRoute.POST(req("/api/admin/lab/learning/proposals", "POST", { problemKey: key }));
    expect(created.status).toBe(201);
    const { proposal } = (await created.json()) as { proposal: { id: string } };
    const reviewed = await proposalRoute.PATCH(req(`/api/admin/lab/learning/proposals/${proposal.id}`, "PATCH", { action: "review" }), { params: Promise.resolve({ id: proposal.id }) });
    expect(reviewed.status).toBe(200);
    expect(((await reviewed.json()) as { proposal: { status: string } }).proposal.status).toBe("reviewed");
  });
});

describe("Lab settings page: execution history (KAN-218)", () => {
  it("draws problems with their kind, confidence or insufficient data, and the proposals, without secrets", async () => {
    const { analysis } = await learningAnalysis(deps());
    const key = analysis.problems[0]!.key;
    await createProposal(WHO, key, deps());
    const { listProposals } = await import("@/lib/lab-learning/store");
    const data = { switches: { suggestions: true, reuse: false, reuseMaxAgeHours: 24, minSample: 5, windowDays: 30 }, analysis, proposals: await listProposals({ db }), error: null };
    const html = renderToStaticMarkup(LabLearningView({ data }));
    for (const words of ["Execution history (35 runs)", "Deterministic", "Transient (intermittent)", "Inconclusive", "Insufficient data", "Draft proposal", "Flaky recipes: browser-screenshot v1", "Recipe proposals (1)", "Mark reviewed", "Review note", "Evidence reuse: off"]) {
      expect(html).toContain(words);
    }
    for (const leak of ["10.0.3.7", "fixtureToken0123", "fixtureSession"]) expect(html).not.toContain(leak);
    const off = renderToStaticMarkup(LabLearningView({ data: { ...data, switches: { ...data.switches, suggestions: false } } }));
    expect(off).not.toContain("Draft proposal");
    expect(off).toContain("suggestions off");
  });
});
