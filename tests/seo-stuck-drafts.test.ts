import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";
import { seedArticle } from "./seo-v2-fixtures";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const drafts = await import("@/lib/seo-intel/drafts");
const { failDraftsWithoutRun, NO_RUN_REASON } = await import("@/lib/seo-intel/stuck-drafts");
const orch = await import("@/lib/seo-agent/orchestrate");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { reviewCount } = await import("@/lib/admin-bar-server");

/**
 * Drafts left "generating" with no run to finish them (21 on production, 2026-12-05: 13 whose run had failed, 8 whose
 * run was never created). The SEO agent's sweep calls POST /drafts/reconcile with its flow wall-clock limit plus the
 * orphan margin; a kickoff that fails right after the reservation releases its draft at once.
 */
const CB_TOKEN = "c".repeat(40);
const GRACE_S = 2100; // what the agent sends by default: SEO_FLOW_TIMEOUT_SECONDS 1800 + ORPHAN_STALE_MARGIN_S 300
const env = { ...process.env };
let db: Db;
let n = 0;

const cb = (method: string, path: string, body?: unknown) => handleCallback(method, `/internal/seo-agent${path}`, `Bearer ${CB_TOKEN}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN });

/** A draft the agent owns (thread_id = id), as weeklyCandidates / requestDraft reserve it, last touched `ageS` ago. */
async function ownedDraft(opts: { ageS?: number; status?: string; kind?: "optimize" | "new_article"; calendarId?: string | null; owned?: boolean } = {}) {
  const article = await seedArticle(db, { slug: `stuck-${++n}` });
  const base = await drafts.loadBase(db, article.id);
  const d = await drafts.reserveDraft(db, article.id, base, "weekly", { threadManaged: opts.owned ?? true, kind: opts.kind, calendarId: opts.calendarId ?? null });
  await db.execute(sql`update seo_drafts set status = ${opts.status ?? "generating"}, updated_at = now() - make_interval(secs => ${opts.ageS ?? GRACE_S + 60}) where id = ${d.id}`);
  return d.id;
}

async function run(draftId: string, status: string, opts: { column?: boolean } = {}) {
  const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  await db.execute(sql`
    insert into seo_flow_runs (run_id, flow_name, target_id, draft_id, status, inputs, triggered_by)
    values (${id}, 'optimize_article_flow', ${draftId}, ${opts.column === false ? null : draftId}, ${status}, ${JSON.stringify({ draft_id: draftId })}::jsonb, 'flow')`);
  return id;
}

const statusOf = async (id: string) => rowsOf<{ status: string; failure_reason: string | null }>(await db.execute(sql`select status, failure_reason from seo_drafts where id = ${id}`))[0]!;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  process.env = { ...env };
});

describe("drafts left generating without a run", () => {
  it("releases a draft whose run failed, and one whose run was never created", async () => {
    const failed = await ownedDraft();
    await run(failed, "failed");
    const never = await ownedDraft();
    const r = await cb("POST", "/drafts/reconcile", { olderThanSeconds: GRACE_S });
    expect(r.status).toBe(200);
    expect((r.body as { released: number; draftIds: string[] }).draftIds.sort()).toEqual([failed, never].sort());
    expect(await statusOf(failed)).toEqual({ status: "generation_failed", failure_reason: NO_RUN_REASON });
    expect((await statusOf(never)).status).toBe("generation_failed");
    // Repeating it changes nothing (every agent sweeps every minute).
    expect((await cb("POST", "/drafts/reconcile", { olderThanSeconds: GRACE_S })).body).toEqual({ released: 0, draftIds: [] });
  });

  it("leaves a draft with a queued or running run, by draft_id or only by its inputs", async () => {
    const queued = await ownedDraft();
    await run(queued, "queued");
    const running = await ownedDraft();
    await run(running, "failed");
    await run(running, "running", { column: false }); // a retry, found through inputs->>'draft_id'
    expect(await failDraftsWithoutRun(db, { olderThanSeconds: GRACE_S })).toEqual([]);
    expect((await statusOf(queued)).status).toBe("generating");
    expect((await statusOf(running)).status).toBe("generating");
  });

  it("leaves a draft touched within the grace period: its run may be about to be created", async () => {
    const young = await ownedDraft({ ageS: GRACE_S - 60 });
    expect(await failDraftsWithoutRun(db, { olderThanSeconds: GRACE_S })).toEqual([]);
    expect((await statusOf(young)).status).toBe("generating");
  });

  it("never touches a legacy draft or one that is not generating", async () => {
    const legacy = await ownedDraft({ owned: false });
    const ready = await ownedDraft({ status: "ready_for_review" });
    expect(await failDraftsWithoutRun(db, { olderThanSeconds: GRACE_S })).toEqual([]);
    expect((await statusOf(legacy)).status).toBe("generating");
    expect((await statusOf(ready)).status).toBe("ready_for_review");
  });

  it("moves the calendar item of a new article draft that was still shown as being written", async () => {
    const [cal] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_editorial_calendar (title, status, kind, brief, pipeline_state) values ('Rotating certificates', 'drafting', 'measured', '{}'::jsonb, 'article_research') returning id`));
    const id = await ownedDraft({ kind: "new_article", calendarId: cal!.id });
    expect((await failDraftsWithoutRun(db, { olderThanSeconds: GRACE_S })).map((d) => d.id)).toEqual([id]);
    const [item] = rowsOf<{ pipeline_state: string; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${cal!.id}`));
    expect(item).toEqual({ pipeline_state: "generation_failed", pipeline_note: NO_RUN_REASON });
  });

  it("refuses a sweep without a grace period", async () => {
    await ownedDraft({ ageS: 1 });
    for (const body of [{}, { olderThanSeconds: 0 }, { olderThanSeconds: "2100" }]) expect((await cb("POST", "/drafts/reconcile", body)).status).toBe(400);
  });

  it("is not counted as waiting by the review badge or the MCP review queue once released", async () => {
    await ownedDraft();
    const ready = await ownedDraft({ status: "ready_for_review" });
    await failDraftsWithoutRun(db, { olderThanSeconds: GRACE_S });
    expect(await reviewCount(db)).toBe(1);
    const q = (await cb("GET", "/review/queue")).body as { total: number; items: { id: string }[] };
    expect(q.total).toBe(1);
    expect(q.items.map((i) => i.id)).toEqual([ready]);
  });
});

describe("a kickoff that fails after the reservation", () => {
  const agentEnv = { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_TOKEN: "a".repeat(40), SEO_AGENT_URL: "http://seo-agent.test:8080" };

  it("marks the reserved draft failed and rethrows", async () => {
    const article = await seedArticle(db, { slug: "kickoff-down" });
    const down = (async () => Response.json({ error: "optimize_article_flow is switched off" }, { status: 409 })) as unknown as typeof fetch;
    await expect(orch.requestDraft(article.id, { trigger: "manual" }, { env: agentEnv, fetchImpl: down })).rejects.toThrow("switched off");
    const d = (await drafts.openDraft(db, article.id))!;
    expect(d.status).toBe("generation_failed");
    expect(String(d.failure_reason)).toContain("The SEO agent did not start drafting: optimize_article_flow is switched off");
  });

  it("keeps the draft generating when the agent recorded the run and only its answer was lost", async () => {
    const article = await seedArticle(db, { slug: "kickoff-lost" });
    const lost = (async (url: string | URL | Request, init?: RequestInit) => {
      const inputs = (JSON.parse(String(init?.body)) as { inputs: { draft_id: string } }).inputs;
      await run(inputs.draft_id, "queued");
      throw new TypeError(`fetch failed: ${String(url)}`);
    }) as unknown as typeof fetch;
    await expect(orch.requestDraft(article.id, { trigger: "manual" }, { env: agentEnv, fetchImpl: lost })).rejects.toThrow("unreachable");
    expect((await drafts.openDraft(db, article.id))!.status).toBe("generating");
  });
});
