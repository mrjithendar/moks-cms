import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const { addNewsTopic, newsCandidate } = await import("@/lib/editorial/news-topics");
const cal = await import("@/lib/seo-intel/calendar");
const { fingerprint } = await import("@/lib/seo-intel/rules");

/**
 * D-353 (Phase 05, the owner's choice "Same path"): a news job's story is a topic like a discovered one. It is stored
 * through discovery's intake, sent to validation, and left to the ranking and its per-run cap; it is never put on the
 * calendar or drafted here.
 */

const JOB = "44444444-4444-4444-8444-444444444444";
const NOW = new Date("2027-06-15T04:30:00Z");
const story = (over: Partial<Parameters<typeof addNewsTopic>[0]> = {}): Parameters<typeof addNewsTopic>[0] => ({
  jobId: JOB,
  jobName: "Cloud native daily",
  runId: "run-1",
  clusterIds: ["cluster-1"],
  mode: "single",
  output: "news",
  author: "admin",
  title: "Kubernetes 1.35 stabilizes in-place pod resource resize",
  summary: "What cluster operators should check before enabling in-place resize.",
  category: null,
  tags: ["kubernetes", "releases"],
  sources: [
    { title: "Kubernetes Blog", url: "https://kubernetes.io/blog/k8s-1-35", publisher: "kubernetes.io" },
    { title: "The New Stack", url: "https://thenewstack.io/k8s-1-35", publisher: "" },
  ],
  score: 0.88,
  ...over,
});
const legacy = (b: { clusterIds: string[] }) => fingerprint("news", JOB, ...[...b.clusterIds].sort());

let db: Db;
let kicks: Record<string, unknown>[];
const kickoff = async (_flow: "validate_calendar_topic_flow", inputs: Record<string, unknown>) => {
  kicks.push(inputs);
  return { run_id: `validate-${kicks.length}` };
};
type Row = { id: string; status: string; validation_status: string; time_sensitive: boolean; calendar_id: string | null; sources: { kind: string; ref?: string; url?: string }[]; signals: Record<string, unknown> };
const topics = async () => rowsOf<Row>(await db.execute(sql`select id, status, validation_status, time_sensitive, calendar_id, sources, signals from seo_topic_candidates order by first_seen_at`));
const calendarCount = async () => rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`))[0]!.n;

beforeEach(async () => {
  db = await freshDb();
  kicks = [];
});
afterEach(() => setDbForTests(undefined));

describe("news stories take the same path as discovered topics (D-353)", () => {
  it("stores the story as a new topic and starts validation of the queue, never a calendar entry", async () => {
    const r = await addNewsTopic(story(), legacy(story()), NOW, { kickoff, db });
    expect(r).toMatchObject({ existing: false, outcome: "validating", status: "new", validationStatus: "new", calendarId: null, validation: { runId: "validate-1" } });
    // The queue, as after a discovery run: no candidate_ids, so scheduling follows the validation run.
    expect(kicks).toEqual([{ actor: "news_job_flow" }]);
    const [t] = await topics();
    expect(t).toMatchObject({ id: r.candidateId, status: "new", validation_status: "new", time_sensitive: true, calendar_id: null });
    expect(t!.sources.filter((s) => s.kind === "news" && s.ref === "cluster-1")).toHaveLength(1);
    expect(t!.sources.map((s) => s.url)).toContain("https://thenewstack.io/k8s-1-35");
    expect(t!.signals).toMatchObject({ news_source_count: 2, newsJob: { jobId: JOB, runId: "run-1", clusterIds: ["cluster-1"], author: "admin", output: "news" } });
    expect(await calendarCount()).toBe(0);
  });

  it("is idempotent: the same story again is the same topic, never a second one", async () => {
    const a = await addNewsTopic(story(), legacy(story()), NOW, { kickoff, db });
    const b = await addNewsTopic(story({ runId: "run-2", title: "Kubernetes 1.35 makes in-place pod resize stable" }), legacy(story()), NOW, { kickoff, db });
    expect(b).toMatchObject({ candidateId: a.candidateId, existing: true, outcome: "validating" });
    expect(await topics()).toHaveLength(1);
  });

  it("joins a topic discovery already found for the same story cluster", async () => {
    const { saveCandidates } = await import("@/lib/editorial/discovery");
    const found = await saveCandidates({ runId: "disc-1", candidates: [{ title: "In-place pod resize is stable in Kubernetes 1.35", timeSensitive: true, sources: [{ kind: "news", ref: "cluster-1", title: "k8s" }] }] });
    const r = await addNewsTopic(story(), legacy(story()), NOW, { kickoff, db });
    expect(r).toMatchObject({ candidateId: found.createdIds[0], existing: true });
    expect(await topics()).toHaveLength(1);
  });

  it("reports a story the earlier path already put on the calendar as that entry", async () => {
    const id = (await cal.createItemWithMeta({ title: "Kubernetes 1.35 stabilizes in-place pod resource resize" }, { fingerprint: legacy(story()), source: "news" }))!;
    const r = await addNewsTopic(story(), legacy(story()), NOW, { kickoff, db });
    expect(r).toMatchObject({ existing: true, outcome: "existing", calendarId: id, candidateId: null });
    expect(kicks).toEqual([]);
    expect(await topics()).toHaveLength(0);
  });

  it("keeps a repeat of the calendar under Topics → Invalid with the reason, without a model call", async () => {
    await cal.createItemWithMeta({ title: "Kubernetes 1.35 stabilizes in-place pod resource resize" }, { source: "manual" });
    const r = await addNewsTopic(story({ clusterIds: ["cluster-9"] }), legacy({ clusterIds: ["cluster-9"] }), NOW, { kickoff, db });
    expect(r).toMatchObject({ outcome: "invalid", status: "rejected", validationStatus: "invalid" });
    expect(r.reason).toMatch(/repeats/);
    expect(kicks).toEqual([]);
  });

  it("an article job's story is evergreen (blog), a news job's is time-sensitive (news)", async () => {
    expect(newsCandidate(story({ output: "article" }), NOW).timeSensitive).toBe(false);
    expect(newsCandidate(story(), NOW).timeSensitive).toBe(true);
  });

  it("keeps the topic when validation cannot start; the next validation run takes it", async () => {
    const r = await addNewsTopic(story(), legacy(story()), NOW, {
      db,
      kickoff: async () => {
        throw new Error("validate_calendar_topic_flow is switched off");
      },
    });
    expect(r).toMatchObject({ outcome: "validating", validation: { runId: null, error: "validate_calendar_topic_flow is switched off" } });
    expect((await topics())[0]).toMatchObject({ status: "new", validation_status: "new" });
  });

  it("drops a category the site does not have (the ranking derives one)", async () => {
    const r = await addNewsTopic(story({ category: "no-such-category" }), legacy(story()), NOW, { kickoff, db });
    const [c] = rowsOf<{ category: string | null }>(await db.execute(sql`select category from seo_topic_candidates where id = ${r.candidateId}`));
    expect(c!.category).toBeNull();
  });
});
