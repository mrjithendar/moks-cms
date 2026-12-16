import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditSafe } from "../audit";
import { titleField } from "../editorial/titles";
import { CalendarError, createSchema, getItem, listCalendar, STATUSES, updateItem } from "../seo-intel/calendar";
import { isDay } from "../seo-intel/sqlutil";
import { siteOrigin } from "../seo-intel/urls";
import { log } from "../log";
import { CallbackError } from "./callbacks";

/**
 * The content calendar for the admin MCP server (seo-agent app/mcp/calendar_tools.py): list items, add a topic,
 * change a topic's text. Thin wrappers over the functions the admin calendar already uses, so the same validation
 * applies and every write is audit-logged with the MCP client as the actor.
 *
 * What an MCP client cannot do here, on purpose:
 * - **Set or change a date.** In the admin, saving a date starts a draft (paid LLM work). A topic added over MCP is
 *   validated first (KAN-115) and, valid, placed at the next free slot like any person's topic without a date.
 * - Delete an item, link it to a post, change its owner, generate a draft, schedule or publish.
 * - Add the same topic twice: a topic whose title matches a live calendar item or an existing post is refused with
 *   the match named.
 */
const ACTOR = z.string().min(1).max(200);
const addSchema = createSchema.omit({ targetDate: true, targetTime: true }).extend({ actor: ACTOR }).strict();
const updateSchema = z
  .object({
    actor: ACTOR,
    title: titleField().optional(),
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

/** GET /mcp-calendar?from&to&status&limit — items in a date range plus the unscheduled ones, newest plans first. */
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
  const page = items.slice(0, limit);
  // KAN-163 (D-386): each item's content decision (its own, else its topic's), reason and proposal state.
  const { decisionsFor } = await import("@/lib/editorial/decision-store");
  const decisions = await decisionsFor(page.map((i) => i.id)).catch(() => new Map<string, { decision: string; reason: string; proposal: string | null }>());
  return {
    total: items.length,
    scheduled: listed.scheduled.length,
    unscheduled: listed.unscheduled.length,
    items: page.map((i) => {
      const d = decisions.get(i.id);
      return { ...slim(i, origin), content_decision: d?.decision ?? null, content_decision_reason: d?.reason ?? null, content_decision_proposal: d?.proposal ?? null };
    }),
    truncated: listed.truncated || items.length > limit,
    calendar_url: `${origin}/admin/calendar`,
  };
}

/** A live calendar item or a post with the same normalised title, or null. */
async function duplicateOf(title: string, exceptId?: string): Promise<{ kind: "calendar" | "post"; id: string; title: string } | null> {
  const db = await getDb();
  const want = normalTitle(title);
  const items = rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from seo_editorial_calendar where status <> 'dropped' and trashed_at is null order by created_at desc limit 3000`));
  const item = items.find((r) => r.id !== exceptId && normalTitle(r.title) === want);
  if (item) return { kind: "calendar", id: item.id, title: item.title };
  const posts = rowsOf<{ id: string; title: string }>(await db.execute(sql`select id, title from post where deleted_at is null order by created_at desc limit 5000`));
  const post = posts.find((r) => normalTitle(r.title) === want);
  return post ? { kind: "post", id: post.id, title: post.title } : null;
}

/**
 * POST /mcp-calendar — add a topic { title, category?, primaryKeyword?, notes?, actor }. Never a date.
 *
 * KAN-115 (D-278): as Add an item on the Calendar page (D-196), the topic is validated first: it is stored as a
 * person's topic (addManualTopic) and validate_calendar_topic_flow starts now. Valid → it goes on the calendar at the
 * next free slot and is drafted; invalid → Topics → Invalid with the reason. Before, this wrote an unscheduled calendar
 * item directly, which Topics listed as planned and nothing ever validated. A title that matches a calendar item or a
 * post is still refused (409); one that nearly repeats one is stored invalid at once, with no model call.
 */
export async function mcpCalendarAdd(body: unknown, deps: { kickoff?: (flow: "validate_calendar_topic_flow", inputs: Record<string, unknown>, actor: string) => Promise<{ run_id: string }> } = {}) {
  const b = parse<AddInput>(addSchema, body);
  const { actor, ...input } = b;
  const dup = await duplicateOf(input.title);
  if (dup) throw new CallbackError(dup.kind === "calendar" ? `This topic is already on the calendar: "${dup.title}" (${dup.id}).` : `A post with this title already exists: "${dup.title}".`, 409, "conflict");
  const who = agentActor(actor);
  const { addManualTopic } = await import("../editorial/topic-flows");
  const added = await addManualTopic(input, who);
  await auditSafe(who, "seo.topic.create", added.candidateId, { title: input.title, category: input.category ?? null, primaryKeyword: input.primaryKeyword ?? null, via: via(actor) });
  const origin = siteOrigin().origin;
  const topic = {
    id: added.candidateId,
    title: input.title,
    validation: added.validationStatus === "invalid" ? "invalid" : "validating",
    reason: added.reason,
    primary_keyword: input.primaryKeyword ?? null,
    notes: input.notes ?? "",
    category: input.category ?? null,
    topics_url: `${origin}/admin/calendar?status=${added.validationStatus === "invalid" ? "closed&validation=invalid" : "new&validation=new"}`,
  };
  if (added.validationStatus === "invalid") return { created: true, topic, run_id: null, note: `Not valid: ${added.reason} It is in Calendar under Closed, validation Invalid, where a person can edit it or mark it valid.` };
  try {
    const start = deps.kickoff ?? (async (flow, inputs, by) => (await import("./client")).kickoff(flow, inputs, { actor: by }));
    const r = await start("validate_calendar_topic_flow", { candidate_ids: [added.candidateId], actor: who.label }, who.label);
    return { created: true, topic, run_id: r.run_id, note: "Added and being validated. Valid, it goes on the calendar at the next free slot and its draft starts; not valid, it is under Topics → Invalid with the reason." };
  } catch (e) {
    log.warn("MCP topic added but validation did not start", { operation: "mcp_calendar_add", err: e });
    return { created: true, topic, run_id: null, note: "Added. Validation did not start now; the next validation run takes it." };
  }
}

/** POST /mcp-calendar/{id} — change title, category, primary keyword or notes of an item that is not published. */
export async function mcpCalendarUpdate(id: string, body: unknown) {
  const b = parse<UpdateInput>(updateSchema, body);
  const cur = await getItem(uuid(id));
  if (!cur) return mcpTopicUpdate(id, b);
  if (cur.status === "dropped") throw new CallbackError("Calendar item not found.", 404, "not_found");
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

/**
 * KAN-115: add_calendar_topic now answers with a topic (validated before it reaches the calendar), so the same edit
 * tool takes that topic's id too while it is off the calendar: its words change as Topics → Edit → Save does (D-196),
 * and a validation that has not run yet sees them. A topic on the calendar is edited through its calendar item.
 */
async function mcpTopicUpdate(id: string, b: UpdateInput) {
  const db = await getDb();
  const [t] = rowsOf<{ title: string; summary: string; status: string; category: string | null }>(await db.execute(sql`select title, summary, status, category from seo_topic_candidates where id = ${id} and status <> 'deleted'`));
  if (!t) throw new CallbackError("Calendar item not found.", 404, "not_found");
  if (!["new", "rejected", "routed"].includes(t.status)) throw new CallbackError(`This topic is ${t.status}: edit its calendar item instead.`, 409, "conflict");
  if (b.title !== undefined) {
    const dup = await duplicateOf(b.title);
    if (dup) throw new CallbackError(dup.kind === "calendar" ? `A calendar item has this title: "${dup.title}" (${dup.id}).` : `A post with this title already exists: "${dup.title}".`, 409, "conflict");
  }
  const who = agentActor(b.actor);
  const { editTopic } = await import("../editorial/topic-flows");
  await editTopic(id, { title: b.title ?? t.title, description: b.notes ?? t.summary, keyword: b.primaryKeyword, ...(b.category !== undefined ? { category: b.category } : {}) }, who);
  if (b.notes !== undefined || b.primaryKeyword !== undefined) {
    // A person's topic keeps what it was added with in signals.manual: it becomes the calendar item's notes and keyword.
    const patch = { ...(b.notes !== undefined ? { notes: b.notes } : {}), ...(b.primaryKeyword !== undefined ? { primaryKeyword: b.primaryKeyword } : {}), ...(b.category !== undefined && b.category !== null ? { category: b.category } : {}) };
    await db.execute(sql`update seo_topic_candidates set signals = jsonb_set(signals, '{manual}', (signals -> 'manual') || ${JSON.stringify(patch)}::jsonb) where id = ${id} and signals ? 'manual'`);
  }
  const changed = Object.keys(b).filter((k) => k !== "actor").sort();
  const [n] = rowsOf<{ title: string; summary: string; status: string; validation_status: string; category: string | null }>(await db.execute(sql`select title, summary, status, validation_status, category from seo_topic_candidates where id = ${id}`));
  return { updated: true, changed, topic: { id, title: n!.title, notes: n!.summary, status: n!.status, validation: n!.validation_status, category: n!.category } };
}

/**
 * GET /mcp-calendar/inventory?category&limit — the read-only editorial inventory (KAN-170, D-398) for the admin MCP
 * tool get_editorial_inventory: counts per category, the dry-run fix plan and up to `limit` findings per category.
 * It runs in one READ ONLY transaction, so it cannot change anything; nothing in the plan is applied by anyone here.
 * The web pod has no copy of the site's Git repository, so the two categories that compare repository files with the
 * calendar (git_file_not_linked, git_item_without_file) are only in the owner's `npm run inventory:editorial --
 * --site-dir` report; here repo_files_checked is false and those two counts are 0.
 */
export async function mcpCalendarInventory(q: URLSearchParams) {
  const { CATEGORIES, CATEGORY_KEYS, readInventory } = await import("../editorial/inventory");
  const category = q.get("category");
  if (category && !(CATEGORY_KEYS as readonly string[]).includes(category)) throw new CallbackError(`category is one of: ${CATEGORY_KEYS.join(", ")}.`, 400, "invalid");
  const limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 20));
  const report = await readInventory(await getDb());
  const keys = CATEGORY_KEYS.filter((k) => !category || k === category);
  const origin = siteOrigin().origin;
  return {
    generated_at: report.generatedAt,
    read_only: true,
    dry_run: true,
    repo_files_checked: false,
    totals: report.totals,
    truncated: report.truncated,
    categories: keys.map((k) => ({
      category: k,
      label: CATEGORIES[k].label,
      resolution: CATEGORIES[k].resolution,
      count: report.counts[k],
      plan: CATEGORIES[k].plan,
      findings: report.findings.filter((f) => f.category === k).slice(0, limit).map((f) => ({ id: f.id, title: f.title ?? null, detail: f.detail })),
    })),
    calendar_url: `${origin}/admin/calendar`,
  };
}
