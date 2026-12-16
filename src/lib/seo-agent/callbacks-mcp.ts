import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { collections, type Collection } from "@/config/taxonomy";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { auditSafe } from "../audit";
import { redactSecrets } from "../crewai/bundle/model";
import { ConflictError, DuplicatePostError, getPostRow, listPosts, PostError, updatePost, type Actor, type PostRow } from "../posts";
import { redact } from "../seo-intel/llm";
import { siteOrigin } from "../seo-intel/urls";
import { CallbackError } from "./callbacks";
import type { CallbackHeaders } from "./internal-server";

/**
 * The admin MCP server's content, CMS and user areas (D-210, KAN-37; tools in seo-agent app/mcp/site_tools.py).
 *
 * The agent calls these with its callback token and names the OAuth grant the MCP client's token belongs to
 * (X-MCP-Grant). Nothing the agent says is taken on trust: every call looks the grant up again and needs
 *   - the grant not revoked, its user still an admin and not banned (the token check's own rule, again here);
 *   - the scope the area needs among the grant's scopes (content:read, content:write, cms:read, cms:write, users:read).
 * The actor of every write is that admin, labelled "via MCP", so the post's revision, the audit log and a resolved flag
 * name the person who connected the assistant.
 *
 * What these routes cannot do, on purpose (tests/mcp-areas-callbacks.test.ts checks the imports of this file):
 * - publish, schedule, approve, roll back, submit to search engines, trash or delete a post, or edit a live one
 *   (published, archived, or scheduled with its time passed). The writes are a post's metadata and marking a draft
 *   flag fixed, only while the post is a draft, in review, or scheduled for later, and only at the version the caller
 *   last read (409 otherwise, like the editor's output actions); and Improve on a calendar item that is neither
 *   published nor in the trash (KAN-120), through the Calendar button's own improveCalendarDraft;
 * - create, invite, delete, ban or unban a user, or change a role; users come back without email addresses, password
 *   or session data;
 * - change a setting, a credential, an integration, the MCP servers or their guards: settings are read only, with
 *   every secret-looking key and value redacted;
 * - cancel, restore, verify or delete a backup (a backup can be started, D-375: Back up now's own code, one operation at a
 *   time, rate-limited, audit-logged); purge Cloudflare beyond the paths given (the same "purge one page" action as
 *   the admin bar's Cache menu, lib/cache-admin.ts).
 */

export const MCP_AREA_SCOPES = ["content:read", "content:write", "cms:read", "cms:write", "users:read"] as const;
export type McpAreaScope = (typeof MCP_AREA_SCOPES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const header = (h: CallbackHeaders, name: string): string | undefined => {
  const v = h[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/** The admin behind the grant the MCP client's token belongs to, if the grant still holds `scope`. */
export async function grantActor(h: CallbackHeaders, scope: McpAreaScope): Promise<Actor> {
  const id = header(h, "x-mcp-grant");
  if (!id || !UUID.test(id)) throw new CallbackError("This call must name the MCP grant it is made for.", 403, "forbidden");
  const db = await getDb();
  const [g] = rowsOf<{ scopes: string[] | string; user_id: string; name: string; role: string; banned: boolean; client_name: string | null; client_id: string }>(
    await db.execute(sql`select g.scopes, g.user_id, g.client_id, u.name, u.role, coalesce(u.banned, false) as banned, c.client_name
      from seo_mcp_grants g join "user" u on u.id = g.user_id left join seo_mcp_clients c on c.client_id = g.client_id
      where g.id = ${id} and g.revoked_at is null`),
  );
  if (!g || g.role !== "admin" || g.banned) throw new CallbackError("This MCP grant was revoked, or its user is no longer an admin.", 403, "forbidden");
  const scopes = Array.isArray(g.scopes) ? g.scopes : String(g.scopes).replace(/^\{|\}$/g, "").split(",");
  if (!scopes.includes(scope)) throw new CallbackError(`insufficient_scope: this needs the ${scope} scope; connect the assistant again to grant it.`, 403, "insufficient_scope");
  return { id: g.user_id, role: "admin", label: `${g.name.slice(0, 80)} via MCP (${(g.client_name ?? g.client_id).slice(0, 60)})` };
}

function parse<T>(schema: z.ZodType, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new CallbackError(r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ").slice(0, 500), 400, "invalid");
  return r.data as T;
}

/** PostError and its kinds as the callback server's errors (their status and words). */
function postError(e: unknown): never {
  if (e instanceof ConflictError) throw new CallbackError(`The post changed since you read it (now version ${e.current.version}). Read it again with get_post, then retry.`, 409, "version_conflict");
  if (e instanceof DuplicatePostError) throw new CallbackError(`${e.message} ${e.issues.join("; ")}`.slice(0, 500), 409, "duplicate");
  if (e instanceof PostError) throw new CallbackError([e.message, ...e.issues].join(" ").slice(0, 500), e.status, e.status === 404 ? "not_found" : "invalid");
  throw e;
}

// --- content ---------------------------------------------------------------------------------------------------------

const STATUSES = ["draft", "review", "scheduled", "published", "archived"] as const;

/**
 * Why a post cannot be changed over MCP, or null when it can: a draft, a post in review, or one scheduled for later.
 * Published, archived, trashed and scheduled-and-due posts are live (or about to be), and only a person edits those.
 */
export function notEditable(row: Pick<PostRow, "status" | "publishedAt" | "deletedAt">, now = new Date()): string | null {
  if (row.deletedAt) return "This post is in the trash.";
  if (row.status === "draft" || row.status === "review") return null;
  if (row.status === "scheduled" && row.publishedAt && row.publishedAt.getTime() > now.getTime()) return null;
  if (row.status === "scheduled") return "This post's scheduled time has passed: it is going live, so only a person can change it now.";
  return `This post is ${row.status}: live posts are edited only in the admin editor.`;
}

const adminUrl = (id: string) => `${siteOrigin().origin}/admin/posts/${id}`;
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function listed(r: PostRow) {
  return {
    id: r.id,
    type: r.collection,
    slug: r.slug,
    path: `/${r.collection}/${r.slug}`,
    title: r.title,
    status: r.status,
    version: r.version,
    category: r.category,
    published_at: iso(r.publishedAt),
    saved_at: iso(r.savedAt),
    editable_over_mcp: notEditable(r) === null,
    admin_url: adminUrl(r.id),
  };
}

/** GET /mcp-content/posts?status&type&q&limit — posts newest saved first (no bodies). */
export async function mcpListPosts(q: URLSearchParams, h: CallbackHeaders) {
  const actor = await grantActor(h, "content:read");
  const status = q.get("status") || undefined;
  const type = q.get("type") || undefined;
  if (status && !(STATUSES as readonly string[]).includes(status)) throw new CallbackError(`status is one of: ${STATUSES.join(", ")}.`, 400, "invalid");
  if (type && !(collections as readonly string[]).includes(type)) throw new CallbackError(`type is one of: ${collections.join(", ")}.`, 400, "invalid");
  const search = (q.get("q") ?? "").slice(0, 100) || undefined;
  const limit = Math.min(100, Math.max(1, Number(q.get("limit")) || 25));
  const rows = await listPosts(actor, { status, collection: type as Collection | undefined, q: search, limit });
  return { posts: rows.map(listed), count: rows.length };
}

type Flag = { code?: string; severity?: string; message?: string; resolved?: { by: string | null; label: string; at: string } };

type FlagView = { code?: string; severity?: string; message?: string; resolved?: { label: string; at: string } };
/** The flags of the post's latest calendar draft (the ones the editor shows and Mark fixed changes), resolved included. */
async function draftFlags(postId: string): Promise<{ draft_id: string; flags: FlagView[] } | null> {
  const db = await getDb();
  const [d] = rowsOf<{ id: string; flags: unknown }>(
    await db.execute(sql`select id, flags from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null order by created_at desc limit 1`),
  );
  if (!d) return null;
  const raw = typeof d.flags === "string" ? JSON.parse(d.flags) : d.flags;
  const flags = (Array.isArray(raw) ? raw : []).filter((f): f is Flag => Boolean(f) && typeof f === "object");
  return { draft_id: d.id, flags: flags.map((f) => ({ code: f.code, severity: f.severity, message: f.message, ...(f.resolved ? { resolved: { label: f.resolved.label, at: f.resolved.at } } : {}) })) };
}

const BODY_MAX = 120_000;

/** GET /mcp-content/post?id= | ?path=/blog/slug — one post: metadata, status, version, body and its draft's flags. */
export async function mcpGetPost(q: URLSearchParams, h: CallbackHeaders) {
  const actor = await grantActor(h, "content:read");
  let id = q.get("id") ?? "";
  const path = q.get("path");
  if (!id && path) {
    const m = /^\/?(blog|news|projects)\/([a-z0-9][a-z0-9-]{0,199})\/?$/.exec(path.trim());
    if (!m) throw new CallbackError("path looks like /blog/my-post.", 400, "invalid");
    const db = await getDb();
    const [r] = rowsOf<{ id: string }>(await db.execute(sql`select id from post where collection = ${m[1]} and slug = ${m[2]} and deleted_at is null limit 1`));
    if (!r) throw new CallbackError("Post not found.", 404, "not_found");
    id = r.id;
  }
  if (!UUID.test(id)) throw new CallbackError("Give a post id or a path.", 400, "invalid");
  let row: PostRow;
  try {
    row = await getPostRow(actor, id);
  } catch (e) {
    postError(e);
  }
  if (row.deletedAt) throw new CallbackError("Post not found.", 404, "not_found");
  const why = notEditable(row);
  const body = row.body ?? "";
  return {
    ...listed(row),
    description: row.description,
    seo_title: row.seoTitle,
    seo_description: row.seoDescription,
    focus_keyphrase: row.focusKeyphrase,
    tags: row.tags,
    content_type: row.contentType,
    updated_at: iso(row.updatedAt),
    created_at: iso(row.createdAt),
    featured_image: row.featuredImage ? { src: row.featuredImage.src, alt: row.featuredImage.alt } : null,
    noindex: row.noindex,
    body: body.slice(0, BODY_MAX),
    body_truncated: body.length > BODY_MAX,
    body_chars: body.length,
    draft: await draftFlags(row.id),
    not_editable_because: why,
    public_url: row.status === "published" ? `${siteOrigin().origin}/${row.collection}/${row.slug}` : null,
  };
}

const VERSION = z.number().int().min(1);
const metadataSchema = z
  .object({
    version: VERSION,
    title: z.string().trim().min(1).max(300).optional(),
    description: z.string().trim().max(1000).optional(),
    seoTitle: z.string().trim().max(300).nullable().optional(),
    seoDescription: z.string().trim().max(1000).nullable().optional(),
    focusKeyphrase: z.string().trim().max(200).nullable().optional(),
    category: z.string().trim().regex(/^[a-z0-9-]{1,60}$/, "Use a category slug (a-z, 0-9, -)").optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 1, "Nothing to change.");
type MetadataInput = z.infer<typeof metadataSchema>;

/** The post a write applies to: found, not live, and still at the version the caller read. */
async function writable(actor: Actor, id: string, version: number): Promise<PostRow> {
  if (!UUID.test(id)) throw new CallbackError("Post not found.", 404, "not_found");
  let row: PostRow;
  try {
    row = await getPostRow(actor, id);
  } catch (e) {
    postError(e);
  }
  const why = notEditable(row);
  if (why) throw new CallbackError(why, 409, "live");
  if (row.version !== version) throw new CallbackError(`The post changed since you read it (now version ${row.version}). Read it again with get_post, then retry.`, 409, "version_conflict");
  return row;
}

/** POST /mcp-content/posts/{id}/metadata {version, title?, description?, seoTitle?, seoDescription?, focusKeyphrase?, category?, tags?}. */
export async function mcpUpdatePostMetadata(id: string, body: unknown, h: CallbackHeaders) {
  const actor = await grantActor(h, "content:write");
  const { version, ...patch } = parse<MetadataInput>(metadataSchema, body);
  await writable(actor, id, version);
  let saved;
  try {
    // The editor's own save: its validation, duplicate check, revision and audit entry (post.update, actor "… via MCP").
    saved = await updatePost(actor, id, patch, { baseVersion: version, reason: "mcp_metadata", incompleteDrafts: true });
  } catch (e) {
    postError(e);
  }
  const changed = Object.keys(patch).sort();
  return { updated: true, changed, version: saved.version, status: saved.status, warnings: saved.warnings ?? [], admin_url: adminUrl(id) };
}

const flagSchema = z.union([z.object({ version: VERSION, message: z.string().min(1).max(4000) }).strict(), z.object({ version: VERSION, incomplete: z.literal(true) }).strict()]);

/** POST /mcp-content/posts/{id}/draft-flags {version, message | incomplete: true} — D-198's Mark fixed, in the admin's name. */
export async function mcpMarkDraftFlagFixed(id: string, body: unknown, h: CallbackHeaders) {
  const actor = await grantActor(h, "content:write");
  const b = parse<{ version: number; message?: string; incomplete?: true }>(flagSchema, body);
  await writable(actor, id, b.version);
  const { DraftFlagError, resolveDraftFlag } = await import("../editorial/draft-flags");
  const target = b.incomplete ? ({ incomplete: true } as const) : { message: b.message! };
  try {
    const out = await resolveDraftFlag(actor, id, target);
    await auditSafe(actor, "editorial.draft_flag.resolve", id, { ...out, via: "mcp", ...(b.message ? { message: b.message.slice(0, 500) } : { incomplete: true }) });
    return { ok: true, ...out, admin_url: adminUrl(id) };
  } catch (e) {
    if (e instanceof DraftFlagError) throw new CallbackError(e.message, e.status, e.status === 404 ? "not_found" : "conflict");
    throw e;
  }
}

const improveSchema = z.object({ comments: z.string().trim().max(1500).optional() }).strict();

/** The Calendar → Improve button's limit (POST /api/admin/seo/calendar/{id}/improve): 10 per 10 minutes per admin. */
export const IMPROVE_RATE = { max: 10, windowSeconds: 600 } as const;

/**
 * POST /mcp-content/calendar/{id}/improve {comments?} — the Calendar → Improve button over MCP (KAN-120, D-285).
 *
 * The same code as the button: improveCalendarDraft reserves and records the new draft (comments kept on the item's
 * brief, a scheduled post held back, research then the writer). The same rate-limit bucket as the button (per admin),
 * and the same audit action, seo.calendar.improve, with via "mcp". Published and trashed items are refused here first.
 * Nothing is approved or published: the new draft waits for a person at review_url.
 */
export async function mcpImproveCalendarItem(id: string, body: unknown, h: CallbackHeaders) {
  const actor = await grantActor(h, "content:write");
  if (!UUID.test(id)) throw new CallbackError("Calendar item not found.", 404, "not_found");
  const { comments } = parse<{ comments?: string }>(improveSchema, body ?? {});
  const db = await getDb();
  const [row] = rowsOf<{ status: string; trashed: boolean }>(await db.execute(sql`select status, trashed_at is not null as trashed from seo_editorial_calendar where id = ${id}`));
  if (!row || row.status === "dropped") throw new CallbackError("Calendar item not found.", 404, "not_found");
  if (row.trashed) throw new CallbackError("This calendar item is in the trash: restore it on the Calendar page first.", 409, "trashed");
  if (row.status === "published") throw new CallbackError("This item is published: live articles are improved only from the admin.", 409, "published");
  const { hit } = await import("../rate-limit");
  if (!(await hit(`seo:calendar-improve:${actor.id}`, IMPROVE_RATE.max, IMPROVE_RATE.windowSeconds)))
    throw new CallbackError(`Improve is limited to ${IMPROVE_RATE.max} calls per ${IMPROVE_RATE.windowSeconds / 60} minutes. Try again later.`, 429, "rate_limited");
  const { improveCalendarDraft } = await import("./orchestrate");
  const { CalendarError } = await import("../seo-intel/calendar");
  const instructions = comments || null;
  let r: Awaited<ReturnType<typeof improveCalendarDraft>>;
  try {
    r = await improveCalendarDraft(id, actor, instructions);
  } catch (e) {
    if (e instanceof CalendarError) throw new CallbackError(e.message, e.status === 404 ? 404 : 409, e.status === 404 ? "not_found" : "conflict");
    throw e;
  }
  await auditSafe(actor, "seo.calendar.improve", id, { ...r, instructions, via: "mcp" });
  const origin = siteOrigin().origin;
  return {
    started: true,
    calendar_id: id,
    draft_id: r.draftId,
    run_id: r.runId,
    flow: r.flow,
    unscheduled: r.unscheduled,
    review_url: `${origin}/admin/review/${r.draftId}`,
    calendar_url: `${origin}/admin/calendar`,
    note: "Research and the writer run now. Nothing goes live from here: a person reviews the new draft at review_url.",
  };
}

// --- CMS -------------------------------------------------------------------------------------------------------------

/** GET /mcp-cms/backup — the backup settings without secrets, the latest and last successful backup, what runs now. */
export async function mcpBackupStatus(h: CallbackHeaders) {
  await grantActor(h, "cms:read");
  const { backupSummary } = await import("../backups");
  const svc = await import("../backup/service");
  const ov = await svc.backupOverview();
  const run = (r: Awaited<ReturnType<typeof svc.activeOperation>>) =>
    r && { id: r.id, operation: r.operation, label: svc.describeRun(r), type: r.backupType, status: r.status, trigger: r.trigger, filename: r.filename, size_bytes: r.sizeBytes, started_at: iso(r.startedAt), finished_at: iso(r.finishedAt), error: r.error ? redact(r.error).slice(0, 500) : null };
  return {
    settings: redactSettings(await backupSummary()),
    latest: run(ov.latest),
    last_successful: run(ov.lastSuccessful),
    running: run(ov.active),
    flow_schedules: ov.flowSchedules,
    built_in_schedule_active: ov.builtInScheduleActive,
    backups_url: `${siteOrigin().origin}/admin/backups`,
  };
}

/** How many backups one admin may start over MCP (a fixed safety cap, not a setting). A repeat while one runs is free. */
export const BACKUP_START_RATE = { max: 3, windowSeconds: 3600 } as const;
const startBackupSchema = z.object({ type: z.enum(["full", "database"]).default("full") }).strict();

type BackupRunRow = NonNullable<Awaited<ReturnType<typeof import("../backup/service").operation>>>;
/** One backup operation as an assistant sees it: state, progress, archive and counts; never contents or a secret. */
async function backupRunView(r: BackupRunRow) {
  const { backupView } = await import("../backup/callbacks");
  const v = backupView(r);
  return { ...v, operation: r.operation, trigger: r.trigger, error: v.error ? redact(v.error).slice(0, 500) : null };
}

/**
 * POST /mcp-cms/backups {type?} — Admin → Backups → Back up now over MCP (D-375): the button's own startManualBackup,
 * so the backup runs as the CrewAI flow backup_flow under the admin's name (or is queued directly when the agent does
 * not start it), is audit-logged as backup.request by "<admin> via MCP", and goes through the one-operation-at-a-time
 * queue. Idempotent while a backup operation is waiting or running: nothing new starts and that one is returned (no
 * rate limit used). Otherwise BACKUP_START_RATE per admin. Restoring, deleting and cancelling stay in the admin.
 */
export async function mcpStartBackup(body: unknown, h: CallbackHeaders) {
  const actor = await grantActor(h, "cms:write");
  const { type } = parse<{ type: "full" | "database" }>(startBackupSchema, body ?? {});
  const svc = await import("../backup/service");
  const origin = siteOrigin().origin;
  const busy = async (active: BackupRunRow | null, why: string) => ({
    started: false as const,
    reason: "busy" as const,
    running: active ? await backupRunView(active) : null,
    note: why,
    backups_url: `${origin}/admin/backups`,
  });
  const active = await svc.activeOperation();
  if (active) return busy(active, "A backup operation is already waiting or running, so no new one was started. Follow it with get_backup.");
  const { hit } = await import("../rate-limit");
  if (!(await hit(`backup:mcp-start:${actor.id}`, BACKUP_START_RATE.max, BACKUP_START_RATE.windowSeconds)))
    throw new CallbackError(`Starting a backup is limited to ${BACKUP_START_RATE.max} per hour. Try again later.`, 429, "rate_limited");
  const { startManualBackup } = await import("../backup/manual");
  let r: Awaited<ReturnType<typeof startManualBackup>>;
  try {
    r = await startManualBackup(type, actor);
  } catch (e) {
    if (e instanceof svc.BackupBusy) return busy(e.active, e.message);
    if (e instanceof PostError && e.status === 409 && /still running/.test(e.message)) return busy(await svc.activeOperation(), e.message);
    if (e instanceof PostError) throw new CallbackError(e.message, e.status, e.status === 409 ? "backup_not_configured" : e.status === 403 ? "forbidden" : "invalid");
    throw e;
  }
  if (r.via === "crewai")
    return {
      started: true as const,
      via: "crewai" as const,
      type,
      flow_run_id: r.runId,
      note: "The Website backup flow queues the backup within seconds and follows it; get_backup with this flow_run_id shows it once queued. A full backup takes about 15 minutes.",
      backups_url: `${origin}/admin/backups`,
    };
  return { started: true as const, via: "direct" as const, type, backup: await backupRunView(r.run), flow_problem: r.flowProblem ? redact(r.flowProblem).slice(0, 300) : null, backups_url: `${origin}/admin/backups` };
}

/** GET /mcp-cms/backups?limit — the newest backup operations (backups, verifications, restores) and the archives stored. */
export async function mcpListBackups(q: URLSearchParams, h: CallbackHeaders) {
  await grantActor(h, "cms:read");
  const limit = Math.min(50, Math.max(1, Number(q.get("limit")) || 10));
  const svc = await import("../backup/service");
  const runs = await svc.recentOperations(limit);
  let stored: { name: string; type: string; created_at: string; size_bytes: number; verified: { at: string; ok: boolean } | null; in_use: boolean }[] | null = null;
  let total_bytes: number | null = null;
  let stored_error: string | null = null;
  try {
    const b = await svc.listBackups();
    stored = b.items.slice(0, limit).map((i) => ({ name: i.name, type: i.type, created_at: i.createdAt, size_bytes: i.size, verified: i.verified, in_use: i.inUse }));
    total_bytes = b.totalBytes;
  } catch (e) {
    stored_error = redact(String((e as Error)?.message ?? e)).slice(0, 300);
  }
  return {
    operations: runs.map((r) => ({ id: r.id, operation: r.operation, label: svc.describeRun(r), type: r.backupType, status: r.status, trigger: r.trigger, filename: r.filename, size_bytes: r.sizeBytes, attempts: r.attempts, started_at: iso(r.startedAt), finished_at: iso(r.finishedAt), error: r.error ? redact(r.error).slice(0, 300) : null })),
    stored,
    stored_total_bytes: total_bytes,
    stored_error,
    backups_url: `${siteOrigin().origin}/admin/backups`,
  };
}

/** GET /mcp-cms/backups/{id} — one backup operation by its id, or the newest one a backup_flow run (its flow_run_id) asked for. */
export async function mcpGetBackup(id: string, h: CallbackHeaders) {
  await grantActor(h, "cms:read");
  if (!UUID.test(id)) throw new CallbackError("Backup not found.", 404, "not_found");
  const svc = await import("../backup/service");
  let r = await svc.operation(id.toLowerCase());
  if (!r) {
    const db = await getDb();
    const [row] = await db.select().from(schema.backupRun).where(eq(schema.backupRun.requestedByRef, id.toLowerCase())).orderBy(desc(schema.backupRun.startedAt)).limit(1);
    r = row ?? null;
  }
  if (!r) throw new CallbackError("Backup not found. A backup flow that was just started queues its backup within seconds: try again shortly.", 404, "not_found");
  return backupRunView(r);
}

type SettingsGroup = { title: string; read: () => Promise<unknown> };
/** The site's settings groups an assistant may read. Each is the stored document the admin page edits. */
export const SETTINGS_GROUPS: Record<string, SettingsGroup> = {
  editorial: { title: "Editorial automation (publishing policy, limits, times)", read: async () => (await import("../editorial/settings")).getStoredEditorialSettings() },
  ranking: { title: "Topic ranking", read: async () => (await import("../editorial/ranking")).getRankingSettings() },
  discovery: { title: "Topic discovery", read: async () => (await import("../editorial/discovery")).getDiscoverySettings() },
  validation: { title: "Topic validation", read: async () => (await import("../editorial/validation")).getValidationSettings() },
  research: { title: "Research briefs", read: async () => (await import("../editorial/research")).getResearchSettings() },
  images: { title: "Draft images", read: async () => (await import("../editorial/images")).getImagesSettings() },
  quality: { title: "Article quality checks", read: async () => (await import("../editorial/quality/settings")).getQualitySettings() },
  stuck_alerts: { title: "Stuck item alerts", read: async () => (await import("../editorial/stuck-alerts")).getStuckSettings() },
  news: { title: "News desk", read: async () => (await import("../news/service")).getNewsSettings() },
  seo: { title: "AI & SEO (sync, analysis, submission)", read: async () => (await import("../seo-intel/settings")).getSeoSettings() },
  backups: { title: "Backups", read: async () => (await import("../backups")).backupSummary() },
};

const SECRET_KEY = /(secret|passw|passphrase|credential|cookie|authorization|api_?key|private_?key|access_?token|refresh_?token|bot_?token|client_?secret|webhook|signing|token$|^key$)/i;
const isSealed = (v: object) => "iv" in v && "tag" in v && "data" in v;

/**
 * A settings document as an assistant may see it: the values of secret-looking keys and sealed values out (a boolean,
 * such as "a passphrase is set", stays), credentials and email addresses in text redacted.
 */
export function redactSettings(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[too deep]";
  if (typeof value === "string") return redact(redactSecrets(value));
  if (Array.isArray(value)) return value.map((v) => redactSettings(v, depth + 1));
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    if (isSealed(value)) return "[redacted]";
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? (v === null || v === undefined || v === "" || typeof v === "boolean" ? v : "[redacted]") : redactSettings(v, depth + 1)]));
  }
  return value;
}

/** GET /mcp-cms/settings — the groups get_settings can read. */
export async function mcpListSettingsGroups(h: CallbackHeaders) {
  await grantActor(h, "cms:read");
  return { groups: Object.entries(SETTINGS_GROUPS).map(([id, g]) => ({ id, title: g.title })) };
}

/** GET /mcp-cms/settings/{group} — one group's values, secrets redacted. Read only: nothing here saves. */
export async function mcpGetSettings(group: string, h: CallbackHeaders) {
  await grantActor(h, "cms:read");
  const g = Object.hasOwn(SETTINGS_GROUPS, group) ? SETTINGS_GROUPS[group] : undefined;
  if (!g) throw new CallbackError(`Unknown settings group. One of: ${Object.keys(SETTINGS_GROUPS).join(", ")}.`, 404, "not_found");
  return { group, title: g.title, values: redactSettings(await g.read()), settings_url: `${siteOrigin().origin}/admin/settings` };
}

/** GET /mcp-cms/media-jobs?status&kind&limit — image and video generation jobs, newest first (no prompts' outputs). */
export async function mcpListMediaJobs(q: URLSearchParams, h: CallbackHeaders) {
  const actor = await grantActor(h, "cms:read");
  const { listJobs } = await import("../media-gen/jobs");
  const jobs = await listJobs(actor, { kind: q.get("kind") ?? undefined, status: q.get("status") ?? undefined, limit: Math.min(50, Math.max(1, Number(q.get("limit")) || 20)) });
  return {
    jobs: jobs.map((j) => ({
      id: j.id,
      kind: j.kind,
      job_type: j.jobType,
      status: j.status,
      stage: j.stage,
      title: j.title,
      post_id: j.postId,
      page_slug: j.pageSlug,
      source: j.source,
      triggered_by: j.triggeredBy,
      progress: j.progress,
      outputs: j.outputCount,
      error: j.errorMessage ? redact(j.errorMessage).slice(0, 300) : null,
      created_at: j.createdAt,
      completed_at: j.completedAt,
    })),
    media_url: `${siteOrigin().origin}/admin/media`,
  };
}

/** The most paths one purge_cache call may name (a fixed safety cap, not a setting). */
export const PURGE_MAX_PATHS = 20;
const purgeSchema = z.object({ paths: z.array(z.string().min(1).max(512)).min(1).max(PURGE_MAX_PATHS) }).strict();

/** POST /mcp-cms/cache/purge {paths} — the admin bar's "purge this page" for each path (site caches, then Cloudflare). */
export async function mcpPurgeCache(body: unknown, h: CallbackHeaders) {
  const actor = await grantActor(h, "cms:write");
  const { paths } = parse<{ paths: string[] }>(purgeSchema, body);
  const { runCacheAction } = await import("../cache-admin");
  const results: { path: string; ok: boolean; message: string }[] = [];
  for (const path of [...new Set(paths)]) {
    try {
      const r = await runCacheAction(actor, "purge-page", { path });
      results.push({ path, ok: r.ok, message: r.message });
    } catch (e) {
      if (!(e instanceof PostError)) throw e;
      results.push({ path, ok: false, message: e.message });
    }
  }
  return { results, purged: results.filter((r) => r.ok).length };
}

// --- users -----------------------------------------------------------------------------------------------------------

const ROLES = ["admin", "author", "user"] as const;

/** GET /mcp-users?role&limit — accounts without email addresses, passwords or sessions; last sign-in from the audit log. */
export async function mcpListUsers(q: URLSearchParams, h: CallbackHeaders) {
  await grantActor(h, "users:read");
  const role = q.get("role") || null;
  if (role && !(ROLES as readonly string[]).includes(role)) throw new CallbackError(`role is one of: ${ROLES.join(", ")}.`, 400, "invalid");
  const limit = Math.min(200, Math.max(1, Number(q.get("limit")) || 100));
  const db = await getDb();
  const rows = rowsOf<{ id: string; name: string; role: string; banned: boolean | null; created_at: Date | string; last_sign_in_at: Date | string | null }>(
    await db.execute(sql`select u.id, u.name, u.role, u.banned, u.created_at,
        (select max(a.created_at) from audit_log a where a.action = 'auth.login' and a.actor_id = u.id) as last_sign_in_at
      from "user" u where (${role}::text is null or u.role = ${role}) order by u.created_at desc limit ${limit}`),
  );
  const when = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());
  return {
    users: rows.map((u) => ({ id: u.id, name: redact(u.name).slice(0, 120), role: u.role, banned: Boolean(u.banned), created_at: when(u.created_at), last_sign_in_at: when(u.last_sign_in_at) })),
    users_url: `${siteOrigin().origin}/admin/users`,
  };
}
