import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const leftovers = await import("@/lib/editorial/calendar-leftovers");
const flows = await import("@/lib/editorial/topic-flows");
const pipeline = await import("@/lib/editorial/pipeline");
const settingsLib = await import("@/lib/editorial/settings");
const cal = await import("@/lib/seo-intel/calendar");

/**
 * D-208 (KAN-25): undated calendar items that were never started go back to Topics (lib/editorial/calendar-leftovers.ts),
 * so validation and ranking plan them like any topic. Dated, started, drafted, a person's and deleted items stay.
 */

let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");
const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  delete process.env.SITE_URL;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  // Nothing here should reach the agent; anything that tries gets "down".
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } }));
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** An item as the old suggestion paths wrote it: no date, no post, status suggested. */
async function leftover(title: string, brief: Record<string, unknown> = { source: "editorial" }, over: { category?: string | null; status?: string } = {}) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_calendar (fingerprint, title, status, kind, category, brief, evidence, created_at)
      values (${`auto:${title}`}, ${title}, ${over.status ?? "suggested"}, 'editorial_idea', ${over.category === undefined ? "devops" : over.category}, ${JSON.stringify(brief)}::jsonb, '[]'::jsonb, ${"2026-12-07T06:00:00Z"}::timestamptz)
      returning id`),
  );
  return r!.id;
}

type Item = { status: string; pipeline_state: string; pipeline_note: string | null; target_date: string | null; fingerprint: string | null };
const item = async (id: string) => rowsOf<Item>(await db.execute(sql`select status, pipeline_state, pipeline_note, target_date::text, fingerprint from seo_editorial_calendar where id = ${id}`))[0]!;
type Topic = { id: string; title: string; summary: string; keywords: string[] | string; category: string | null; time_sensitive: boolean; sources: { kind: string; ref?: string }[]; signals: Record<string, unknown>; status: string; validation_status: string; first_run_id: string };
const topics = async () => rowsOf<Topic>(await db.execute(sql`select * from seo_topic_candidates order by first_seen_at, title`));
const run = (now = NOW) => settingsLib.getEditorialSettings().then((s) => leftovers.returnUndatedItems(db, s, now));

describe("undated calendar items go back to Topics (D-208)", () => {
  it("turns an undated, never-started item into a new topic with its words, and drops the item with a history step and an audit entry", async () => {
    const id = await leftover("Prompt versioning and evaluation", { source: "editorial", notes: "Version prompts like code; evaluate before rollout.", primaryKeyword: "prompt versioning", supportingQueries: ["prompt evaluation", "prompt versioning"], outline: ["Why", "How"] }, { status: "approved", category: "ai" });
    expect(await run()).toBe(1);

    const [t] = await topics();
    expect(t).toMatchObject({ title: "Prompt versioning and evaluation", summary: "Version prompts like code; evaluate before rollout.", category: "ai", time_sensitive: false, status: "new", validation_status: "new", first_run_id: "calendar" });
    expect(t!.sources).toEqual([{ kind: "calendar", ref: "editorial" }]);
    expect(t!.signals.calendar).toMatchObject({ itemId: id, source: "editorial", kind: "editorial_idea", addedAt: "2026-12-07T06:00:00.000Z", returnedAt: NOW.toISOString(), notes: "Version prompts like code; evaluate before rollout.", primaryKeyword: "prompt versioning", outline: ["Why", "How"] });
    expect(String(t!.keywords)).toContain("prompt evaluation");
    // Not a person's choice: no manual marker, so it is ranked like any topic.
    expect(flows.personsTopic(t!)).toBe(false);
    expect(flows.chosenByPerson(t!)).toBe(false);

    // The item is deleted the way Delete does it: dropped, its fingerprint kept, cancelled with the reason.
    expect(await item(id)).toMatchObject({ status: "dropped", pipeline_state: "cancelled", pipeline_note: leftovers.RETURNED_NOTE, target_date: null, fingerprint: "auto:Prompt versioning and evaluation" });
    const [ev] = await pipeline.listEvents(id);
    expect(ev).toMatchObject({ state: "cancelled", fromState: "calendar_created", actor: "editorial-automation", detail: { topicId: t!.id, rule: "D-208" } });
    const audit = rowsOf<{ actor: string; action: string; target: string; detail: Record<string, unknown> }>(await db.execute(sql`select actor, action, target, detail from audit_log where action = 'editorial.calendar.to_topic'`));
    expect(audit).toEqual([expect.objectContaining({ actor: "editorial-automation", target: id, detail: expect.objectContaining({ topicId: t!.id, title: "Prompt versioning and evaluation", source: "editorial" }) })]);

    // The validator does not see the dropped item as a title the topic repeats.
    expect(await flows.takenTitles(db)).not.toContain("Prompt versioning and evaluation");
    const claimed = await flows.validationClaimCallback({ runId: "v1", limit: 10, candidateIds: [] }, NOW);
    expect(claimed.topics.map((x: { id: string }) => x.id)).toEqual([t!.id]);
    expect(claimed.existingTitles).not.toContain("Prompt versioning and evaluation");
  });

  it("keeps an X item time-sensitive", async () => {
    await leftover("Terraform & OpenTofu: what's new", { source: "x" });
    expect(await run()).toBe(1);
    const [t] = await topics();
    expect(t).toMatchObject({ time_sensitive: true, sources: [{ kind: "calendar", ref: "x" }] });
  });

  it("once valid and scheduled, the new calendar entry keeps the item's notes and target keyword", async () => {
    await leftover("Next.js caching", { source: "editorial", notes: "Cover the data cache and full route cache.", primaryKeyword: "next.js caching" }, { category: "web" });
    await run();
    const [t] = await topics();
    await flows.validationClaimCallback({ runId: "v1", limit: 10, candidateIds: [t!.id] }, NOW);
    const kicked: unknown[] = [];
    await flows.validationResultCallback(
      { runId: "v1", results: [{ candidateId: t!.id, outcome: "valid", improvedTitle: "Next.js caching explained", improvedDescription: "The four caches.", angle: "", audience: "Web developers", keywords: [], score: 0.7, scores: {}, explanation: "Worth it.", evidence: [], model: { execution_id: "e1", model_alias: "m" } }] },
      NOW,
      { kickoff: async (_f, inputs) => (kicked.push(inputs), { run_id: "s1" }) },
    );
    // Not a person's topic: it waits for the next ranking run rather than being scheduled at once.
    expect(kicked).toEqual([]);
    process.env.SEO_ORCHESTRATOR = "legacy"; // no draft starts in the commit
    const c = await flows.scheduleCommitCallback({ runId: "s1", method: "weights-v1", ranked: [{ candidateId: t!.id, score: 0.8, factors: {}, contributions: {}, penalties: [], explanation: "Rank 1 of 1" }], selected: [t!.id] }, NOW);
    expect(c.scheduled).toHaveLength(1);
    const [entry] = rowsOf<{ title: string; target_date: string | null; brief: Record<string, unknown> }>(await db.execute(sql`select title, target_date::text, brief from seo_editorial_calendar where id = ${c.scheduled[0]!.calendarId}`));
    expect(entry!.target_date).not.toBeNull();
    expect(entry!.title).toBe("Next.js caching explained");
    expect(entry!.brief).toMatchObject({ primaryKeyword: "next.js caching", targetKeyword: "next.js caching" });
    expect(String(entry!.brief.notes)).toContain("Cover the data cache and full route cache.");
  });

  it("leaves dated, started, drafted, a person's, added-by-hand and deleted items alone", async () => {
    const dated = await leftover("Golden paths for new services");
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-07-01' where id = ${dated}`);
    const person = await leftover("systemd services and timers");
    await db.execute(sql`update seo_editorial_calendar set schedule_origin = 'person' where id = ${person}`);
    const researching = await leftover("AWS Lambda cold starts");
    await pipeline.moveTo(researching, "article_research", { actor: "test" });
    const drafted = await leftover("OpenTofu state encryption");
    const { postId } = await cal.createDraftFromItem(drafted, ADMIN);
    const openDraft = await leftover("Kubernetes pod disruption budgets");
    await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, calendar_id) values (${postId}, 'blog', 'generating', 1, '{}'::jsonb, ${openDraft})`);
    const manual = await leftover("Argo CD sync waves", { source: "manual" });
    const git = await leftover("Pushed from Git", { source: "git" });
    const dropped = await leftover("Helm chart unit testing");
    await cal.deleteItem(dropped, "admin@example.com");
    const before = await Promise.all([dated, person, researching, drafted, openDraft, manual, git, dropped].map(item));

    expect(await run()).toBe(0);
    expect(await topics()).toEqual([]);
    expect(await Promise.all([dated, person, researching, drafted, openDraft, manual, git, dropped].map(item))).toEqual(before);
  });

  it("leaves a topic's own calendar entry alone", async () => {
    const id = await leftover("Cilium network policies explained");
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status, calendar_id) values ('other-fp', 'Cilium network policies', 'scheduled', 'valid', ${id})`);
    expect(await run()).toBe(0);
    expect((await item(id)).status).toBe("suggested");
  });

  it("is idempotent: a second run returns nothing and adds no topic", async () => {
    await leftover("systemd services and timers");
    await leftover("Golden paths for new services");
    expect(await run()).toBe(2);
    expect(await run()).toBe(0);
    expect((await topics()).map((t) => t.title).sort()).toEqual(["Golden paths for new services", "systemd services and timers"]);
  });

  it("keeps the item, with a note, when a topic with the same fingerprint already exists, and does not look at it again", async () => {
    const { topicFingerprint } = await import("@/lib/editorial/x-api");
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title) values (${topicFingerprint("OpenTofu")}, 'OpenTofu')`);
    const id = await leftover("OpenTofu");
    expect(await run()).toBe(0);
    expect(await item(id)).toMatchObject({ status: "suggested", pipeline_state: "calendar_created", pipeline_note: leftovers.TOPIC_EXISTS_NOTE });
    expect(await topics()).toHaveLength(1);
    expect(await run()).toBe(0);
    expect(await pipeline.listEvents(id)).toEqual([]);
  });

  it("waits while automatic work is paused, with or without stopping writing, and goes after Resume", async () => {
    const id = await leftover("AWS Lambda cold starts");
    await settingsLib.setPaused(true, "Holiday", ADMIN, NOW);
    expect(await run()).toBe(0);
    const s = await settingsLib.getEditorialSettings();
    await settingsLib.saveEditorialSettings({ ...s, pauseStopsWork: true }, ADMIN);
    expect(await run()).toBe(0);
    expect((await item(id)).status).toBe("suggested");
    expect(await topics()).toEqual([]);
    await settingsLib.setPaused(false, "", ADMIN);
    expect(await run()).toBe(1);
    expect((await item(id)).status).toBe("dropped");
  });

  it("keeps an undated item whose writing waited for Resume, and the tick writes it (D-281)", async () => {
    const id = await leftover("Valkey replication", { source: "news", notes: "Keep the news angle", writingDeferred: true });
    expect(await run()).toBe(0);
    expect((await item(id)).status).toBe("suggested");
    const r = await pipeline.editorialTick(NOW);
    expect(r.returned).toBe(0);
    // It keeps its place on the calendar, with a linked topic (D-217) rather than a new one under Topics.
    expect((await topics()).map((t) => [t.title, t.status, (t as unknown as { calendar_id: string }).calendar_id])).toEqual([["Valkey replication", "scheduled", id]]);
    const [after] = rowsOf<{ status: string; deferred: string | null; notes: string | null }>(
      await db.execute(sql`select status, brief ->> 'writingDeferred' as deferred, brief ->> 'notes' as notes from seo_editorial_calendar where id = ${id}`),
    );
    // The tick took it up (the flag goes when writing starts) and the brief is still there.
    expect(after).toMatchObject({ deferred: null, notes: "Keep the news angle" });
    expect(after!.status).not.toBe("dropped");
  });

  it("does nothing without the SEO agent (nothing would validate the topics)", async () => {
    process.env.SEO_ORCHESTRATOR = "legacy";
    const id = await leftover("AWS Lambda cold starts");
    expect(await run()).toBe(0);
    expect((await item(id)).status).toBe("suggested");
  });

  it("runs in the editorial tick", async () => {
    const id = await leftover("Golden paths for new services");
    const r = await pipeline.editorialTick(NOW);
    expect(r.returned).toBe(1);
    expect((await item(id)).status).toBe("dropped");
    expect((await topics()).map((t) => t.title)).toEqual(["Golden paths for new services"]);
  });
});
