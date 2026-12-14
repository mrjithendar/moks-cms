import { sql } from "drizzle-orm";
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
const kickoff = vi.fn(async (flow: string, inputs: Record<string, unknown>) => ({ run_id: `run-${flow}-${(inputs.candidate_ids as string[]).length}` }));
vi.mock("@/lib/seo-agent/client", async (orig) => ({ ...(await orig<typeof import("@/lib/seo-agent/client")>()), kickoff: (flow: string, inputs: Record<string, unknown>) => kickoff(flow, inputs) }));

const cal = await import("@/lib/seo-intel/calendar");
const { linkCalendarTopics, linkedValidatable, LINKED_BY } = await import("@/lib/editorial/calendar-topics");
const life = await import("@/lib/editorial/topic-lifecycle");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");

/**
 * KAN-115 (D-278): a calendar topic that was never validated (D-217 linked topic, e.g. added over MCP before it
 * validated) can be validated from Topics, alone or in bulk; and MCP add_calendar_topic validates first, as the Calendar
 * page does (D-196).
 */
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const CB_TOKEN = "c".repeat(40);
const env = { ...process.env };
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  currentUser = ADMIN;
  kickoff.mockClear();
  Object.assign(process.env, { SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN, SITE_URL: "https://jithendar.com" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

const post = async (file: string, body: unknown, params?: Record<string, string>) => {
  const mod = (await import(file)) as { POST: (req: Request, ctx: unknown) => Promise<Response> };
  const res = await mod.POST(new Request("https://jithendar.com/api/admin/editorial/topics/x", { method: "POST", headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve(params ?? {}) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const ONE = "@/app/api/admin/editorial/topics/[id]/route";
const BULK = "@/app/api/admin/editorial/topics/bulk/route";

/** A person's calendar item (as MCP add_calendar_topic wrote it before KAN-115) and the topic D-217 links to it. */
async function linked(title: string, opts: { targetDate?: string; source?: string } = {}) {
  const itemId = (await cal.createItemWithMeta({ title, notes: "Lab test topic.", primaryKeyword: "buildkit multi-arch", category: "devops", ...(opts.targetDate ? { targetDate: opts.targetDate } : {}) }, { source: opts.source ?? "manual", actor: "mcp:claude" }))!;
  await linkCalendarTopics(db);
  const [t] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_topic_candidates where calendar_id = ${itemId}`));
  return { itemId, topicId: t!.id };
}
const topic = async (id: string) =>
  rowsOf<{ status: string; validation_status: string; calendar_id: string | null; selected_by: string | null; signals: { manual?: Record<string, string> } }>(
    await db.execute(sql`select status, validation_status, calendar_id, selected_by, signals from seo_topic_candidates where id = ${id}`),
  )[0]!;
const itemStatus = async (id: string) => rowsOf<{ status: string; pipeline_state: string }>(await db.execute(sql`select status, pipeline_state from seo_editorial_calendar where id = ${id}`))[0]!;

describe("Validate a calendar topic that was never validated", () => {
  it("lists it as planned and validatable, and bulk Validate returns it to Topics with its date, then starts validation", async () => {
    const { itemId, topicId } = await linked("Building a multi-arch container image with BuildKit", { targetDate: "2099-01-10" });
    const [row] = (await life.readTopics({ ids: [topicId] })).rows;
    expect(row).toMatchObject({ status: "scheduled", stage: "planned", validationStatus: "new" });
    expect(linkedValidatable(row!)).toBe(true);

    const r = await post(BULK, { action: "validate", ids: [topicId] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ done: 1, skipped: 0, failed: [] });
    expect(kickoff).toHaveBeenCalledWith("validate_calendar_topic_flow", expect.objectContaining({ candidate_ids: [topicId] }));
    const t = await topic(topicId);
    expect(t).toMatchObject({ status: "new", validation_status: "new", calendar_id: null, selected_by: null });
    // A person's topic now (D-196): valid, it is scheduled at once on the item's date with its notes and keyword.
    expect(t.signals.manual).toMatchObject({ targetDate: "2099-01-10", notes: "Lab test topic.", primaryKeyword: "buildkit multi-arch", category: "devops", by: "admin@example.com" });
    expect(await itemStatus(itemId)).toMatchObject({ status: "dropped", pipeline_state: "cancelled" });
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toContain("editorial.topic.to_validation");
    // The validation flow can claim it now (status new).
    expect((await life.readTopics({ ids: [topicId] })).rows[0]!.stage).toBe("not_validated");
  });

  it("single Validate does the same; a past date is not kept", async () => {
    const { topicId } = await linked("Testing Terraform for S3 and DynamoDB locally against moto", { targetDate: "2020-01-01" });
    const r = await post(ONE, { action: "validate" }, { id: topicId });
    expect(r.status).toBe(200);
    expect(r.body.runId).toBe("run-validate_calendar_topic_flow-1");
    const t = await topic(topicId);
    expect(t.status).toBe("new");
    expect(t.signals.manual?.targetDate).toBeUndefined();
  });

  it("leaves a calendar topic whose draft has started, a Git article, and a valid one, and says why", async () => {
    const started = await linked("Measuring Core Web Vitals with Playwright and Lighthouse");
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = 'article_research' where id = ${started.itemId}`);
    const git = await linked("An article pushed from Git to the calendar", { source: "git" });
    const valid = await linked("A calendar topic that someone already validated");
    await db.execute(sql`update seo_topic_candidates set validation_status = 'valid' where id = ${valid.topicId}`);

    const rows = (await life.readTopics({ ids: [started.topicId, git.topicId, valid.topicId] })).rows;
    expect(rows.filter(linkedValidatable)).toHaveLength(0);
    const none = await post(BULK, { action: "validate", ids: [started.topicId, git.topicId, valid.topicId] });
    expect(none.status).toBe(409);
    expect(JSON.stringify(none.body)).toContain("calendar topics not validated");

    // The single route: the item started between the list and the click.
    const one = await post(ONE, { action: "validate" }, { id: started.topicId });
    expect(one.status).toBe(409);
    expect(kickoff).not.toHaveBeenCalled();
    expect((await topic(started.topicId)).selected_by).toBe(LINKED_BY);
    expect((await itemStatus(started.itemId)).status).not.toBe("dropped");
  });
});

describe("MCP add_calendar_topic validates first (KAN-115)", () => {
  const cb = (method: string, path: string, body?: unknown) => handleCallback(method, `/internal/seo-agent${path}`, `Bearer ${CB_TOKEN}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN });

  it("stores a person's topic, starts validation, and writes no calendar item", async () => {
    const res = await cb("POST", "/mcp-calendar", { title: "Kong Gateway on Minikube", primaryKeyword: "kong gateway minikube", notes: "Compare with Traefik.", actor: "mcp:claude" });
    expect(res.status).toBe(200);
    const body = res.body as { created: boolean; run_id: string; topic: { id: string; validation: string } };
    expect(body).toMatchObject({ created: true, run_id: "run-validate_calendar_topic_flow-1", topic: { validation: "validating" } });
    expect(kickoff).toHaveBeenCalledWith("validate_calendar_topic_flow", expect.objectContaining({ candidate_ids: [body.topic.id] }));
    expect(rowsOf(await db.execute(sql`select id from seo_editorial_calendar`))).toHaveLength(0);
    const t = await topic(body.topic.id);
    expect(t).toMatchObject({ status: "new", validation_status: "new", calendar_id: null });
    expect(t.signals.manual).toMatchObject({ primaryKeyword: "kong gateway minikube", notes: "Compare with Traefik." });

    // The same tool edits the topic while it is off the calendar.
    const ed = await cb("POST", `/mcp-calendar/${body.topic.id}`, { notes: "Add a section on plugins.", primaryKeyword: "kong plugins", actor: "mcp:claude" });
    expect(ed.status).toBe(200);
    expect((ed.body as { changed: string[] }).changed).toEqual(["notes", "primaryKeyword"]);
    expect((await topic(body.topic.id)).signals.manual).toMatchObject({ notes: "Add a section on plugins.", primaryKeyword: "kong plugins" });

    // Added twice: refused, and still one topic.
    const again = await cb("POST", "/mcp-calendar", { title: "Kong Gateway on Minikube", actor: "mcp:claude" });
    expect(again.status).toBe(409);
    expect(rowsOf(await db.execute(sql`select id from seo_topic_candidates`))).toHaveLength(1);
  });

  it("still answers when the agent cannot start validation: the next run takes the topic", async () => {
    kickoff.mockRejectedValueOnce(new Error("agent down"));
    const res = await cb("POST", "/mcp-calendar", { title: "Velero backups to Cloudflare R2", actor: "mcp:claude" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: true, run_id: null });
  });

  it("adds again a topic the person deleted: from the trash (never drafted) or deleted for good", async () => {
    const add = (title: string) => cb("POST", "/mcp-calendar", { title, actor: "mcp:claude" });
    const first = (await add("Testing Terraform for S3 and DynamoDB locally")).body as { topic: { id: string } };
    const admin = { id: "admin", role: "admin" as const, label: "admin@example.com" };
    await life.deleteTopic(first.topic.id, admin); // Topics → Delete: to the trash
    expect((await topic(first.topic.id)).status).toBe("trashed");
    const again = await add("Testing Terraform for S3 and DynamoDB locally");
    expect(again.status).toBe(200);
    const second = (again.body as { topic: { id: string } }).topic.id;
    expect(second).not.toBe(first.topic.id);
    expect((await topic(first.topic.id)).status).toBe("deleted"); // deleted for good first, kept as a record
    expect((await topic(second)).status).toBe("new");

    // Deleted for good, then added again.
    const { deleteTopicForever } = await import("@/lib/editorial/trash");
    await life.deleteTopic(second, admin);
    await deleteTopicForever(second, admin);
    const third = await add("Testing Terraform for S3 and DynamoDB locally");
    expect(third.status).toBe(200);
    expect(rowsOf(await db.execute(sql`select id from seo_topic_candidates where status = 'new'`))).toHaveLength(1);
    expect((await db.select().from(schema.auditLog)).filter((a) => a.action === "editorial.topic.readded")).toHaveLength(2);
  });
});
