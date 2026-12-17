import { sql } from "drizzle-orm";
import { diffWords } from "diff";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { personsCalendarTitle } from "../editorial/titles";
import { PermanentJobError } from "../jobs";
import { log } from "../log";
import { unsafeLinks } from "../posts";
import { isOutline, sourceOf } from "../seo-intel/calendar";
import { blocksOf, linksIn, modelOutputSchema, toChanges, validateChangeSet, type Change, type Flag } from "../seo-intel/changeset";
import { DOCUMENT_TYPE, docsFetcher, type PageFetcher } from "../seo-intel/crawler";
import { allowedCategories, buildPrompt, DRAFT_RULES, eligibleRecommendations, getDraft, loadBase, normalize, openDraft, renumber, reserveDraft, validationContext, type ExtraTask } from "../seo-intel/drafts";
import { linkChangesFor } from "../seo-intel/internal-links";
import { safeQueries } from "../seo-intel/llm";
import { mlIntentFor } from "../seo-intel/ml";
import { publishWithApproval, verifyOnce } from "../seo-intel/publish";
import { crewSeoTitle } from "../seo-intel/handoff";
import { generateRecommendations, windowMetrics } from "../seo-intel/recommendations";
import { DRAFT_CATEGORIES, getSeoSettings } from "../seo-intel/settings";
import { addDays } from "../seo-intel/sqlutil";
import { siteStyleGuide } from "../seo-intel/site-style-guide";
import { articleTopicText, authorContextFor, experienceForWriter } from "../editorial/author-experience";
import { submitAfterPublish } from "../seo-intel/submission";
import { siteOrigin } from "../seo-intel/urls";
import { docsHosts } from "./docs-hosts";
import { previewPercentFor, sitePreviewPercent, splitForMembers } from "../members";

/**
 * The web app side of the seo-agent's callback API (docs/seo/AGENTS.md "Callback API"). Served only on the
 * cluster-internal callback port (internal-server.ts) behind SEO_AGENT_CALLBACK_TOKEN.
 *
 * Every handler reuses a v2 function: prompts (buildPrompt, DRAFT_RULES, the site's style guide), validators (validateChangeSet),
 * the link planner, publishing, verification, submission, the SSRF-safe fetcher. The agent can write exactly one
 * thing here — its own drafts (save/status, only for drafts the agent owns) — and can publish only with an approval
 * an admin recorded (publishWithApproval). v4 additions are in callbacks-v4.ts.
 */
export class CallbackError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = "error",
  ) {
    super(message);
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v: string, what = "id") => {
  if (!UUID.test(v)) throw new CallbackError(`Invalid ${what}.`, 400, "invalid");
  return v;
};

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return r.data;
}

const extraSchema = z.array(z.object({ id: z.string().max(80), category: z.enum(DRAFT_CATEGORIES), problem: z.string().max(500) })).max(20).default([]);

async function ga4For(db: Db, path: string, today: string) {
  const [r] = rowsOf<Record<string, number | null>>(
    await db.execute(sql`
      select sum(sessions)::float8 as sessions, sum(engaged_sessions)::float8 as engaged, sum(user_engagement_duration)::float8 as duration, sum(screen_page_views)::float8 as views
      from seo_ga4_page_daily where landing_page = ${path} and date between ${addDays(today, -28)} and ${addDays(today, -1)}`),
  );
  const sessions = Number(r?.sessions ?? 0);
  if (!sessions) return null;
  return { sessions, engagementRate: Number(r?.engaged ?? 0) / sessions, avgEngagementSeconds: Number(r?.duration ?? 0) / sessions, views: Number(r?.views ?? 0), window: "28d", source: "ga4" };
}

/** POST /articles/{id}/context — everything fetch_context needs, with v2's own prompt for this article. */
export async function articleContext(articleId: string, body: unknown, now = new Date()) {
  uuid(articleId, "article id");
  const b = parse(z.object({ recommendationIds: z.array(z.string()).max(20).optional(), extra: extraSchema }), body);
  const db = await getDb();
  const s = await getSeoSettings();
  let base;
  try {
    base = await loadBase(db, articleId);
  } catch (e) {
    if (e instanceof PermanentJobError) throw new CallbackError("Article not found.", 404, "not_found");
    throw e;
  }
  if (base.status !== "published") return { status: base.status, collection: base.collection };
  const recs = await eligibleRecommendations(db, s, articleId, base.collection, b.recommendationIds?.length ? b.recommendationIds : undefined);
  const extra = b.extra as ExtraTask[];
  const { user, categories: modelCategories } = await buildPrompt(db, base, recs, extra, []);
  const allCats = [...new Set([...recs.flatMap((r) => r.categories), ...extra.map((e) => e.category)])];
  const path = `/${base.collection}/${base.slug}`;
  const today = now.toISOString().slice(0, 10);
  const linksAllowed = s.links.enabled && (allCats.includes("internal_links") || allowedCategories(s, base.collection).has("internal_links"));
  return {
    status: base.status,
    collection: base.collection,
    path,
    prompt: { user, rules: DRAFT_RULES, styleGuide: siteStyleGuide(), maxTokens: s.drafts.maxOutputTokens },
    recommendations: recs.map((r) => ({ id: r.id, category: r.category, problem: r.problem, categories: r.categories })),
    modelCategories,
    categories: allCats,
    linksAllowed,
    draftingEnabled: s.drafts.enabled,
    metrics: await windowMetrics(db, `${siteOrigin().origin}${path}`, addDays(today, -28), addDays(today, -1)),
    ga4: await ga4For(db, path, today),
  };
}

const MDX_H1 = /^#\s/m;

/** New-article document checks (the crew's NewArticleDraft). Errors block; flags are shown to the reviewer. */
/** What the review shows of a fact-check claim (D-203). The agent sends up to FACT_CHECK_CLAIM_SENT (1,000) characters, so a
 * longer claim is cut here at a word with "…" (KAN-59), never mid-word by the agent. */
export const FACT_CHECK_CLAIM_MAX = 300;

/** At most `max` characters; a longer text is cut at the last space and ends with "…" (D-203: no "one-t", "canno"). */
export function clipAtWord(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

export async function validateNewArticle(db: Db, articleId: string, doc: Record<string, unknown>) {
  const errors: string[] = [];
  const flags: Flag[] = [];
  const title = String(doc.title ?? "").trim();
  const meta = String(doc.meta_description ?? "").trim();
  // The SEO editor's optional search title (NewArticleDraft.seo_title): results show it instead of a long headline.
  const seoTitle = crewSeoTitle(doc);
  const body = String(doc.body_mdx ?? "");
  const sources = (Array.isArray(doc.sources) ? doc.sources : []) as { url?: string }[];
  if (!title) errors.push("title: missing");
  if (seoTitle && seoTitle.length > 60) flags.push({ code: "title_length", severity: "warning", message: `SEO title is ${seoTitle.length} characters (≤ 60 shows fully in results).` });
  else if (!seoTitle && title.length > 60) flags.push({ code: "title_length", severity: "warning", message: `Title is ${title.length} characters (≤ 60 shows fully in results).` });
  if (meta.length < 120 || meta.length > 155) flags.push({ code: "meta_length", severity: "warning", message: `Meta description is ${meta.length} characters (aim for 120–155).` });
  if (!body.trim()) errors.push("body: empty");
  if (MDX_H1.test(body.replace(/(```|~~~)[\s\S]*?\1/g, ""))) errors.push("body: contains an H1 (the title is the H1)");
  if (body.trim()) {
    try {
      const { compileMdx } = await import("../mdx/compile");
      await compileMdx(body);
    } catch (e) {
      errors.push(`body: MDX does not compile (${(e as Error).message.split("\n")[0]!.slice(0, 160)})`);
    }
  }
  for (const l of unsafeLinks(body)) errors.push(`body: link "${l.slice(0, 80)}" uses a scheme that is not allowed`);
  const known = new Set(rowsOf<{ p: string }>(await db.execute(sql`select '/' || collection || '/' || slug as p from post where status = 'published' and deleted_at is null`)).map((r) => r.p));
  const cited = new Set(sources.map((x) => String(x.url ?? "").replace(/\/+$/, "")));
  for (const href of linksIn(body)) {
    const u = href.split("#")[0]!.replace(/\/+$/, "");
    if (u.startsWith("/") && u && !known.has(u)) errors.push(`body: internal link ${u} does not point to a published article`);
    if (/^https?:/i.test(u) && !cited.has(u)) flags.push({ code: "unsourced_link", severity: "warning", message: `External link ${u.slice(0, 120)} is not among the cited sources.` });
  }
  const dup = rowsOf<{ id: string }>(await db.execute(sql`select id from post where deleted_at is null and status = 'published' and lower(coalesce(nullif(seo_title, ''), title)) = ${title.toLowerCase()} and id <> ${articleId} limit 1`));
  if (dup.length) errors.push("title: another published article already uses this title");
  if (seoTitle) {
    const dupSeo = rowsOf<{ id: string }>(await db.execute(sql`select id from post where deleted_at is null and status = 'published' and lower(coalesce(nullif(seo_title, ''), title)) = ${seoTitle.toLowerCase()} and id <> ${articleId} limit 1`));
    if (dupSeo.length) flags.push({ code: "duplicate_seo_title", severity: "warning", message: "Another published article already shows this SEO title in search results." });
  }
  // The reason carries up to 500 characters: a note the crew moved out of the body ("Note left in the draft") is a
  // whole instruction for the editor (what to verify, which output to capture). The claim is cut to 300 characters at a
  // word when longer (D-203, KAN-59). The message limit is 1,000.
  for (const f of (Array.isArray(doc.fact_check_flags) ? doc.fact_check_flags : []) as { claim?: string; reason?: string; severity?: string }[]) {
    flags.push({ code: "needs_fact_check", severity: f.severity === "error" ? "error" : "warning", message: `${clipAtWord(String(f.claim ?? ""), FACT_CHECK_CLAIM_MAX)}: ${String(f.reason ?? "").slice(0, 500)}` });
  }
  // An entry planned from a ranked topic (D-151/D-152): its primary keyword belongs in the title or meta description.
  const [planned] = rowsOf<{ brief: { primaryKeyword?: string } | null }>(await db.execute(sql`select brief from seo_editorial_calendar where post_id = ${articleId} and status <> 'dropped' limit 1`));
  const keyword = String(planned?.brief?.primaryKeyword ?? "").trim().toLowerCase();
  if (keyword && title && !title.toLowerCase().includes(keyword) && !(seoTitle ?? "").toLowerCase().includes(keyword) && !meta.toLowerCase().includes(keyword)) {
    flags.push({ code: "primary_keyword", severity: "warning", message: `The primary keyword "${keyword.slice(0, 80)}" is in neither the title nor the meta description.` });
  }
  if (keyword && body.trim() && !body.toLowerCase().includes(keyword)) flags.push({ code: "primary_keyword_body", severity: "warning", message: `The primary keyword "${keyword.slice(0, 80)}" does not appear in the article.` });
  // Phase 38 (KAN-217, D-434): a draft written from Lab experiment evidence is saved only while that evidence still
  // holds and is the evidence it was written from (the run, its summary, its source and its spend are unchanged).
  const { draftEvidenceRef, draftEvidenceProblems } = await import("../lab-experiments/article/evidence");
  const labRef = draftEvidenceRef(doc);
  if (labRef) for (const p of await draftEvidenceProblems(labRef, { db })) errors.push(`lab evidence: ${p}`);
  else if (doc.lab_experiment !== undefined && doc.lab_experiment !== null) errors.push("lab evidence: the draft's experiment reference is malformed");
  if (doc.incomplete) flags.push({ code: "incomplete", severity: "error", message: `The crew stopped early: ${String(doc.incomplete_reason ?? "limit reached")}. Regenerate or finish it in the editor.` });
  return { errors, flags, changes: [] as Change[] };
}

/** POST /articles/{id}/validate — model output → v2 changes (+ planner links) → v2 validators. */
export async function validate(articleId: string, body: unknown) {
  uuid(articleId, "article id");
  const db = await getDb();
  const b = parse(
    z.object({
      draftId: z.string(),
      kind: z.enum(["optimize", "new_article"]).default("optimize"),
      output: z.unknown().optional(),
      document: z.record(z.string(), z.unknown()).optional(),
      recommendationIds: z.array(z.string()).max(20).default([]),
      extra: extraSchema,
      includeLinks: z.boolean().default(false),
    }),
    body,
  );
  if (b.kind === "new_article") return validateNewArticle(db, articleId, b.document ?? {});
  const out = modelOutputSchema.safeParse(b.output);
  if (!out.success) return { errors: out.error.issues.slice(0, 10).map((i) => `schema: ${i.path.join(".")} ${i.message}`), flags: [], changes: [] };
  const s = await getSeoSettings();
  const base = await loadBase(db, articleId);
  const recs = await eligibleRecommendations(db, s, articleId, base.collection, b.recommendationIds.length ? b.recommendationIds : undefined);
  const cats = [...new Set([...recs.flatMap((r) => r.categories), ...b.extra.map((e) => e.category)])];
  const vctx = await validationContext(db, s, articleId, cats);
  const modelChanges = toChanges(out.data, base, 1);
  const links = b.includeLinks && s.links.enabled ? await linkChangesFor(db, s, base, articleId, recs.filter((r) => r.categories.includes("internal_links")).map((r) => `rec:${r.id}`), modelChanges.length + 1) : [];
  const all = renumber([...modelChanges, ...links]);
  const v = validateChangeSet(base, all, vctx, diffWords);
  return { errors: v.errors, flags: v.flags.filter((f) => !f.changeId), changes: all };
}

/** A draft a graph run owns (thread_id = draft id) and that is not approved/published. */
async function ownedDraft(draftId: string) {
  uuid(draftId, "draft id");
  const d = await getDraft(draftId);
  if (!d) throw new CallbackError("Draft not found.", 404, "not_found");
  if (d.thread_id !== draftId) throw new CallbackError("This draft is not managed by an agent run.", 403, "not_owned");
  return d;
}

const WRITABLE = ["generating", "ready_for_review", "generation_failed"];

/** POST /drafts/{id}/save — the only write an agent makes: its change set (or new-article document) for review. */
export async function saveDraft(draftId: string, body: unknown) {
  const d = await ownedDraft(draftId);
  if (!WRITABLE.includes(d.status)) throw new CallbackError(`This draft is ${d.status.replace(/_/g, " ")}.`, 409, "conflict");
  const b = parse(
    z.object({
      kind: z.enum(["optimize", "new_article"]).default("optimize"),
      document: z.record(z.string(), z.unknown()).optional(),
      changes: z.array(z.record(z.string(), z.unknown())).max(60),
      flags: z.array(z.object({ code: z.string().max(60), severity: z.enum(["error", "warning"]), message: z.string().max(1000) })).max(60).default([]),
      summary: z.string().max(2000).nullable().default(null),
      recommendationIds: z.array(z.string().regex(UUID)).max(20).default([]),
      categories: z.array(z.enum(DRAFT_CATEGORIES)).max(10).default([]),
      model: z.string().max(80).nullable().default(null),
      promptVersion: z.string().max(40).nullable().default(null),
      threadId: z.string().max(80),
      // D-179: the research brief draft_topic_flow wrote from (seo_editorial_research).
      researchId: z.string().regex(UUID).nullable().default(null),
    }),
    body,
  );
  if (b.threadId !== draftId) throw new CallbackError("Thread and draft do not match.", 400, "invalid");
  if (b.kind !== (d.kind ?? "optimize")) throw new CallbackError("Draft kind mismatch.", 400, "invalid");
  // Every change starts pending: decisions belong to the reviewer, never to the agent.
  const changes = b.changes.map((c) => ({ ...c, decision: "pending", edited: null }));
  const db = await getDb();
  await db.execute(sql`
    update seo_drafts set status = 'ready_for_review', changes = ${JSON.stringify(changes)}::jsonb, flags = ${JSON.stringify(b.flags)}::jsonb, summary = ${b.summary},
      recommendation_ids = ${`{${b.recommendationIds.join(",")}}`}::uuid[], categories = ${`{${b.categories.join(",")}}`}::text[], document = ${b.document ? JSON.stringify(b.document) : null}::jsonb,
      failure_reason = null, model = ${b.model}, prompt_version = ${b.promptVersion}, generated_at = now(), updated_at = now(), attempts = attempts + 1,
      research_id = coalesce(${b.researchId}::uuid, research_id)
    where id = ${draftId} and status in ('generating', 'ready_for_review', 'generation_failed')`);
  // Calendar articles go straight into their CMS draft post (no separate review step); see seo-intel/handoff.ts.
  if (b.kind === "new_article" && d.calendar_id) {
    const { handOffToCms } = await import("../seo-intel/handoff");
    await handOffToCms(draftId, db).catch((err) => log.warn("calendar draft handoff failed", { err, operation: "seo_handoff" }));
  }
  return { ok: true, changes: changes.length };
}

/** POST /calendar/{id}/sections — D-346: a section rewrite checked (dryRun) or spliced into the item's post (editorial/sections.ts). */
export async function calendarSections(calendarId: string, body: unknown) {
  uuid(calendarId, "calendar id");
  const { sectionsCallback, SectionsError } = await import("../editorial/sections");
  try {
    return await sectionsCallback(calendarId, body);
  } catch (e) {
    if (e instanceof SectionsError) throw new CallbackError(e.message, e.status, e.code);
    throw e;
  }
}

/** POST /drafts/{id}/media — store a redacted PNG/GIF terminal capture for a draft in R2. */
export async function storeDraftMedia(draftId: string, body: unknown) {
  const d = await ownedDraft(draftId);
  // A Git article's row (D-201) is `superseded` from the start; its lab check stores terminal captures here too.
  const gitLab = d.kind === "git_import";
  if (!gitLab && !WRITABLE.includes(d.status)) throw new CallbackError(`This draft is ${d.status.replace(/_/g, " ")}.`, 409, "conflict");
  const b = parse(
    z.object({
      filename: z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9._-]+$/),
      alt: z.string().trim().min(1).max(300),
      mimeType: z.enum(["image/png", "image/gif"]),
      data: z.string().min(1).max(14_000_000),
      command: z.string().max(500).optional(),
    }),
    body,
  );
  const bytes = Buffer.from(b.data, "base64");
  if (!bytes.length) throw new CallbackError("Empty media payload.", 400, "invalid");
  const { storeUpload } = await import("../media");
  const db = await getDb();
  const actor = rowsOf<{ id: string }>(await db.execute(sql`select id from "user" where role = 'admin' order by created_at asc limit 1`))[0];
  const userId = actor?.id ?? "system";
  const r = await storeUpload({ name: b.filename, bytes }, b.alt, userId, "seo/captures");
  if (!r.ok) throw new CallbackError(r.error, 409, "storage");
  const desc = b.command ? `Verified terminal output for draft ${draftId}: ${b.command}` : `Verified terminal output for draft ${draftId}.`;
  await db.execute(sql`update media set description = ${desc.slice(0, 500)}, title = ${b.alt.slice(0, 120)} where id = ${r.id}`);
  return { mediaId: r.id, src: r.src };
}

/** POST /drafts/{id}/status — generation outcomes only (generating / generation_failed / superseded). */
export async function setDraftStatus(draftId: string, body: unknown) {
  const d = await ownedDraft(draftId);
  const b = parse(z.object({ status: z.enum(["generating", "generation_failed", "superseded"]), reason: z.string().max(1000).nullable().optional() }), body);
  if (!WRITABLE.includes(d.status)) throw new CallbackError(`This draft is ${d.status.replace(/_/g, " ")}.`, 409, "conflict");
  const db = await getDb();
  await db.execute(sql`update seo_drafts set status = ${b.status}, failure_reason = ${b.reason ?? null}, updated_at = now() where id = ${draftId}`);
  // The calendar item follows its draft (D-148): writing again, or failed with the agent's reason. Not a section
  // rewrite (D-346): its post still holds the whole article, so the item stays where it is and the draft row keeps the reason.
  const calendarId = typeof d.calendar_id === "string" ? d.calendar_id : null;
  if (calendarId && b.status !== "superseded" && d.trigger !== "sections") {
    const { moveTo } = await import("../editorial/pipeline");
    const { RESEARCH_FAILED_PREFIX } = await import("../editorial/research");
    if (b.status === "generation_failed" && b.reason?.startsWith(RESEARCH_FAILED_PREFIX)) await moveTo(calendarId, "research_failed", { actor: "content_research_agent_flow", db, note: b.reason, detail: { draftId } });
    else if (b.status === "generation_failed") await moveTo(calendarId, "generation_failed", { actor: "seo-agent", db, note: b.reason ?? "The SEO agent could not write the draft.", detail: { draftId } });
    else await moveTo(calendarId, "article_research", { actor: "content_research_agent_flow", db, note: null, detail: { draftId } });
  }
  return { ok: true };
}

/**
 * POST /drafts/{id}/publish. `idempotencyKey` (header Idempotency-Key) must be the approval id when given: a retry of
 * a publish that already committed (the agent's request timed out after the write) then gets the earlier success
 * back instead of a 403 for the used approval (publishWithApproval).
 */
export async function publish(draftId: string, body: unknown, idempotencyKey?: string) {
  uuid(draftId, "draft id");
  const b = parse(z.object({ approvalId: z.string().max(80), acceptedChangeIds: z.array(z.string().max(12)).max(200), edits: z.record(z.string().max(12), z.string().max(20_000)).default({}) }), body);
  if (idempotencyKey !== undefined && idempotencyKey !== b.approvalId) throw new CallbackError("Idempotency-Key must be the approval id.", 400, "invalid");
  // v4: the reviewer's edits travel with the decision; they must be exactly what the review UI stored on the draft
  // (the approval covers the stored draft, so a different edit would publish something the admin never saw).
  if (Object.keys(b.edits).length) {
    const d = await getDraft(draftId);
    const stored = new Map((d?.changes ?? []).map((c) => [c.id, c.edited ?? null]));
    const bad = Object.entries(b.edits).filter(([id, text]) => stored.get(id) !== text).map(([id]) => id);
    if (bad.length) throw new CallbackError(`Edits differ from the reviewed draft: ${bad.slice(0, 5).join(", ")}.`, 409, "approval_mismatch");
  }
  return publishWithApproval(draftId, b.approvalId, b.acceptedChangeIds, new Date(), { idempotent: idempotencyKey === b.approvalId });
}

export async function verify(draftId: string, body: unknown) {
  await ownedDraft(draftId);
  const b = parse(z.object({ attempt: z.number().int().min(1).max(10), final: z.boolean() }), body);
  return verifyOnce(draftId, b.attempt, b.final);
}

/** POST /drafts/{id}/submit — only for a published draft whose live page passed verification. */
export async function submit(draftId: string) {
  const d = await ownedDraft(draftId);
  const verification = (typeof d.verification === "string" ? JSON.parse(d.verification) : d.verification) as { state?: string } | null;
  if (d.status !== "published" || verification?.state !== "passed") throw new CallbackError("Only verified, published drafts are submitted.", 409, "conflict");
  const db = await getDb();
  const [p] = rowsOf<{ path: string }>(await db.execute(sql`select '/' || collection || '/' || slug as path from post where id = ${d.article_id}`));
  await submitAfterPublish(db, { draftId, articleId: d.article_id, path: p!.path, reason: "publish" });
  const rows = rowsOf<{ engine: string; kind: string; status: string }>(await db.execute(sql`select engine, kind, status from seo_search_submissions where draft_id = ${draftId} order by requested_at`));
  return { ok: true, submissions: rows };
}

export async function readArticle(ref: string) {
  const db = await getDb();
  const r = ref.trim();
  const m = /^\/?(blog|news|projects)\/([a-z0-9-]+)\/?$/.exec(r);
  const rows = rowsOf<{ id: string; title: string; path: string; body: string }>(
    await db.execute(sql`
      select id, title, '/' || collection || '/' || slug as path, body from post
      where status = 'published' and deleted_at is null and ${m ? sql`collection = ${m[1]} and slug = ${m[2]}` : UUID.test(r) ? sql`id = ${r}` : sql`false`} limit 1`),
  );
  if (!rows.length) throw new CallbackError("Article not found.", 404, "not_found");
  return { ...rows[0]!, body: rows[0]!.body.slice(0, 50_000) };
}

export async function publishedArticles() {
  const db = await getDb();
  const rows = rowsOf<{ id: string; title: string; path: string; body: string; members_only: boolean; preview_percent: number | null }>(await db.execute(sql`select id, title, '/' || collection || '/' || slug as path, body, members_only, preview_percent from post where status = 'published' and deleted_at is null and noindex = false order by published_at desc nulls last`));
  // The public "Ask" answers and MCP tools quote from this index, so a members-only article contributes only the part
  // every reader can see.
  const site = sitePreviewPercent(await (await import("../runtime-settings")).effectiveEnv());
  const articles = rows.map(({ members_only, preview_percent, ...a }) => (members_only ? { ...a, body: splitForMembers(a.body, previewPercentFor(preview_percent, site)).preview } : a));
  return { articles };
}

/** Search Console queries, 28 days, aggregated (never row-level), personal-data-looking queries removed. */
export async function gscQueries(q: URLSearchParams) {
  const db = await getDb();
  const limit = Math.min(50, Math.max(1, Number(q.get("limit") ?? 20) || 20));
  const articleId = q.get("articleId");
  const topic = (q.get("topic") ?? "").toLowerCase().replace(/[^a-z0-9 .+#-]/g, " ").trim().slice(0, 120);
  let where;
  if (articleId) {
    uuid(articleId, "article id");
    const [p] = rowsOf<{ path: string }>(await db.execute(sql`select '/' || collection || '/' || slug as path from post where id = ${articleId}`));
    if (!p) return { queries: [] };
    where = sql`page = ${`${siteOrigin().origin}${p.path}`}`;
  } else if (topic) {
    const words = topic.split(/\s+/).filter((w) => w.length > 1).slice(0, 6);
    where = words.length ? sql.join(words.map((w) => sql`query ilike ${`%${w}%`}`), sql` and `) : sql`false`;
  } else return { queries: [] };
  const rows = rowsOf<{ query: string; impressions: number; clicks: number; position: number | null }>(
    await db.execute(sql`
      select query, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks,
        sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position
      from seo_gsc_query_daily where search_type = 'web' and ${where} and date > (select max(date) - 28 from seo_gsc_query_daily)
      group by query order by impressions desc limit ${limit}`),
  );
  const keep = new Set(safeQueries(rows.map((r) => r.query)));
  return { queries: rows.filter((r) => keep.has(r.query)).map((r) => ({ query: r.query, impressions: Number(r.impressions), clicks: Number(r.clicks), position: r.position === null ? null : Number(Number(r.position).toFixed(1)) })) };
}

/**
 * Phase 01 row 29 (G-PERF-4): the same 28-day Search Console queries as gscQueries, for up to 100 articles in one
 * call. internal_linking used to ask once per article and once per similar article (about 650 calls a run). Each
 * article gets at most `limit` queries; an unknown id gets an empty list.
 */
export async function gscQueriesForArticles(body: unknown) {
  const b = (body ?? {}) as { articleIds?: unknown; limit?: unknown };
  const ids = [...new Set(Array.isArray(b.articleIds) ? b.articleIds.map(String) : [])];
  if (ids.length > 100) throw new CallbackError("At most 100 article ids.", 400, "invalid");
  for (const id of ids) uuid(id, "article id");
  const limit = Math.min(50, Math.max(1, Number(b.limit ?? 20) || 20));
  const byArticle: Record<string, { query: string; impressions: number; clicks: number; position: number | null }[]> = Object.fromEntries(ids.map((id) => [id, []]));
  if (!ids.length) return { byArticle };
  const db = await getDb();
  const origin = siteOrigin().origin;
  const posts = rowsOf<{ id: string; path: string }>(await db.execute(sql`select id::text as id, '/' || collection || '/' || slug as path from post where id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`));
  if (!posts.length) return { byArticle };
  const pageOf = new Map(posts.map((p) => [`${origin}${p.path}`, p.id]));
  const rows = rowsOf<{ page: string; query: string; impressions: number; clicks: number; position: number | null }>(
    await db.execute(sql`
      select page, query, impressions, clicks, position from (
        select page, query, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks,
          sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position,
          row_number() over (partition by page order by sum(impressions) desc, query) as rn
        from seo_gsc_query_daily
        where search_type = 'web' and page in (${sql.join([...pageOf.keys()].map((p) => sql`${p}`), sql`, `)})
          and date > (select max(date) - 28 from seo_gsc_query_daily)
        group by page, query) q
      where rn <= ${limit}
      order by page, impressions desc, query`),
  );
  const keep = new Set(safeQueries(rows.map((r) => r.query)));
  for (const r of rows) {
    const id = pageOf.get(r.page);
    if (!id || !keep.has(r.query)) continue;
    byArticle[id]!.push({ query: r.query, impressions: Number(r.impressions), clicks: Number(r.clicks), position: r.position === null ? null : Number(Number(r.position).toFixed(1)) });
  }
  return { byArticle };
}

/** The agent gets at most this much HTML per page. */
export const DOCS_BODY_CHARS = 300_000;

/**
 * The HTML the agent reads: from the page's <main> (else <article>) element when it has one. Documentation sites put
 * a language menu and a sidebar of every page first; on a Kubernetes page that is the first 490 KB of a 600 KB page,
 * so the first 300,000 characters held no content at all. The <title> is read before this, from the whole page.
 */
export function docsContent(html: string): string {
  const start = /<main(?=[\s>])[^>]*>/i.exec(html) ?? /<article(?=[\s>])[^>]*>/i.exec(html);
  return html.slice(start?.index ?? 0, (start?.index ?? 0) + DOCS_BODY_CHARS);
}

/** The most a documentation fetch reads, a page or (KAN-109) a document. */
export const DOCS_MAX_BYTES = 1_500_000;

const DOCUMENT_EXT: [RegExp, string][] = [[/pdf/, ".pdf"], [/wordprocessingml/, ".docx"], [/spreadsheetml/, ".xlsx"], [/presentationml/, ".pptx"], [/msword/, ".doc"], [/ms-excel/, ".xls"], [/ms-powerpoint/, ".ppt"]];

/** The file name Docling is given: the URL's last path segment, with the extension its content type implies. */
export function documentFilename(url: string, contentType: string): string {
  let name = "";
  try {
    name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    name = "";
  }
  name = name.replace(/[^\w.-]+/g, "_").slice(0, 120) || "document";
  const ext = DOCUMENT_EXT.find(([re]) => re.test(contentType.toLowerCase()))?.[1];
  return ext && !name.toLowerCase().endsWith(ext) ? `${name}${ext}` : name;
}

/**
 * POST /fetch-docs — the crew's only way out to the internet: allowlisted documentation domains (plus, with web search, the run's search results, and the sites its topic was created from, D-303), SSRF-guarded.
 * `documents` (the lab's research mode with Docling set up, KAN-109): a PDF or Office file comes back whole, base64, for
 * the agent to convert; one larger than DOCS_MAX_BYTES is refused rather than cut (a cut PDF does not open).
 */
export async function fetchDocs(body: unknown, fetcher?: PageFetcher) {
  const b = parse(z.object({ url: z.string().url().max(2000), runId: z.string().min(1).max(80).optional(), documents: z.boolean().optional() }), body);
  // The built-in hosts, the deployment's and the admin's extra hosts (docs-hosts.ts, D-145): the same list the agent checks.
  // With web search on (D-191), also the hosts of the run's own search results and its confirmed official sites.
  // D-303: always, the hosts of the sources the run's topic was created from (a news item's article), for that run only.
  const hosts = await docsHosts();
  if (b.runId && !fetcher) {
    const { getResearchSettings } = await import("../editorial/research");
    const web = await import("../editorial/web-research");
    hosts.push(...(await web.runTopicSourceHosts(b.runId)));
    if ((await getResearchSettings()).webSearch) hosts.push(...(await web.runWebFindings(b.runId)).hosts);
  }
  const r = await (fetcher ?? docsFetcher(hosts, { timeoutMs: 15_000, maxBytes: DOCS_MAX_BYTES, maxRedirects: 3 }))(b.url);
  if (r.error) return { status: r.status, finalUrl: r.finalUrl, error: r.error };
  const type = r.headers["content-type"] ?? "";
  if (b.documents && DOCUMENT_TYPE.test(type)) {
    if (r.truncated) return { status: r.status, finalUrl: r.finalUrl, error: `The document is larger than ${DOCS_MAX_BYTES.toLocaleString("en-US")} bytes.` };
    const raw = r.bytes ?? Buffer.from(r.body, "utf8");
    return { status: r.status, finalUrl: r.finalUrl, title: "", document: { contentType: type.split(";")[0]!.trim().slice(0, 120), filename: documentFilename(r.finalUrl, type), bytes: raw.length, base64: raw.toString("base64") } };
  }
  if (!/text\/html|text\/plain|application\/xhtml/.test(type)) return { status: r.status, finalUrl: r.finalUrl, error: `Unsupported content type ${type.slice(0, 60)}.` };
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(r.body)?.[1]?.trim().slice(0, 200) ?? "";
  return { status: r.status, finalUrl: r.finalUrl, title, body: docsContent(r.body), truncated: r.truncated };
}

/**
 * POST /editorial/link-check — KAN-133: the draft check in seo-agent (lab_verify.py `_check_links`) sends the URLs of a
 * draft; each is checked with a HEAD request (or a GET whose body is not read) through the guarded public fetcher
 * (broken-links.ts checkDraftLinks). The lab sandbox never fetches them: its egress stays shut.
 */
export async function draftLinkCheck(body: unknown) {
  const b = parse(z.object({ urls: z.array(z.string().min(1).max(2000)).max(2000), runId: z.string().min(1).max(80).optional() }), body);
  const { checkDraftLinks } = await import("../seo-intel/broken-links");
  const s = await getSeoSettings();
  const results = await checkDraftLinks(await getDb(), b.urls, s);
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.status] = (counts[r.status] ?? 0) + 1;
  log.info("draft link check", { operation: "draft_link_check", runId: b.runId, urls: results.length, ...counts });
  return { results, settings: { timeoutMs: s.crawler.timeoutMs, maxRedirects: s.crawler.maxRedirects, concurrency: s.links.check.draftConcurrency } };
}

/**
 * POST /weekly/candidates — weekly_recommendations' prepare step: freshness (queue a Search Console sync when the
 * data is stale), v1 rules + scoring, then the top N published articles with eligible recommendations and **no open
 * draft**, each with a draft reserved for its graph run.
 */
export async function weeklyCandidates(body: unknown, now = new Date()) {
  const b = parse(z.object({ limit: z.number().int().min(1).max(50).default(10) }), body);
  const db = await getDb();
  const s = await getSeoSettings();
  const [last] = rowsOf<{ at: string | null }>(await db.execute(sql`select max(finished_at)::text as at from seo_sync_jobs where job_type = 'gsc_sync' and status in ('succeeded', 'partial')`));
  const fresh = Boolean(last?.at && now.getTime() - new Date(last.at).getTime() < 3 * 86_400_000);
  // Through gsc_sync_flow while the agent is on (D-170): it is the agent asking, so the sync is a run of its own.
  if (!fresh) {
    const key = `seo:gsc_sync:agent:${now.toISOString().slice(0, 10)}`;
    await (await import("../seo-intel/job-flows")).startSeoJob({ type: "gsc_sync", trigger: "schedule", actor: "weekly_recommendations_flow" }, { dedupeKey: key, idempotencyKey: key });
  }
  const recs = await generateRecommendations({ llm: false, now });
  const candidates = rowsOf<{ article_id: string }>(
    await db.execute(sql`
      select r.article_id from seo_recommendations r join post p on p.id = r.article_id
      where r.review_status in ('pending', 'approved') and r.implementation_status <> 'done' and p.status = 'published' and p.deleted_at is null
        and (r.origin <> 'crew' or r.review_status = 'approved')
        and not exists (select 1 from seo_drafts d where d.article_id = r.article_id and d.status in ('generating', 'ready_for_review', 'generation_failed', 'scheduled', 'publishing'))
      group by r.article_id order by max(r.priority_score) desc limit ${b.limit * 3}`),
  );
  const items: { articleId: string; draftId: string; recommendationIds: string[] }[] = [];
  for (const { article_id } of candidates) {
    if (items.length >= b.limit) break;
    const base = await loadBase(db, article_id);
    const eligible = await eligibleRecommendations(db, s, article_id, base.collection);
    if (!eligible.length) continue;
    const d = await reserveDraft(db, article_id, base, "weekly", { threadManaged: true });
    if (d.status !== "generating" || d.thread_id !== d.id) continue; // someone else got there first
    items.push({ articleId: article_id, draftId: d.id, recommendationIds: eligible.map((r) => r.id) });
  }
  return { items, fresh, recommendations: { created: recs.created, refreshed: recs.refreshed } };
}

/** POST /articles/{id}/links — merge planner links (fed with semantic scores) into the article's open draft. */
export async function planArticleLinks(articleId: string, body: unknown) {
  uuid(articleId, "article id");
  const b = parse(z.object({ candidates: z.array(z.object({ path: z.string().max(300), score: z.number().min(0).max(2) })).max(50) }), body);
  const db = await getDb();
  const s = await getSeoSettings();
  if (!s.links.enabled) return { added: 0, reason: "Internal linking is off (Settings → Links)." };
  const base = await loadBase(db, articleId);
  if (base.status !== "published") return { added: 0, reason: "Article is not published." };
  let d = await openDraft(db, articleId);
  if (d && !["ready_for_review", "generating"].includes(d.status)) return { added: 0, reason: `Open draft is ${d.status}.` };
  if (d && d.changes.some((c) => c.type === "internal_link")) return { added: 0, reason: "The open draft already has link changes." };
  const semantic = new Map(b.candidates.map((c) => [c.path, c.score]));
  const keep = d ? d.changes : [];
  const links = await linkChangesFor(db, s, base, articleId, [], keep.length + 1, semantic);
  if (!links.length) return { added: 0, reason: "No link passes the limits." };
  d ??= await reserveDraft(db, articleId, base, "links");
  const all = renumber([...keep, ...links]);
  const v = validateChangeSet(d.base_snapshot, all, await validationContext(db, s, articleId, ["internal_links"]), diffWords);
  if (v.errors.length) {
    log.warn("seo agent link plan invalid", { operation: "seo_agent_links", outcome: "invalid" });
    return { added: 0, reason: v.errors.slice(0, 3).join("; ") };
  }
  await db.execute(sql`
    update seo_drafts set status = 'ready_for_review', changes = ${JSON.stringify(all)}::jsonb, flags = ${JSON.stringify(v.flags.filter((f) => !f.changeId))}::jsonb,
      summary = coalesce(summary, 'Internal link suggestions.'), categories = array(select distinct unnest(categories || '{internal_links}'::text[])), updated_at = now()
    where id = ${d.id}`);
  return { added: links.length, draftId: d.id };
}

/** The most of a current draft handed to the crew to improve (≈ 15k tokens). */
export const CURRENT_DRAFT_CHARS = 60_000;

/**
 * GET /calendar/{id}/brief — the content-gap idea the crew writes up (and its CMS draft post). When that post already
 * holds a written draft (not the generated outline), `currentDraft` is its body: the run is an Improve, and the crew
 * revises it instead of starting over when the run has feedback (draft_topic_flow, D-197).
 */
export async function calendarBrief(calendarId: string) {
  uuid(calendarId, "calendar id");
  const db = await getDb();
  const [item] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      select c.id, c.title, c.kind, c.category, c.brief, c.post_id, c.status, c.owner_id, p.body as post_body, p.status as post_status,
        (select t.signals from seo_topic_candidates t where t.calendar_id = c.id limit 1) as topic_signals
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`),
  );
  if (!item) throw new CallbackError("Calendar item not found.", 404, "not_found");
  const brief = (typeof item.brief === "string" ? JSON.parse(item.brief) : item.brief ?? {}) as Record<string, unknown>;
  const body = String(item.post_body ?? "");
  const written = ["draft", "review"].includes(String(item.post_status ?? "")) && body.trim() !== "" && !isOutline(body);
  // No intent on the item (ML query clusters, ideas added by hand): the intent model's, for the crew's skills (D-96).
  if (!brief.intent && Array.isArray(brief.supportingQueries)) {
    const ml = await mlIntentFor(db, brief.supportingQueries.map(String));
    if (ml) Object.assign(brief, { intent: ml.intent, intentSource: ml.label });
  }
  // The research gate's minimums (D-152), the researcher's output limit (D-189), web search (D-191) and the source
  // credibility minimum and weights (KAN-172), never the stored brief's.
  const researchRules = await (await import("../editorial/research"))
    .getResearchSettings()
    .then(({ minSources, minSourcesNews, researcherMaxTokens, webSearch, minCredibility, credibilityWeights }) => ({ minSources, minSourcesNews, researcherMaxTokens, webSearch, minCredibility, credibilityWeights }))
    .catch(() => ({ minSources: null, minSourcesNews: null, researcherMaxTokens: null, webSearch: false, minCredibility: null, credibilityWeights: null }));
  // D-280 (KAN-118): a person's title is kept as written; draft_topic_flow may not reword it (titleFixed).
  const signals = (typeof item.topic_signals === "string" ? JSON.parse(item.topic_signals) : item.topic_signals ?? null) as Record<string, unknown> | null;
  // Stored brief keys never replace the server-side ones (style guide, examples, current draft).
  // D-284: the item's source by the Calendar's one rule (D-283), for the drafting flows' source:<…> skill tag.
  const calendarSource = sourceOf({ brief, kind: item.kind });
  // KAN-168 (D-388): the author's expertise, writing preferences and the approved experiences relevant to this item, the
  // only first-hand material besides the author's notes the writer may state in the first person.
  const author = await authorContextFor(db, { ownerId: (item.owner_id as string | null) ?? null, articleText: articleTopicText({ title: item.title, category: item.category, brief }) });
  const authorProfile = { expertise: author.expertise, writingPreferences: author.writingPreferences };
  // Phase 38 (KAN-217, D-434): the evidence of the Lab experiment linked to this item, the only source of its measured
  // figures. null when no experiment is linked; draft_topic_flow writes nothing while it is `blocked`.
  const labExperiment = await (await import("../lab-experiments/article/evidence")).experimentEvidenceForCalendar(calendarId, { db });
  return { ...brief, researchRules, labExperiment, calendarSource, id: calendarId, postId: item.post_id ?? null, title: String(item.title), titleFixed: personsCalendarTitle(brief, signals), kind: String(item.kind), category: item.category ?? null, authorProfile, approvedExperiences: author.experiences.map(experienceForWriter), styleGuide: siteStyleGuide(), examples: await exampleArticles(db, (item.category as string | null) ?? null), currentDraft: written ? body.slice(0, CURRENT_DRAFT_CHARS) : null };
}

/** Each example article is cut to this many characters (two examples ≈ 7k tokens for the writer). */
const EXAMPLE_CHARS = 12_000;

/**
 * Up to two published blog articles the writer reads for voice, depth and structure: the newest in the item's
 * category first, then the newest overall. Members-only and noindex articles are left out. Only the form is used; the
 * crew is told not to take facts from them.
 */
async function exampleArticles(db: Db, category: string | null) {
  const rows = rowsOf<{ title: string; path: string; body: string }>(
    await db.execute(sql`
      select title, '/' || collection || '/' || slug as path, body from post
      where status = 'published' and deleted_at is null and collection = 'blog' and members_only = false and noindex = false and length(body) >= 3000
      order by (category = ${category ?? ""}) desc, published_at desc nulls last limit 2`),
  );
  return rows.map((r) => ({ title: r.title, path: r.path, body: r.body.slice(0, EXAMPLE_CHARS) }));
}

/** Exported for tests and the route table. */
export const _internal = { normalize, blocksOf };
