import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const flows = await import("@/lib/editorial/topic-flows");
const discovery = await import("@/lib/editorial/discovery");
const ranking = await import("@/lib/editorial/ranking");
const validation = await import("@/lib/editorial/validation");
const editorialSettings = await import("@/lib/editorial/settings");
const pipeline = await import("@/lib/editorial/pipeline");

/**
 * D-178: the web side of find_content_topics_flow → validate_calendar_topic_flow → schedule_topic_flow
 * (lib/editorial/topic-flows.ts). Claims are atomic, unprocessed topics are recovered, verdicts keep the original words,
 * scheduling takes at most five, never twice, and never drafts.
 */

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");
const min = (m: number) => new Date(NOW.getTime() + m * 60_000);

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  delete process.env.SITE_URL;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

const TITLES = ["Kubernetes 1.36 deprecates in-tree volume plugins", "Terraform state locking with DynamoDB", "Argo CD sync waves and hooks", "Prometheus remote write tuning", "Istio ambient mesh migration", "Cilium network policies explained", "Karpenter consolidation settings", "Helm chart unit testing"];

async function seed(n = 3): Promise<string[]> {
  const r = await discovery.saveCandidates({
    runId: "disc-1",
    candidates: TITLES.slice(0, n).map((title, i) => ({ title, summary: `Original summary ${i}`, keywords: [title.split(" ")[0]!.toLowerCase()], timeSensitive: i === 0, sources: [{ kind: "news" as const, ref: `c${i}`, url: `https://example.org/${i}` }], signals: { news_source_count: i + 1 } })),
  });
  return r.createdIds;
}

type Row = { id: string; title: string; summary: string; status: string; validation_status: string; validation_claimed_by: string | null; validation_attempts: number; improved_title: string | null; validation_explanation: string | null; validation_error: string | null; recommendation_id: string | null; calendar_id: string | null; score: number | null; explanation: string | null; schedule_claimed_by: string | null; scheduled_for: string | null; schedule_failures?: number; schedule_retry_at?: string | Date | null; schedule_error?: string | null };
const topic = async (id: string) => rowsOf<Row>(await db.execute(sql`select * from seo_topic_candidates where id = ${id}`))[0]!;
const claim = (runId: string, limit = 10, candidateIds: string[] = [], now = NOW) => flows.validationClaimCallback({ runId, limit, candidateIds }, now);
const result = (runId: string, results: Record<string, unknown>[], now = NOW) => flows.validationResultCallback({ runId, results }, now);
const valid = (candidateId: string, over: Record<string, unknown> = {}) => ({ candidateId, outcome: "valid", improvedTitle: "Improved title for the topic", improvedDescription: "Improved description.", angle: "Migration checklist", audience: "Platform engineers", keywords: ["kubernetes 1.36"], score: 0.8, scores: { audience_relevance: 0.9, seo_opportunity: 0.6, search_intent: 0.7 }, explanation: "Worth an article.", evidence: [{ url: "https://kubernetes.io/blog/x", title: "Release", note: "" }], model: { execution_id: "e1", model_alias: "cms-claude-sonnet-latest" }, ...over });

describe("validation claims", () => {
  it("claims new topics atomically: two runs at once never get the same topic", async () => {
    const ids = await seed(6);
    const [a, b] = await Promise.all([claim("run-a", 3), claim("run-b", 3)]);
    const got = [...a.topics, ...b.topics].map((t) => t.id);
    expect(a.topics).toHaveLength(3);
    expect(b.topics).toHaveLength(3);
    expect(new Set(got).size).toBe(6);
    expect(new Set(got)).toEqual(new Set(ids));
    const c = await claim("run-c", 3);
    expect(c.topics).toEqual([]); // all held by live claims
    const t = await topic(ids[0]!);
    expect(t.validation_attempts).toBe(1);
  });

  it("gives each topic its evidence: sources, signals without history, keyword metrics, the Search Console check and existing titles", async () => {
    const [id] = await seed(1);
    await db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty) values ('kubernetes', 2840, 'en', 5400, 40)`);
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('An entry on the calendar', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb)`);
    const r = await claim("run-a");
    const t = r.topics[0]!;
    expect(t).toMatchObject({ id, title: TITLES[0], summary: "Original summary 0", sourceUrl: "https://example.org/0", validationStatus: "new", attempts: 1, keywordMetrics: [{ query: "kubernetes", searchVolume: 5400 }], searchConsole: { outcome: "valid" } });
    expect(t.signals).not.toHaveProperty("history");
    expect(t.signals).not.toHaveProperty("runId");
    expect(r.existingTitles).toContain("An entry on the calendar");
  });

  it("recovers unprocessed topics: a dead run's claim after its lease, failed ones after a back-off, held ones after a day", async () => {
    const [a, b, c] = await seed(3);
    await claim("dead-run", 10); // claims all three, then dies
    expect(await flows.pendingValidation(db, min(1))).toBe(0); // a run holds live claims: no second run is started
    expect((await claim("run-2", 10, [], min(29))).topics).toEqual([]);
    const after = await claim("run-2", 1, [], min(flows.VALIDATION_LEASE_MINUTES + 1));
    expect(after.topics).toHaveLength(1);
    // failed: retried after 15 minutes × 2^(attempts − 1), here attempts 1 → 15 min
    await db.execute(sql`update seo_topic_candidates set validation_claimed_by = null, validation_status = 'failed', validation_attempts = 1, validated_at = ${NOW.toISOString()}::timestamptz where id = ${b}`);
    await db.execute(sql`update seo_topic_candidates set validation_claimed_by = null, validation_status = 'held', validation_attempts = 1, validated_at = ${NOW.toISOString()}::timestamptz where id = ${c}`);
    await db.execute(sql`update seo_topic_candidates set validation_claimed_by = null, validation_status = 'valid' where id = ${a}`);
    expect(await flows.pendingValidation(db, min(10))).toBe(0);
    expect((await claim("run-3", 10, [], min(10))).topics).toEqual([]);
    expect(await flows.pendingValidation(db, min(16))).toBe(1);
    expect((await claim("run-4", 10, [], min(16))).topics.map((t) => t.id)).toEqual([b]);
    // run-4 died too: its claim on b expires and b (attempt 2 of 3) is retried; the held topic still waits for its day.
    expect((await claim("run-5", 10, [], min(23 * 60))).topics.map((t) => t.id)).toEqual([b]);
    // run-5 died as well: b has had its three attempts; the held topic's day has passed.
    expect((await claim("run-6", 10, [], min(24 * 60 + 1))).topics.map((t) => t.id)).toEqual([c]);
  });

  it("stops after three attempts and says why, so a topic that crashes every run is failed, not retried for ever", async () => {
    const [id] = await seed(1);
    await db.execute(sql`update seo_topic_candidates set validation_attempts = ${flows.MAX_VALIDATION_ATTEMPTS} where id = ${id}`);
    const r = await claim("run-a");
    expect(r).toMatchObject({ topics: [], exhausted: 1 });
    expect(await topic(id!)).toMatchObject({ validation_status: "failed", validation_error: expect.stringContaining("did not finish in 3 attempts") });
    // A person's Validate still takes it.
    expect((await claim("run-b", 10, [id!])).topics.map((t) => t.id)).toEqual([id]);
  });
});

describe("validation results", () => {
  it("stores a valid verdict with the improved words, scores, evidence and model, and keeps the original title and summary", async () => {
    const [id] = await seed(1);
    await claim("run-a");
    const r = await result("run-a", [valid(id!)]);
    expect(r).toMatchObject({ results: [{ candidateId: id, stored: true, outcome: "valid", status: "new" }], validUnscheduled: 1 });
    const t = rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_topic_candidates where id = ${id}`))[0]!;
    expect(t).toMatchObject({ title: TITLES[0], summary: "Original summary 0", status: "new", validation_status: "valid", improved_title: "Improved title for the topic", improved_description: "Improved description.", angle: "Migration checklist", audience: "Platform engineers", validation_score: 0.8, validation_explanation: "Worth an article.", validation_claimed_by: null });
    expect(t.validation_evidence).toEqual([{ url: "https://kubernetes.io/blog/x", title: "Release", note: "" }]);
    expect(t.validation_model).toEqual({ execution_id: "e1", model_alias: "cms-claude-sonnet-latest" });
    expect(t.validation).toMatchObject({ outcome: "valid", scores: { audience_relevance: 0.9 }, runId: "run-a" });
  });

  it("rejects an invalid topic and dismisses its content idea; routes one that names a published article to Content audit", async () => {
    const [idea] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, target_query, score, source) values ('fp-1', 'Idea', 'x', 'y', 10, 'gsc') returning id`));
    const r1 = await discovery.saveCandidates({ runId: "d", candidates: [{ title: "Champions League final tonight", sources: [{ kind: "content_idea", ref: idea!.id }], signals: {} }] });
    const r2 = await discovery.saveCandidates({ runId: "d", candidates: [{ title: "Next.js on Kubernetes self hosted", sources: [{ kind: "gsc_gap", ref: "next.js kubernetes" }], signals: {} }] });
    await db.insert(schema.post).values({ collection: "projects", slug: "nextjs-site-on-kubernetes", title: "How jithendar.com runs", description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "## A\n\nx", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-10-29T00:00:00Z"), authorId: "admin" });
    await claim("run-a");
    const r = await result("run-a", [
      { candidateId: r1.createdIds[0], outcome: "invalid", explanation: "Not technology.", reasons: ["Sports"] },
      { candidateId: r2.createdIds[0], outcome: "invalid", explanation: "The project page already answers it.", overlapPath: "/projects/nextjs-site-on-kubernetes" },
    ]);
    expect(r.results.map((x) => x.status)).toEqual(["rejected", "routed"]);
    const [ideaRow] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_content_ideas where id = ${idea!.id}`));
    expect(ideaRow!.status).toBe("dismissed");
    const routed = await topic(r2.createdIds[0]!);
    expect(routed).toMatchObject({ status: "routed", validation_status: "invalid" });
    expect((await discovery.listCandidates({ status: "routed" }))[0]!.validation).toMatchObject({ routedTo: "content_audit", overlapPath: "/projects/nextjs-site-on-kubernetes" });
    const [rec] = rowsOf<{ category: string; rule_key: string }>(await db.execute(sql`select category, rule_key from seo_recommendations where id = ${routed.recommendation_id}`));
    expect(rec).toMatchObject({ category: "content_update", rule_key: "content_update.topic_research" });
  });

  it("keeps held and failed topics new for a later run, with the error", async () => {
    const [a, b] = await seed(2);
    await claim("run-a");
    await result("run-a", [
      { candidateId: a, outcome: "held", explanation: "Not enough to decide." },
      { candidateId: b, outcome: "failed", explanation: "Validation failed: timeout", error: "timeout: no answer in 120 s" },
    ]);
    expect(await topic(a!)).toMatchObject({ status: "new", validation_status: "held", validation_claimed_by: null });
    expect(await topic(b!)).toMatchObject({ status: "new", validation_status: "failed", validation_error: "timeout: no answer in 120 s" });
  });

  it("never stores a late run's verdict over a claim another run took", async () => {
    const [id] = await seed(1);
    await claim("slow-run");
    await claim("new-run", 10, [], min(flows.VALIDATION_LEASE_MINUTES + 1));
    const r = await result("slow-run", [valid(id!)]);
    expect(r.results[0]).toMatchObject({ stored: false, reason: expect.stringContaining("Another run holds") });
    expect(await topic(id!)).toMatchObject({ validation_status: "new", validation_claimed_by: "new-run" });
  });

  it("with the Search Console rules on, routes a valid topic an article already ranks for", async () => {
    const [p] = await db.insert(schema.post).values({ collection: "projects", slug: "nextjs-site-on-kubernetes", title: "How jithendar.com runs", description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "## A\n\nx", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-10-29T00:00:00Z"), authorId: "admin" }).returning({ id: schema.post.id });
    for (const day of ["2026-11-20", "2026-11-21", "2026-12-03"]) {
      await db.execute(sql`insert into seo_gsc_daily_totals (date, search_type, clicks, impressions, ctr, position) values (${day}, 'web', 10, 500, 0.02, 9)`);
      await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values (${day}, 'https://jithendar.com/projects/nextjs-site-on-kubernetes', 'next.js vs traefik', 'web', 'DESKTOP', 'ind', 0, 12, 0, 10.5)`);
    }
    const r1 = await discovery.saveCandidates({ runId: "d", candidates: [{ title: "Next.js vs Traefik: Why They Aren't Alternatives", keywords: ["next.js vs traefik"], sources: [{ kind: "gsc_gap", ref: "next.js vs traefik" }], signals: {} }] });
    const id = r1.createdIds[0]!;
    const c = await claim("run-a");
    expect(c.topics[0]!.searchConsole).toMatchObject({ outcome: "update_existing", target: { path: "/projects/nextjs-site-on-kubernetes" } });
    await validation.saveValidationSettings({ enabled: true, demand: { minImpressions: null, minSearchVolume: null, whenNoData: "pass" } }, "admin");
    const r = await result("run-a", [valid(id)]);
    expect(r.results[0]).toMatchObject({ outcome: "invalid", status: "routed", reason: expect.stringContaining("already ranks") });
    const [rec] = rowsOf<{ article_id: string }>(await db.execute(sql`select article_id from seo_recommendations where id = ${(await topic(id)).recommendation_id}`));
    expect(rec!.article_id).toBe(p!.id);
  });

  it("lets a person add a topic anyway, and reject or restore one (back to new, validated again)", async () => {
    const [a, b] = await seed(2);
    await flows.vouchForTopic(a!, "I know this one", { id: "admin", label: "admin@example.com" });
    expect(await topic(a!)).toMatchObject({ status: "new", validation_status: "valid", validation_explanation: "Added anyway by admin@example.com: I know this one" });
    await ranking.decideTopic(b!, "reject", "Out of scope", { id: "admin", label: "admin@example.com" });
    expect(await topic(b!)).toMatchObject({ status: "rejected", explanation: "Rejected by admin@example.com: Out of scope" });
    await ranking.decideTopic(b!, "restore", "", { id: "admin", label: "admin@example.com" });
    expect(await topic(b!)).toMatchObject({ status: "new", validation_status: "new", validation_attempts: 0 });
    await expect(ranking.decideTopic(b!, "restore", "", { id: "admin", label: "admin" })).rejects.toMatchObject({ status: 409 });
  });
});

describe("topics a person adds or edits (D-196)", () => {
  const admin = { id: "admin", label: "admin@example.com" };

  it("validates a topic added by hand; once valid it is scheduled at once on the chosen date with its own title, keyword and notes, and drafted", async () => {
    const added = await flows.addManualTopic({ title: "Gateway API for ingress on k3s", targetDate: "2027-06-18", targetTime: "11:30", category: "kubernetes", notes: "Use our own cluster.", primaryKeyword: "gateway api vs ingress" }, admin, NOW);
    expect(added).toMatchObject({ status: "new", validationStatus: "new", reason: null });
    const claimed = await claim("run-m", 10, [added.candidateId]);
    expect(claimed.topics.map((t: { id: string }) => t.id)).toEqual([added.candidateId]);
    const started: Record<string, unknown>[] = [];
    const r = await flows.validationResultCallback({ runId: "run-m", results: [valid(added.candidateId, { improvedTitle: "A title the validator prefers" })] }, NOW, { kickoff: async (_f, inputs) => (started.push(inputs), { run_id: "sched-1" }) });
    expect(r.scheduling).toEqual({ candidateIds: [added.candidateId], runId: "sched-1" });
    expect(started).toEqual([{ candidate_ids: [added.candidateId], actor: "editorial-automation" }]);
    // schedule_topic_flow for that one topic: its own title, never refused for its category, then committed.
    await ranking.saveRankingSettings({ categories: { allowed: ["news-only"], priorities: {} }, selection: { maxPerRun: 1 }, lookupKeywords: false, spreadCategories: false }, "admin");
    const cands = await flows.scheduleCandidatesCallback({ runId: "s", candidateIds: [added.candidateId] }, NOW);
    expect(cands.topics[0]).toMatchObject({ title: "Gateway API for ingress on k3s", category: "kubernetes", allowed: true, vouched: true });
    const c = await commit("s", [added.candidateId], [added.candidateId]);
    expect(c.scheduled).toEqual([expect.objectContaining({ candidateId: added.candidateId, targetDate: "2027-06-18", targetTime: "11:30" })]);
    const [item] = rowsOf<{ title: string; category: string; brief: Record<string, unknown> }>(await db.execute(sql`select title, category, brief from seo_editorial_calendar where id = ${c.scheduled[0]!.calendarId}`));
    expect(item).toMatchObject({ title: "Gateway API for ingress on k3s", category: "kubernetes" });
    expect(item!.brief).toMatchObject({ source: "manual", primaryKeyword: "gateway api vs ingress", topic: { candidateId: added.candidateId } });
    expect(String(item!.brief.notes)).toContain("Use our own cluster.");
    // Every scheduled topic is drafted (D-197), a person's included.
    expect(c.drafting.map((d: { calendarId: string }) => d.calendarId)).toEqual([c.scheduled[0]!.calendarId]);
  });

  it("puts a hand-added topic that repeats the calendar under Invalid at once, and refuses the same title twice", async () => {
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Terraform state locking with DynamoDB explained', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb)`);
    const added = await flows.addManualTopic({ title: "Terraform state locking with DynamoDB" }, admin, NOW);
    expect(added).toMatchObject({ status: "rejected", validationStatus: "invalid" });
    expect(added.reason).toContain("Repeats “Terraform state locking with DynamoDB explained”");
    expect((await discovery.listCandidates({ validationStatus: "invalid" })).map((t) => t.id)).toEqual([added.candidateId]);
    await expect(flows.addManualTopic({ title: "Terraform state locking with DynamoDB" }, admin, NOW)).rejects.toMatchObject({ status: 409 });
  });

  it("lets a person edit an invalid topic and send it back to validation, keeping the words it was found with", async () => {
    const [id] = await seed(1);
    await claim("run-a");
    await result("run-a", [{ ...valid(id!), outcome: "invalid", explanation: "Too vague." }]);
    expect(await topic(id!)).toMatchObject({ status: "rejected", validation_status: "invalid" });
    await flows.editTopic(id!, { title: "Kubernetes 1.36: migrating off in-tree volume plugins", description: "A checklist." }, admin, { revalidate: true }, NOW);
    const t = rowsOf<Row & { signals: { edited: { original: { title: string } } } }>(await db.execute(sql`select * from seo_topic_candidates where id = ${id}`))[0]!;
    expect(t).toMatchObject({ title: "Kubernetes 1.36: migrating off in-tree volume plugins", summary: "A checklist.", status: "new", validation_status: "new", improved_title: null, validation_attempts: 0 });
    expect(t.signals.edited.original.title).toBe(TITLES[0]);
    // Valid now: scheduled at once, as a person's topic.
    await claim("run-b", 10, [id!]);
    const r = await flows.validationResultCallback({ runId: "run-b", results: [valid(id!)] }, NOW, { kickoff: async () => ({ run_id: "sched-2" }) });
    expect(r.scheduling).toMatchObject({ candidateIds: [id], runId: "sched-2" });
    // A topic on the calendar cannot be edited.
    await commit("s", [id!], [id!]);
    await expect(flows.editTopic(id!, { title: "Another title here", description: "" }, admin, {}, NOW)).rejects.toMatchObject({ status: 409 });
  });

  it("keeps a discovered topic's validation as before: valid waits for the ranking run, nothing is started", async () => {
    const [id] = await seed(1);
    await claim("run-a");
    let started = 0;
    const r = await flows.validationResultCallback({ runId: "run-a", results: [valid(id!)] }, NOW, { kickoff: async () => (started++, { run_id: "x" }) });
    expect(r.scheduling).toBeUndefined();
    expect(started).toBe(0);
  });

  it("says why when scheduling cannot start: the topic stays valid for the next run", async () => {
    const added = await flows.addManualTopic({ title: "Cilium Gateway API with mTLS" }, admin, NOW);
    await claim("run-c", 10, [added.candidateId]);
    const r = await flows.validationResultCallback({ runId: "run-c", results: [valid(added.candidateId)] }, NOW, { kickoff: async () => { throw new Error("agent down"); } });
    expect(r.scheduling).toEqual({ candidateIds: [added.candidateId], runId: null, error: "agent down" });
    expect(await topic(added.candidateId)).toMatchObject({ status: "new", validation_status: "valid" });
  });
});

// --- Scheduling ------------------------------------------------------------------------------------------------------

async function validTopics(n: number) {
  const ids = await seed(n);
  await claim("v", 10);
  await result("v", ids.map((id, i) => valid(id, { improvedTitle: `${TITLES[i]}: improved` })));
  return ids;
}
const ranked = (ids: string[]) => ids.map((candidateId, i) => ({ candidateId, score: 0.9 - i * 0.05, factors: { seo_opportunity: 0.5, freshness: 1 }, contributions: { seo_opportunity: 0.125, freshness: 0.15 }, penalties: [], explanation: `Rank ${i + 1} of ${ids.length}` }));
const commit = (runId: string, ids: string[], selected: string[], now = NOW) => flows.scheduleCommitCallback({ runId, method: "weights-v1", ranked: ranked(ids), selected }, now);

describe("schedule candidates and commit", () => {
  it("serves only valid unscheduled topics, with what the ranking needs, and at most five per run", async () => {
    const ids = await validTopics(3);
    await discovery.saveCandidates({ runId: "d2", candidates: [{ title: "A topic still waiting for validation", sources: [{ kind: "gsc_gap", ref: "waiting" }], signals: {} }] });
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: { kubernetes: 80 } }, selection: { maxPerRun: 9 }, lookupKeywords: false, spreadCategories: false }, "admin");
    const r = await flows.scheduleCandidatesCallback({ runId: "s" }, NOW);
    expect(r.topics.map((t) => t.id).sort()).toEqual([...ids].sort());
    expect(r.maxPerRun).toBe(5); // the owner's 9 cannot raise the cap
    expect(r.priorities).toEqual({ kubernetes: 80 });
    expect(r.weights).toMatchObject({ seo_opportunity: 0.25 });
    const t = r.topics.find((x) => x.id === ids[0])!;
    expect(t).toMatchObject({ title: `${TITLES[0]}: improved`, originalTitle: TITLES[0], validationScore: 0.8, scores: { audience_relevance: 0.9 }, timeSensitive: true });
  });

  it("reports valid topics waiting for a date after each discovery run, and none while a schedule run holds claims (Phase 5)", async () => {
    const ids = await validTopics(3);
    expect(await flows.scheduleWaiting(db, NOW)).toBe(3);
    // A discovery run that found nothing still reports the waiting backlog, so scheduling starts after it.
    expect(await discovery.discoveryFinish({ runId: "r-idle", status: "skipped", topics: 0, sources: {} }, NOW)).toMatchObject({ pendingValidation: 0, validWaiting: 3 });
    // A schedule run holding live claims takes them: no second run is started behind it.
    await db.execute(sql`update seo_topic_candidates set schedule_claimed_by = 'run-s', schedule_claimed_at = ${NOW.toISOString()}::timestamptz where id = ${ids[0]!}`);
    expect(await flows.scheduleWaiting(db, min(1))).toBe(0);
    // A dead run's claim expires with its lease and the topic is waiting again.
    expect(await flows.scheduleWaiting(db, min(flows.SCHEDULE_LEASE_MINUTES + 1))).toBe(3);
    // Topics waiting for validation come first: scheduling follows that run instead.
    await discovery.saveCandidates({ runId: "d3", candidates: [{ title: "A topic still waiting for validation", sources: [{ kind: "gsc_gap", ref: "waiting-2" }], signals: {} }] });
    expect(await discovery.discoveryFinish({ runId: "r-new", status: "skipped", topics: 0, sources: {} }, min(flows.SCHEDULE_LEASE_MINUTES + 1))).toMatchObject({ pendingValidation: 1, validWaiting: 0 });
  });

  it("records the names of the topics a discovery run hands on, for its details on Discovery (D-322)", async () => {
    await validTopics(3);
    await discovery.discoveryFinish({ runId: "r-names", status: "succeeded", topics: 0, sources: { news: { status: "succeeded", found: 0 } } }, NOW);
    const [job] = rowsOf<{ detail: { handedOn?: string[] } }>(await db.execute(sql`select detail from seo_sync_jobs where job_type = 'editorial_discovery' and correlation_id = 'r-names'`));
    expect([...(job?.detail.handedOn ?? [])].sort()).toEqual(TITLES.slice(0, 3).map((t) => `${t}: improved`).sort());
    expect(await flows.handedOnTitles("scheduling", db, NOW, 2)).toHaveLength(2);
  });

  it("answers the 30-minute schedule's peek read only: due when valid topics wait, not due with none or while paused (KAN-239)", async () => {
    expect(flows.schedulePeekReason(0, false)).toBe("No valid topic waits for a date.");
    expect(flows.schedulePeekReason(2, true, "budget")).toBe("Editorial automation is paused: budget. Timed scheduling waits for Resume.");
    expect(flows.schedulePeekReason(2, false)).toBeNull();
    expect(await flows.schedulePeekCallback({ runId: "p", peek: true }, NOW)).toEqual({ peek: true, waiting: 0, paused: false, due: false, reason: "No valid topic waits for a date." });
    const ids = await validTopics(2);
    expect(await flows.schedulePeekCallback({ runId: "p", peek: true }, NOW)).toMatchObject({ waiting: 2, due: true, reason: null });
    await editorialSettings.setPaused(true, "budget", { id: "admin", label: "admin" }, NOW);
    expect(await flows.schedulePeekCallback({ runId: "p", peek: true }, NOW)).toMatchObject({ waiting: 2, paused: true, due: false });
    // Read only: nothing was claimed, so a real run still gets both topics.
    expect((await flows.scheduleCandidatesCallback({ runId: "s" }, NOW)).topics.map((t) => t.id).sort()).toEqual([...ids].sort());
  });

  it("serves maxPerRun \"all\" when the owner chose all valid topics (D-189), and keeps a saved number as it is", async () => {
    await validTopics(2);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: 1 }, lookupKeywords: false, spreadCategories: false }, "admin");
    expect((await flows.scheduleCandidatesCallback({ runId: "s" }, NOW)).maxPerRun).toBe(1);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: "all" }, lookupKeywords: false, spreadCategories: false }, "admin");
    expect((await ranking.getRankingSettings()).selection.maxPerRun).toBe("all");
    expect((await flows.scheduleCandidatesCallback({ runId: "s" }, NOW)).maxPerRun).toBe("all");
    await expect(ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: "every" }, lookupKeywords: false, spreadCategories: false }, "admin")).rejects.toMatchObject({ status: 400 });
    expect(flows.perRunCap(null)).toBe(5);
    expect(flows.perRunCap(9)).toBe(5);
  });

  it("refuses more than five selected topics", async () => {
    const ids = await validTopics(6);
    await expect(commit("s", ids, ids)).rejects.toMatchObject({ status: 400 });
  });

  it("stores every topic's ranking, schedules the selected ones on calendar dates, and leaves the rest valid", async () => {
    const ids = await validTopics(4);
    await editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00", "15:00"], limits: { ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS.limits, perDay: 1 } }, { id: "admin", label: "admin" });
    const r = await commit("s", ids, ids.slice(0, 2));
    expect(r.scheduled).toHaveLength(2);
    // At most one a day, on a publishing time: the first in the next free slot today (10:00 IST now → 15:00), the second
    // the next day at 09:00. The run's own entries count as taken.
    expect(r.scheduled.map((x) => [x.targetDate, x.targetTime])).toEqual([["2027-06-15", "15:00"], ["2027-06-16", "09:00"]]);
    const days = r.scheduled.map((x) => x.targetDate);
    expect(new Set(days).size).toBe(2); // per day 1
    for (const s of r.scheduled) expect(["09:00", "15:00"]).toContain(s.targetTime);
    const first = await topic(ids[0]!);
    expect(first).toMatchObject({ status: "scheduled", calendar_id: r.scheduled[0]!.calendarId, schedule_claimed_by: null, explanation: "Rank 1 of 4" });
    expect(first.scheduled_for).not.toBeNull();
    const rest = await topic(ids[3]!);
    expect(rest).toMatchObject({ status: "new", validation_status: "valid", calendar_id: null, explanation: "Rank 4 of 4" });
    expect(Number(rest.score)).toBeCloseTo(0.75, 5);
    const [item] = rowsOf<{ title: string; fingerprint: string; post_id: string | null; pipeline_state: string; brief: Record<string, unknown> }>(await db.execute(sql`select title, fingerprint, post_id, pipeline_state, brief from seo_editorial_calendar where id = ${r.scheduled[0]!.calendarId}`));
    expect(item).toMatchObject({ title: `${TITLES[0]}: improved`, fingerprint: `topic:${ids[0]}`, pipeline_state: "calendar_created" });
    // D-197: research first is the only path, so a scheduled topic is drafted at once (D-179). Without the SEO agent
    // (legacy mode here) that stops at its outline post, never published.
    expect(item!.post_id).not.toBeNull();
    expect(item!.brief).toMatchObject({ source: "discovery", angle: "Migration checklist", audience: "Platform engineers", primaryKeyword: "kubernetes 1.36", collection: "news", assignedFlow: "content_research_agent_flow", topic: { candidateId: ids[0], originalTitle: TITLES[0], originalSummary: "Original summary 0", description: "Improved description.", method: "weights-v1" } });
    expect((item!.brief.sources as { url: string }[]).map((s) => s.url)).toEqual(["https://example.org/0", "https://kubernetes.io/blog/x"]);
    expect((await pipeline.listEvents(r.scheduled[0]!.calendarId)).map((e) => e.state).reverse()).toEqual(["topic_selected", "calendar_created"]);
    // Nothing is written or published here: an outline post per scheduled topic, still a draft.
    expect(rowsOf(await db.execute(sql`select 1 from seo_drafts`))).toHaveLength(0);
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from post`)).map((p) => p.status)).toEqual(["draft", "draft"]);
  });

  it("never schedules a topic twice when two runs commit at once, and a retry finds it done", async () => {
    const ids = await validTopics(3);
    const [a, b] = await Promise.all([commit("run-a", ids, ids), commit("run-b", ids, ids)]);
    const scheduled = [...a.scheduled, ...b.scheduled].map((x) => x.candidateId);
    expect(scheduled.sort()).toEqual([...ids].sort());
    expect(a.skipped.length + b.skipped.length).toBe(3);
    expect(rowsOf(await db.execute(sql`select 1 from seo_editorial_calendar where fingerprint like 'topic:%'`))).toHaveLength(3);
    const again = await commit("run-a", ids, ids);
    expect(again.scheduled).toEqual([]);
    expect(again.skipped).toHaveLength(3);
  });

  it("a topic whose scheduling fails backs off, so the other valid topics are scheduled meanwhile (D-340)", async () => {
    const ids = await validTopics(2);
    await db.execute(sql.raw(`create or replace function fail_item() returns trigger language plpgsql as $$ begin if new.fingerprint = 'topic:${ids[0]}' then raise exception 'calendar write failed'; end if; return new; end $$`));
    await db.execute(sql.raw(`create trigger fail_item before insert on seo_editorial_calendar for each row execute function fail_item()`));
    const r = await commit("s1", ids, [ids[0]!]);
    expect(r.scheduled).toEqual([]);
    expect(r.noSlot[0]!.reason).toContain("calendar write failed");
    const failed = await topic(ids[0]!);
    expect(failed).toMatchObject({ status: "new", validation_status: "valid", schedule_claimed_by: null, schedule_failures: 1, schedule_error: expect.stringContaining("calendar write failed") });
    expect(Date.parse(String(failed.schedule_retry_at))).toBe(NOW.getTime() + flows.scheduleRetryMinutes(1) * 60_000);
    // During the back-off the failing topic is not offered or claimed; the next one is scheduled instead.
    const soon = new Date(NOW.getTime() + 60_000);
    expect(await flows.scheduleWaiting(db, soon)).toBe(1);
    const next = await commit("s2", ids, ids, soon);
    expect(next.scheduled.map((x) => x.candidateId)).toEqual([ids[1]]);
    expect(next.skipped.map((x) => x.candidateId)).toEqual([ids[0]]);
    // After it, once the cause is gone, it is scheduled and its failures are cleared.
    await db.execute(sql.raw(`drop trigger fail_item on seo_editorial_calendar`));
    const later = new Date(NOW.getTime() + (flows.scheduleRetryMinutes(1) + 1) * 60_000);
    const last = await commit("s3", ids, [ids[0]!], later);
    expect(last.scheduled.map((x) => x.candidateId)).toEqual([ids[0]]);
    expect(await topic(ids[0]!)).toMatchObject({ status: "scheduled", schedule_failures: 0, schedule_retry_at: null, schedule_error: null });
    expect(flows.scheduleRetryMinutes(2)).toBe(2 * flows.scheduleRetryMinutes(1));
    expect(flows.scheduleRetryMinutes(30)).toBe(flows.SCHEDULE_RETRY_MAX_MINUTES);
  });

  it("releases a topic with no slot in the horizon: it stays valid for a later run", async () => {
    const ids = await validTopics(1);
    await editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00"], limits: { ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS.limits, perWeek: 1 } }, { id: "admin", label: "admin" });
    // Every week of the next 90 days already has a publication.
    for (let w = 0; w < 15; w++) {
      const at = new Date(NOW.getTime() + w * 7 * 86_400_000).toISOString();
      await db.insert(schema.post).values({ collection: "blog", slug: `p-${w}`, title: `Post ${w}`, description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "x", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "scheduled", publishedAt: new Date(at), authorId: "admin" });
    }
    const r = await commit("s", ids, ids);
    expect(r.scheduled).toEqual([]);
    expect(r.noSlot[0]!.reason).toContain("No publication slot");
    expect(await topic(ids[0]!)).toMatchObject({ status: "new", validation_status: "valid", schedule_claimed_by: null });
  });

  it("gives evergreen topics the preparation lead and spreads categories when asked", async () => {
    const ids = await validTopics(2);
    await editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00"], preparation: { leadHours: 24 } }, { id: "admin", label: "admin" });
    await db.execute(sql`update seo_topic_candidates set category = 'iac' where id = ${ids[1]}`);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: null }, lookupKeywords: false, spreadCategories: true }, "admin");
    await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, category, target_date, target_time) values ('Another IaC piece', 'approved', 'editorial_idea', 'iac', '2027-06-16', '09:00')`);
    const r = await commit("s", ids, [ids[1]!]);
    // 24 h lead → earliest 2027-06-16 10:00 IST; publishing time 09:00 → 2027-06-17; nothing of iac on the 17th.
    expect(r.scheduled[0]).toMatchObject({ targetDate: "2027-06-17", targetTime: "09:00" });
  });

  it("queues open topics' keywords for DataForSEO only when asked", async () => {
    await seed(2);
    const { staleKeywords } = await import("@/lib/seo-intel/dataforseo");
    const { getSeoSettings } = await import("@/lib/seo-intel/settings");
    const dfs = (await getSeoSettings()).dataforseo;
    expect(await staleKeywords(db, dfs, new Date())).not.toContain("terraform state locking with dynamodb");
    expect(await staleKeywords(db, dfs, new Date(), { topics: true })).toContain("terraform state locking with dynamodb");
  });
});

// --- Migration 0075 --------------------------------------------------------------------------------------------------

const statements = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);

describe("migration 0075", () => {
  it("maps old topics onto the new statuses, and rolls back", async () => {
    for (const s of statements("../src/db/rollback/0075_editorial_topic_flows.down.sql")) await db.execute(sql.raw(s));
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation) values
      ('f1', 'Discovered one', 'discovered', null),
      ('f2', 'Selected and researched valid', 'selected', '{"research": {"outcome": "valid"}}'::jsonb),
      ('f3', 'Selected not researched', 'selected', '{"outcome": "valid"}'::jsonb),
      ('f4', 'Rejected one', 'rejected', null),
      ('f5', 'Routed one', 'routed', null)`);
    for (const s of statements("../src/db/migrations/0075_editorial_topic_flows.sql")) await db.execute(sql.raw(s));
    const rows = rowsOf<{ fingerprint: string; status: string; validation_status: string }>(await db.execute(sql`select fingerprint, status, validation_status from seo_topic_candidates order by fingerprint`));
    expect(rows.map((r) => [r.fingerprint, r.status, r.validation_status])).toEqual([
      ["f1", "new", "new"],
      ["f2", "new", "valid"],
      ["f3", "new", "new"],
      ["f4", "rejected", "invalid"],
      ["f5", "routed", "invalid"],
    ]);
    await expect(db.execute(sql`update seo_topic_candidates set status = 'selected'`)).rejects.toThrow();
    const [sched] = rowsOf<{ cron: string; enabled: boolean; builtin: boolean }>(await db.execute(sql`select cron, enabled, builtin from seo_flow_schedules where name = 'find-content-topics'`));
    expect(sched).toEqual({ cron: "* * * * *", enabled: true, builtin: true });
    for (const s of statements("../src/db/rollback/0075_editorial_topic_flows.down.sql")) await db.execute(sql.raw(s));
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_topic_candidates where fingerprint = 'f1'`))[0]!.status).toBe("discovered");
    expect(rowsOf(await db.execute(sql`select column_name from information_schema.columns where table_name = 'seo_topic_candidates' and column_name = 'validation_status'`))).toEqual([]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_flow_schedules where name = 'find-content-topics'`))).toEqual([]);
  });
});

describe("migration 0082 (D-185: find-content-topics hourly)", () => {
  const up = async () => { for (const f of statements("../src/db/migrations/0082_find_topics_hourly.sql")) await db.execute(sql.raw(f)); };
  const down = async () => { for (const f of statements("../src/db/rollback/0082_find_topics_hourly.down.sql")) await db.execute(sql.raw(f)); };
  const row = async () => rowsOf<{ cron: string; default_cron: string; description: string; enabled: boolean; builtin: boolean }>(await db.execute(sql`select cron, default_cron, description, enabled, builtin from seo_flow_schedules where name = 'find-content-topics'`))[0]!;

  it("moves the seeded every-minute schedule to every hour, rolls back, and applies again", async () => {
    expect(await row()).toMatchObject({ cron: "0 * * * *", default_cron: "0 * * * *", enabled: true, builtin: true, description: expect.stringContaining("every hour") });
    await down();
    expect(await row()).toMatchObject({ cron: "* * * * *", default_cron: "* * * * *", description: expect.stringContaining("every minute") });
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0082_find_topics_hourly.sql'`))).toEqual([]);
    await up();
    expect(await row()).toMatchObject({ cron: "0 * * * *", default_cron: "0 * * * *", enabled: true, builtin: true });
    await up(); // idempotent
    expect((await row()).cron).toBe("0 * * * *");
  });

  it("leaves a schedule the owner edited alone, in both directions", async () => {
    await down();
    await db.execute(sql`update seo_flow_schedules set cron = '*/15 * * * *', enabled = false, description = 'Mine' where name = 'find-content-topics'`);
    await up();
    expect(await row()).toMatchObject({ cron: "*/15 * * * *", enabled: false, description: "Mine", default_cron: "0 * * * *" });
    await down();
    expect(await row()).toMatchObject({ cron: "*/15 * * * *", description: "Mine" });
  });
});

// --- Phase 06 (D-350): intelligent editorial scheduling ----------------------------------------------------------------

describe("Phase 06: scheduling the valid backlog run after run", () => {
  /** One schedule_topic_flow run as the SEO agent makes it: read the candidates, take the best up to the run's limit. */
  async function scheduleRun(runId: string, now: Date) {
    const c = await flows.scheduleCandidatesCallback({ runId }, now);
    const ids = c.topics.map((t) => t.id);
    const cap = c.maxPerRun === "all" ? ids.length : c.maxPerRun;
    return flows.scheduleCommitCallback({ runId, method: "weights-v2", ranked: ranked(ids), selected: ids.slice(0, Math.min(cap, flows.MAX_SCHEDULED_PER_RUN)) }, now);
  }
  const oneADay = () => editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00"], limits: { ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS.limits, perDay: 1 } }, { id: "admin", label: "admin" });

  it("mandatory: seven valid topics, seven free slots and a limit of five: five in the first run, the other two in the next with nothing new found", async () => {
    const ids = await validTopics(7);
    await oneADay();
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: 5 }, lookupKeywords: false, spreadCategories: false }, "admin");
    const first = await scheduleRun("run-1", NOW);
    expect(first.scheduled).toHaveLength(5);
    // The two left stay valid and eligible, and the next discovery run reports them although it found nothing.
    expect(await flows.scheduleWaiting(db, min(60))).toBe(2);
    expect(await discovery.discoveryFinish({ runId: "r-idle", status: "skipped", topics: 0, sources: {} }, min(60))).toMatchObject({ pendingValidation: 0, validWaiting: 2 });
    const second = await scheduleRun("run-2", min(60));
    expect(second.scheduled).toHaveLength(2);
    expect(await flows.scheduleWaiting(db, min(61))).toBe(0);
    const all = [...first.scheduled, ...second.scheduled];
    expect(all.map((x) => x.candidateId).sort()).toEqual([...ids].sort());
    // Seven different days (one a day): no conflicting slot and no daily limit broken; one calendar entry per topic.
    expect(new Set(all.map((x) => x.targetDate)).size).toBe(7);
    expect(new Set(all.map((x) => x.at)).size).toBe(7);
    const items = rowsOf<{ fingerprint: string; n: number }>(await db.execute(sql`select fingerprint, count(*)::int as n from seo_editorial_calendar where fingerprint like 'topic:%' group by fingerprint`));
    expect(items).toHaveLength(7);
    expect(items.every((x) => x.n === 1)).toBe(true);
  });

  it("concurrent workers on the remaining backlog never schedule a topic twice or share a slot", async () => {
    const ids = await validTopics(7);
    await oneADay();
    await scheduleRun("run-1", NOW);
    const left = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_topic_candidates where status = 'new' and validation_status = 'valid'`)).map((x) => x.id);
    expect(left).toHaveLength(2);
    const [a, b] = await Promise.all([flows.scheduleCommitCallback({ runId: "w-a", method: "weights-v2", ranked: ranked(left), selected: left }, min(60)), flows.scheduleCommitCallback({ runId: "w-b", method: "weights-v2", ranked: ranked(left), selected: left }, min(60))]);
    const done = [...a.scheduled, ...b.scheduled];
    expect(done.map((x) => x.candidateId).sort()).toEqual([...left].sort());
    expect(a.skipped.length + b.skipped.length).toBe(2);
    const dates = rowsOf<{ d: string }>(await db.execute(sql`select target_date::text as d from seo_editorial_calendar where fingerprint like 'topic:%'`)).map((x) => x.d);
    expect(dates).toHaveLength(ids.length);
    expect(new Set(dates).size).toBe(ids.length);
  });

  it("skips a topic under another run's active claim and takes over an expired one", async () => {
    const ids = await validTopics(2);
    await db.execute(sql`update seo_topic_candidates set schedule_claimed_by = 'live-run', schedule_claimed_at = ${NOW.toISOString()}::timestamptz where id = ${ids[0]!}`);
    await db.execute(sql`update seo_topic_candidates set schedule_claimed_by = 'dead-run', schedule_claimed_at = ${min(-(flows.SCHEDULE_LEASE_MINUTES + 1)).toISOString()}::timestamptz where id = ${ids[1]!}`);
    const r = await commit("s", ids, ids);
    expect(r.skipped.map((x) => x.candidateId)).toEqual([ids[0]]);
    expect(r.scheduled.map((x) => x.candidateId)).toEqual([ids[1]]);
    expect(await topic(ids[0]!)).toMatchObject({ status: "new", schedule_claimed_by: "live-run", calendar_id: null });
    // Once the live run's lease runs out, the topic is eligible again.
    const later = min(flows.SCHEDULE_LEASE_MINUTES + 1);
    expect(await flows.scheduleWaiting(db, later)).toBe(1);
    expect((await commit("s2", [ids[0]!], [ids[0]!], later)).scheduled).toHaveLength(1);
  });

  it("an unavailable publication slot leaves the topic valid and says why it waits", async () => {
    const ids = await validTopics(1);
    await editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, times: ["09:00"], limits: { ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS.limits, perWeek: 1 } }, { id: "admin", label: "admin" });
    for (let w = 0; w < 15; w++) {
      const at = new Date(NOW.getTime() + w * 7 * 86_400_000).toISOString();
      await db.insert(schema.post).values({ collection: "blog", slug: `q-${w}`, title: `Post ${w}`, description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "x", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "scheduled", publishedAt: new Date(at), authorId: "admin" });
    }
    const r = await commit("s", ids, ids);
    expect(r.noSlot).toHaveLength(1);
    const t = await topic(ids[0]!);
    expect(t).toMatchObject({ status: "new", validation_status: "valid", schedule_claimed_by: null, calendar_id: null });
    expect(t.explanation).toBe("Rank 1 of 1 Waiting: No publication slot fits the publishing settings in the next 90 days; it stays valid for a later run.");
  });

  it("keeps the editorial strategy with the topic's ranking and on its calendar entry, and serves the format and spread setting", async () => {
    const ids = await validTopics(1);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: null }, lookupKeywords: false, spreadCategories: true }, "admin");
    const c = await flows.scheduleCandidatesCallback({ runId: "s" }, NOW);
    expect(c.spreadCategories).toBe(true);
    expect(c.maxPerRun).toBe(5); // the default limit of five stays when nothing changes it
    expect(c.topics[0]).toHaveProperty("format");
    const r = await flows.scheduleCommitCallback({ runId: "s", method: "weights-v2", ranked: ranked(ids).map((x) => ({ ...x, strategy: "breaking_news" as const })), selected: ids }, NOW);
    expect(r.scheduled).toHaveLength(1);
    const [item] = rowsOf<{ brief: Record<string, unknown> }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${r.scheduled[0]!.calendarId}`));
    expect(item!.brief).toMatchObject({ strategy: "breaking_news", topic: { method: "weights-v2" } });
    const [row] = rowsOf<{ factors: { strategy?: string } }>(await db.execute(sql`select factors from seo_topic_candidates where id = ${ids[0]!}`));
    expect(row!.factors.strategy).toBe("breaking_news");
    await expect(flows.scheduleCommitCallback({ runId: "s2", method: "weights-v2", ranked: ranked(ids).map((x) => ({ ...x, strategy: "viral" })), selected: [] }, NOW)).rejects.toMatchObject({ status: 400 });
  });
});

describe("Phase 06: the per-run limit on the web side and the drafting guard", () => {
  it("enforces the owner's per-run limit across a run's commits, even when the agent sends more (G-CFG-1)", async () => {
    const ids = await validTopics(4);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: 1 }, lookupKeywords: false, spreadCategories: false }, "admin");
    const r = await commit("run-x", ids, ids.slice(0, 3));
    expect(r.scheduled.map((x) => x.candidateId)).toEqual([ids[0]]);
    expect(r.skipped.map((x) => x.candidateId)).toEqual([ids[1], ids[2]]);
    expect((await topic(ids[1]!)).explanation).toContain("Waiting: this run's limit of 1 topic was reached");
    // A second request of the same run gets nothing more; a new run takes the next one.
    expect((await commit("run-x", ids, [ids[1]!])).scheduled).toEqual([]);
    expect((await commit("run-y", ids, [ids[1]!])).scheduled.map((x) => x.candidateId)).toEqual([ids[1]]);
  });

  it("with all valid topics, starts at most five drafts at once and leaves the rest to the editorial tick (G-CFG-2)", async () => {
    const ids = await validTopics(7);
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: "all" }, lookupKeywords: false, spreadCategories: false }, "admin");
    const a = await commit("run-all", ids, ids.slice(0, 5));
    const b = await commit("run-all", ids, ids.slice(5));
    expect(a.scheduled).toHaveLength(5);
    expect(b.scheduled).toHaveLength(2);
    expect(b.drafting.every((d) => !d.started && d.error === flows.DRAFTING_LATER_NOTE)).toBe(true);
    const later = rowsOf<{ deferred: string | null; note: string | null }>(await db.execute(sql`select brief ->> 'writingDeferred' as deferred, pipeline_note as note from seo_editorial_calendar where id = any(${`{${b.scheduled.map((x) => x.calendarId).join(",")}}`}::uuid[])`));
    expect(later.every((x) => x.deferred === "true" && x.note === flows.DRAFTING_LATER_NOTE)).toBe(true);
  });
});

describe("Phase 06: a news job's story on the Calendar", () => {
  async function newsTopic(output: "news" | "article", author: string | null) {
    const [id] = await validTopics(1);
    const signals = { newsJob: { jobId: "job-1", jobName: "Kubernetes news", runId: "nr-1", clusterIds: ["c1"], mode: "single", output, author, score: 0.8 } };
    await db.execute(sql`update seo_topic_candidates set signals = signals || ${JSON.stringify(signals)}::jsonb, time_sensitive = ${output === "news"} where id = ${id!}`);
    return id!;
  }
  const item = async (calendarId: string) =>
    rowsOf<{ source: string; owner_id: string | null; news_job: { jobId: string; output: string } | null }>(
      await db.execute(sql`select brief ->> 'source' as source, owner_id, brief -> 'newsJob' as news_job from seo_editorial_calendar where id = ${calendarId}`),
    )[0]!;

  it("a news post shows as News desk and the job's author owns it", async () => {
    await db.execute(sql`insert into "user" (id, name, email, email_verified, role) values ('u-ana', 'Ana', 'ana@example.com', true, 'author')`);
    await db.execute(sql`insert into author_profile (user_id, slug, display_name) values ('u-ana', 'ana', 'Ana')`);
    const id = await newsTopic("news", "ana");
    const r = await commit("n1", [id], [id]);
    expect(r.scheduled).toHaveLength(1);
    expect(await item(r.scheduled[0]!.calendarId)).toMatchObject({ source: "news", owner_id: "u-ana", news_job: { jobId: "job-1", output: "news" } });
    // The editorial tick and the drafting after scheduling write the draft as the entry's owner.
    const { automationActor } = await import("@/lib/editorial/pipeline");
    expect((await automationActor(db, ["u-ana"])).id).toBe("u-ana");
  });

  it("an article job's story stays a discovery topic, and an author who is not a user leaves no owner", async () => {
    await db.execute(sql`insert into "user" (id, name, email, email_verified, role) values ('u-reader', 'Reader', 'reader@example.com', true, 'user')`);
    await db.execute(sql`insert into author_profile (user_id, slug, display_name) values ('u-reader', 'reader', 'Reader')`);
    const id = await newsTopic("article", "reader");
    const r = await commit("n2", [id], [id]);
    expect(await item(r.scheduled[0]!.calendarId)).toMatchObject({ source: "discovery", owner_id: null, news_job: { jobId: "job-1", output: "article" } });
  });

  it("a topic from topic discovery keeps the source discovery and no owner", async () => {
    const [id] = await validTopics(1);
    const r = await commit("n3", [id!], [id!]);
    expect(await item(r.scheduled[0]!.calendarId)).toMatchObject({ source: "discovery", owner_id: null, news_job: null });
  });
});

describe("KAN-166: capacity-aware scheduling", () => {
  const settingsWith = (capacity: Record<string, unknown>, maxPerRun: number | "all" | null = null) => ({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun }, lookupKeywords: false, spreadCategories: false, capacity: { maxOpenDrafts: null, maxRunningDrafts: null, budgetReservePercent: 10, ...capacity } });
  async function inReview(n: number) {
    for (let i = 0; i < n; i++) {
      await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence, pipeline_state) values (${`Draft in review ${i}`}, 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb, 'ready_for_review')`);
    }
  }

  it("with as many drafts in review as the limit, schedules nothing and says why (acceptance a)", async () => {
    const ids = await validTopics(3);
    await inReview(4);
    await ranking.saveRankingSettings(settingsWith({ maxOpenDrafts: 4 }), "admin");
    const cands = await flows.scheduleCandidatesCallback({ runId: "cap-run" }, NOW);
    expect(cands.capacity).toMatchObject({ cap: 0, limitedBy: "drafts", inputs: { drafts: { review: 4 }, maxOpenDrafts: 4 } });
    expect(cands.capacity.reason).toMatch(/nothing can be scheduled now: 4 drafts are already open .*4 waiting for review\), at or over your limit of 4/);
    // The agent selected topics anyway (an older agent): the web side still schedules none, and each topic says why.
    const r = await commit("cap-run", ids, ids.slice(0, 2));
    expect(r.scheduled).toEqual([]);
    expect(r.skipped.map((x) => x.reason)).toEqual([cands.capacity.reason, cands.capacity.reason]);
    expect((await topic(ids[0]!)).explanation).toContain("Waiting: nothing can be scheduled now: 4 drafts are already open");
    expect((await topic(ids[0]!)).schedule_claimed_by).toBeNull();
    expect(r.capacity).toMatchObject({ cap: 0, limitedBy: "drafts" });
  });

  it("schedules no more than the open-drafts limit leaves room for, the rest wait", async () => {
    const ids = await validTopics(4);
    await inReview(1);
    await ranking.saveRankingSettings(settingsWith({ maxOpenDrafts: 3 }), "admin");
    const r = await commit("cap-room", ids, ids.slice(0, 4));
    expect(r.scheduled.map((x) => x.candidateId)).toEqual(ids.slice(0, 2));
    expect(r.skipped.map((x) => x.candidateId)).toEqual(ids.slice(2, 4));
    expect((await topic(ids[3]!)).explanation).toContain("Waiting: up to 2 topics in this run, limited by 1 open draft");
  });

  it("two commits at once never exceed the open-drafts limit (acceptance b, lock test)", async () => {
    const ids = await validTopics(6);
    await ranking.saveRankingSettings(settingsWith({ maxOpenDrafts: 2 }, 5), "admin");
    const [a, b] = await Promise.all([commit("lock-a", ids, ids.slice(0, 3)), commit("lock-b", ids, ids.slice(3, 6))]);
    expect(a.scheduled.length + b.scheduled.length).toBe(2);
    const [n] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar where fingerprint like 'topic:%'`));
    expect(n!.n).toBe(2);
  });

  it("two commits of one run at once never exceed the owner's cap of 1 (the limit is read under the lock)", async () => {
    const ids = await validTopics(4);
    await ranking.saveRankingSettings(settingsWith({}, 1), "admin");
    const [a, b] = await Promise.all([commit("same-run", ids, [ids[0]!]), commit("same-run", ids, [ids[1]!])]);
    expect(a.scheduled.length + b.scheduled.length).toBe(1);
  });

  it("stops at the budget reserve, read from the last spend check", async () => {
    const ids = await validTopics(2);
    await ranking.saveRankingSettings(settingsWith({ budgetReservePercent: 10 }), "admin");
    await db.insert(schema.setting).values({ key: "llm_spend_alert", value: { checkedAt: NOW.toISOString(), budgets: [{ scope: "team", name: "jithendar.com", spendUsd: 95, maxUsd: 100, ratio: 0.95, duration: null, resetAt: null }], sent: {} } });
    const r = await commit("cap-budget", ids, ids);
    expect(r.scheduled).toEqual([]);
    expect(r.capacity.reason).toMatch(/LiteLLM team budget "jithendar.com" has \$5\.00 left of \$100\.00, at or below the reserve of \$10\.00/);
  });

  it("gives the Calendar the capacity sentence outside a run", async () => {
    await inReview(2);
    const r = await ranking.getRankingSettings();
    const c = await flows.runCapacity(db, null, flows.perRunCap(r.selection.maxPerRun), r, NOW, { slots: true });
    expect(c.reason).toMatch(/^Capacity: /);
    expect(c.inputs.drafts.review).toBe(2);
    expect(c.inputs.scheduledThisRun).toBe(0);
  });

  it("keeps the saved capacity limits when a save leaves them out", async () => {
    await ranking.saveRankingSettings(settingsWith({ maxOpenDrafts: 7 }), "admin");
    await ranking.saveRankingSettings({ categories: { allowed: [], priorities: {} }, selection: { maxPerRun: 2 }, lookupKeywords: false, spreadCategories: false }, "admin");
    expect((await ranking.getRankingSettings()).capacity?.maxOpenDrafts).toBe(7);
  });
});
