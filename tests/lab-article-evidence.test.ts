import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";
import { REGISTRY, SANDBOX } from "./lab-cloud-helpers";

/**
 * KAN-217 (Phase 38, D-434): articles written from a Lab experiment's evidence. Fixture end to end on PGlite: the
 * evidence the writer gets, what stops it (stale, unverified cleanup, unreconciled cost, changed source, switched off),
 * the save check on the writer's draft and the publication hold. Nothing here reaches a cloud, linux-lab or GitHub.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("@/lib/session", () => ({ getSessionUser: async () => null, requireRole: async () => null, requireUser: async () => null }));

const ev = await import("@/lib/lab-experiments/article/evidence");
const bench = await import("@/lib/lab-experiments/benchmark/service");
const { compileSpec } = await import("@/lib/lab-experiments/spec");
const { createAccount, updateAccount } = await import("@/lib/lab-cloud/accounts");
const { submitPlan, approvePlan } = await import("@/lib/lab-cloud/approvals");
const { experimentSource } = await import("@/lib/lab-experiments/generator/stage");
const callbacks = await import("@/lib/seo-agent/callbacks");
const eligibility = await import("@/lib/editorial/eligibility");
const cal = await import("@/lib/seo-intel/calendar");
const settingsLib = await import("@/lib/editorial/settings");
type RawRecord = import("@/lib/lab-experiments/benchmark/analysis").RawRecord;
type BuildInfo = import("@/lib/lab-experiments/benchmark/analysis").BuildInfo;

const DIR = path.resolve("tests/fixtures/lab-bench");
const RAW: RawRecord[] = readFileSync(path.join(DIR, "raw.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
const RUN = JSON.parse(readFileSync(path.join(DIR, "run.json"), "utf8")) as { build: BuildInfo };
const OWNER = { id: "owner", label: "owner@example.com" };
const LAB = { id: null, label: "lab:system" };
const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const EXP = "lambda-py-go-1";
const PLAN = JSON.parse(readFileSync(path.resolve("tests/fixtures/lab-infra/minimal-lambda.json"), "utf8").replaceAll("exp-lambda-1", EXP).replaceAll("2026-12-17T20:00:00Z", new Date(Date.now() + 6 * 3600_000).toISOString()) /* the fixture's fixed moks:expires-at must stay within the next 24 hours */) as Record<string, unknown>;
const ON = { LAB_EVIDENCE_DRAFTS: "on" };

describe("Lab-backed article evidence (KAN-217)", () => {
  let db: Db;
  let runId: string;
  let summaryId: string;
  let rawId: string;
  let accountId: string;
  let calendarId: string;
  let postId: string;

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
    await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
    const a = await createAccount(OWNER, { name: "Sandbox A", provider: "aws", accountRef: SANDBOX, regions: ["eu-central-1"], scope: "team-a", trustRef: `arn:aws:iam::${SANDBOX}:role/moks-lab-broker` });
    accountId = (await updateAccount(OWNER, a.id, { action: "enable" }, REGISTRY)).id;
    const compiled = compileSpec({ recipeId: "aws-lambda-python-vs-go", experimentId: EXP, teardownOwner: "owner@example.com", accountId }, new Date());
    if (!compiled.ok) throw new Error(compiled.problems.join("; "));
    calendarId = (await cal.createItemWithMeta({ title: "Lambda cold starts: Python vs Go, measured", category: "aws", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
    postId = (await cal.createDraftFromItem(calendarId, ADMIN)).postId;
    await db.insert(schema.labExperiment).values({ experimentId: EXP, title: "Lambda Python vs Go", recipeId: "aws-lambda-python-vs-go", recipeVersion: 1, accountId, region: "eu-central-1", spec: compiled.spec as unknown as Record<string, unknown>, specDigest: compiled.digest, status: "queued", approvedDigest: compiled.digest, approvedBy: "owner@example.com", approvedAt: new Date(), queuedAt: new Date(), teardownOwner: "owner@example.com", deadline: new Date(compiled.spec.deadline), calendarItemId: calendarId });
    const src = (await experimentSource(EXP)).manifest.sourceDigest;
    const { approval } = await submitPlan(LAB, { accountId, region: "eu-central-1", experimentId: EXP, sourceDigest: src, plan: PLAN }, { registry: REGISTRY });
    await approvePlan(OWNER, approval.id, 60, { registry: REGISTRY });
    const now = new Date();
    const [r] = await db
      .insert(schema.labExperimentRun)
      .values({ experimentId: EXP, accountId, approvalId: approval.id, region: "eu-central-1", sourceDigest: src, stateBucket: `moks-lab-tfstate-${SANDBOX}`, stateKey: `experiments/${EXP}/terraform.tfstate`, leaseOwner: "w", leaseExpiresAt: now, phase: "completed", outcome: "succeeded", workloadStartedAt: now, verifiedAt: now, inventoryAfter: [], startedAt: new Date(now.getTime() - 60_000) })
      .returning();
    runId = r!.id;
    rawId = (await bench.recordRaw(LAB, EXP, { runId, records: RAW.map((x) => ({ ...x })), build: { ...RUN.build, sourceDigest: src } })).raw.id;
    summaryId = (await bench.analyseRaw(OWNER, EXP, { rawId })).summary.id;
  });
  afterEach(() => {
    setDbForTests(undefined);
  });

  const evidence = () => ev.experimentEvidence(EXP, { db });
  const merged = () =>
    db.insert(schema.labPublication).values({ experimentId: EXP, runId, summaryId, bundleDigest: "b".repeat(64), publishVersion: "test", files: [], status: "merged", repo: "mrjithendar/moks-lab", branch: `lab/${EXP}`, directory: `experiments/${EXP}`, prNumber: 7, prUrl: "https://github.com/mrjithendar/moks-lab/pull/7", headSha: "a".repeat(40), mergeSha: "c".repeat(40), mergedAt: new Date(), approvedAt: new Date(), approvedBy: "owner@example.com", approvedDigest: "b".repeat(64), createdBy: "owner@example.com" });
  const saveDraft = (doc: Record<string, unknown>) =>
    db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, flags, document)
      values (${postId}, 'blog', 'new_article', 'calendar', 'applied', 1, ${calendarId}, '{}'::jsonb, '[]'::jsonb, ${JSON.stringify(doc)}::jsonb)`);
  const refOf = (e: { experimentId: string; runId: string | null; summaryId: string | null; digest: string; mode: string }) => ({ experimentId: e.experimentId, runId: e.runId, summaryId: e.summaryId, digest: e.digest, mode: e.mode });

  it("gives the writer only measured facts with their references, projections marked as estimates, and the run's scope", async () => {
    const e = (await evidence())!;
    expect(e.blockers).toEqual([]);
    expect(e).toMatchObject({ status: "ready", runId, summaryId, mode: "live", teardown: { residualResources: 0 }, cost: { reconciled: true } });
    expect(e.facts.length).toBeGreaterThan(0);
    for (const f of e.facts) expect(f.ref).toMatch(new RegExp(`^exp:${summaryId.slice(0, 8)}:`));
    for (const p of e.projections) expect(p.claim).toMatch(/^Projected \(an estimate, not a measurement\)/);
    expect(e.scope.join(" ")).toMatch(/Region eu-central-1/);
    expect(e.methodology.length).toBeGreaterThan(0);
    // The same data gives the same digest; a chart approval would not change it (charts are outside the digest).
    expect((await evidence())!.digest).toBe(e.digest);
  });

  it("blocks an invalidated summary, a residual resource, unreconciled spend, a changed source and an unverified teardown", async () => {
    const ready = (await evidence())!;
    await db.insert(schema.labCloudResource).values({ accountId, providerId: "arn:fn", type: "aws_lambda_function", region: "eu-central-1", experimentId: EXP, ownership: "verified", state: "active", source: "apply" });
    const residual = (await evidence())!;
    expect(residual.status).toBe("blocked");
    expect(residual.blockers.join(" ")).toMatch(/not deleted: cleanup is not verified/);
    await db.update(schema.labCloudResource).set({ state: "deleted", deletedAt: new Date() });
    expect((await evidence())!.status).toBe("ready");

    await db.insert(schema.labCloudCharge).values({ billingLineId: "line-1", accountId, tenant: "team-a", experimentId: EXP, amountUsd: "0.0123", usageDate: "2026-12-17" });
    const charged = (await evidence())!;
    expect(charged).toMatchObject({ status: "blocked", cost: { reconciled: false } });
    expect(charged.blockers.join(" ")).toMatch(/no longer match the measured spend/);
    expect(charged.digest).not.toBe(ready.digest);
    await db.delete(schema.labCloudCharge);

    const changed = (await ev.experimentEvidence(EXP, { db, sourceDigest: () => "0".repeat(64) }))!;
    expect(changed.blockers.join(" ")).toMatch(/different source than the run used/);

    await db.update(schema.labExperimentRun).set({ inventoryAfter: [{ id: "fn" }] }).where(eq(schema.labExperimentRun.id, runId));
    expect((await evidence())!.blockers.join(" ")).toMatch(/did not verify an empty inventory/);
    await db.update(schema.labExperimentRun).set({ inventoryAfter: [] }).where(eq(schema.labExperimentRun.id, runId));

    await bench.invalidateSummary(OWNER, EXP, { summaryId, reason: "Price list wrong" });
    expect((await evidence())!.blockers.join(" ")).toMatch(/no current benchmark summary/);
  });

  it("is switched off by default: the Calendar item gets a note to write by hand and no figures", async () => {
    const off = (await ev.experimentEvidenceForCalendar(calendarId, { db, env: {} }))!;
    expect(off).toMatchObject({ status: "disabled", facts: [], projections: [], charts: [] });
    expect(off.blockers[0]).toMatch(/LAB_EVIDENCE_DRAFTS/);
    expect((await ev.experimentEvidenceForCalendar(calendarId, { db, env: ON }))!.status).toBe("ready");
    expect(await ev.experimentEvidenceForCalendar("00000000-0000-4000-8000-000000000000", { db, env: ON })).toBeNull();
  });

  it("refuses to save a draft whose evidence changed after it was written", async () => {
    const e = (await ev.experimentEvidenceForCalendar(calendarId, { db, env: ON }))!;
    const doc = { title: "Lambda cold starts", body_mdx: "## How we tested this\n\nText.", lab_experiment: refOf(e) };
    const ok = await callbacks.validateNewArticle(db, postId, doc);
    expect(ok.errors.filter((x) => x.startsWith("lab evidence"))).toEqual([]);
    await db.insert(schema.labCloudCharge).values({ billingLineId: "line-2", accountId, tenant: "team-a", experimentId: EXP, amountUsd: "1.5", usageDate: "2026-12-17" });
    const stale = await callbacks.validateNewArticle(db, postId, doc);
    expect(stale.errors.join(" ")).toMatch(/lab evidence: Lab experiment: The billing lines/);
    await db.delete(schema.labCloudCharge);
    const tampered = await callbacks.validateNewArticle(db, postId, { ...doc, lab_experiment: { ...refOf(e), digest: "f".repeat(64) } });
    expect(tampered.errors.join(" ")).toMatch(/changed after this draft was written/);
    const malformed = await callbacks.validateNewArticle(db, postId, { ...doc, lab_experiment: { experimentId: 3 } });
    expect(malformed.errors).toContain("lab evidence: the draft's experiment reference is malformed");
  });

  it("holds publication until the draft is from current, live evidence with a merged bundle, and always asks a person", async () => {
    await settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, requireApproval: false }, { id: "admin", label: "admin@example.com" });
    const reasons = async () => (await eligibility.publicationEligibility(calendarId, { mode: "publish", now: new Date("2027-07-02T00:00:00Z") })).reasons;
    const lab = (rs: { code: string; message: string }[]) => rs.filter((r) => r.code === "lab_evidence").map((r) => r.message);

    // No draft from the evidence yet.
    expect(lab(await reasons()).join(" ")).toMatch(/not written from the experiment's evidence/);
    // Approval is required for a Lab-backed article even with the setting off.
    expect((await reasons()).map((r) => r.code)).toContain("approval_missing");

    const e = (await ev.experimentEvidenceForCalendar(calendarId, { db, env: ON }))!;
    await saveDraft({ title: "Lambda cold starts", lab_experiment: refOf(e) });
    expect(lab(await reasons())).toEqual(["The experiment's reproduction bundle is not merged in moks-lab yet, so the article's source link cannot be verified."]);
    await merged();
    expect(lab(await reasons())).toEqual([]);
    expect((await reasons()).find((r) => r.code === "lab_evidence")).toBeUndefined();

    // Evidence that changes after the draft holds it again.
    await db.insert(schema.labCloudResource).values({ accountId, providerId: "arn:fn", type: "aws_lambda_function", region: "eu-central-1", experimentId: EXP, ownership: "verified", state: "active", source: "apply" });
    expect(lab(await reasons()).join(" ")).toMatch(/cleanup is not verified/);
    await db.delete(schema.labCloudResource);

    // A simulated (fixture) run is never published.
    await db.execute(sql`delete from seo_drafts where calendar_id = ${calendarId}`);
    await saveDraft({ title: "Lambda cold starts", lab_experiment: { ...refOf(e), mode: "simulated" } });
    expect(lab(await reasons()).join(" ")).toMatch(/simulated Lab run/);
    const hold = await ev.labArticleHold(calendarId, { db });
    expect(hold.linked).toBe(true);
    // An item with no Lab experiment is not affected.
    expect(await ev.labArticleHold("00000000-0000-4000-8000-000000000000", { db })).toEqual({ linked: false, problems: [] });
  });
});
