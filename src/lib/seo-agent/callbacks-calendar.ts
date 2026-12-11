import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditSafe } from "../audit";
import { CalendarError, createItemWithMeta, createSchema, getItem, listCalendar, STATUSES, updateItem } from "../seo-intel/calendar";
import { fingerprint } from "../seo-intel/rules";
import { isDay } from "../seo-intel/sqlutil";
import { siteOrigin } from "../seo-intel/urls";
import { CallbackError } from "./callbacks";

/**
 * The content calendar for the admin MCP server (seo-agent app/mcp/calendar_tools.py): list items, add a topic,
 * change a topic's text. Thin wrappers over the functions the admin calendar already uses, so the same validation
 * applies and every write is audit-logged with the MCP client as the actor.
 *
 * What an MCP client cannot do here, on purpose:
 * - **Set or change a date.** In the admin, saving a date starts a draft (paid LLM work). A topic added over MCP is
 *   always unscheduled: a person gives it a date on the calendar page.
 * - Delete an item, link it to a post, change its owner, generate a draft, schedule or publish.
 * - Add the same topic twice: a topic whose title matches a live calendar item or an existing post is refused with
 *   the match named.
 */
const ACTOR = z.string().min(1).max(200);
const addSchema = createSchema.omit({ targetDate: true, targetTime: true }).extend({ actor: ACTOR }).strict();
const updateSchema = z
  .object({
    actor: ACTOR,
    title: z.string().trim().min(5).max(200).optional(),
    category: z.union([z.string().trim().regex(/^[a-z0-9-]{1,60}$/, "Use a category slug (a-z, 0-9, -)"), z.null()]).optional(),
    notes: z.string().trim().max(2000).optional(),
    primaryKeyword: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, "Nothing to change.");

type AddInput = { actor: string; title: string; category?: string; notes?: string; primaryKeyword?: string };
type UpdateInput = { actor: string; title?: string; category?: string | null; notes?: string; primaryKeyword?: string };

function parse<T>(schema: z.ZodType, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new CallbackError(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ").slice(0, 500), 400, "invalid");
  return r.data as T;
}
const uuid = (v: string) => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) throw new CallbackError("Calendar item not found.", 404, "not_found");
  return v;
};
const agentActor = (label: string) => ({ id: null, label: `seo-agent (${label.slice(0, 120)})` });
const via = (actor: string) => (actor.startsWith("mcp:") ? "mcp" : "agent");

/** A title as compared for duplicates: lower case, letters and digits only, single spaces. */
export const normalTitle = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** The calendar fingerprint of a topic added over MCP: one per normalised title, so a repeat is a conflict. */
export const mcpFingerprint = (title: string) => fingerprint("mcp-topic", normalTitle(title));

type Item = NonNullable<Awaited<ReturnType<typeof getItem>>>;
/** What an MCP client sees of an item: enough to plan with, nothing private. */
function slim(i: Item, origin: string) {
  const brief = (i.brief ?? {}) as { notes?: string; primaryKeyword?: string };
  return {
    id: i.id,
    title: i.title,
    status: i.status,
    phase: i.phase,
    source: i.source,
    category: i.category ?? null,
    planned_date: i.calendarDate ?? null,
    planned_time: i.calendarTime ?? null,
    overdue: i.overdue,
    primary_keyword: brief.primaryKeyword ?? null,
    notes: brief.notes ?? "",
    draft: i.draft,
    pipeline_state: i.pipelineState,
    post_title: i.postTitle ?? null,
    post_path: i.postPath ?? null,
    priority_band: i.priorityBand,
    admin_url: `${origin}/admin/calendar`,
  };
}

/** GET /mcp-calendar/items?from&to&status&limit — items in a date range plus the unscheduled ones, newest plans first. */
export async function mcpCalendarList(q: URLSearchParams) {
  const from = q.get("from");
  const to = q.get("to");
  const status = q.get("status");
  if ((from && !isDay(from)) || (to && !isDay(to))) throw new CallbackError("Use YYYY-MM-DD for from and to.", 400, "invalid");
  if (status && !(STATUSES as readonly string[]).includes(status)) throw new CallbackError(`status is one of: ${STATUSES.join(", ")}.`, 400, "invalid");
  const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 100));
  const listed = await listCalendar({ from: from ?? undefined, to: to ?? undefined, status: status ?? undefined });
  // With a status the caller asked for exactly those; otherwise the dated items in the range, then the unscheduled ones.
  const items: Item[] = status ? listed.all : [...listed.scheduled, ...listed.unscheduled.filter((u) => !listed.scheduled.some((s) => s.id === u.id))];
  const origin = siteOrigin().origin;
  return {
    total: items.length,
    scheduled: listed.scheduled.length,
    unscheduled: listed.unscheduled.length,
    items: items.slice(0, limit).map((i) => slim(i, origin)),
    truncated: listed.truncated || items.length > limit,
    calendar_url: `${origin}/admin/calendar`,
  };
}

/** A live calendar item or a post with the same normalised title, or null. */
async function duplicateOf(title: string, exceptId?: string): Promise<{ kind: "calendar" | "post"; id: string; title: string } | null> {
  const db = await getDb();
  const want = normalTitle(title);
  const items = rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from seo_editorial_calendar where status <> 'dropped' order by created_at desc limit 3000`));
  const item = items.find((r) => r.id !== exceptId && normalTitle(r.title) === want);
  if (item) return { kind: "calendar", id: item.id, title: item.title };
  const posts = rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from post where deleted_at is null order by created_at desc limit 5000`));
  const post = posts.find((r) => normalTitle(r.title) === want);
  return post ? { kind: "post", id: post.id, title: post.title } : null;
}

/** POST /mcp-calendar/add — add an unscheduled topic { title, category?, primaryKeyword?, notes?, actor }. Never a date. */
export async function mcpCalendarAdd(body: unknown) {
  const b = parse<AddInput>(addSchema, body);
  const { actor, ...input } = b;
  const dup = await duplicateOf(input.title);
  if (dup) throw new CallbackError(dup.kind === "calendar" ? `This topic is already on the calendar: "${dup.title}" (${dup.id}).` : `A post with this title already exists: "${dup.title}".`, 409, "conflict");
  const id = await createItemWithMeta(input, { source: "manual", actor, fingerprint: mcpFingerprint(input.title) });
  // null: the same title was added and later removed from the calendar (its fingerprint is kept so it is not re-added).
  if (!id) throw new CallbackError("This topic was on the calendar before and was removed. Add it on the calendar page if you want it back.", 409, "conflict");
  await auditSafe(agentActor(actor), "seo.calendar.create", id, { title: input.title, category: input.category ?? null, primaryKeyword: input.primaryKeyword ?? null, targetDate: null, via: via(actor) });
  const item = await getItem(id);
  return { created: true, item: item ? slim(item, siteOrigin().origin) : { id }, note: "Added without a date. A person gives it a date on the calendar page; that starts its draft." };
}

/** POST /mcp-calendar/items/{id} — change title, category, primary keyword or notes of an item that is not published. */
export async function mcpCalendarUpdate(id: string, body: unknown) {
  const b = parse<UpdateInput>(updateSchema, body);
  const cur = await getItem(uuid(id));
  if (!cur || cur.status === "dropped") throw new CallbackError("Calendar item not found.", 404, "not_found");
  if (cur.status === "published") throw new CallbackError("This item is published; it can no longer be changed here.", 409, "conflict");
  if (b.title !== undefined) {
    const dup = await duplicateOf(b.title, id);
    if (dup) throw new CallbackError(dup.kind === "calendar" ? `Another calendar item has this title: "${dup.title}" (${dup.id}).` : `A post with this title already exists: "${dup.title}".`, 409, "conflict");
  }
  const brief = { ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.primaryKeyword !== undefined ? { primaryKeyword: b.primaryKeyword } : {}) };
  try {
    // The brief keys are written directly: updateItem's own brief patch covers the editorial brief, not these two.
    if (b.title !== undefined || b.category !== undefined) await updateItem(id, { ...(b.title !== undefined ? { title: b.title } : {}), ...(b.category !== undefined ? { category: b.category } : {}) });
    if (Object.keys(brief).length > 0) {
      const db = await getDb();
      await db.execute(sql`update seo_editorial_calendar set brief = brief || ${JSON.stringify(brief)}::jsonb, updated_at = now() where id = ${id}`);
    }
  } catch (e) {
    if (e instanceof CalendarError) throw new CallbackError(e.message, e.status === 404 ? 404 : 400, e.status === 404 ? "not_found" : "invalid");
    throw e;
  }
  const changed = Object.keys(b).filter((k) => k !== "actor").sort();
  await auditSafe(agentActor(b.actor), "seo.calendar.update", id, { changed, via: via(b.actor) });
  const item = await getItem(id);
  return { updated: true, changed, item: item ? slim(item, siteOrigin().origin) : { id } };
}
