import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const policy = await import("@/lib/editorial/discovery-funnel-policy");
const discovery = await import("@/lib/editorial/discovery");
const { discoveryDashboard, funnelOf } = await import("@/lib/editorial/discovery-funnel");

type Topic = import("@/lib/editorial/discovery-funnel-policy").FunnelTopic;
const topic = (over: Partial<Topic> = {}): Topic => ({ id: "t", title: "T", status: "new", validationStatus: "new", scores: null, checks: [], explanation: null, evidence: [], ...over });

describe("discovery funnel (pure, D-304)", () => {
  it("fills every count with 0 and checks that a run's buckets add up to its raw candidates", () => {
    const empty = policy.discoveryFunnelSchema.parse({});
    expect(empty).toMatchObject({ raw: 0, created: 0, drops: [] });
    const f = policy.discoveryFunnelSchema.parse({ raw: 20, unusable: 1, noDemand: 2, exactDuplicates: 3, semanticDuplicates: 4, seenBefore: 4, alreadyCovered: 2, created: 4 });
    expect(policy.reconcile(f)).toEqual({ accounted: 20, unaccounted: 0 });
    expect(policy.reconcile({ ...f, raw: 23 }).unaccounted).toBe(3);
    expect(policy.sumFunnels([f, f])).toMatchObject({ raw: 40, created: 8, drops: [] });
    expect(policy.discoveryFunnelSchema.safeParse({ raw: -1 }).success).toBe(false);
  });

  it("puts each topic in one outcome, and calls a rejected topic irrelevant only on a low relevance score", () => {
    expect(policy.bucketOf(topic())).toBe("waiting");
    expect(policy.bucketOf(topic({ validationStatus: "valid" }))).toBe("valid_backlog");
    expect(policy.bucketOf(topic({ status: "scheduled", validationStatus: "valid" }))).toBe("scheduled");
    expect(policy.bucketOf(topic({ status: "expired", validationStatus: "valid" }))).toBe("expired");
    expect(policy.bucketOf(topic({ validationStatus: "held" }))).toBe("needs_review");
    expect(policy.bucketOf(topic({ validationStatus: "failed" }))).toBe("validation_error");
    expect(policy.bucketOf(topic({ status: "routed" }))).toBe("routed");
    expect(policy.bucketOf(topic({ status: "trashed", validationStatus: "valid" }))).toBe("removed");
    expect(policy.bucketOf(topic({ status: "rejected", validationStatus: "invalid", scores: { relevance: 0.3, audience_relevance: 0.9 } }))).toBe("irrelevant");
    expect(policy.bucketOf(topic({ status: "rejected", validationStatus: "invalid", scores: { relevance: 0.8 } }))).toBe("failed_validation");
    expect(policy.bucketOf(topic({ status: "rejected", validationStatus: "invalid" }))).toBe("failed_validation");
    expect(policy.bucketOf(topic({ status: "rejected", validationStatus: "valid" }))).toBe("rejected");
    const counts = policy.outcomeCounts([topic(), topic({ validationStatus: "valid" }), topic({ validationStatus: "valid" })]);
    expect(counts).toMatchObject({ waiting: 1, valid_backlog: 2, scheduled: 0 });
    expect(Object.keys(counts)).toHaveLength(policy.OUTCOME_BUCKETS.length);
  });

  it("names why a topic failed validation from the failing check, and groups reasons with examples and safe links", () => {
    const failed = (key: string, id: string) => topic({ id, title: id, status: "rejected", validationStatus: "invalid", scores: { relevance: 0.9 }, checks: [{ key, result: "fail" }] });
    expect(policy.reasonOf(failed("search_console", "a"))).toBe("already_ranks");
    expect(policy.reasonOf(failed("demand", "b"))).toBe("low_demand");
    expect(policy.reasonOf(failed("plausibility", "c"))).toBe("not_worth");
    expect(policy.reasonOf(topic({ validationStatus: "valid" }))).toBeNull();
    const groups = policy.groupReasons(
      [failed("demand", "d1"), failed("demand", "d2"), topic({ id: "i", title: "i", validationStatus: "invalid", scores: { relevance: 0.1 }, explanation: "Off topic for the site.", evidence: [{ url: "javascript:alert(1)" }, { url: "https://example.com/a" }] })],
      1,
    );
    expect(groups.map((g) => [g.key, g.count, g.examples.length])).toEqual([
      ["low_demand", 2, 1],
      ["irrelevant", 1, 1],
    ]);
    expect(groups[1]!.examples[0]).toMatchObject({ explanation: "Off topic for the site.", evidence: [{ url: "https://example.com/a" }] });
  });

  it("reads a stored funnel and ignores a run from before D-304", () => {
    expect(funnelOf({ topics: 3 })).toBeNull();
    expect(funnelOf({ funnel: { raw: "x" } })).toBeNull();
    expect(funnelOf({ funnel: { raw: 5, created: 5 } })).toMatchObject({ raw: 5, created: 5, unusable: 0 });
  });
});

describe("discovery dashboard (D-304)", () => {
  let db: Db;
  const NOW = new Date("2026-12-14T10:00:00Z");
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));

  it("keeps the run's funnel on finish, and shows where its new topics went since", async () => {
    await discovery.saveCandidates({
      runId: "run-a",
      candidates: [
        { title: "Kubernetes in-place pod resize in production", sources: [{ kind: "news", ref: "c1" }], signals: {} },
        { title: "Terraform state locking with DynamoDB", sources: [{ kind: "gsc_gap", ref: "g1" }], signals: {} },
        { title: "Debugging CoreDNS timeouts in EKS", sources: [{ kind: "content_idea", ref: "i1" }], signals: {} },
        { title: "Best pizza in Hyderabad", sources: [{ kind: "x_trend", ref: "x1" }], signals: {} },
      ],
    });
    const funnel = { raw: 10, unusable: 1, noDemand: 1, exactDuplicates: 2, semanticDuplicates: 1, seenBefore: 0, alreadyCovered: 1, created: 4, stored: 5, drops: [{ title: "Old post", reason: "repeats a published article" }] };
    await discovery.discoveryFinish({ runId: "run-a", status: "succeeded", topics: 5, created: 4, updated: 0, sources: { news: { status: "succeeded", found: 3 } }, funnel }, NOW);
    await discovery.discoveryFinish({ runId: "run-old", status: "succeeded", topics: 2, created: 2, sources: { news: { status: "succeeded", found: 2 } } }, NOW);
    const [job] = rowsOf<{ detail: { funnel: { raw: number } } }>(await db.execute(sql`select detail from seo_sync_jobs where job_type = 'editorial_discovery' and correlation_id = 'run-a'`));
    expect(job!.detail.funnel).toMatchObject({ raw: 10, created: 4 });

    const ids = new Map(rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from seo_topic_candidates`)).map((r) => [r.title, r.id]));
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid', status = 'scheduled' where id = ${ids.get("Kubernetes in-place pod resize in production")!}`);
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${ids.get("Terraform state locking with DynamoDB")!}`);
    await db.execute(sql`update seo_topic_candidates set validation_status = 'invalid', status = 'rejected', validation = ${JSON.stringify({ scores: { relevance: 0.8 }, checks: [{ key: "search_console", result: "fail" }] })}::jsonb where id = ${ids.get("Debugging CoreDNS timeouts in EKS")!}`);
    await db.execute(sql`update seo_topic_candidates set validation_status = 'invalid', status = 'rejected', validation = ${JSON.stringify({ scores: { relevance: 0.1 } })}::jsonb, validation_explanation = 'Not about cloud or DevOps.' where id = ${ids.get("Best pizza in Hyderabad")!}`);

    const d = await discoveryDashboard({ days: 7, runId: "run-a", now: new Date(NOW.getTime() + 3_600_000) }, db);
    expect(d.runs).toHaveLength(2);
    expect(d.legacyRuns).toBe(1);
    expect(d.total).toMatchObject({ raw: 10, created: 4 });
    expect(d.outcomes).toMatchObject({ scheduled: 1, valid_backlog: 1, failed_validation: 1, irrelevant: 1, waiting: 0 });
    expect(d.valid).toBe(2);
    expect(d.backlogNow).toBe(1);
    expect(d.reasons.map((r) => r.key).sort()).toEqual(["already_ranks", "irrelevant"]);
    expect(d.selected).toMatchObject({ runId: "run-a", tracked: 4, valid: 2, unaccounted: 0, funnel: { drops: [{ title: "Old post" }] } });
    expect(d.selected!.reasons.find((r) => r.key === "irrelevant")!.examples[0]).toMatchObject({ title: "Best pizza in Hyderabad", explanation: "Not about cloud or DevOps." });
    expect(d.runs.find((r) => r.runId === "run-old")).toMatchObject({ funnel: null, totals: { created: 2 } });

    const older = await discoveryDashboard({ days: 1, now: new Date(NOW.getTime() + 3 * 86_400_000) }, db);
    expect(older.runs).toHaveLength(0);
    expect(older.backlogNow).toBe(1);
  });
});
