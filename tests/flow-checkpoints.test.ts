/**
 * D-391 (KAN-177): stage checkpoints and "Resume from failed stage", the web app's side.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration (0114 included), research-briefs, checkpoints, orchestrate and the
 *   internal callback router.
 * - MOCKED: the SEO agent (fetch stub: kickoffs are recorded, nothing runs).
 * - NOT COVERED HERE: the agent's side (inputs hash, reuse step, zero research model calls on resume):
 *   seo-agent/tests/test_stage_checkpoints.py. A browser run of the Calendar button: Playwright browsers cannot be
 *   downloaded in this sandbox, so the e2e check is not run here.
 */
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

const briefs = await import("@/lib/editorial/research-briefs");
const research = await import("@/lib/editorial/research");
const checkpoints = await import("@/lib/editorial/checkpoints");
const orchestrate = await import("@/lib/seo-agent/orchestrate");
const cal = await import("@/lib/seo-intel/calendar");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { migrationsDir } = await import("@/db/migrate");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const DOC = "https://cert-manager.io/docs/usage/certificate/";
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);
const TOKEN = "c".repeat(40);
let db: Db;
let kickoffs: { path: string; body: { inputs: Record<string, unknown> } }[] = [];
let kickoffFails = false;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  kickoffFails = false;
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await research.saveResearchSettings({ minSources: 1, minSourcesNews: null }, "admin");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (kickoffFails) throw new Error("connect ECONNREFUSED");
    kickoffs.push({ path: new URL(String(url)).pathname, body: JSON.parse(String(init?.body ?? "{}")) as { inputs: Record<string, unknown> } });
    return Response.json({ run_id: crypto.randomUUID(), status: "queued", existing: false }, { status: 202 });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const brief = (calendarId: string, over: Record<string, unknown> = {}) => ({
  calendarId,
  runId: "run-research-1",
  status: "complete",
  topic: "Rotating cert-manager certificates",
  claims: [{ id: "c1", claim: "cert-manager renews at two thirds of the duration", sourceIds: ["s1"], verified: true, support: "supported", confidence: 0.9 }],
  sources: [{ id: "s1", url: DOC, title: "Certificate resource", publisher: "cert-manager", reliability: "high", kind: "official_docs" }],
  ...over,
});

/** A calendar item whose drafting failed after its research: an outline post and a generation_failed draft row. */
async function failedItem(notes: string | null = "Use the official docs only.") {
  const id = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates", category: "kubernetes" }, { source: "discovery" }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const [p] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${postId}`));
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, failure_reason)
      values (${postId}, 'blog', 'new_article', 'calendar', 'generation_failed', ${p!.version}, ${id}, ${JSON.stringify({ body: p!.body })}::jsonb, 'Writer pod lost.') returning id`),
  );
  await db.execute(sql`update seo_drafts set thread_id = id where id = ${d!.id}`);
  const inputs = { calendar_id: id, draft_id: d!.id, article_id: postId, ...(notes ? { notes } : {}) };
  await db.execute(sql`
    insert into seo_flow_runs (run_id, flow_name, target_id, draft_id, status, inputs, triggered_by)
    values (${crypto.randomUUID()}, 'content_research_agent_flow', ${d!.id}, ${d!.id}, 'succeeded', ${JSON.stringify(inputs)}::jsonb, 'manual')`);
  return { id, postId, draftId: d!.id };
}

const rows = async () => rowsOf<{ lineage: string; stage: string; inputs_hash: string; output_ref: { researchId: string }; run_id: string; reused_count: number }>(await db.execute(sql`select * from seo_flow_checkpoints order by created_at`));

describe("research checkpoints", () => {
  it("are written for a complete brief that carries its inputs hash, and reused only for exactly that hash", async () => {
    const { id } = await failedItem();
    const saved = await briefs.saveResearch(brief(id, { checkpoint: { inputsHash: H1 } }));
    expect(saved).toMatchObject({ status: "complete", checkpoint: true });
    expect(await rows()).toMatchObject([{ lineage: `calendar:${id}`, stage: "research", inputs_hash: H1, output_ref: { researchId: saved.researchId }, run_id: "run-research-1", reused_count: 0 }]);

    expect(await checkpoints.reuseCheckpoint(db, { calendarId: id, stage: "research", inputsHash: H1, runId: "run-2" })).toEqual({ reused: true, researchId: saved.researchId, runId: "run-research-1", claims: 1, verified: 1, sources: 1 });
    expect(await checkpoints.reuseCheckpoint(db, { calendarId: id, stage: "research", inputsHash: H2, runId: "run-3" })).toEqual({ reused: false, reason: "inputs_changed" });
    const other = (await cal.createItemWithMeta({ title: "Another item entirely" }, { source: "manual" }))!;
    expect(await checkpoints.reuseCheckpoint(db, { calendarId: other, stage: "research", inputsHash: H1, runId: "run-4" })).toEqual({ reused: false, reason: "no_checkpoint" });
    const [r] = rowsOf<{ reused_count: number; last_reused_run_id: string }>(await db.execute(sql`select reused_count, last_reused_run_id from seo_flow_checkpoints`));
    expect(r).toEqual({ reused_count: 1, last_reused_run_id: "run-2" });
  });

  it("are not written without a hash, or for a brief stored as insufficient, and a brief downgraded later is not reused", async () => {
    const { id } = await failedItem();
    expect(await briefs.saveResearch(brief(id))).toMatchObject({ status: "complete", checkpoint: false });
    await research.saveResearchSettings({ minSources: 3, minSourcesNews: null }, "admin");
    expect(await briefs.saveResearch(brief(id, { runId: "run-research-2", checkpoint: { inputsHash: H1 } }))).toMatchObject({ status: "insufficient", checkpoint: false });
    expect(await rows()).toEqual([]);
    await research.saveResearchSettings({ minSources: 1, minSourcesNews: null }, "admin");
    const saved = await briefs.saveResearch(brief(id, { runId: "run-research-3", checkpoint: { inputsHash: H1 } }));
    await db.execute(sql`update seo_editorial_research set status = 'insufficient' where id = ${saved.researchId}`);
    expect(await checkpoints.reuseCheckpoint(db, { calendarId: id, stage: "research", inputsHash: H1, runId: "run-4" })).toEqual({ reused: false, reason: "brief_not_complete" });
    await expect(briefs.saveResearch(brief(id, { checkpoint: { inputsHash: "not-a-hash" } }))).rejects.toMatchObject({ status: 400 });
  });

  it("answer the agent's callback, and say unavailable (brief still stored) while the table is missing", async () => {
    const { id } = await failedItem();
    await briefs.saveResearch(brief(id, { checkpoint: { inputsHash: H1 } }));
    const call = (body: unknown, calendarId = id) => handleCallback("POST", `/internal/seo-agent/editorial/research/${calendarId}/checkpoint`, `Bearer ${TOKEN}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: TOKEN }, {});
    expect(await call({ stage: "research", inputsHash: H1, runId: "run-9" })).toMatchObject({ status: 200, body: { reused: true, runId: "run-research-1" } });
    expect((await call({ stage: "drafting", inputsHash: H1, runId: "run-9" })).status).toBe(400);
    expect((await call({ stage: "research", inputsHash: H1, runId: "run-9" }, "nope")).status).toBe(400);
    // Rolled back (0114's down migration): resumes research again; saving a brief keeps working.
    const down = readFileSync(path.resolve(migrationsDir(), "..", "rollback", "0114_flow_checkpoints.down.sql"), "utf8");
    for (const stmt of down.split("--> statement-breakpoint")) if (stmt.replace(/--.*$/gm, "").trim()) await db.execute(sql.raw(stmt));
    expect(await call({ stage: "research", inputsHash: H1, runId: "run-9" })).toMatchObject({ status: 200, body: { reused: false, reason: "unavailable" } });
    expect(await briefs.saveResearch(brief(id, { runId: "run-research-5", checkpoint: { inputsHash: H2 } }))).toMatchObject({ status: "complete", checkpoint: false });
    expect(await checkpoints.hasResearchCheckpoint(db, id)).toBe(false);
  });
});

describe("Resume from failed stage", () => {
  it("restarts the chain with resume: true and the failed run's notes, so the agent can reuse the research", async () => {
    const { id, postId, draftId } = await failedItem("Use the official docs only.");
    await briefs.saveResearch(brief(id, { checkpoint: { inputsHash: H1 } }));
    expect((await cal.getItem(id))!.draft).toBe("failed");
    const r = await orchestrate.resumeCalendarDraft(id, ADMIN);
    expect(r).toMatchObject({ orchestrator: "crewai", draftId, resumed: true, flow: "content_research_agent_flow" });
    expect(kickoffs).toEqual([{ path: "/flows/content_research_agent_flow/kickoff", body: expect.objectContaining({ inputs: { calendar_id: id, draft_id: draftId, article_id: postId, notes: "Use the official docs only.", resume: true } }) }]);
    expect((await cal.getItem(id))!.draft).toBe("writing");
    // Generate draft never asks for a resume.
    await db.execute(sql`update seo_drafts set status = 'generation_failed' where id = ${draftId}`);
    await orchestrate.draftNewArticle(id, ADMIN);
    expect(kickoffs[1]!.body.inputs.resume).toBeUndefined();
  });

  it("runs once when pressed twice at the same time", async () => {
    const { id } = await failedItem();
    await briefs.saveResearch(brief(id, { checkpoint: { inputsHash: H1 } }));
    const results = await Promise.allSettled([orchestrate.resumeCalendarDraft(id, ADMIN), orchestrate.resumeCalendarDraft(id, ADMIN)]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(results.find((x) => x.status === "rejected")).toMatchObject({ reason: { status: 409 } });
    expect(kickoffs).toHaveLength(1);
  });

  it("is refused with nothing to resume, for a draft that did not fail, and puts the draft back when the agent cannot start", async () => {
    const { id, draftId } = await failedItem();
    await expect(orchestrate.resumeCalendarDraft(id, ADMIN)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/^Nothing to resume/) });
    await briefs.saveResearch(brief(id, { checkpoint: { inputsHash: H1 } }));
    kickoffFails = true;
    await expect(orchestrate.resumeCalendarDraft(id, ADMIN)).rejects.toThrow();
    const [d] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_drafts where id = ${draftId}`));
    expect(d!.status).toBe("generation_failed"); // can be resumed again
    kickoffFails = false;
    await orchestrate.resumeCalendarDraft(id, ADMIN);
    await expect(orchestrate.resumeCalendarDraft(id, ADMIN)).rejects.toMatchObject({ status: 409 }); // already writing
    const fresh = (await cal.createItemWithMeta({ title: "Never drafted at all" }, { source: "manual" }))!;
    await expect(orchestrate.resumeCalendarDraft(fresh, ADMIN)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Only a failed draft/) });
    process.env.SEO_ORCHESTRATOR = "legacy";
    await expect(orchestrate.resumeCalendarDraft(id, ADMIN)).rejects.toMatchObject({ status: 409 });
  });

  it("is offered in Calendar detail only for a failed draft with a checkpoint, as a contextual action", () => {
    const actions = readFileSync(path.resolve("src/components/seo/CalendarActions.tsx"), "utf8");
    expect(actions).toMatch(/item\.draft === "failed" && item\.canResume/);
    expect(actions).toContain("`${base}/resume`");
    const route = readFileSync(path.resolve("src/app/api/admin/seo/calendar/[id]/resume/route.ts"), "utf8");
    expect(route).toContain('ctx.audit("calendar.resume"');
    expect(route).toContain("mutating: true");
  });
});
