import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));
const kickoff = vi.fn(async (flow: string, inputs: Record<string, unknown>) => ({ run_id: `run-${flow}-${(inputs.candidate_ids as string[]).length}` }));
vi.mock("@/lib/seo-agent/client", async (orig) => ({ ...(await orig<typeof import("@/lib/seo-agent/client")>()), kickoff: (flow: string, inputs: Record<string, unknown>) => kickoff(flow, inputs) }));

const life = await import("@/lib/editorial/topic-lifecycle");
const discovery = await import("@/lib/editorial/discovery");
const cal = await import("@/lib/seo-intel/calendar");

/**
 * D-213 (KAN-63): Editorial calendar → Topics lists every topic by one lifecycle stage, and a person can edit, delete,
 * archive and act on several topics at once. lib/editorial/topic-lifecycle.ts, the topic routes and migration 0089.
 */

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  currentUser = null;
  kickoff.mockClear();
});
afterEach(() => setDbForTests(undefined));

const TITLES = ["Kubernetes 1.36 deprecates in-tree volume plugins", "Terraform state locking with DynamoDB", "Argo CD sync waves and hooks", "Prometheus remote write tuning", "Istio ambient mesh migration", "Cilium network policies explained", "Karpenter consolidation settings", "Helm chart unit testing"];

async function seed(n: number): Promise<string[]> {
  const r = await discovery.saveCandidates({
    runId: "disc-1",
    candidates: TITLES.slice(0, n).map((title, i) => ({ title, summary: `Summary ${i}`, keywords: [title.split(" ")[0]!.toLowerCase()], timeSensitive: false, sources: [{ kind: i % 2 ? ("news" as const) : ("x_trend" as const), ref: `c${i}`, url: `https://example.org/${i}` }], signals: {} })),
  });
  return r.createdIds;
}
const set = (id: string, cols: { status?: string; validation?: string; calendarId?: string | null }) =>
  db.execute(sql`update seo_topic_candidates set status = coalesce(${cols.status ?? null}, status), validation_status = coalesce(${cols.validation ?? null}, validation_status),
    calendar_id = ${cols.calendarId === undefined ? sql`calendar_id` : cols.calendarId} where id = ${id}`);
const topicStatus = async (id: string) => rowsOf<{ status: string }>(await db.execute(sql`select status from seo_topic_candidates where id = ${id}`))[0]!.status;

/** A topic on the calendar: its item, optionally with a draft post, at a pipeline state. */
async function onCalendar(topicId: string, title: string, state: string | null, opts: { post?: boolean } = {}) {
  const itemId = await cal.createItem({ title });
  let postId: string | null = null;
  if (opts.post) postId = (await cal.createDraftFromItem(itemId, admin)).postId;
  if (state) await db.execute(sql`update seo_editorial_calendar set pipeline_state = ${state} where id = ${itemId}`);
  await set(topicId, { status: "scheduled", validation: "valid", calendarId: itemId });
  return { itemId, postId };
}

describe("stages and filters", () => {
  const cal0 = (over: Partial<import("@/lib/editorial/topic-lifecycle").TopicCalendar> = {}) => ({ id: "c", status: "approved", pipelineState: "calendar_created", pipelineNote: null, targetDate: null, targetTime: null, postId: null, postStatus: null, reviewDraftId: null, category: null, ...over });

  it("gives every topic one stage, from validation to publication", () => {
    const t = (status: string, validationStatus: string) => ({ status, validationStatus, calendarId: null });
    expect(life.stageOf(t("new", "new"), null)).toBe("not_validated");
    expect(life.stageOf(t("new", "valid"), null)).toBe("valid");
    expect(life.stageOf(t("new", "invalid"), null)).toBe("invalid");
    expect(life.stageOf(t("rejected", "invalid"), null)).toBe("invalid"); // D-196 drops are kept as rejected / invalid
    expect(life.stageOf(t("rejected", "valid"), null)).toBe("rejected");
    expect(life.stageOf(t("new", "held"), null)).toBe("held");
    expect(life.stageOf(t("new", "failed"), null)).toBe("failed");
    expect(life.stageOf(t("routed", "invalid"), null)).toBe("routed");
    expect(life.stageOf(t("expired", "new"), null)).toBe("expired");
    expect(life.stageOf(t("archived", "valid"), null)).toBe("archived");
    expect(life.stageOf(t("deleted", "valid"), null)).toBeNull();
    const s = { status: "scheduled", validationStatus: "valid", calendarId: "c" };
    expect(life.stageOf(s, cal0())).toBe("planned");
    expect(life.stageOf(s, cal0({ pipelineState: "article_research" }))).toBe("drafting");
    expect(life.stageOf(s, cal0({ pipelineState: "generation_failed" }))).toBe("draft_failed");
    expect(life.stageOf(s, cal0({ pipelineState: "ready_for_review" }))).toBe("review");
    expect(life.stageOf(s, cal0({ pipelineState: "validation_failed" }))).toBe("checks_failed");
    expect(life.filterOfStage("checks_failed")).toBe("checks_failed");
    expect(life.STAGE_LABELS.checks_failed.label).toBe("Validation failed");
    expect(life.stageOf(s, cal0({ pipelineState: "content_validated" }))).toBe("approved");
    expect(life.stageOf(s, cal0({ pipelineState: "scheduled", postStatus: "scheduled" }))).toBe("scheduled");
    expect(life.stageOf(s, cal0({ pipelineState: "published" }))).toBe("published");
    expect(life.stageOf(s, cal0({ status: "dropped" }))).toBe("removed");
    expect(life.stageOf(s, null)).toBe("removed");
    expect(life.stageOf({ status: "new", validationStatus: "new", calendarId: "c" }, cal0({ status: "dropped" }))).toBe("not_validated");
  });

  it("puts each stage under exactly one filter, and maps the old addresses", () => {
    const stages = Object.keys(life.STAGE_LABELS) as import("@/lib/editorial/topic-lifecycle").TopicStage[];
    for (const st of stages) expect(life.TOPIC_FILTERS.filter((f) => f.stages.includes(st)), st).toHaveLength(1);
    expect(new Set(life.TOPIC_FILTERS.map((f) => f.id)).size).toBe(life.TOPIC_FILTERS.length);
    // The ids other pages link to (the calendar's automation overview) and the old ones.
    for (const id of ["all", "not_validated", "valid", "invalid", "scheduled", "review", "checks_failed", "published", "held", "failed", "rejected"]) expect(life.topicFilter(id)).toBe(id);
    expect(life.topicFilter("new")).toBe("not_validated");
    expect(life.topicFilter("nonsense")).toBe("all");
    expect(life.topicFilter(undefined)).toBe("all");
  });
});

describe("the list", () => {
  it("reads every topic with its calendar item; All is the sum of the filters; search, source, sort and pages", async () => {
    const ids = await seed(8);
    await set(ids[1]!, { validation: "valid" });
    await set(ids[2]!, { status: "rejected", validation: "invalid" });
    await set(ids[3]!, { validation: "held" });
    await onCalendar(ids[4]!, "Istio ambient mesh migration", "article_drafted", { post: true });
    await onCalendar(ids[5]!, "Cilium network policies explained", "ready_for_review", { post: true });
    const pub = await onCalendar(ids[6]!, "Karpenter consolidation settings", "published", { post: true });
    await set(ids[7]!, { status: "deleted" });

    const all = await life.listTopics();
    expect(all.total).toBe(7); // the deleted one is hidden everywhere
    const { all: total, ...byFilter } = all.counts;
    expect(total).toBe(7);
    expect(Object.values(byFilter).reduce((a, b) => a + b, 0)).toBe(total);
    expect(byFilter).toMatchObject({ not_validated: 1, valid: 1, invalid: 1, held: 1, scheduled: 1, review: 1, published: 1 });
    const stageOf = (id: string) => all.rows.find((r) => r.id === id)?.stage;
    expect([ids[0], ids[4], ids[5], ids[6]].map((id) => stageOf(id!))).toEqual(["not_validated", "drafting", "review", "published"]);
    expect(all.rows.find((r) => r.id === ids[6])!.calendar).toMatchObject({ id: pub.itemId, postId: pub.postId });

    expect((await life.listTopics({ status: "review" })).rows.map((r) => r.id)).toEqual([ids[5]]);
    expect((await life.listTopics({ q: "terraform" })).rows.map((r) => r.id)).toEqual([ids[1]]);
    const news = await life.listTopics({ source: "news" });
    expect(news.rows.every((r) => r.sources.some((s) => s.kind === "news"))).toBe(true);
    expect(news.counts.all).toBe(news.total);
    const paged = await life.listTopics({ pageSize: 3, page: 3 });
    expect(paged).toMatchObject({ page: 3, pages: 3, total: 7 });
    expect(paged.rows).toHaveLength(1);
    expect((await life.listTopics({ pageSize: 3, page: 99 })).page).toBe(3);
  });
});

describe("delete and archive", () => {
  it("deletes a topic on the calendar into the trash with its item and its post (D-220); discovery never brings it back", async () => {
    const [id] = await seed(1);
    const { itemId, postId } = await onCalendar(id!, TITLES[0]!, "article_drafted", { post: true });
    const r = await life.deleteTopic(id!, admin);
    expect(r).toMatchObject({ deleted: true, trashed: true, calendarId: itemId, postId, unscheduled: false });
    expect(await topicStatus(id!)).toBe("trashed");
    const [c] = rowsOf<{ status: string; trashed: boolean }>(await db.execute(sql`select status, trashed_at is not null as trashed from seo_editorial_calendar where id = ${itemId}`));
    expect(c).toMatchObject({ status: "dropped", trashed: true });
    expect((await db.select().from(schema.post).where(eq(schema.post.id, postId!)))[0]!.deletedAt).toEqual(expect.any(Date));
    expect((await life.listTopics()).total).toBe(0); // All leaves the trash out
    expect((await life.listTopics({ status: "trash" })).rows.map((x) => x.id)).toEqual([id]);
    // Found again by the next discovery run: it stays in the trash.
    const again = await discovery.saveCandidates({ runId: "disc-2", candidates: [{ title: TITLES[0]!, summary: "Again", keywords: [], timeSensitive: false, sources: [{ kind: "news", ref: "c0-again", url: "https://example.org/again" }], signals: {} }] });
    expect(again.createdIds).toEqual([]);
    expect(await topicStatus(id!)).toBe("trashed");
    const [a] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where target = ${id!} order by created_at desc limit 1`));
    expect(a?.action).toBe("editorial.trash");
    await expect(life.deleteTopic(id!, admin)).rejects.toMatchObject({ status: 409 }); // already in the trash
  });

  it("deletes a topic not on the calendar, and a published one with its article; archive still works", async () => {
    const [plain, published] = await seed(2);
    expect(await life.deleteTopic(plain!, admin)).toMatchObject({ deleted: true, trashed: true, calendarId: null, postId: null });
    expect(await topicStatus(plain!)).toBe("trashed");
    const { postId } = await onCalendar(published!, TITLES[1]!, "published", { post: true });
    await life.archiveTopic(published!, true, admin);
    expect((await life.listTopics({ status: "archived" })).rows.map((r) => r.id)).toEqual([published]);
    await life.archiveTopic(published!, false, admin);
    expect((await life.listTopics({ status: "published" })).rows.map((r) => r.id)).toEqual([published]);
    expect(await life.deleteTopic(published!, admin)).toMatchObject({ deleted: true, postId });
    expect(await topicStatus(published!)).toBe("trashed");
    expect((await db.select().from(schema.post).where(eq(schema.post.id, postId!)))[0]!.deletedAt).toEqual(expect.any(Date));
    await expect(life.archiveTopic(plain!, true, admin)).rejects.toMatchObject({ status: 409 }); // in the trash: not published
  });
});

describe("routes", () => {
  const post = async (file: string, body: unknown, params?: Record<string, string>) => {
    const mod = (await import(file)) as { POST: (req: Request, ctx: unknown) => Promise<Response> };
    const res = await mod.POST(new Request("https://jithendar.com/api/admin/editorial/topics/x", { method: "POST", headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve(params ?? {}) });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const ONE = "@/app/api/admin/editorial/topics/[id]/route";
  const BULK = "@/app/api/admin/editorial/topics/bulk/route";

  it("edits the keyword, category and angle, and deletes a topic (audited)", async () => {
    currentUser = ADMIN;
    const [id] = await seed(1);
    await set(id!, { status: "rejected", validation: "invalid" });
    const r = await post(ONE, { action: "edit", title: "Kubernetes 1.36 volume plugin migration guide", description: "For cluster admins.", keyword: "Kubernetes CSI Migration", category: "kubernetes", angle: "A checklist", then: "save" }, { id: id! });
    expect(r.status).toBe(200);
    const [t] = rowsOf<{ keywords: string[] | string; category: string; angle: string; title: string }>(await db.execute(sql`select keywords, category, angle, title from seo_topic_candidates where id = ${id!}`));
    expect(t).toMatchObject({ category: "kubernetes", angle: "A checklist", title: "Kubernetes 1.36 volume plugin migration guide" });
    expect((await life.readTopics({ ids: [id!] })).rows[0]!.keywords).toEqual(["kubernetes csi migration", "kubernetes"]);
    expect((await post(ONE, { action: "delete" }, { id: id! })).body).toMatchObject({ deleted: true });
    expect(await topicStatus(id!)).toBe("trashed");
  });

  it("bulk: validates (restoring invalid ones), schedules only valid ones, rejects and deletes, skipping what does not apply", async () => {
    currentUser = ADMIN;
    const ids = await seed(5);
    await set(ids[1]!, { status: "rejected", validation: "invalid" });
    await set(ids[2]!, { validation: "valid" });
    await onCalendar(ids[3]!, TITLES[3]!, "published", { post: true });
    const v = await post(BULK, { action: "validate", ids });
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ done: 3, skipped: 2 }); // not the valid one, nor the published one
    expect(kickoff).toHaveBeenCalledWith("validate_calendar_topic_flow", expect.objectContaining({ candidate_ids: expect.arrayContaining([ids[0], ids[1], ids[4]]) }));
    expect(await topicStatus(ids[1]!)).toBe("new"); // restored before validation
    const s = await post(BULK, { action: "schedule", ids });
    expect(s.body).toMatchObject({ done: 1, skipped: 4 });
    expect(kickoff).toHaveBeenLastCalledWith("schedule_topic_flow", expect.objectContaining({ candidate_ids: [ids[2]] }));
    const none = await post(BULK, { action: "schedule", ids: [ids[3]!] });
    expect(none.status).toBe(409);
    const d = await post(BULK, { action: "delete", ids: [ids[3]!, ids[4]!] });
    expect(d.body).toMatchObject({ done: 2, skipped: 0 }); // a published topic goes to the trash with its article (D-220)
    expect([await topicStatus(ids[3]!), await topicStatus(ids[4]!)]).toEqual(["trashed", "trashed"]);
    const twice = await post(BULK, { action: "delete", ids: [ids[4]!] });
    expect(twice.body).toMatchObject({ done: 0, skipped: 1 }); // already in the trash: skipped
  });
});

describe("migration 0089", () => {
  const statements = (file: string) => readFileSync(path.resolve(import.meta.dirname, file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);

  it("allows deleted and archived, and rolls back to rejected and scheduled", async () => {
    const [a, b] = await seed(2);
    await set(a!, { status: "deleted" });
    await set(b!, { status: "archived" });
    for (const s of statements("../src/db/rollback/0089_topic_delete_archive.down.sql")) await db.execute(sql.raw(s));
    expect([await topicStatus(a!), await topicStatus(b!)]).toEqual(["rejected", "scheduled"]);
    await expect(set(a!, { status: "deleted" })).rejects.toThrow();
    for (const s of statements("../src/db/migrations/0089_topic_delete_archive.sql")) await db.execute(sql.raw(s));
    await set(a!, { status: "deleted" });
    expect(await topicStatus(a!)).toBe("deleted");
  });
});
