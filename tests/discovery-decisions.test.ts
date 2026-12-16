import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const discovery = await import("@/lib/editorial/discovery");
const { listDecisions, decisionCounts } = await import("@/lib/editorial/discovery-decisions");
const { decisionReason, DISCOVERY_DECISIONS } = await import("@/lib/editorial/discovery-decisions-policy");
const { discoveryLedgerSchema, ledgerSentence, zeroResultLines } = await import("@/lib/editorial/discovery-ledger");

/**
 * KAN-169 (D-378): every raw candidate of a discovery run gets exactly one decision, recorded per run and candidate in
 * seo_discovery_decisions; a replayed callback adds no row, and a run whose decisions do not add up fails as an
 * accounting error.
 */
let db: Db;
beforeEach(async () => {
  db = await freshDb();
});
afterEach(() => setDbForTests(undefined));

const NOW = new Date("2026-12-16T08:00:00Z");
const cand = (key: string, title: string, over: Record<string, unknown> = {}) => ({ candidateKey: key, title, sources: [{ kind: "news" as const, ref: key }], signals: {}, ...over });
const rows = async (runId: string) =>
  rowsOf<{ candidate_key: string; decision: string; rule: string; target: string | null }>(await db.execute(sql`select candidate_key, decision, rule, target from seo_discovery_decisions where run_id = ${runId} order by candidate_key`));

describe("decisions recorded with the candidates", () => {
  it("decides every stored candidate once: created, seen before, merged into an open topic, already covered", async () => {
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Terraform state locking with DynamoDB explained', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb)`);
    const first = await discovery.saveCandidates({ runId: "run-1", candidates: [cand("news:a|cilium", "Cilium 1.18 adds BGP control plane")] });
    const open = first.decisions[0]!.target!;
    expect(first.decisions).toEqual([expect.objectContaining({ candidateKey: "news:a|cilium", decision: "created", rule: "new_topic", source: "news" })]);
    const r = await discovery.saveCandidates({
      runId: "run-2",
      candidates: [
        cand("news:b|merged", "Cilium BGP control plane lands in 1.18", { mergeInto: open }),
        cand("gsc:terraform", "Terraform state locking with DynamoDB", { sources: [{ kind: "gsc_gap", ref: "terraform state locking" }] }),
        cand("ideas:istio", "Istio ambient mode basics", { sources: [{ kind: "content_idea", ref: "00000000-0000-4000-8000-0000000000a9" }], signals: { site_covered: true }, siteMatch: { path: "/blog/istio-ambient", score: 0.91 } }),
        cand("news:c|new", "Karpenter 1.5 consolidation changes"),
      ],
    });
    expect(r.decisions.map((d) => [d.candidateKey, d.decision, d.rule])).toEqual([
      ["news:b|merged", "merged_into", "same_story_as_open_topic"],
      ["gsc:terraform", "already_covered", "published_or_scheduled"],
      ["ideas:istio", "already_covered", "site_covers"],
      ["news:c|new", "created", "new_topic"],
    ]);
    expect(r.decisions[0]!.target).toBe(open);
    expect(r.decisions[2]!.target).toBe("/blog/istio-ambient");
    expect((await rows("run-2")).map((x) => x.decision)).toEqual(["already_covered", "already_covered", "merged_into", "created"]);
  });

  it("a replayed callback adds no row and returns what the first one decided", async () => {
    const body = { runId: "run-1", candidates: [cand("news:a|k8s", "Kubernetes 1.36 released today")] };
    const a = await discovery.saveCandidates(body);
    const b = await discovery.saveCandidates(body);
    expect(b).toMatchObject({ created: 0, repeated: 1 });
    expect(b.decisions).toEqual(a.decisions); // the first decision stands, never a second row
    expect(await rows("run-1")).toHaveLength(1);
    await discovery.discoveryFinish({ runId: "run-1", status: "succeeded", topics: 1, created: 1, sources: { news: { status: "succeeded", found: 1 } }, decisions: [{ candidateKey: "news:a|k8s", decision: "unusable", rule: "x" }] }, NOW);
    expect((await rows("run-1"))[0]!.decision).toBe("created");
  });

  it("records nothing for an older agent that sends no candidate keys", async () => {
    const r = await discovery.saveCandidates({ runId: "run-1", candidates: [{ title: "Kubernetes 1.36 released today", sources: [{ kind: "news", ref: "c1" }], signals: {} }] });
    expect(r).toMatchObject({ created: 1, decisions: [] });
    expect(await rows("run-1")).toHaveLength(0);
  });

  it("rolls the whole batch back when a candidate fails, so a retry starts clean", async () => {
    const bad = { runId: "run-1", candidates: [cand("news:a|ok", "A fine topic about Kubernetes"), cand("news:b|bad", "Another topic", { mergeInto: "not-a-uuid" })] };
    await expect(discovery.saveCandidates(bad)).rejects.toThrow();
    expect(rowsOf(await db.execute(sql`select 1 from seo_topic_candidates`))).toHaveLength(0);
    expect(await rows("run-1")).toHaveLength(0);
  });
});

describe("the finish's accounting check", () => {
  const funnel = (raw: number, created: number, unusable: number) => ({ raw, unusable, noDemand: 0, exactDuplicates: 0, semanticDuplicates: 0, mergedIntoOpen: 0, stored: created, seenBefore: 0, alreadyCovered: 0, alreadyPublished: 0, siteCovers: 0, created, drops: [] });

  it("keeps a run whose decisions add up to its raw candidates", async () => {
    await discovery.saveCandidates({ runId: "run-ok", candidates: [cand("news:a|one", "Kubernetes 1.36 released today")] });
    const r = await discovery.discoveryFinish(
      { runId: "run-ok", status: "succeeded", topics: 1, created: 1, sources: { news: { status: "succeeded", found: 2 } }, funnel: funnel(2, 1, 1), decisions: [{ candidateKey: "news:b|x", title: "x", source: "news", decision: "unusable", rule: "title_under_3_characters" }] },
      NOW,
    );
    expect(r).not.toHaveProperty("accountingError");
    expect(await decisionCounts("run-ok", db)).toEqual({ total: 2, byDecision: { created: 1, unusable: 1 } });
    const [row] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_sync_jobs where job_type = 'editorial_discovery' and correlation_id = 'run-ok'`));
    expect(row!.status).toBe("succeeded");
  });

  it("fails a run whose decisions do not add up (a forced mismatch) as an accounting error", async () => {
    await discovery.saveCandidates({ runId: "run-bad", candidates: [cand("news:a|one", "Kubernetes 1.36 released today")] });
    const r = await discovery.discoveryFinish({ runId: "run-bad", status: "succeeded", topics: 1, created: 1, sources: { news: { status: "succeeded", found: 3 } }, funnel: funnel(3, 1, 1), decisions: [] }, NOW);
    expect(r.accountingError).toBe("Accounting error: 1 decisions recorded for 3 raw candidates.");
    const [row] = rowsOf<{ status: string; error: string }>(await db.execute(sql`select status, error from seo_sync_jobs where job_type = 'editorial_discovery' and correlation_id = 'run-bad'`));
    expect(row).toEqual({ status: "failed", error: "Accounting error: 1 decisions recorded for 3 raw candidates." });
  });

  it("checks nothing for an older agent that sends no decisions", async () => {
    const r = await discovery.discoveryFinish({ runId: "run-old", status: "succeeded", topics: 1, created: 1, sources: { news: { status: "succeeded", found: 3 } }, funnel: funnel(3, 1, 1) }, NOW);
    expect(r).not.toHaveProperty("accountingError");
  });
});

describe("reading a run's decisions, a page at a time", () => {
  it("groups by decision, pages server-side and filters by one decision", async () => {
    const decisions = [
      ...Array.from({ length: 30 }, (_, i) => ({ candidateKey: `dataforseo:k${String(i).padStart(2, "0")}`, title: `keyword ${String(i).padStart(2, "0")}`, source: "dataforseo", decision: "no_demand" as const, rule: "search_volume", detail: { metric: "dfs_search_volume", value: 0 } })),
      { candidateKey: "x:dup", title: "<script>alert(1)</script>", source: "x", decision: "duplicate_of" as const, rule: "exact_title", target: "x:kept" },
    ];
    await discovery.discoveryFinish({ runId: "run-p", status: "succeeded", topics: 0, sources: { dataforseo: { status: "empty", found: 0 } }, decisions }, NOW);
    const p1 = await listDecisions("run-p", { page: 1 }, db);
    expect(p1).toMatchObject({ total: 31, page: 1, pages: 2 });
    expect(p1.rows).toHaveLength(25);
    expect(p1.rows[0]).toMatchObject({ decision: "duplicate_of", title: "<script>alert(1)</script>" }); // stored as text, rendered as text
    expect(p1.rows[1]!.title).toBe("keyword 00");
    const p2 = await listDecisions("run-p", { page: 2 }, db);
    expect(p2.rows).toHaveLength(6);
    expect(p2.rows.at(-1)!.title).toBe("keyword 29"); // every rejection kept, not the first 20
    const only = await listDecisions("run-p", { decision: "duplicate_of", page: 9 }, db);
    expect(only).toMatchObject({ total: 1, page: 1, pages: 1 });
    expect(decisionReason(p1.rows[1]!)).toBe("no measured search volume (dfs search volume 0)");
  });
});

describe("the ledger (pure)", () => {
  it("reads a signed remainder, the decision counts and the zero-result reasons", () => {
    const l = discoveryLedgerSchema.parse({ unaccounted: -2, decisions: { created: 0, no_demand: 3 }, accounting: { ok: false, problems: ["1 raw candidate has no decision"] }, zeroResult: { x: "Provider limit: x_rate_limited", news: "Off: switched off or not configured." } });
    expect(ledgerSentence(l)).toBe("2 candidates counted twice in the funnel. Accounting error: 1 raw candidate has no decision.");
    expect(zeroResultLines(l, { x: "X", news: "Content sources" })).toEqual(["X: Provider limit: x_rate_limited", "Content sources: Off: switched off or not configured."]);
    expect(DISCOVERY_DECISIONS).toHaveLength(9);
  });
});
