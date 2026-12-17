/**
 * KAN-205 (D-410): one article revision's stage records (migration 0121) in the Calendar timeline and the cost views.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration, migration 0121 and its rollback, timelineOf, itemCost, runCostSql, the
 *   timeline API route, the callback server's span, and the server-rendered TimelineSection.
 * - MOCKED: the session (an admin, a demo account, an author), next/headers and next/cache; spans go to an in-memory
 *   exporter (OpenTelemetry's own SDK).
 */
import { readFileSync } from "node:fs";
import { trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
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
const lineageDb = await import("@/lib/editorial/lineage");
const { TimelineSection } = await import("@/components/editorial/workspace/TimelineSection");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const DEMO: SessionUser = { ...ADMIN, id: "demo", demo: true };
const ENV = { TRACE_UI_URL: "https://traces.example.com/" };
const TRACE = "0123456789abcdef0123456789abcdef";
const hex = (c: string) => c.repeat(64);

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  currentUser = ADMIN;
});
afterEach(() => setDbForTests(undefined));

const why = (p: Promise<unknown>) => p.then(() => "no error", (e: { message?: string; cause?: { message?: string } }) => `${e.message} ${e.cause?.message ?? ""}`);
const one = async <T,>(q: ReturnType<typeof sql>) => rowsOf<T>(await db.execute(q))[0]!;

async function item(slug: string) {
  const c = await one<{ id: string }>(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind) values (${`t:${slug}`}, ${slug}, 'planned', 'editorial_idea') returning id::text as id`);
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug, title: slug, description: "d", category: "python", contentType: "mdx", authorId: "admin" })
    .returning({ id: schema.post.id });
  const d = await one<{ id: string }>(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id) values (${p!.id}, 'blog', 'new_article', 'ready_for_review', 1, '{}'::jsonb, ${c.id}) returning id::text as id`);
  return { calendarId: c.id, draftId: d.id, postId: p!.id };
}

async function run(o: { calendarId: string; flow: string; cost: number; attempts?: unknown[]; attempt?: number; status?: string; at: string; trigger?: string | null }) {
  const r = await one<{ run_id: string }>(sql`
    insert into seo_flow_runs (run_id, flow_name, target_id, status, cost_usd, attempts, attempt, calendar_ids, started_at, triggered_by, trigger_run_id)
    values (gen_random_uuid(), ${o.flow}, gen_random_uuid()::text, ${o.status ?? "succeeded"}, ${o.cost}, ${JSON.stringify(o.attempts ?? [])}::jsonb, ${o.attempt ?? 1},
      ${`{${o.calendarId}}`}::text[], ${o.at}::timestamptz, 'manual', ${o.trigger ?? null}::uuid)
    returning run_id::text as run_id`);
  return r.run_id;
}

type Stage = { runId: string; stage: string; attempt?: number; status?: string; cost: number; at: string; prompt?: string; promptSha?: string; trace?: string | null; source?: string; calendarId?: string; draftId?: string };
const insertStage = (s: Stage, conflict = false) =>
  db.execute(sql`
    insert into seo_stage_executions (article_id, revision_id, calendar_id, run_id, flow, stage, attempt, status, prompt_version, prompt_sha256, prompt_refs,
      skill_refs, models, model_aliases, config_sha256, total_tokens, llm_calls, cost_usd, cost_source, started_at, finished_at, duration_ms, trace_id)
    values (null, ${s.draftId ?? null}, ${s.calendarId ?? null}, ${s.runId}::uuid, 'draft_topic_flow', ${s.stage}, ${s.attempt ?? 1}, ${s.status ?? "succeeded"},
      ${s.prompt ?? "writer-v1"}, ${s.promptSha ?? hex("a")}, ${JSON.stringify([{ version: s.prompt ?? "writer-v1", sha256: s.promptSha ?? hex("a") }])}::jsonb,
      ${JSON.stringify([{ name: "seo-structure", version: "3", sha256: null }])}::jsonb, '{claude-sonnet-5-5}'::text[], '{cms-claude-sonnet-latest}'::text[],
      ${hex((s.prompt ?? "writer-v1").endsWith("2") ? "c" : "b")}, 1500, 2, ${s.cost}, ${s.source ?? "litellm_header"}, ${s.at}::timestamptz, ${s.at}::timestamptz + interval '3 seconds', 3000,
      ${s.trace === undefined ? TRACE : s.trace})
    ${conflict ? sql`on conflict do nothing` : sql``}`);

describe("migration 0121", () => {
  it("keeps one row per run, stage and attempt, refuses updates, and rolls back without touching runs", async () => {
    const a = await item("m");
    const r = await run({ calendarId: a.calendarId, flow: "draft_topic_flow", cost: 0.1, at: "2026-12-10T00:00:00Z" });
    await insertStage({ runId: r, stage: "write", cost: 0.1, at: "2026-12-10T00:00:00Z" });
    await expect(insertStage({ runId: r, stage: "write", cost: 0.1, at: "2026-12-10T00:00:00Z" })).rejects.toThrow(); // a replay
    await insertStage({ runId: r, stage: "write", cost: 0.1, at: "2026-12-10T00:00:00Z" }, true); // the agent's own write: ignored
    expect(await why(db.execute(sql`update seo_stage_executions set prompt_version = 'writer-v9'`))).toMatch(/immutable/);
    await expect(insertStage({ runId: r, stage: "x", cost: -1, at: "2026-12-10T00:00:00Z" })).rejects.toThrow();
    await expect(insertStage({ runId: r, stage: "y", cost: 0, at: "2026-12-10T00:00:00Z", source: "guessed" })).rejects.toThrow();
    expect(await one<{ n: number }>(sql`select count(*)::int as n from seo_stage_executions`)).toEqual({ n: 1 });

    const down = readFileSync("src/db/rollback/0121_stage_executions.down.sql", "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const stmt of down) await db.execute(sql.raw(stmt));
    expect(rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = 'seo_stage_executions'`))).toHaveLength(0);
    expect(await one<{ n: number }>(sql`select count(*)::int as n from seo_flow_runs`)).toEqual({ n: 1 });
    // Missing table (rolled back): the timeline still works and says it has no stage details.
    const t = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { traceLinks: true, env: ENV }, db);
    expect(t.stageDetails).toBe(false);
    expect(t.entries.find((e) => e.kind === "run")!.stages).toBeNull();
  });
});

describe("one synthetic article through every stage (acceptance 1)", () => {
  it("keeps lineage through a failed and retried stage and counts its spend once", async () => {
    const a = await item("synthetic");
    const discover = await run({ calendarId: a.calendarId, flow: "find_content_topics_flow", cost: 0.02, at: "2026-12-10T00:00:00Z" });
    const research = await run({ calendarId: a.calendarId, flow: "content_research_agent_flow", cost: 0.1, at: "2026-12-10T01:00:00Z" });
    // The draft run failed its first attempt (0.3 spent) and its second attempt succeeded (0.5): one run, attempts kept.
    const draft = await run({ calendarId: a.calendarId, flow: "draft_topic_flow", cost: 0.5, attempt: 2, attempts: [{ attempt: 1, status: "failed", cost_usd: 0.3 }], at: "2026-12-10T02:00:00Z" });
    const verify = await run({ calendarId: a.calendarId, flow: "add_images_to_draft_flow", cost: 0, at: "2026-12-10T03:00:00Z" });
    const publish = await run({ calendarId: a.calendarId, flow: "publish_flow", cost: 0, at: "2026-12-10T04:00:00Z" });
    const reverify = await run({ calendarId: a.calendarId, flow: "reverify_published_flow", cost: 0.04, at: "2026-12-10T05:00:00Z" });
    const ids = { calendarId: a.calendarId, draftId: a.draftId };
    await insertStage({ ...ids, runId: discover, stage: "discover", cost: 0.02, at: "2026-12-10T00:00:00Z" });
    await insertStage({ ...ids, runId: research, stage: "research", cost: 0.1, at: "2026-12-10T01:00:00Z" });
    await insertStage({ ...ids, runId: draft, stage: "write", attempt: 1, status: "failed", cost: 0.3, at: "2026-12-10T02:00:00Z" });
    await insertStage({ ...ids, runId: draft, stage: "write", attempt: 2, cost: 0.5, at: "2026-12-10T02:10:00Z" });
    await insertStage({ ...ids, runId: verify, stage: "lab_verify", cost: 0, at: "2026-12-10T03:00:00Z", source: "unknown", trace: null });
    await insertStage({ ...ids, runId: publish, stage: "publish", cost: 0, at: "2026-12-10T04:00:00Z", source: "unknown" });
    await insertStage({ ...ids, runId: reverify, stage: "reverify", cost: 0.04, at: "2026-12-10T05:00:00Z" });
    await insertStage({ ...ids, runId: draft, stage: "write", attempt: 2, cost: 0.5, at: "2026-12-10T02:10:00Z" }, true); // replayed

    const stages = rowsOf<{ run_id: string; stage: string; attempt: number; cost_usd: number; revision_id: string; calendar_id: string }>(
      await db.execute(sql`select run_id::text as run_id, stage, attempt, cost_usd, revision_id, calendar_id from seo_stage_executions order by started_at`),
    );
    expect(stages.map((s) => `${s.stage}#${s.attempt}`)).toEqual(["discover#1", "research#1", "write#1", "write#2", "lab_verify#1", "publish#1", "reverify#1"]);
    expect(new Set(stages.map((s) => `${s.calendar_id}/${s.revision_id}`))).toEqual(new Set([`${a.calendarId}/${a.draftId}`]));
    const spent = lineageDb.stageSpend(stages.map((s) => ({ runId: s.run_id, stage: s.stage, attempt: s.attempt, costUsd: s.cost_usd })));
    expect(spent).toBeCloseTo(0.96, 6);
    expect(lineageDb.stageSpend([...stages, stages[3]!].map((s) => ({ runId: s.run_id, stage: s.stage, attempt: s.attempt, costUsd: s.cost_usd })))).toBeCloseTo(0.96, 6);
    // The D-394 run cost (cost_usd + earlier attempts) of the retried run is its two attempts once each, and the item's
    // total equals the stage records' total: no double counting between the run, its attempts and the stage rows.
    const draftCost = await one<{ usd: number }>(sql`select ${costs.runCostSql("r")} as usd from seo_flow_runs r where r.run_id = ${draft}::uuid`);
    expect(Number(draftCost.usd)).toBeCloseTo(0.8, 6);
    expect((await costs.itemCost(a.calendarId, db)).runsUsd).toBeCloseTo(spent, 6);

    const t = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { traceLinks: true, env: ENV }, db);
    expect(t.stageDetails).toBe(true);
    expect(t.costUsd).toBeCloseTo(spent, 6);
    const d = t.entries.find((e) => e.runId === draft)!;
    expect(d.stages!.map((s) => [s.stage, s.attempt, s.status, s.costUsd])).toEqual([
      ["write", 1, "failed", 0.3],
      ["write", 2, "succeeded", 0.5],
    ]);
    expect(d.stages![1]).toMatchObject({ promptVersion: "writer-v1", promptDigest: "a".repeat(12), configDigest: "b".repeat(12), skills: ["seo-structure@3"], costSource: "litellm_header", traceId: TRACE, traceUrl: `https://traces.example.com/trace/${TRACE}` });
  });
});

describe("a prompt change keeps the earlier revision's references (acceptance 2)", () => {
  it("shows each revision with the prompt and configuration it ran with", async () => {
    const a = await item("prompt");
    const b = await item("prompt-b");
    const r1 = await run({ calendarId: a.calendarId, flow: "draft_topic_flow", cost: 0.1, at: "2026-12-10T00:00:00Z" });
    await insertStage({ runId: r1, stage: "write", cost: 0.1, at: "2026-12-10T00:00:00Z", prompt: "writer-v1", promptSha: hex("a"), draftId: a.draftId });
    const r2 = await run({ calendarId: b.calendarId, flow: "draft_topic_flow", cost: 0.1, at: "2026-12-11T00:00:00Z" });
    await insertStage({ runId: r2, stage: "write", cost: 0.1, at: "2026-12-11T00:00:00Z", prompt: "writer-v2", promptSha: hex("d"), draftId: b.draftId });
    const first = (await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, {}, db)).entries.find((e) => e.runId === r1)!.stages![0]!;
    const second = (await timeline.timelineOf({ calendarId: b.calendarId, topicId: null }, {}, db)).entries.find((e) => e.runId === r2)!.stages![0]!;
    expect([first.promptVersion, first.promptDigest, first.configDigest]).toEqual(["writer-v1", "a".repeat(12), "b".repeat(12)]);
    expect([second.promptVersion, second.promptDigest, second.configDigest]).toEqual(["writer-v2", "d".repeat(12), "c".repeat(12)]);
    expect(await why(db.execute(sql`update seo_stage_executions set prompt_version = 'writer-v2', prompt_sha256 = ${hex("d")} where run_id = ${r1}::uuid`))).toMatch(/immutable/);
  });
});

describe("missing telemetry and restricted access (acceptance 3)", () => {
  it("says what is missing, never invents it, and shows trace ids and links to real admins only", async () => {
    const a = await item("restricted");
    const traced = await run({ calendarId: a.calendarId, flow: "draft_topic_flow", cost: 0.2, at: "2026-12-10T00:00:00Z" });
    await insertStage({ runId: traced, stage: "write", cost: 0.2, at: "2026-12-10T00:00:00Z" });
    const untraced = await run({ calendarId: a.calendarId, flow: "editorial_quality_flow", cost: 0, at: "2026-12-10T01:00:00Z" });
    await insertStage({ runId: untraced, stage: "gate", cost: 0, at: "2026-12-10T01:00:00Z", trace: null, source: "unknown" });
    const bare = await run({ calendarId: a.calendarId, flow: "schedule_topic_flow", cost: 0, at: "2026-12-10T02:00:00Z" }); // no records at all

    const admin = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { traceLinks: true, env: ENV }, db);
    const html = renderToStaticMarkup(<TimelineSection rowKey={`c:${a.calendarId}`} first={admin} tz="UTC" />);
    expect(html).toContain(`href="https://traces.example.com/trace/${TRACE}"`);
    expect(html).toContain("no trace recorded");
    expect(html).toContain("cost source unknown");
    expect(html).toContain("No stage details recorded for this run.");
    expect(admin.entries.find((e) => e.runId === bare)!.stages).toEqual([]);
    // 375 px: the stage lines wrap inside their box (as the rest of the timeline).
    for (const p of html.match(/<p class="[^"]*"/g) ?? []) if (!/flex|text-danger" role/.test(p)) expect(p).toMatch(/overflow-wrap:anywhere|^<p class="mt-1 text-xs text-fg-subtle"$/);
    expect(html).not.toMatch(/whitespace-nowrap|min-w-\[|w-\[\d{3,}px\]|overflow-x/);

    const viewer = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { traceLinks: false, env: ENV }, db);
    const plain = renderToStaticMarkup(<TimelineSection rowKey={`c:${a.calendarId}`} first={viewer} tz="UTC" />);
    expect(plain).not.toContain(TRACE);
    expect(plain).not.toContain("traces.example.com");
    expect(plain).toContain("trace recorded");
    expect(lineageDb.canSeeTraces(ADMIN)).toBe(true);
    expect(lineageDb.canSeeTraces(DEMO)).toBe(false);
    expect(lineageDb.canSeeTraces({ ...ADMIN, role: "author" })).toBe(false);
    expect(lineageDb.traceHref(TRACE, { TRACE_UI_URL: "http://plain.example.com" })).toBeNull();
    expect(lineageDb.traceHref(TRACE, { TRACE_UI_URL: "https://u:p@traces.example.com" })).toBeNull();
    expect(lineageDb.traceHref(TRACE, { TRACE_UI_URL: "https://traces.example.com/?token=x" })).toBeNull();
    expect(lineageDb.traceHref(TRACE, {})).toBeNull();

    // Switched off: the timeline is as before.
    const off = await timeline.timelineOf({ calendarId: a.calendarId, topicId: null }, { traceLinks: true, env: { ...ENV, EDITORIAL_TIMELINE_STAGE_DETAILS: "false" } }, db);
    expect(off.stageDetails).toBe(false);
    expect(off.entries.every((e) => e.stages === null)).toBe(true);
    expect(renderToStaticMarkup(<TimelineSection rowKey={`c:${a.calendarId}`} first={off} tz="UTC" />)).not.toContain("Stage details");
  });

  it("the API gives trace ids to an admin, not to a demo account", async () => {
    const a = await item("api");
    const r = await run({ calendarId: a.calendarId, flow: "draft_topic_flow", cost: 0.2, at: "2026-12-10T00:00:00Z" });
    await insertStage({ runId: r, stage: "write", cost: 0.2, at: "2026-12-10T00:00:00Z" });
    const get = async () => {
      const mod = await import("@/app/api/admin/editorial/workspace/timeline/route");
      const res = await mod.GET(new Request(`https://jithendar.com/api/admin/editorial/workspace/timeline?key=c:${a.calendarId}`));
      return { status: res.status, text: await res.text() };
    };
    const asAdmin = await get();
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.text).toContain(TRACE);
    currentUser = DEMO;
    const asDemo = await get();
    expect(asDemo.status).toBe(200);
    expect(asDemo.text).not.toContain(TRACE);
    expect(asDemo.text).toContain('"traced":true');
  });
});

describe("web app callbacks", () => {
  it("put the agent's lineage baggage on the callback span only when export is on", async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    trace.setGlobalTracerProvider(provider);
    try {
      const { handleCallback } = await import("@/lib/seo-agent/internal-server");
      const token = "c".repeat(40);
      const baggage = `moks.lineage.revision_id=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee,moks.lineage.stage=publish,moks.lineage.attempt=2,moks.lineage.note=${encodeURIComponent("free text")}`;
      for (const on of [false, true]) {
        await handleCallback("GET", "/internal/seo-agent/skills", `Bearer ${token}`, undefined, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: token, LINEAGE_EXPORT_ENABLED: on ? "true" : "false" }, { baggage });
      }
      const spans = exporter.getFinishedSpans().filter((s) => s.name.startsWith("seo-agent.callback"));
      expect(spans).toHaveLength(2);
      expect(Object.keys(spans[0]!.attributes).filter((k) => k.startsWith("moks.lineage"))).toEqual([]);
      expect(spans[1]!.attributes).toMatchObject({ "moks.lineage.revision_id": "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", "moks.lineage.stage": "publish", "moks.lineage.attempt": 2 });
      expect(JSON.stringify(spans[1]!.attributes)).not.toContain("free text");
    } finally {
      trace.disable();
      await provider.shutdown();
    }
  });
});
