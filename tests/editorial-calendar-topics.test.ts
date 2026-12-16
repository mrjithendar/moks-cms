import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const leftovers = await import("@/lib/editorial/calendar-leftovers");
const linker = await import("@/lib/editorial/calendar-topics");
const lifecycle = await import("@/lib/editorial/topic-lifecycle");
const pipeline = await import("@/lib/editorial/pipeline");
const settingsLib = await import("@/lib/editorial/settings");
const cal = await import("@/lib/seo-intel/calendar");

/**
 * D-217 (KAN-104): every calendar item has a topic (lib/editorial/calendar-topics.ts), so Topics lists what the
 * Calendar lists. D-208's leftovers and dropped items are left alone.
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
const link = (now = NOW) => linker.linkCalendarTopics(db, now);

describe("every calendar item has a topic (D-217)", () => {
  it("links a dated editorial idea, a Git article and a person's item; Topics counts them under their stages", async () => {
    const idea = await leftover("Terraform & IaC: a practical guide", { source: "", notes: "Scope: Terraform only.", primaryKeyword: "terraform iac" }, { status: "approved", category: "iac" });
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-06-20', target_time = '10:10', pipeline_state = 'content_validated' where id = ${idea}`);
    const git = await leftover("Planning a lab sandbox", { source: "git" });
    await pipeline.moveTo(git, "article_drafted", { actor: "test" });
    await leftover("Argo CD sync waves", { source: "manual" });

    expect(await link()).toBe(3);
    const ts = await topics();
    expect(ts).toHaveLength(3);
    const t = ts.find((x) => x.title.startsWith("Terraform"))!;
    expect(t).toMatchObject({ status: "scheduled", validation_status: "new", category: "iac", summary: "Scope: Terraform only.", first_run_id: "calendar" });
    expect(t.sources).toEqual([{ kind: "calendar", ref: "editorial" }]);
    expect(t.signals.calendar).toMatchObject({ itemId: idea, primaryKeyword: "terraform iac" });
    expect(ts.find((x) => x.title === "Planning a lab sandbox")!.sources).toEqual([{ kind: "calendar", ref: "git" }]);

    const list = await lifecycle.readTopics({}, db);
    const stage = (title: string) => list.rows.find((r) => r.title === title)?.stage;
    expect(stage("Terraform & IaC: a practical guide")).toBe("approved");
    expect(stage("Planning a lab sandbox")).toBe("drafting");
    expect(stage("Argo CD sync waves")).toBe("planned");
    expect(list.rows.filter((r) => r.filter === "scheduled")).toHaveLength(3);
    // The items are not changed, and publication still sees the topic as not validated.
    expect((await item(idea)).status).toBe("approved");
    const lc = await import("@/lib/editorial/lifecycle");
    expect((await lc.lifecycleOf(idea))!.validation).toBe("new");
  });

  it("follows the item to Published, and to Removed when the item is deleted", async () => {
    const id = await leftover("Serving models with vLLM", { source: "editorial" });
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-06-01', status = 'published', pipeline_state = 'published' where id = ${id}`);
    expect(await link()).toBe(1);
    let list = await lifecycle.readTopics({}, db);
    expect(list.rows[0]!.stage).toBe("published");
    await db.execute(sql`update seo_editorial_calendar set status = 'dropped', pipeline_state = 'cancelled' where id = ${id}`);
    list = await lifecycle.readTopics({}, db);
    expect(list.rows[0]!.stage).toBe("removed");
  });

  it("leaves D-208's leftovers, dropped items and items that have a topic alone; idempotent", async () => {
    await leftover("Golden paths for new services"); // undated, never started: D-208 returns it
    const dropped = await leftover("Helm chart unit testing", { source: "manual" });
    await cal.deleteItem(dropped, "admin@example.com");
    const own = await leftover("Cilium network policies", { source: "discovery" });
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-07-01' where id = ${own}`);
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status, validation_status, calendar_id) values ('own-fp', 'Cilium network policies', 'scheduled', 'valid', ${own})`);
    expect(await link()).toBe(0);
    expect(await topics()).toHaveLength(1);

    // D-208 still returns the leftover afterwards.
    expect(await run()).toBe(1);
    const dated = await leftover("eBPF for SREs", { source: "editorial" });
    await db.execute(sql`update seo_editorial_calendar set target_date = '2027-07-02' where id = ${dated}`);
    expect(await link()).toBe(1);
    expect(await link()).toBe(0);
  });

  it("uses calendar:<id> when another topic has the title's fingerprint", async () => {
    const { topicFingerprint } = await import("@/lib/editorial/x-api");
    await db.execute(sql`insert into seo_topic_candidates (fingerprint, title, status) values (${topicFingerprint("OpenTofu guide")}, 'OpenTofu guide', 'rejected')`);
    const id = await leftover("OpenTofu guide", { source: "manual" });
    expect(await link()).toBe(1);
    const [r] = rowsOf<{ fingerprint: string }>(await db.execute(sql`select fingerprint from seo_topic_candidates where calendar_id = ${id}`));
    expect(r!.fingerprint).toBe(`calendar:${id}`);
  });

  it("runs in the editorial tick, also while automatic work is paused", async () => {
    await settingsLib.setPaused(true, "Holiday", ADMIN, NOW);
    const id = await leftover("Argo CD sync waves", { source: "manual" });
    await pipeline.editorialTick(NOW);
    const [r] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_topic_candidates where calendar_id = ${id}`));
    expect(r!.n).toBe(1);
  });
});
