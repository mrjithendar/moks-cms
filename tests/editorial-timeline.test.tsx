/**
 * KAN-180 (D-392): a Calendar item's execution timeline — every run in its lineage with cost, merged in time order with
 * lifecycle changes, pipeline states and audited admin actions, paged on the server.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration, timelineOf, itemCost, the timeline API route, loadRecordDetails and
 *   the server-rendered client component.
 * - MOCKED: the session (an admin, an author or nobody), next/headers and next/cache.
 */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const timeline = await import("@/lib/editorial/timeline");
const costs = await import("@/lib/editorial/costs");
const { TimelineSection } = await import("@/components/editorial/workspace/TimelineSection");
const { loadRecordDetails } = await import("@/components/editorial/workspace/RecordDetails");
const { workspaceRow } = await import("@/lib/editorial/workspace");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", role: "author" };

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  currentUser = ADMIN;
});
afterEach(() => setDbForTests(undefined));

const one = async <T,>(q: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(q))[0]!;

/** A Calendar item with a published post, one topic candidate and one draft. */
async function article(slug: string) {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title: slug, description: "d".repeat(60), category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", authorId: "admin", body: "body", status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") })
    .returning();
  const c = await one<{ id: string }>(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id) values (${`t:${slug}`}, ${`Item ${slug}`}, 'published', 'editorial_idea', ${p!.id}) returning id::text as id`);
  const t = await one<{ id: string }>(sql`insert into seo_topic_candidates (fingerprint, title, calendar_id) values (${`f:${slug}`}, ${`Topic ${slug}`}, ${c.id}) returning id::text as id`);
  const d = await one<{ id: string }>(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id) values (${p!.id}, 'blog', 'new_article', 'published', 1, '{}'::jsonb, ${c.id}) returning id::text as id`);
  return { calendarId: c.id, postId: p!.id, topicId: t.id, draftId: d.id };
}

type RunOpts = {
  flow?: string;
  status?: string;
  cost?: number;
  attempts?: unknown[];
  calendarIds?: string[];
  topicIds?: string[];
  draftId?: string | null;
  parent?: string | null;
  at?: string;
  finished?: string | null;
  inputs?: Record<string, unknown>;
  outputs?: Record<string, unknown> | null;
  error?: string | null;
  trace?: string | null;
};
async function run(o: RunOpts): Promise<string> {
  const arr = (xs?: string[]) => `{${(xs ?? []).join(",")}}`;
  const r = await one<{ run_id: string }>(sql`
    insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, attempts, calendar_ids, topic_ids, draft_id, parent_run_id, started_at, finished_at, triggered_by, inputs, outputs, error, correlation_id, tokens)
    values (gen_random_uuid(), ${o.flow ?? "draft_topic_flow"}, gen_random_uuid()::text, ${o.status ?? "succeeded"}, ${o.cost ?? 0}, ${JSON.stringify(o.attempts ?? [])}::jsonb,
      ${arr(o.calendarIds)}::text[], ${arr(o.topicIds)}::text[], ${o.draftId ?? null}::uuid, ${o.parent ?? null}::uuid, ${o.at ?? "2026-12-10T00:00:00Z"}::timestamptz,
      ${o.finished === undefined ? null : o.finished}::timestamptz, 'manual', ${JSON.stringify(o.inputs ?? {})}::jsonb, ${o.outputs ? JSON.stringify(o.outputs) : null}::jsonb, ${o.error ?? null}, ${o.trace ?? null}, 1200)
    returning run_id::text as run_id`);
  return r.run_id;
}
async function call(runId: string, cost: number) {
  await db.execute(sql`insert into seo_llm_usage (provider, model, purpose, prompt_version, cost_usd, outcome, run_id, agent, at)
    values ('litellm', 'cms-claude-sonnet', 'crew', 'v1', ${cost}, 'ok', ${runId}, 'writer', '2026-12-10T00:00:00Z'::timestamptz)`);
}

describe("summaries (pure)", () => {
  it("keeps short scalars, sizes lists and objects, hides prompts, text and secrets", () => {
    const f = timeline.summarizeFields({
      calendar_id: "c1",
      resume: true,
      words: 1450,
      sources: [1, 2, 3],
      brief: { a: 1, b: 2 },
      prompt: "Write an article about…",
      instructions: "make it punchier",
      api_key: "sk-123",
      body: "# heading",
      url: "https://example.com/file.png?X-Amz-Signature=abc",
      empty: null,
    });
    expect(f).toEqual([
      { key: "brief", value: "2 fields" },
      { key: "calendar_id", value: "c1" },
      { key: "resume", value: "yes" },
      { key: "sources", value: "3 items" },
      { key: "url", value: "https://example.com/file.png" },
      { key: "words", value: "1450" },
      { key: "hidden", value: "4 fields with text or prompts not shown" },
    ]);
    expect(JSON.stringify(f)).not.toMatch(/punchier|sk-123|Signature|Write an article/);
  });

  it("caps at eight fields and cuts long values", () => {
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${String(i).padStart(2, "0")}`, "x".repeat(200)]));
    const f = timeline.summarizeFields(many);
    expect(f).toHaveLength(9);
    expect(f[8]).toEqual({ key: "more", value: "4 more fields" });
    expect(f[0]!.value).toHaveLength(80);
  });

  it("reads a KAN-177 checkpoint and drops prompts from errors", () => {
    const fromRun = "11111111-2222-4333-8444-555555555555";
    expect(timeline.checkpointOf({ checkpoint: { stage: "research", reused: true, research_id: "r", from_run: fromRun } })).toEqual({ stage: "research", reused: true, reason: null, fromRun });
    expect(timeline.checkpointOf({ checkpoint: { stage: "research", reused: false, reason: "inputs_changed" } })).toEqual({ stage: "research", reused: false, reason: "inputs_changed", fromRun: null });
    expect(timeline.checkpointOf({ checkpoint: "x" })).toBeNull();
    expect(timeline.shortError("LLM refused. prompt: You are a writer, secret plan")).toBe("LLM refused. prompt: [not shown]");
  });
});

describe("timelineOf (KAN-180)", () => {
  it("lists every run tied to the item with its cost, the same total as the AI cost section", async () => {
    const a = await article("a");
    const other = await article("b");
    const draft = await run({ calendarIds: [a.calendarId], cost: 0.5, attempts: [{ attempt: 1, status: "failed", cost_usd: 0.3 }], at: "2026-12-10T01:00:00Z", finished: "2026-12-10T01:05:30Z", trace: "trace-1" });
    await call(draft, 0.6);
    await call(draft, 0.2);
    // A topic run with no calendar id, a draft run, a child run with no ids, a failed run.
    const topicRun = await run({ flow: "validate_calendar_topic_flow", topicIds: [a.topicId], cost: 0.05, at: "2026-12-09T00:00:00Z" });
    const draftRun = await run({ flow: "image_generation_flow", draftId: a.draftId, cost: 0.11, at: "2026-12-11T00:00:00Z" });
    const child = await run({ flow: "content_research_agent_flow", parent: draft, cost: 0.4, at: "2026-12-10T01:01:00Z", outputs: { checkpoint: { stage: "research", reused: false, reason: "no_checkpoint" }, outcome: "researched" } });
    const failed = await run({ flow: "editorial_quality_flow", status: "failed", calendarIds: [a.calendarId], cost: 0.07, at: "2026-12-12T00:00:00Z", error: "Gate failed" });
    await run({ calendarIds: [other.calendarId], cost: 9 });
    await run({ flow: "site_audit_flow", cost: 5 });

    const t = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, {}, db);
    const runs = t.entries.filter((e) => e.kind === "run");
    expect(runs.map((e) => e.runId)).toEqual([topicRun, draft, child, draftRun, failed]); // oldest first
    expect(t.runs).toBe(5);
    expect(t.failedRuns).toBe(1);
    const cost = await costs.itemCost(a.calendarId, db);
    expect(t.costUsd).toBeCloseTo(cost.runsUsd, 6);
    expect(t.costUsd).toBeCloseTo(0.8 + 0.05 + 0.11 + 0.4 + 0.07, 6);
    for (const e of runs) expect(e.costUsd).not.toBeNull();
    const d = runs.find((e) => e.runId === draft)!;
    expect(d).toMatchObject({ costUsd: 0.8, calls: 2, transcripts: 0, durationMs: 330_000, traceId: "trace-1", stage: "article_writing", stageLabel: expect.any(String), tokens: 1200 });
    expect(d.links.map((l) => l.href)).toContain(`/admin/crewai/runs/${draft}`);
    const c = runs.find((e) => e.runId === child)!;
    expect(c.parentRunId).toBe(draft);
    expect(c.checkpoint).toEqual({ stage: "research", reused: false, reason: "no_checkpoint", fromRun: null });
    expect(c.outputs).toEqual([{ key: "outcome", value: "researched" }]);
    expect(runs.find((e) => e.runId === failed)).toMatchObject({ failed: true, error: "Gate failed", outcome: "failed" });
    expect(runs.find((e) => e.runId === draftRun)!.links.map((l) => l.href)).toContain(`/admin/review/${a.draftId}`);
  });

  it("merges lifecycle changes, pipeline states and admin actions in time order, without audit details", async () => {
    const a = await article("a");
    await run({ calendarIds: [a.calendarId], at: "2026-12-10T02:00:00Z" });
    await db.execute(sql`insert into seo_lifecycle_events (calendar_id, field, from_state, to_state, actor, reason, detail, at)
      values (${a.calendarId}, 'draft', 'researching', 'drafting', 'seo-agent', 'research complete', '{"prompt": "PROMPT-TEXT", "words": 900}'::jsonb, '2026-12-10T03:00:00Z')`);
    await db.execute(sql`insert into seo_calendar_events (calendar_id, state, note, actor, at) values (${a.calendarId}, 'generation_failed', 'Writer timed out', 'seo-agent', '2026-12-10T01:00:00Z')`);
    await db.execute(sql`insert into audit_log (actor, action, target, detail, created_at) values ('admin@example.com', 'editorial.calendar.improve', ${a.calendarId}, '{"instructions": "secret rewrite instructions"}'::jsonb, '2026-12-10T00:30:00Z')`);
    await db.execute(sql`insert into audit_log (actor, action, target, created_at) values ('admin@example.com', 'seo.draft.approve', ${a.draftId}, '2026-12-10T04:00:00Z')`);
    await db.execute(sql`insert into audit_log (actor, action, target, created_at) values ('admin@example.com', 'seo.unrelated', 'something-else', '2026-12-10T04:00:00Z')`);

    const t = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, {}, db);
    expect(t.entries.map((e) => `${e.kind}:${e.title}`)).toEqual([
      "audit:editorial.calendar.improve",
      "event:generation_failed",
      "run:draft_topic_flow",
      "lifecycle:Draft: researching → drafting",
      "audit:seo.draft.approve",
    ]);
    expect(t.entries.find((e) => e.kind === "event")).toMatchObject({ failed: true, note: "Writer timed out", stage: "article_writing" });
    expect(t.entries.find((e) => e.kind === "lifecycle")).toMatchObject({ note: "research complete", inputs: [{ key: "words", value: "900" }, { key: "hidden", value: "1 field with text or prompts not shown" }] });
    expect(JSON.stringify(t)).not.toMatch(/secret rewrite|PROMPT-TEXT/);
  });

  it("finds a topic's runs when it has no Calendar item (by topic id), with their children", async () => {
    const t = await one<{ id: string }>(sql`insert into seo_topic_candidates (fingerprint, title) values ('f:lonely', 'Lonely topic') returning id::text as id`);
    const v = await run({ flow: "validate_calendar_topic_flow", topicIds: [t.id], cost: 0.03 });
    const kid = await run({ flow: "schedule_topic_flow", parent: v, cost: 0.02, at: "2026-12-10T00:10:00Z" });
    await run({ flow: "validate_calendar_topic_flow", topicIds: [crypto.randomUUID()], cost: 1 });
    const ids = await timeline.timelineIdsForKey(`t:${t.id}`, db);
    expect(ids).toEqual({ calendarId: null, topicId: t.id });
    const page = await timeline.timelineOf(ids!, {}, db);
    expect(page.entries.map((e) => e.runId)).toEqual([v, kid]);
    expect(page.costUsd).toBeCloseTo(0.05, 6);
  });

  it("pages a long timeline on the server and opens on the newest page", async () => {
    const a = await article("long");
    for (let i = 0; i < 60; i++) await run({ calendarIds: [a.calendarId], cost: 0.01, at: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() });
    const last = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { pageSize: 25 }, db);
    expect(last).toMatchObject({ total: 60, pages: 3, page: 3, runs: 60 });
    expect(last.entries).toHaveLength(10);
    expect(last.costUsd).toBeCloseTo(0.6, 6); // over every page, not only this one
    const first = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { page: 1, pageSize: 25 }, db);
    expect(first.entries).toHaveLength(25);
    expect(first.entries[0]!.at < first.entries[24]!.at).toBe(true);
    expect(first.entries[24]!.at < last.entries[0]!.at).toBe(true);
    const past = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { page: 99, pageSize: 25 }, db);
    expect(past.page).toBe(3);
    const empty = await timeline.timelineOf({ calendarId: (await article("empty")).calendarId, topicId: null }, {}, db);
    expect(empty).toMatchObject({ total: 0, pages: 1, page: 1, entries: [], costUsd: 0 });
  });
});

describe("timeline API and Calendar details", () => {
  const get = async (q: string) => {
    const mod = await import("@/app/api/admin/editorial/workspace/timeline/route");
    const res = await mod.GET(new Request(`https://jithendar.com/api/admin/editorial/workspace/timeline?${q}`));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };

  it("serves a page to admins only and refuses unknown keys", async () => {
    const a = await article("api");
    for (let i = 0; i < 3; i++) await run({ calendarIds: [a.calendarId], cost: 0.1, at: new Date(Date.UTC(2026, 11, 1, i)).toISOString() });
    const ok = await get(`key=c:${a.calendarId}&page=1&size=2`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ total: 3, page: 1, pages: 2, pageSize: 2 });
    expect((ok.body.entries as unknown[]).length).toBe(2);
    expect((await get(`key=c:${crypto.randomUUID()}`)).status).toBe(404);
    expect((await get(`key=nonsense`)).status).toBe(404);
    expect((await get(`key=c:${a.calendarId}&size=1000`)).status).toBe(400);
    currentUser = AUTHOR;
    expect((await get(`key=c:${a.calendarId}`)).status).toBe(403);
    currentUser = null;
    expect((await get(`key=c:${a.calendarId}`)).status).toBe(401);
  });

  it("loads the newest page into a row's details and renders it with nothing wider than its box", async () => {
    const a = await article("details");
    const r = await run({ calendarIds: [a.calendarId], cost: 0.25, at: "2026-12-10T00:00:00Z", finished: "2026-12-10T00:02:00Z", error: "x".repeat(300), inputs: { calendar_id: a.calendarId, prompt: "never shown" } });
    const row = (await workspaceRow(`c:${a.calendarId}`))!;
    const data = await loadRecordDetails(row);
    expect(data.key).toBe(`c:${a.calendarId}`);
    expect(data.timeline!.entries.map((e) => e.runId)).toContain(r);
    const html = renderToStaticMarkup(<TimelineSection rowKey={data.key!} first={data.timeline!} tz="UTC" />);
    expect(html).toContain("cost $0.25");
    expect(html).toContain("took 2 min 0s");
    expect(html).toContain(`/admin/crewai/runs/${r}`);
    expect(html).not.toContain("never shown");
    // 375 px (static): every entry may shrink and long ids, errors and fields wrap instead of widening the page.
    expect(html).toMatch(/<li class="min-w-0 [^"]*"/);
    for (const p of html.match(/<p class="[^"]*"/g) ?? []) if (!/flex|text-danger" role/.test(p)) expect(p).toMatch(/overflow-wrap:anywhere|^<p class="mt-1 text-xs text-fg-subtle"$/);
    expect(html).not.toMatch(/whitespace-nowrap|min-w-\[|w-\[\d{3,}px\]|overflow-x/);
  });
});

describe("migration 0116 (KAN-180)", () => {
  it("adds the audit target index, and its rollback drops it", async () => {
    const names = async () => rowsOf<{ indexname: string }>(await db.execute(sql`select indexname from pg_indexes where indexname = 'audit_target_created_idx'`)).map((r) => r.indexname);
    expect(await names()).toEqual(["audit_target_created_idx"]);
    const down = readFileSync("src/db/rollback/0116_audit_target_index.down.sql", "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const stmt of down) await db.execute(sql.raw(stmt));
    expect(await names()).toEqual([]);
  });
});

describe("client bundle boundary", () => {
  it("TimelineSection imports only types from the timeline module", () => {
    const src = readFileSync("src/components/editorial/workspace/TimelineSection.tsx", "utf8");
    const valueImports = [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gms)].map((m) => m[1] ?? "");
    expect(valueImports.filter((m) => /@\/lib\/editorial|@\/db/.test(m))).toEqual([]);
  });
});
