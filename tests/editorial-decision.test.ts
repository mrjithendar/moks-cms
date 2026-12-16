import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrationsDir } from "@/db/migrate";
import {
  CONTENT_DECISIONS,
  decideArticle,
  decideTopic,
  FROM_MAINTENANCE_STATUS,
  FROM_OUTCOME_ACTION,
  FROM_STRATEGY,
  FROM_TOPIC_OUTCOME,
  FROM_VALIDATION_OUTCOME,
  NEEDS_CONFIRMATION,
  STALE_DAYS,
  type ArticleDecisionInput,
} from "@/lib/editorial/decision";
import { OUTCOME_ACTIONS } from "@/lib/editorial/outcome-actions";
import { MAINTENANCE_STATUSES } from "@/lib/editorial/maintenance";
import { TOPIC_OUTCOMES } from "@/lib/editorial/opportunity";
import type { OutcomeWindow } from "@/lib/editorial/feedback";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

/**
 * KAN-163 (D-386): one content decision (create, update, merge, expand, refresh, retire) for every topic and published
 * article, by deterministic rules with a reason and the inputs they read; merge and retire only ever propose.
 */

const NOW = new Date("2027-06-15T04:30:00Z");
const win = (clicks: number, impressions: number, position: number | null = 12, ctr: number | null = impressions ? clicks / impressions : null): OutcomeWindow => ({
  start: "2027-01-01",
  end: "2027-01-28",
  clicks,
  impressions,
  ctr,
  position,
  sessions: null,
  engagedSessions: null,
  keyEvents: null,
});
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const article = (over: Partial<ArticleDecisionInput> = {}): ArticleDecisionInput => ({ collection: "blog", publishedAt: daysAgo(120), d28: win(40, 800), d56: win(35, 900), d90: null, ...over });

describe("the mapping from the existing labels", () => {
  it("maps every value of every existing vocabulary to one decision (or none where nothing is decided)", () => {
    const all = new Set<string>(CONTENT_DECISIONS);
    for (const v of Object.values(FROM_VALIDATION_OUTCOME)) expect(all.has(v)).toBe(true);
    expect(Object.keys(FROM_VALIDATION_OUTCOME).sort()).toEqual(["rejected", "technical", "update_existing", "valid"]);
    expect(Object.keys(FROM_TOPIC_OUTCOME).sort()).toEqual([...TOPIC_OUTCOMES].sort());
    expect(Object.keys(FROM_OUTCOME_ACTION).sort()).toEqual([...OUTCOME_ACTIONS].sort());
    expect(Object.keys(FROM_MAINTENANCE_STATUS).sort()).toEqual([...MAINTENANCE_STATUSES].sort());
    for (const v of [...Object.values(FROM_TOPIC_OUTCOME), ...Object.values(FROM_MAINTENANCE_STATUS)]) expect(v === null || all.has(v)).toBe(true);
    for (const v of Object.values(FROM_OUTCOME_ACTION)) expect(all.has(v)).toBe(true);
  });

  it("matches the seo-agent's strategy table (topic_ranking.py CONTENT_DECISION_OF_STRATEGY)", () => {
    const py = readFileSync(path.resolve(__dirname, "../seo-agent/app/topic_ranking.py"), "utf8");
    const block = py.split("CONTENT_DECISION_OF_STRATEGY: dict[str, str] = {")[1]!.split("}")[0]!;
    const table = Object.fromEntries([...block.matchAll(/"(\w+)": "(\w+)"/g)].map((m) => [m[1], m[2]]));
    expect(table).toEqual(FROM_STRATEGY);
  });

  it("only merge and retire need a person's confirmation", () => {
    expect([...NEEDS_CONFIRMATION].sort()).toEqual(["merge", "retire"]);
  });
});

describe("topic decisions (rules table)", () => {
  const cases: [string, Parameters<typeof decideTopic>[0], string | null, string | null][] = [
    ["valid topic", { status: "new", validationStatus: "valid" }, "create", "topic_valid"],
    ["held topic", { status: "new", validationStatus: "held" }, "create", "topic_valid"],
    ["scheduled topic", { status: "scheduled", validationStatus: "valid" }, "create", "topic_valid"],
    ["person's topic kept despite an overlap", { status: "new", validationStatus: "valid", intentOverlap: { outcome: "kept", score: 0.8 } }, "create", "topic_kept_overlap"],
    ["routed to the article that ranks", { status: "routed", validationStatus: "invalid", verdict: "update_existing", routedTo: "content_audit" }, "update", "topic_existing_article"],
    ["routed because articles compete", { status: "routed", validationStatus: "invalid", verdict: "technical", routedTo: "technical" }, "merge", "topic_competing_articles"],
    ["near-duplicate of an open topic", { status: "rejected", validationStatus: "invalid", merged: true, intentOverlap: { outcome: "merge", score: 0.9 } }, "merge", "topic_merged"],
    ["intent overlap with an article, not routed", { status: "rejected", validationStatus: "invalid", intentOverlap: { outcome: "update_existing", score: 0.9 } }, "update", "topic_existing_article"],
    ["rejected", { status: "rejected", validationStatus: "invalid" }, "retire", "topic_rejected"],
    ["failed validation", { status: "new", validationStatus: "failed" }, null, null],
    ["not judged yet", { status: "new", validationStatus: "new" }, null, null],
  ];
  it.each(cases)("%s", (_name, input, decision, rule) => {
    const d = decideTopic(input);
    expect(d?.decision ?? null).toBe(decision);
    expect(d?.rule ?? null).toBe(rule);
    if (d) {
      expect(d.reason.length).toBeGreaterThan(10);
      expect(d.inputs).toMatchObject({ status: input.status, validationStatus: input.validationStatus });
      expect(d.needsConfirmation).toBe(NEEDS_CONFIRMATION.has(d.decision));
    }
  });
});

describe("article decisions (rules table)", () => {
  const cases: [string, Partial<ArticleDecisionInput>, string | null, string][] = [
    ["broken example in a busy article", { maintenance: "broken_example", d28: win(500, 9000, 3) }, "update", "article_verification_failed"],
    ["failed verification checks", { verificationFailures: 2 }, "update", "article_verification_failed"],
    ["documentation changed", { maintenance: "documentation_changed" }, "update", "article_outdated"],
    ["two near-duplicate articles", { overlap: { sharedQueries: 7, otherTitle: "Karpenter on EKS" } }, "merge", "article_overlap"],
    ["decayed with many backlinks", { d28: win(200, 4000, 6), d56: win(60, 3000, 9), referringDomains: 40 }, "refresh", "article_decay"],
    ["old, no demand, many backlinks", { publishedAt: daysAgo(STALE_DAYS + 30), d28: win(0, 10, 60), d56: win(0, 5, 70), d90: win(0, 12, 65), referringDomains: 25 }, "refresh", "article_no_demand_backlinks"],
    ["old, no demand, backlinks unknown", { publishedAt: daysAgo(STALE_DAYS + 30), d28: win(0, 10, 60), d56: win(0, 5, 70), d90: win(0, 12, 65), referringDomains: null }, "refresh", "article_no_demand_links_unknown"],
    ["old, no demand, known to have no backlinks", { publishedAt: daysAgo(STALE_DAYS + 30), d28: win(0, 10, 60), d56: win(0, 5, 70), d90: win(0, 12, 65), referringDomains: 0 }, "retire", "article_no_demand"],
    ["old news with no demand is never retired", { collection: "news", publishedAt: daysAgo(STALE_DAYS + 30), d28: win(0, 10, 60), d56: win(0, 5, 70), d90: win(0, 12, 65), referringDomains: 0 }, "update", "article_review_intent"],
    ["refresh recommended by the scan", { maintenance: "refresh_recommended" }, "refresh", "article_refresh_recommended"],
    ["close to the top results", { d28: win(30, 900, 12), d56: win(32, 950, 11) }, "expand", "article_improve_article"],
    ["ranks too low for links", { d28: win(5, 900, 35), d56: win(6, 950, 34) }, "update", "article_add_internal_links"],
    ["stale but nothing else", { publishedAt: daysAgo(STALE_DAYS + 10), d28: win(80, 1000, 4, 0.08), d56: win(78, 1000, 4, 0.078) }, "refresh", "article_stale"],
    ["doing fine", { d28: win(80, 1000, 4, 0.08), d56: win(78, 1000, 4, 0.078) }, "", "none"],
    ["not measured yet", { d28: null, d56: null }, "", "none"],
  ];
  it.each(cases)("%s", (_name, over, decision, rule) => {
    const d = decideArticle(article(over), NOW);
    expect(d?.decision ?? "").toBe(decision);
    expect(d?.rule ?? "none").toBe(rule);
    if (d) {
      expect(d.reason).toBeTruthy();
      expect(d.inputs).toHaveProperty("ageDays");
      expect(d.inputs).toHaveProperty("referringDomains");
    }
  });

  it("is deterministic: the same inputs give the same decision and reason", () => {
    const a = article({ d28: win(200, 4000, 6), d56: win(60, 3000, 9), referringDomains: 40 });
    expect(decideArticle(a, NOW)).toEqual(decideArticle(a, NOW));
  });

  it("a decayed article with high backlinks is refreshed, never retired", () => {
    const d = decideArticle(article({ publishedAt: daysAgo(800), d28: win(300, 5000, 5), d56: win(30, 4000, 15), d90: win(0, 20, 80), referringDomains: 120 }), NOW)!;
    expect(d.decision).toBe("refresh");
    expect(d.reason).toContain("120 sites link to it");
  });
});

// --- Stored, shown and proposed --------------------------------------------------------------------------------------

let db: Db;
const env = { ...process.env };
const flows = await import("@/lib/editorial/topic-flows");
const discovery = await import("@/lib/editorial/discovery");
const store = await import("@/lib/editorial/decision-store");
const { renderMetrics } = await import("@/lib/metrics");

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

const valid = (candidateId: string, over: Record<string, unknown> = {}) => ({
  candidateId,
  outcome: "valid",
  improvedTitle: "",
  keywords: [],
  scores: { relevance: 0.9, audience_relevance: 0.8 },
  assessment: { source_availability: 0.8 },
  explanation: "Worth an article.",
  ...over,
});

async function seed(title: string, firstSeen = "2027-06-14T00:00:00Z"): Promise<string> {
  const r = await discovery.saveCandidates({ runId: `disc-${title}`, candidates: [{ title, summary: "", keywords: [], sources: [{ kind: "news" as const, ref: title, url: `https://example.org/${encodeURIComponent(title)}` }], signals: {} }] });
  const id = r.createdIds[0]!;
  await db.execute(sql`update seo_topic_candidates set first_seen_at = ${firstSeen}::timestamptz where id = ${id}`);
  return id;
}

async function validate(id: string, over: Record<string, unknown> = {}) {
  await flows.validationClaimCallback({ runId: "run-a", limit: 5, candidateIds: [id] }, NOW);
  return flows.validationResultCallback({ runId: "run-a", results: [valid(id, over)] }, NOW);
}

type TopicRow = { content_decision: string | null; content_decision_reason: string | null; content_decision_inputs: Record<string, unknown> | null };
const topicRow = async (id: string) => rowsOf<TopicRow>(await db.execute(sql`select content_decision, content_decision_reason, content_decision_inputs from seo_topic_candidates where id = ${id}`))[0]!;

describe("validation stores the topic's decision", () => {
  it("a valid topic: create, with its reason and inputs", async () => {
    const id = await seed("Running Kubernetes 1.36 on bare metal");
    await validate(id);
    const t = await topicRow(id);
    expect(t).toMatchObject({ content_decision: "create", content_decision_reason: expect.stringContaining("new article") });
    expect(t.content_decision_inputs).toMatchObject({ rule: "topic_valid", version: "decision-v1", validationStatus: "valid" });
    expect(await renderMetrics()).toMatch(/moks_editorial_content_decision_total\{subject="topic",decision="create"\} [1-9]/);
  });

  it("two near-duplicate topics: the later one becomes a merge (a proposal, nothing published changes)", async () => {
    const older = await seed("How to set up Karpenter on Amazon EKS", "2027-06-10T00:00:00Z");
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${older}`);
    const newer = await seed("Installing Karpenter on EKS: a step-by-step guide");
    await validate(newer);
    expect(await topicRow(newer)).toMatchObject({ content_decision: "merge" });
    const [item] = await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`).then((r) => rowsOf<{ n: number }>(r));
    expect(item!.n).toBe(0);
  });

  it("a topic an article already answers: update", async () => {
    const id = await seed("Karpenter on EKS");
    await db.insert(schema.post).values({ collection: "blog", slug: "eks-autoscaling", title: "EKS autoscaling", description: "d", category: "devops-sre", contentType: "mdx", authorId: "admin", status: "published", publishedAt: new Date("2027-05-01T00:00:00Z") });
    await validate(id, { overlaps: [{ path: "/blog/eks-autoscaling", similarity: 0.82 }] });
    expect(await topicRow(id)).toMatchObject({ content_decision: "update" });
  });
});

async function publishedItem(slug: string, title: string, windows: { d28: OutcomeWindow | null; d56: OutcomeWindow | null; d90?: OutcomeWindow | null }, publishedAt = "2026-01-10T00:00:00Z") {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title, description: "d", category: "devops-sre", contentType: "mdx", authorId: "admin", status: "published", publishedAt: new Date(publishedAt) })
    .returning({ id: schema.post.id });
  const [c] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence, post_id) values (${title}, 'published', 'editorial_idea', '{}'::jsonb, '[]'::jsonb, ${p!.id}) returning id`));
  await db.execute(sql`insert into seo_topic_outcomes (calendar_id, post_id, published_at, d28, d56, d90) values (${c!.id}, ${p!.id}, ${publishedAt}::timestamptz, ${JSON.stringify(windows.d28)}::jsonb, ${JSON.stringify(windows.d56)}::jsonb, ${windows.d90 ? JSON.stringify(windows.d90) : null}::jsonb)`);
  return { calendarId: c!.id, postId: p!.id };
}

type ItemRow = { content_decision: string | null; content_decision_reason: string | null; content_decision_proposal: Record<string, unknown> | null; status: string };
const itemRow = async (id: string) => rowsOf<ItemRow>(await db.execute(sql`select content_decision, content_decision_reason, content_decision_proposal, status from seo_editorial_calendar where id = ${id}`))[0]!;

describe("articles: decided by the maintenance scan, proposed from the Calendar", () => {
  it("decides each published article once, and only rewrites a changed decision", async () => {
    const { calendarId } = await publishedItem("decayed", "Decayed article", { d28: win(200, 4000, 6), d56: win(60, 3000, 9) });
    const first = await store.refreshArticleDecisions(db, NOW);
    expect(first).toMatchObject({ articles: 1, changed: 1, decisions: { refresh: 1 } });
    expect(await itemRow(calendarId)).toMatchObject({ content_decision: "refresh", content_decision_reason: expect.stringContaining("Clicks fell") });
    expect((await store.refreshArticleDecisions(db, NOW)).changed).toBe(0);
    const shown = await store.loadDecision({ calendarId }, db);
    expect(shown).toMatchObject({ decision: "refresh", subject: "article", needsConfirmation: false, proposal: null });
  });

  it("refresh: a proposal creates a pending Content audit suggestion and is idempotent; nothing on the article changes", async () => {
    const { calendarId, postId } = await publishedItem("decayed", "Decayed article", { d28: win(200, 4000, 6), d56: win(60, 3000, 9) });
    await store.refreshArticleDecisions(db, NOW);
    const p = await store.proposeDecision(calendarId, "Admin", NOW, db);
    expect(p).toMatchObject({ decision: "refresh", state: "proposed", recommendationId: expect.any(String) });
    expect((await store.proposeDecision(calendarId, "Admin", NOW, db)).recommendationId).toBe(p.recommendationId);
    const recs = rowsOf<{ category: string; review_status: string; article_id: string }>(await db.execute(sql`select category, review_status, article_id::text from seo_recommendations`));
    expect(recs).toEqual([{ category: "content_decay", review_status: "pending", article_id: postId }]);
    const [post] = rowsOf<{ status: string; slug: string }>(await db.execute(sql`select status, slug from post where id = ${postId}`));
    expect(post).toEqual({ status: "published", slug: "decayed" });
    expect(await renderMetrics()).toMatch(/moks_editorial_content_decision_proposals_total\{decision="refresh",action="propose"\} 1/);
  });

  it("merge: the proposal waits for an admin; confirming records it and unpublishes nothing", async () => {
    const { calendarId, postId } = await publishedItem("a", "Karpenter on EKS", { d28: win(80, 1000, 4, 0.08), d56: win(78, 1000, 4, 0.078) });
    // The overlap rule's output, stored as the scan would (the overlap query itself needs Search Console rows).
    const d = decideArticle(article({ overlap: { sharedQueries: 5, otherTitle: "EKS autoscaling" } }), NOW)!;
    expect(d.decision).toBe("merge");
    await db.execute(sql`update seo_editorial_calendar set content_decision = ${d.decision}, content_decision_reason = ${d.reason}, content_decision_inputs = ${JSON.stringify(d.inputs)}::jsonb, content_decision_at = now() where id = ${calendarId}`);
    await expect(store.confirmDecision(calendarId, "Admin", NOW, db)).rejects.toThrow(/no merge or retire proposal/);
    const p = await store.proposeDecision(calendarId, "Admin", NOW, db);
    expect(p).toMatchObject({ decision: "merge", state: "awaiting_confirmation" });
    const [rec] = rowsOf<{ category: string }>(await db.execute(sql`select category from seo_recommendations where id = ${p.recommendationId}`));
    expect(rec!.category).toBe("cannibalization");
    const c = await store.confirmDecision(calendarId, "Admin", NOW, db);
    expect(c).toMatchObject({ state: "confirmed", confirmedBy: "Admin" });
    const [post] = rowsOf<{ status: string; slug: string; deleted_at: unknown }>(await db.execute(sql`select status, slug, deleted_at from post where id = ${postId}`));
    expect(post).toEqual({ status: "published", slug: "a", deleted_at: null });
    expect(rowsOf(await db.execute(sql`select 1 from redirect`)).length).toBe(0);
  });

  it("retire: a note on the item only (no suggestion), dismissable", async () => {
    const { calendarId } = await publishedItem("old", "Old article", { d28: win(0, 10, 60), d56: win(0, 5, 70), d90: win(0, 12, 65) });
    await db.execute(sql`update seo_editorial_calendar set content_decision = 'retire', content_decision_reason = 'No demand and no links.' where id = ${calendarId}`);
    const p = await store.proposeDecision(calendarId, "Admin", NOW, db);
    expect(p).toMatchObject({ decision: "retire", state: "awaiting_confirmation", recommendationId: null });
    expect(rowsOf(await db.execute(sql`select 1 from seo_recommendations`))).toHaveLength(0);
    expect(await store.dismissProposal(calendarId, "Admin", NOW, db)).toMatchObject({ state: "dismissed" });
    expect((await itemRow(calendarId)).status).toBe("published");
  });

  it("refuses a proposal without a published article or a decision about one", async () => {
    const [c] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Planned', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb) returning id`));
    await expect(store.proposeDecision(c!.id, "Admin", NOW, db)).rejects.toThrow(/no decision about a published article/);
    await db.execute(sql`update seo_editorial_calendar set content_decision = 'update' where id = ${c!.id}`);
    await expect(store.proposeDecision(c!.id, "Admin", NOW, db)).rejects.toThrow(/not published/);
  });

  it("a calendar item shows its topic's decision until it has its own, and MCP list_calendar reads it", async () => {
    const id = await seed("Running Kubernetes 1.36 on bare metal");
    await validate(id);
    const [c] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence) values ('Running Kubernetes 1.36 on bare metal', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb) returning id`));
    await db.execute(sql`update seo_topic_candidates set calendar_id = ${c!.id} where id = ${id}`);
    expect(await store.loadDecision({ calendarId: c!.id }, db)).toMatchObject({ decision: "create", subject: "topic" });
    const { mcpCalendarList } = await import("@/lib/seo-agent/callbacks-calendar");
    const r = await mcpCalendarList(new URLSearchParams({ status: "approved" }));
    expect(r.items.find((i) => i.id === c!.id)).toMatchObject({ content_decision: "create", content_decision_reason: expect.stringContaining("new article"), content_decision_proposal: null });
  });
});

describe("migration 0112", () => {
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0112_content_decisions.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0112_content_decisions.down.sql");
  const columns = async (table: string) => rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name = ${table}`)).map((r) => r.column_name);
  const run = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };

  it("is additive, refuses an unknown decision, applies twice and rolls back", async () => {
    expect(await columns("seo_editorial_calendar")).toEqual(expect.arrayContaining(["content_decision", "content_decision_reason", "content_decision_inputs", "content_decision_at", "content_decision_proposal"]));
    expect(await columns("seo_topic_candidates")).toEqual(expect.arrayContaining(["content_decision", "content_decision_reason", "content_decision_inputs", "content_decision_at"]));
    await expect(db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, evidence, content_decision) values ('x', 'approved', 'editorial_idea', '{}'::jsonb, '[]'::jsonb, 'delete')`)).rejects.toThrow();
    await run(UP);
    await run(DOWN);
    expect(await columns("seo_editorial_calendar")).not.toContain("content_decision");
    expect(await columns("seo_topic_candidates")).not.toContain("content_decision");
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0112_content_decisions.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await columns("seo_editorial_calendar")).toContain("content_decision_proposal");
  });
});
