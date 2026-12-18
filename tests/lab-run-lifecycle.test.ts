import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { FIXTURE, commandDigest, envelopeFor, imageDigest, recipeDigest, replay, runnerDoc, type Replayed } from "./lab-learning-helpers";

/**
 * KAN-218 / KAN-219 wiring (D-446): a finished Lab run reaches the execution history (`recordOutcome`) and the cost
 * ledger (`linkRun`), and evidence reuse (`findReusableEvidence`) is asked before a verification is dispatched, through
 * src/lib/lab/run-lifecycle.ts. Fixtures only: no Lab, cluster, provider or model is reached.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
// The Lab Manager's confirmation of its own signature (POST /internal/lab/evidence/verify): a fixture answer.
const verifyLabEvidence = vi.fn(async () => ({ valid: true, reason: "" }));
vi.mock("@/lib/seo-agent/client", () => ({ verifyLabEvidence: (...a: unknown[]) => verifyLabEvidence(...(a as [])) }));

const KEY_SECRET = "k".repeat(40);
const { countersignKey } = await import("@/lib/lab/signed-evidence");
const KEY = countersignKey({ LAB_EVIDENCE_COUNTERSIGN_KEY: KEY_SECRET })!;
const { labSwitches, labRunFinished, reuseBeforeDispatch, recipeRunFinished } = await import("@/lib/lab/run-lifecycle");
const { labEvidenceCallback } = await import("@/lib/lab/evidence-ingest");
const { commandSetDigest, inputDigestOf, toolchainDigestOf, outcomeFromRecipeEvidence } = await import("@/lib/lab-learning/outcomes");
const { log } = await import("@/lib/log");
type OutcomeInput = import("@/lib/lab-learning/outcomes").OutcomeInput;

const ON = "on";
let db: Db;
beforeEach(async () => {
  db = await freshDb();
  verifyLabEvidence.mockClear();
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const outcomes = async () => rowsOf<{ id: string; run_id: string; attempt: number; outcome: string; failure_class: string | null; evidence_id: string | null; site: string }>(await db.execute(sql`select id::text as id, run_id, attempt, outcome, failure_class, evidence_id::text as evidence_id, site from lab_execution_outcome order by recorded_at, run_id`));
const links = async () => db.select().from(schema.labCostRunLink);

const series = (name: string) => FIXTURE.series.find((s) => s.name === name)!;
const TC = { ...FIXTURE.toolchain, image: imageDigest(FIXTURE.toolchain.image) };
/** One fixture run's outcome as the history would store it (synthetic, from the replay fixture). */
function fixtureOutcome(runId: string, result = "P"): OutcomeInput {
  const s = series("intermittent");
  const at = new Date("2026-12-18T08:00:00Z");
  return outcomeFromRecipeEvidence(runnerDoc(s, result, at), { site: FIXTURE.site, runId, envelope: envelopeFor(s, runId, result, at), evidenceId: null })!;
}
const link = (runId: string, over: Record<string, unknown> = {}) => ({ runId, configKey: "browser-screenshot@1", flowRunIds: ["flow-1"], cleanupSeconds: 12, ...over });

describe("switches (existing runtime settings, nothing new)", () => {
  it("records while any Lab learning or cost switch is on, links only with forecasting, asks reuse only with reuse on", () => {
    expect(labSwitches({})).toEqual({ record: false, link: false, reuse: false });
    expect(labSwitches({ LAB_LEARNING_SUGGESTIONS: ON })).toEqual({ record: true, link: false, reuse: false });
    expect(labSwitches({ LAB_EVIDENCE_REUSE: ON })).toEqual({ record: true, link: false, reuse: true });
    expect(labSwitches({ LAB_COST_FORECAST: ON })).toEqual({ record: true, link: true, reuse: false });
    expect(labSwitches({ LAB_LEARNING_SUGGESTIONS: "off", LAB_EVIDENCE_REUSE: "OFF", LAB_COST_FORECAST: "" })).toEqual({ record: false, link: false, reuse: false });
  });
});

describe("labRunFinished: a finished run is recorded and linked, once", () => {
  it("calls nothing with every switch off (the rollback)", async () => {
    const recordOutcome = vi.fn();
    const linkRun = vi.fn();
    expect(await labRunFinished({ outcome: fixtureOutcome("run-off"), link: link("run-off") }, { db, env: {}, recordOutcome, linkRun })).toEqual({ outcome: "off", link: "off" });
    expect(recordOutcome).not.toHaveBeenCalled();
    expect(linkRun).not.toHaveBeenCalled();
    // And through the real library calls: nothing is stored.
    await labRunFinished({ outcome: fixtureOutcome("run-off"), link: link("run-off") }, { db, env: {} });
    expect(await outcomes()).toHaveLength(0);
    expect(await links()).toHaveLength(0);
  });

  it("records success, failure and inconclusive outcomes; a repeat is a duplicate, never a second row", async () => {
    const env = { LAB_EVIDENCE_REUSE: ON };
    expect(await labRunFinished({ outcome: fixtureOutcome("run-pass"), link: link("run-pass") }, { db, env })).toMatchObject({ outcome: "recorded", link: "off" });
    expect(await labRunFinished({ outcome: fixtureOutcome("run-fail", "exit:1:open"), link: null }, { db, env })).toMatchObject({ outcome: "recorded" });
    const refused = outcomeFromRecipeEvidence(runnerDoc(series("inconclusive"), "refused", new Date("2026-12-18T08:00:00Z")), { site: FIXTURE.site, runId: "run-refused", environment: "linux-lab/sandbox/gui", toolchain: TC })!;
    expect(await labRunFinished({ outcome: refused, link: null }, { db, env })).toMatchObject({ outcome: "recorded" });
    const again = await labRunFinished({ outcome: fixtureOutcome("run-pass"), link: link("run-pass") }, { db, env });
    expect(again.outcome).toBe("duplicate");
    const rows = await outcomes();
    expect(rows.map((r) => [r.run_id, r.outcome, r.failure_class])).toEqual(
      expect.arrayContaining([
        ["run-pass", "passed", null],
        ["run-fail", "failed", "exit:1:open"],
        ["run-refused", "refused", "refused"],
      ]),
    );
    expect(rows).toHaveLength(3);
    expect(await links()).toHaveLength(0); // LAB_COST_FORECAST is off
  });

  it("links for cost with LAB_COST_FORECAST on: idempotent, and a different attribution is refused and only logged", async () => {
    const env = { LAB_COST_FORECAST: ON };
    const warn = vi.spyOn(log, "warn");
    expect(await labRunFinished({ outcome: fixtureOutcome("run-1"), link: link("run-1") }, { db, env, by: "lab:test" })).toMatchObject({ outcome: "recorded", link: "linked" });
    expect(await labRunFinished({ outcome: fixtureOutcome("run-1"), link: link("run-1") }, { db, env })).toMatchObject({ outcome: "duplicate", link: "unchanged" });
    expect(await labRunFinished({ outcome: fixtureOutcome("run-1"), link: link("run-1", { experimentId: "exp-other-1" }) }, { db, env })).toMatchObject({ link: "conflict" });
    const [l] = await links();
    expect(await links()).toHaveLength(1);
    expect(l).toMatchObject({ runId: "run-1", experimentId: null, configKey: "browser-screenshot@1", flowRunIds: ["flow-1"], cleanupSeconds: 12, recordedBy: "lab:test" });
    expect(warn).toHaveBeenCalledWith("lab run not linked for cost", expect.objectContaining({ event: "lab_run_history_skipped", errorType: "PostError409" }));
    expect(await labRunFinished({ outcome: fixtureOutcome("run-2"), link: null }, { db, env })).toMatchObject({ link: "none" });
  });

  it("never throws: a failing library call or an outcome that is not comparable becomes a warning and a state", async () => {
    const env = { LAB_LEARNING_SUGGESTIONS: ON, LAB_COST_FORECAST: ON };
    const warn = vi.spyOn(log, "warn");
    const boom = async () => {
      throw new Error("database is down");
    };
    expect(await labRunFinished({ outcome: fixtureOutcome("run-x"), link: link("run-x") }, { db, env, recordOutcome: boom, linkRun: boom })).toEqual({ outcome: "failed", link: "failed" });
    const bad = { ...fixtureOutcome("run-y"), recipeDigest: "sha256:short" };
    expect((await labRunFinished({ outcome: bad, link: null }, { db, env })).outcome).toBe("not_comparable");
    expect(await labRunFinished({ outcome: null, link: link("run-z", { configKey: "Not A Key" }) }, { db, env })).toEqual({ outcome: "not_comparable", link: "failed" });
    expect(warn).toHaveBeenCalledTimes(4);
    expect(await outcomes()).toHaveLength(0);
  });
});

describe("reuseBeforeDispatch: asked before a verification is dispatched, fails closed", () => {
  let runs: Replayed[];
  const s = () => series("intermittent");
  const request = (over: Record<string, unknown> = {}) => ({
    site: FIXTURE.site,
    recipeId: s().recipe,
    recipeVersion: s().version,
    recipeDigest: recipeDigest(s().recipe, s().version),
    environment: s().environment,
    toolchainDigest: toolchainDigestOf(TC),
    inputDigest: inputDigestOf(s().inputs),
    commandDigest: commandSetDigest([{ command_sha256: commandDigest(s()) }]),
    ...over,
  });
  const env = { LAB_EVIDENCE_REUSE: ON, LAB_EVIDENCE_COUNTERSIGN_KEY: KEY_SECRET };
  const lastPass = () => runs.filter((r) => r.series === "intermittent" && r.result === "P").at(-1)!;
  const fresh = () => new Date(lastPass().at.getTime() + 3600_000);
  beforeEach(async () => {
    runs = await replay(db, KEY);
  });

  it("reads nothing with LAB_EVIDENCE_REUSE off: the run runs", async () => {
    const find = vi.fn();
    expect(await reuseBeforeDispatch(request(), { db, env: { LAB_EVIDENCE_COUNTERSIGN_KEY: KEY_SECRET }, findReusableEvidence: find })).toEqual({ reuse: false, reason: "reuse is off" });
    expect(find).not.toHaveBeenCalled();
  });

  it("reuses the latest exact, fresh, countersigned pass", async () => {
    expect(await reuseBeforeDispatch(request(), { db, env, now: fresh() })).toMatchObject({ reuse: true, outcomeId: lastPass().outcomeId, evidenceId: lastPass().evidenceId });
  });

  it.each([
    ["another site", { site: "other-site.example" }],
    ["another recipe version", { recipeVersion: 2 }],
    ["command changed", { commandDigest: `sha256:${"0".repeat(64)}` }],
  ])("refuses reuse: %s", async (reason, over) => {
    expect(await reuseBeforeDispatch(request(over), { db, env, now: fresh() })).toMatchObject({ reuse: false, reason });
  });

  it("refuses a stale signature, and an error answers 'run it' instead of throwing", async () => {
    expect(await reuseBeforeDispatch(request(), { db, env, now: new Date(lastPass().at.getTime() + 25 * 3600_000) })).toMatchObject({ reuse: false, reason: "stale" });
    const warn = vi.spyOn(log, "warn");
    const broken = async () => {
      throw new Error("database is down");
    };
    expect(await reuseBeforeDispatch(request(), { db, env, findReusableEvidence: broken })).toEqual({ reuse: false, reason: "no earlier run" });
    expect(warn).toHaveBeenCalledWith("lab evidence reuse not checked: the run runs", expect.objectContaining({ event: "lab_run_history_skipped" }));
  });
});

describe("a recipe run's signed evidence arrives (POST /internal/seo-agent/lab/evidence)", () => {
  let draftId: string;
  let postId: string;
  beforeEach(async () => {
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    const [p] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "lab-run", title: "Lab run", description: "A description long enough for the post table to accept it in this test of Lab run history.", category: "kubernetes", tags: [], contentType: "tutorial", authorId: "admin", body: "x", status: "draft" })
      .returning();
    postId = p!.id;
    draftId = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot) values (${postId}, 'blog', 'generating', 1, '{}'::jsonb) returning id::text as id`))[0]!.id;
    vi.stubEnv("LAB_EVIDENCE_COUNTERSIGN_KEY", KEY_SECRET);
  });
  /** A recipe run of the fixture's intermittent series, signed now for this draft. */
  const post = (runId: string, result: string, over: Record<string, unknown> = {}) => {
    const s = series("intermittent");
    const at = new Date();
    const envelope = { ...envelopeFor(s, runId, result, at), subject: { article_id: postId, revision_id: draftId } };
    return { draftId, envelope, recipeEvidence: runnerDoc(s, result, at), flowRunId: "flow-run-7", ...over };
  };

  it("records the outcome with the countersigned evidence id and links the run; a replay adds nothing; reuse then finds it", async () => {
    vi.stubEnv("LAB_EVIDENCE_REUSE", ON);
    vi.stubEnv("LAB_COST_FORECAST", ON);
    const body = post("job-uid-1", "P");
    const res = await labEvidenceCallback(body);
    expect(res).toMatchObject({ ok: true, replay: false });
    const evidenceId = (res as { evidenceId: string }).evidenceId;
    expect(await outcomes()).toEqual([expect.objectContaining({ run_id: "job-uid-1", attempt: 1, outcome: "passed", evidence_id: evidenceId, site: "jithendar.com" })]);
    expect(await links()).toEqual([expect.objectContaining({ runId: "job-uid-1", articleId: postId, configKey: "browser-screenshot@1", flowRunIds: ["flow-run-7"], cleanupSeconds: null, recordedBy: "lab:evidence" })]);
    expect(await labEvidenceCallback(body)).toEqual({ ok: true, evidenceId, replay: true });
    expect(await outcomes()).toHaveLength(1);
    expect(await links()).toHaveLength(1);

    const s = series("intermittent");
    const decision = await reuseBeforeDispatch({
      site: "jithendar.com",
      recipeId: s.recipe,
      recipeVersion: s.version,
      recipeDigest: recipeDigest(s.recipe, s.version),
      environment: s.environment,
      toolchainDigest: toolchainDigestOf(TC),
      inputDigest: inputDigestOf(s.inputs),
      commandDigest: commandSetDigest([{ command_sha256: commandDigest(s) }]),
    });
    expect(decision).toMatchObject({ reuse: true, evidenceId });
  });

  it("records a failed run (no reuse from it) and leaves a post without a runner document as it was", async () => {
    vi.stubEnv("LAB_LEARNING_SUGGESTIONS", ON);
    await labEvidenceCallback(post("job-uid-2", "exit:1:open"));
    expect(await outcomes()).toEqual([expect.objectContaining({ run_id: "job-uid-2", outcome: "failed", failure_class: "exit:1:open" })]);
    const { recipeEvidence, ...plain } = post("job-uid-3", "P");
    void recipeEvidence;
    expect(await labEvidenceCallback(plain)).toMatchObject({ ok: true });
    expect(await outcomes()).toHaveLength(1);
    expect(await links()).toHaveLength(0); // forecasting off
  });

  it("records nothing for a rejected envelope, a runner document for another recipe digest, or with every switch off", async () => {
    vi.stubEnv("LAB_EVIDENCE_REUSE", ON);
    verifyLabEvidence.mockResolvedValueOnce({ valid: false, reason: "signature does not match" });
    expect(await labEvidenceCallback(post("job-uid-4", "P"))).toMatchObject({ ok: false, reason: "lab signature does not verify" });
    const other = post("job-uid-5", "P");
    const doc = { ...other.recipeEvidence, recipe: { ...other.recipeEvidence.recipe, digest: recipeDigest("browser-screenshot", 9) } };
    expect(await labEvidenceCallback({ ...other, recipeEvidence: doc })).toMatchObject({ ok: true });
    expect(await outcomes()).toHaveLength(0);
    vi.stubEnv("LAB_EVIDENCE_REUSE", "off");
    expect(await labEvidenceCallback(post("job-uid-6", "P"))).toMatchObject({ ok: true });
    expect(await outcomes()).toHaveLength(0);
    expect(await links()).toHaveLength(0);
  });

  it("never fails the answer when the history cannot be written", async () => {
    const r = await recipeRunFinished(post("job-uid-7", "P"), { ok: true, evidenceId: "11111111-1111-4111-8111-111111111111" }, { env: { LAB_EVIDENCE_REUSE: ON }, recordOutcome: async () => Promise.reject(new Error("down")) });
    expect(r).toEqual({ outcome: "failed", link: "off" });
    expect(await recipeRunFinished({ draftId }, { ok: true, evidenceId: "x" })).toBeNull();
  });
});
