import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordEditorialImage } from "../metrics";
import { sectionsOf, type SectionTarget } from "../media-gen/plan";
import type { Actor } from "../posts";
import { CallbackError } from "../seo-agent/callbacks";
import { GIT_DRAFT_KIND } from "./git-import";
import { chooseSections, getImagesSettings, type ImagesSettings } from "./images";
import { automationActor } from "./pipeline";

/**
 * The images of a draft written by draft_topic_flow (D-179), made by add_images_to_draft_flow and recorded one row per
 * image in seo_draft_images. The existing image infrastructure does the work; this module only plans, follows and
 * records it:
 * - featured image: the editor's one-click cover (lib/media-gen/simple.ts, D-146/D-147), 16:9, when the post has none;
 * - technical diagrams: since D-209 a draw.io file the Visual crew writes from a section's own words; the site checks it
 *   (structure, safety, the subset it draws, every label in the article), keeps it as a .drawio file in the media library
 *   and draws the image from it (`diagram_source.format = "drawio"`); a person can download it, edit it in diagrams.net
 *   and upload it again (replaceDiagramFromDrawio). When the crew's file fails the checks, the infographic spec the crew
 *   then drafts is drawn instead (D-141/D-142, `format: "infographic-spec"`), with a flag saying so. Rows made before
 *   D-209 keep their infographic spec;
 * - supporting illustrations: an image model's picture of one section (3:2), the editor's article image;
 * - inline images already in the body (a lab capture, a person's upload) are recorded as they are.
 * How many diagrams and illustrations: the owner's numbers in Editorial → Editorial Settings → Writing → Images → Images (empty = none).
 * Alt text, title, caption and description come from the media library row, which the Visual crew's librarian writes
 * by looking at the finished image (an infographic's from its drawn words), so they describe the actual image.
 * Nothing here publishes or schedules: the pipeline's checks and the owner's policy still decide.
 */

export const ASSET_TYPES = ["featured_image", "technical_diagram", "supporting_illustration", "inline_image"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];
export const IMAGE_STATUSES = ["requested", "generated", "inserted", "failed"] as const;
export type ImageStatus = (typeof IMAGE_STATUSES)[number];

export type DraftImage = {
  id: string;
  calendarId: string;
  postId: string;
  draftId: string;
  runId: string | null;
  assetType: AssetType;
  placement: "featured" | "inline";
  position: number;
  section: SectionTarget | null;
  status: ImageStatus;
  jobId: string | null;
  mediaId: string | null;
  src: string | null;
  filename: string | null;
  alt: string | null;
  title: string | null;
  caption: string | null;
  description: string | null;
  credit: string | null;
  mime: string | null;
  width: number | null;
  height: number | null;
  bytes: number | null;
  diagramSource: Record<string, unknown> | null;
  generation: Record<string, unknown>;
  altIssues: string[];
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * A row without a job (the owner's limit on generations at once refused it, or the planner stopped between the two
 * writes) is asked for again by the next settle once it has been left alone this long: a pause between requests so
 * two settles (the flow's and the tick's) never request the same image twice. Not a limit on anything.
 */
const REQUEST_AGAIN_MS = 30_000;
/** Alt text longer than this is a description, not alt text (screen readers read all of it). */
export const ALT_MAX = 150;

/**
 * What is wrong with an image's alt text (pure). It must say what the image shows, briefly, without stuffing the
 * article's keywords: a keyword repeated, three or more of them, or a comma list of terms, is keyword stuffing.
 */
export function altTextIssues(alt: string | null | undefined, keywords: readonly string[] = []): string[] {
  const a = (alt ?? "").replace(/\s+/g, " ").trim();
  if (!a) return ["The image has no alt text."];
  const issues: string[] = [];
  if (a.length > ALT_MAX) issues.push(`The alt text is ${a.length} characters; keep it under ${ALT_MAX} and put the rest in the caption or description.`);
  if (/^(an? )?(image|picture|photo|graphic|illustration) (of|showing)\b/i.test(a)) issues.push('The alt text starts with "image of": say what it shows instead.');
  const low = a.toLowerCase();
  const kws = [...new Set(keywords.map((k) => k.toLowerCase().trim()).filter((k) => k.length > 2))];
  const repeated = kws.filter((k) => low.split(k).length - 1 > 1);
  if (repeated.length) issues.push(`Keyword stuffing: "${repeated[0]}" appears more than once in the alt text.`);
  const used = kws.filter((k) => low.includes(k));
  if (used.length >= 3) issues.push(`Keyword stuffing: the alt text lists ${used.length} of the article's keywords.`);
  if ((a.match(/,/g) ?? []).length >= 4 && !/\b(is|are|shows?|with|and then|from|to)\b/i.test(a)) issues.push("The alt text is a list of terms, not a description of the image.");
  return issues;
}

export type PlannedImage = { assetType: AssetType; placement: "featured" | "inline"; position: number; section: SectionTarget | null; src?: string };

const MEDIA_IMG = /!\[([^\]]*)\]\((\/media\/([0-9a-f-]{36})\/[^)\s]+)\)/g;

const FENCE_LINE = /^\s*(```|~~~)/;
const HEADING_LINE = /^(#{2,6})\s+\S/; // = HEADING in media-gen/plan.ts: an H1 line is not a section

/**
 * Images already in a body that come from the media library, with the section each sits in (null: before the first
 * heading). Read from the raw lines, since a section's text (sectionsOf) has its images taken out; the sections are
 * split at the same top heading level as sectionsOf, and images inside code fences are not images.
 */
export function bodyImages(body: string): { src: string; mediaId: string; section: SectionTarget | null }[] {
  const sections = sectionsOf(body);
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let fenced = false;
  const levels = lines.map((l) => {
    if (FENCE_LINE.test(l)) {
      fenced = !fenced;
      return null;
    }
    return fenced ? null : (HEADING_LINE.exec(l)?.[1]!.length ?? null);
  });
  const top = Math.min(7, ...levels.filter((n): n is number => n !== null));
  const out: { src: string; mediaId: string; section: SectionTarget | null }[] = [];
  let index = 0;
  fenced = false;
  lines.forEach((l, i) => {
    if (FENCE_LINE.test(l)) fenced = !fenced;
    if (levels[i] === top) {
      index += 1;
      return;
    }
    if (fenced) return;
    const s = sections[index];
    for (const m of l.matchAll(MEDIA_IMG)) out.push({ src: m[2]!, mediaId: m[3]!, section: s && s.level > 0 ? { heading: s.heading, level: s.level, ordinal: s.ordinal, index: s.index } : null });
  });
  return out;
}

/**
 * The plan (pure): the cover first (position 0) when the post has none, else the existing cover recorded; then the
 * body's own images and the new diagrams and illustrations in the order of their sections. Never two new images in
 * one section (chooseSections), and none in a section that already has one.
 */
export function planImages(body: string, settings: ImagesSettings, coverSrc: string | null, opts: { onlyWhenNone?: boolean; newCover?: boolean } = {}): PlannedImage[] {
  // D-228: `newCover` (a Git article) always gets a generated cover, even when its file names one.
  const plan: PlannedImage[] = [{ assetType: "featured_image", placement: "featured", position: 0, section: null, ...(coverSrc && !opts.newCover ? { src: coverSrc } : {}) }];
  // D-228: an article pushed from Git that brings any image of its own gets no new diagrams or illustrations (only a
  // cover when it has none); one with no images gets them as every other article does.
  const own = bodyImages(body);
  const chosen = opts.onlyWhenNone && own.length > 0 ? { infographic: [], article: [] } : chooseSections(body, settings);
  const inline: (Omit<PlannedImage, "position"> & { order: number })[] = [
    ...own.map((i, n) => ({ assetType: "inline_image" as const, placement: "inline" as const, section: i.section, src: i.src, order: (i.section?.index ?? 0) * 1000 + n })),
    ...chosen.infographic.map((t) => ({ assetType: "technical_diagram" as const, placement: "inline" as const, section: t, order: t.index * 1000 + 500 })),
    ...chosen.article.map((t) => ({ assetType: "supporting_illustration" as const, placement: "inline" as const, section: t, order: t.index * 1000 + 500 })),
  ].sort((a, b) => a.order - b.order);
  inline.forEach((i, n) => plan.push({ assetType: i.assetType, placement: i.placement, section: i.section, ...(i.src ? { src: i.src } : {}), position: n + 1 }));
  return plan;
}

type Row = Record<string, unknown>;
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" ? (v as Record<string, unknown>) : typeof v === "string" ? (JSON.parse(v) as Record<string, unknown>) : null);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v ?? ""));

function toImage(r: Row): DraftImage {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    id: String(r.id),
    calendarId: String(r.calendar_id),
    postId: String(r.post_id),
    draftId: String(r.draft_id),
    runId: r.run_id ? String(r.run_id) : null,
    assetType: r.asset_type as AssetType,
    placement: r.placement as "featured" | "inline",
    position: Number(r.position),
    section: obj(r.section) as SectionTarget | null,
    status: r.status as ImageStatus,
    jobId: r.job_id ? String(r.job_id) : null,
    mediaId: r.media_id ? String(r.media_id) : null,
    src: (r.src as string | null) ?? null,
    filename: (r.filename as string | null) ?? null,
    alt: (r.alt as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    caption: (r.caption as string | null) ?? null,
    description: (r.description as string | null) ?? null,
    credit: (r.credit as string | null) ?? null,
    mime: (r.mime as string | null) ?? null,
    width: num(r.width),
    height: num(r.height),
    bytes: num(r.bytes),
    diagramSource: obj(r.diagram_source),
    generation: obj(r.generation) ?? {},
    altIssues: (Array.isArray(r.alt_issues) ? r.alt_issues : (JSON.parse(String(r.alt_issues ?? "[]")) as unknown[])).map(String),
    note: (r.note as string | null) ?? null,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

export async function listDraftImages(calendarId: string, draftId?: string | null, db?: Db): Promise<DraftImage[]> {
  db ??= await getDb();
  const rows = draftId
    ? await db.execute(sql`select * from seo_draft_images where calendar_id = ${calendarId} and draft_id = ${draftId} order by position`)
    : await db.execute(sql`select * from seo_draft_images where draft_id = (select draft_id from seo_draft_images where calendar_id = ${calendarId} order by created_at desc limit 1) order by position`);
  return rowsOf<Row>(rows).map(toImage);
}

type Item = { id: string; post_id: string; owner_id: string | null; author_id: string; title: string; description: string; body: string; category: string; tags: string[]; featured_image: { src?: string } | null; draft_id: string; draft_kind?: string; document: Record<string, unknown> | null };

/** The item, its post and the draft the images belong to (the given one, else its latest research-path draft). */
async function itemFor(db: Db, calendarId: string, draftId: string | null): Promise<Item> {
  const [r] = rowsOf<Item>(
    await db.execute(sql`
      select c.id, c.post_id, c.owner_id, p.author_id, p.title, p.description, p.body, p.category, p.tags, p.featured_image, d.id as draft_id, d.document, d.kind as draft_kind
      from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null
      join lateral (select id, document, kind from seo_drafts where calendar_id = c.id and kind in ('new_article', ${GIT_DRAFT_KIND}) and (${draftId}::uuid is null or id = ${draftId}::uuid) order by created_at desc limit 1) d on true
      where c.id = ${calendarId}`),
  );
  if (!r) throw new CallbackError("No calendar item with a drafted post and draft.", 404, "not_found");
  return { ...r, featured_image: obj(r.featured_image) as Item["featured_image"], document: obj(r.document), tags: Array.isArray(r.tags) ? r.tags : [] };
}

const keywordsOf = (doc: Record<string, unknown> | null) => [doc?.focus_keyword, ...(Array.isArray(doc?.secondary_keywords) ? (doc.secondary_keywords as unknown[]) : [])].filter((k): k is string => typeof k === "string" && k.trim().length > 0);

const mediaIdOf = (src: string | null | undefined) => /^\/media\/([0-9a-f-]{36})\//.exec(src ?? "")?.[1] ?? null;

/** Fill a row's metadata from its media library image (and the generation that made it, if any). */
async function record(db: Db, rowId: string, mediaId: string, extra: { status: ImageStatus; jobId?: string | null; diagramSource?: unknown; credit?: string; note?: string | null }, keywords: string[]) {
  const [m] = rowsOf<{ id: string; filename: string; alt: string; title: string; caption: string; description: string; content_type: string; width: number | null; height: number | null; size_bytes: number; ai_generated: boolean }>(
    await db.execute(sql`select id, filename, alt, title, caption, description, content_type, width, height, size_bytes, ai_generated from media where id = ${mediaId}`),
  );
  if (!m) return false;
  const [g] = extra.jobId
    ? rowsOf<{ model: string | null; prompt: string | null; details: unknown; review: unknown; image_size: string | null; aspect_ratio: string | null; job_prompt: string; final_prompt: string | null; backend: unknown; run_id: string | null; purpose: string; flow: string | null; completed_at: string | null }>(
        await db.execute(sql`
          select g.model, g.prompt, g.details, g.review, g.image_size, g.aspect_ratio, j.prompt as job_prompt, j.final_prompt, j.backend, j.run_id, j.purpose, j.flow, j.completed_at::text
          from media_generation_job j left join image_generation g on g.job_id = j.id and g.media_id = ${mediaId} where j.id = ${extra.jobId} limit 1`),
      )
    : [];
  const generation = g
    ? { jobId: extra.jobId, flow: g.flow, flowRunId: g.run_id, purpose: g.purpose, model: g.model ?? (obj(g.backend)?.model as string | undefined) ?? null, backend: obj(g.backend), prompt: g.prompt ?? g.final_prompt ?? g.job_prompt, size: g.image_size, aspectRatio: g.aspect_ratio, details: obj(g.details), review: obj(g.review), completedAt: g.completed_at }
    : {};
  const { mediaSrc } = await import("../media");
  const credit = extra.credit ?? (m.ai_generated ? `AI-generated${g?.model ? ` (${g.model})` : ""}` : "Media library");
  await db.execute(sql`
    update seo_draft_images set status = ${extra.status}, media_id = ${m.id}, src = ${mediaSrc(m)}, filename = ${m.filename}, alt = ${m.alt}, title = ${m.title}, caption = ${m.caption}, description = ${m.description},
      mime = ${m.content_type}, width = ${m.width}, height = ${m.height}, bytes = ${m.size_bytes}, credit = ${credit}, generation = ${JSON.stringify(generation)}::jsonb,
      diagram_source = coalesce(${extra.diagramSource === undefined ? null : JSON.stringify(extra.diagramSource)}::jsonb, diagram_source), alt_issues = ${JSON.stringify(altTextIssues(m.alt, keywords))}::jsonb,
      note = ${extra.note ?? null}, updated_at = now()
    where id = ${rowId}`);
  return true;
}

/**
 * Plan the images of a draft and start their jobs (add_images_to_draft_flow's first step; the editorial tick calls it
 * too when that flow ended without planning). Idempotent: a draft that already has rows gets them back, nothing new.
 */
export async function planDraftImages(calendarId: string, opts: { draftId?: string | null; runId?: string | null; db?: Db; start?: boolean } = {}) {
  const db = opts.db ?? (await getDb());
  const item = await itemFor(db, calendarId, opts.draftId ?? null);
  const existing = await listDraftImages(calendarId, item.draft_id, db);
  if (existing.length) return { draftId: item.draft_id, planned: false, held: false, images: existing };
  // D-184 pause with "also stop writing and images": nothing is planned now; the editorial tick plans after Resume.
  if (opts.start === false) return { draftId: item.draft_id, planned: false, held: true, images: [] as DraftImage[] };
  const settings = await getImagesSettings(db);
  const plan = planImages(item.body, settings, item.featured_image?.src ?? null, { onlyWhenNone: item.draft_kind === GIT_DRAFT_KIND, newCover: item.draft_kind === GIT_DRAFT_KIND });
  // Rows first, under a lock on the item: a second planner at the same moment finds them and starts nothing.
  const inserted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`draft-images:${item.draft_id}`}))`);
    const [any] = rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from seo_draft_images where draft_id = ${item.draft_id}`));
    if (Number(any?.n ?? 0) > 0) return [];
    const out: { id: string; p: PlannedImage }[] = [];
    for (const p of plan) {
      const status: ImageStatus = p.src ? "inserted" : "requested";
      const [r] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into seo_draft_images (calendar_id, post_id, draft_id, run_id, asset_type, placement, position, section, status, src)
          values (${calendarId}, ${item.post_id}, ${item.draft_id}, ${opts.runId ?? null}, ${p.assetType}, ${p.placement}, ${p.position}, ${p.section ? JSON.stringify(p.section) : null}::jsonb, ${status}, ${p.src ?? null})
          on conflict (draft_id, position) do nothing returning id`),
      );
      if (r) out.push({ id: r.id, p });
    }
    return out;
  });
  if (!inserted.length) return { draftId: item.draft_id, planned: false, held: false, images: await listDraftImages(calendarId, item.draft_id, db) };
  const actor = await automationActor(db, [item.owner_id, item.author_id]);
  const keywords = keywordsOf(item.document);
  for (const { id, p } of inserted) {
    if (p.src) {
      const mediaId = mediaIdOf(p.src);
      if (!mediaId || !(await record(db, id, mediaId, { status: "inserted" }, keywords))) await db.execute(sql`update seo_draft_images set note = ${"Not from the media library: no metadata to record."}, updated_at = now() where id = ${id}`);
      continue;
    }
    await requestImage(db, item, id, p.assetType, p.section, actor);
  }
  log.info("draft images planned", { operation: "draft_images", outcome: `${inserted.length} planned` });
  return { draftId: item.draft_id, planned: true, held: false, images: await listDraftImages(calendarId, item.draft_id, db) };
}

/**
 * Start the job that makes one planned image, through the same requests as the editor's Generate buttons. "waiting":
 * the owner's limit on generations running at once (Media → Image generation limits) refused it for now; the row stays
 * requested and the next settle asks again, so the images are made one after another instead of failing.
 */
async function requestImage(db: Db, item: Item, rowId: string, assetType: AssetType, section: SectionTarget | null, actor: Actor): Promise<"requested" | "waiting" | "failed"> {
  const [{ createJob }, { defaultPrompt, inlinePrompt, simpleRequest }, { createInfographicJob }] = await Promise.all([import("../media-gen/jobs"), import("../media-gen/simple"), import("../infographics/jobs")]);
  const sectionText = (t: SectionTarget) => {
    const s = sectionsOf(item.body).find((x) => x.level === t.level && x.heading === t.heading && x.ordinal === t.ordinal) ?? sectionsOf(item.body)[t.index];
    return s ? `${s.heading}\n\n${s.text}` : "";
  };
  try {
    let jobId: string;
    if (assetType === "featured_image") {
      jobId = (await createJob({ kind: "person", actor }, simpleRequest(defaultPrompt(item.title, item.description, [item.category, ...item.tags.slice(0, 3)]), null, { purpose: "featured", postId: item.post_id }))).job.id;
    } else if (assetType === "technical_diagram") {
      jobId = (await createInfographicJob(actor, { title: item.title, summary: item.description, body: sectionText(section!), focus: section!.heading, format: "drawio" })).job.id;
    } else {
      jobId = (await createJob({ kind: "person", actor }, simpleRequest(inlinePrompt(item.title, sectionText(section!)), null, { purpose: "illustration", postId: item.post_id }))).job.id;
    }
    await db.execute(sql`update seo_draft_images set status = 'requested', job_id = ${jobId}, note = null, updated_at = now() where id = ${rowId}`);
    recordEditorialImage(assetType === "technical_diagram" ? "infographic" : "article", "requested");
    return "requested";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if ((err as { status?: number }).status === 409) {
      await db.execute(sql`update seo_draft_images set status = 'requested', job_id = null, note = ${`Waiting to start: ${message}`.slice(0, 500)}, updated_at = now() where id = ${rowId}`);
      return "waiting";
    }
    await db.execute(sql`update seo_draft_images set status = 'failed', note = ${`Not requested: ${message}`.slice(0, 500)}, updated_at = now() where id = ${rowId}`);
    return "failed";
  }
}

/**
 * Ask again for the images of a draft that were not made (the calendar's "Retry images"): each failed row gets a new
 * job; the cover only when the post still has none. Rows already in the draft are left alone.
 */
export async function retryDraftImages(calendarId: string, opts: { draftId?: string | null; db?: Db; actor?: Actor } = {}) {
  const db = opts.db ?? (await getDb());
  const item = await itemFor(db, calendarId, opts.draftId ?? null);
  const actor = opts.actor ?? (await automationActor(db, [item.owner_id, item.author_id]));
  let requested = 0;
  for (const img of await listDraftImages(calendarId, item.draft_id, db)) {
    if (img.status !== "failed" || img.assetType === "inline_image") continue;
    if (img.assetType === "featured_image" && item.featured_image && item.draft_kind !== GIT_DRAFT_KIND) continue;
    if (img.assetType !== "featured_image" && !img.section) continue;
    if ((await requestImage(db, item, img.id, img.assetType, img.section, actor)) !== "failed") requested++;
  }
  return { draftId: item.draft_id, requested };
}

const DRAWIO_CREDIT = "Drawn by the site from the Visual crew's draw.io file (labels from the article's own text); not drawn by an image model";

/** The note and flag when the crew's draw.io file failed the checks and its infographic spec was drawn instead (D-209). */
export function drawioFallbackNote(problems: string[]): string {
  const shown = problems.slice(0, 3).map((p) => p.replace(/\.$/, "")).join("; ");
  return `The Visual crew's draw.io file failed the checks (${shown}${problems.length > 3 ? `; ${problems.length - 3} more` : ""}), so the diagram was drawn from its infographic spec instead and has no .drawio file.`.slice(0, 500);
}

/** Add a note to the draft's flags once (the review page's "Needs a human check"). */
async function flagDraft(db: Db, draftId: string, flag: { code: string; severity: "warning" | "error"; message: string }) {
  await db.execute(sql`
    update seo_drafts set flags = coalesce(flags, '[]'::jsonb) || ${JSON.stringify([flag])}::jsonb, updated_at = now()
    where id = ${draftId} and not coalesce(flags, '[]'::jsonb) @> ${JSON.stringify([{ code: flag.code, message: flag.message }])}::jsonb`);
}

const imageMarkdown = (alt: string, src: string) => `![${alt.replace(/[[\]\n]/g, " ").trim()}](${src})`;

/** Put a stored image at the end of its section in the post (a draft): false when the section is gone. */
async function insertImage(db: Db, postId: string, target: SectionTarget, alt: string, src: string, actor: Actor): Promise<boolean> {
  const { insertAtSectionEnd } = await import("../media-gen/plan");
  const { updatePost } = await import("../posts");
  const [post] = rowsOf<{ body: string; version: number; status: string }>(await db.execute(sql`select body, version, status from post where id = ${postId} and deleted_at is null`));
  if (!post || !["draft", "review"].includes(post.status)) return false;
  if (post.body.includes(src)) return true;
  const next = insertAtSectionEnd(post.body, target, imageMarkdown(alt, src));
  if (!next) return false;
  await updatePost(actor, postId, { body: next }, { baseVersion: Number(post.version), reason: "ai-image", incompleteDrafts: true, notifySearchEngines: false });
  return true;
}

/** Make a stored image the cover of a post (a draft) that has none: false when the post has one or is not a draft. */
async function setCover(db: Db, postId: string, mediaId: string, actor: Actor, opts: { replace?: boolean } = {}): Promise<boolean> {
  const { mediaSrc } = await import("../media");
  const { updatePost } = await import("../posts");
  const [m] = rowsOf<{ id: string; filename: string; alt: string; width: number | null; height: number | null }>(await db.execute(sql`select id, filename, alt, width, height from media where id = ${mediaId}`));
  const [post] = rowsOf<{ version: number; status: string; featured_image: unknown }>(await db.execute(sql`select version, status, featured_image from post where id = ${postId} and deleted_at is null`));
  if (!m || !post || (post.featured_image && !opts.replace) || !["draft", "review"].includes(post.status) || !m.width || !m.height) return false;
  await updatePost(actor, postId, { featuredImage: { src: mediaSrc(m), alt: m.alt, width: m.width, height: m.height } }, { baseVersion: Number(post.version), reason: "ai-image", incompleteDrafts: true, notifySearchEngines: false });
  return true;
}

/**
 * Follow the draft's image jobs: record each finished image, put it in place (the cover is set on the post by the job
 * itself), mark failures with the reason. A post edited at the same moment is tried again on the next call. Returns the
 * rows and how many are still being made. `start: false` (D-184 pause): images waiting to start are not asked for again
 * (`waiting` counts them); what finishes is still recorded and placed.
 */
export async function settleDraftImages(calendarId: string, opts: { draftId?: string | null; db?: Db; start?: boolean } = {}) {
  const db = opts.db ?? (await getDb());
  const start = opts.start ?? true;
  const item = await itemFor(db, calendarId, opts.draftId ?? null);
  const keywords = keywordsOf(item.document);
  // D-228: a Git article's generated cover replaces the one its file names.
  const git = item.draft_kind === GIT_DRAFT_KIND;
  let actorCache: Actor | null = null;
  const actor = async () => (actorCache ??= await automationActor(db, [item.owner_id, item.author_id]));
  for (const img of await listDraftImages(calendarId, item.draft_id, db)) {
    if (img.status === "inserted" || img.status === "failed") continue;
    const fail = async (note: string) => {
      await db.execute(sql`update seo_draft_images set status = 'failed', note = ${note.slice(0, 500)}, updated_at = now() where id = ${img.id}`);
      recordEditorialImage(img.assetType === "technical_diagram" ? "infographic" : "article", "failed");
    };
    try {
      if (img.status === "generated" && img.mediaId && img.src) {
        // Made and stored, but not yet in place (the post was being edited): place it now.
        if (img.assetType === "featured_image") {
          const [p] = rowsOf<{ featured_image: { src?: string } | null }>(await db.execute(sql`select featured_image from post where id = ${item.post_id}`));
          const current = obj(p?.featured_image)?.src as string | undefined;
          const placed = git ? mediaIdOf(current) === img.mediaId || (await setCover(db, item.post_id, img.mediaId, await actor(), { replace: true })) : Boolean(current) || (await setCover(db, item.post_id, img.mediaId, await actor()));
          if (placed) await db.execute(sql`update seo_draft_images set status = 'inserted', updated_at = now() where id = ${img.id}`);
          continue;
        }
        if (await insertImage(db, item.post_id, img.section!, img.alt ?? "", img.src, await actor())) await db.execute(sql`update seo_draft_images set status = 'inserted', note = null, updated_at = now() where id = ${img.id}`);
        else await fail("Its section is no longer in the draft.");
        continue;
      }
      if (!img.jobId) {
        // Waiting for the owner's limit on generations at once, or never requested: ask again, once per pause.
        if (img.assetType === "featured_image" && item.featured_image?.src && !git) {
          const mediaId = mediaIdOf(item.featured_image.src);
          if (!mediaId || !(await record(db, img.id, mediaId, { status: "inserted", note: "The post got a cover before this one was made." }, keywords))) await db.execute(sql`update seo_draft_images set status = 'inserted', note = ${"The post got a cover before this one was made."}, updated_at = now() where id = ${img.id}`);
          continue;
        }
        if (!start) continue;
        const [claimed] = rowsOf<{ id: string }>(await db.execute(sql`update seo_draft_images set updated_at = now() where id = ${img.id} and job_id is null and updated_at < now() - make_interval(secs => ${REQUEST_AGAIN_MS / 1000}) returning id`));
        if (claimed && (img.assetType === "featured_image" || img.section)) await requestImage(db, item, img.id, img.assetType, img.section, await actor());
        continue;
      }
      const [job] = rowsOf<{ status: string; error_message: string | null; brief: Record<string, unknown> | null }>(await db.execute(sql`select status, error_message, brief from media_generation_job where id = ${img.jobId}`));
      if (!job) {
        await fail("The job no longer exists.");
        continue;
      }
      if (["failed", "cancelled"].includes(job.status)) {
        await fail(job.error_message ?? `The job was ${job.status}.`);
        continue;
      }
      if (job.status !== "completed") continue;
      if (img.assetType === "technical_diagram") {
        const brief = obj(job.brief) as { spec?: unknown; format?: string; drawio?: { xml?: string; title?: string; labels?: string[]; cells?: number }; drawioRefused?: string[] } | null;
        let saved: { mediaId: string; src: string; alt: string };
        if (brief?.format === "drawio" && typeof brief.drawio?.xml === "string") {
          // D-209: the crew's draw.io file (checked when the job completed) is stored and the image drawn from it.
          const { checkedModel, saveDrawioDiagram } = await import("../diagrams/service");
          const d = await saveDrawioDiagram(await actor(), { model: checkedModel(brief.drawio.xml), title: brief.drawio.title, context: `posts/${item.post_id}` });
          saved = d;
          await record(db, img.id, d.mediaId, { status: "generated", jobId: img.jobId, diagramSource: { format: "drawio", title: d.title, drawio: d.drawio, cells: d.cells, labels: brief.drawio.labels ?? [] }, credit: DRAWIO_CREDIT }, keywords);
        } else {
          const spec = brief?.spec;
          if (!spec) {
            await fail("The Visual crew's infographic draft is missing.");
            continue;
          }
          const refused = Array.isArray(brief?.drawioRefused) ? brief.drawioRefused.map(String) : [];
          const note = refused.length ? drawioFallbackNote(refused) : null;
          const { saveInfographic } = await import("../infographics/service");
          saved = await saveInfographic(await actor(), { spec, context: `posts/${item.post_id}` });
          await record(db, img.id, saved.mediaId, { status: "generated", jobId: img.jobId, diagramSource: { format: "infographic-spec", spec, ...(refused.length ? { drawioRefused: refused } : {}) }, credit: "Drawn by the site from the article's own text (infographic); not drawn by an image model", note }, keywords);
          if (note) await flagDraft(db, item.draft_id, { code: "diagram_drawio_refused", severity: "warning", message: `${img.section ? `Diagram for "${img.section.heading}": ` : ""}${note}` });
        }
        const ok = await insertImage(db, item.post_id, img.section!, saved.alt, saved.src, await actor());
        if (ok) await db.execute(sql`update seo_draft_images set status = 'inserted', updated_at = now() where id = ${img.id}`);
        else await fail("Its section is no longer in the draft.");
        if (ok) recordEditorialImage("infographic", "inserted");
        continue;
      }
      const [m] = rowsOf<{ id: string; alt: string }>(
        await db.execute(sql`select m.id, m.alt from image_generation g join media m on m.id = g.media_id where g.job_id = ${img.jobId} and m.status = 'ready' order by g.attempt desc, g.variant limit 1`),
      );
      if (!m) {
        await fail("The job kept no image.");
        continue;
      }
      if (img.assetType === "featured_image") {
        const [p] = rowsOf<{ featured_image: { src?: string } | null }>(await db.execute(sql`select featured_image from post where id = ${item.post_id}`));
        const cover = obj(p?.featured_image)?.src as string | undefined;
        const ours = mediaIdOf(cover) === m.id;
        // The job sets the cover itself on a post without one; if it did not (the post was saved at that moment), set it here.
        const placed = ours || (cover && !git) ? true : await setCover(db, item.post_id, m.id, await actor(), { replace: git });
        await record(db, img.id, m.id, { status: placed ? "inserted" : "generated", jobId: img.jobId, note: cover && !ours && !git ? "The post already had another cover when this one finished; this image stays in the media library." : null }, keywords);
        if (placed) recordEditorialImage("article", "inserted");
        continue;
      }
      if (!m.alt.trim()) {
        await record(db, img.id, m.id, { status: "failed", jobId: img.jobId, note: "The image has no alt text, so it was not put in the draft." }, keywords);
        recordEditorialImage("article", "failed");
        continue;
      }
      await record(db, img.id, m.id, { status: "generated", jobId: img.jobId }, keywords);
      const { mediaSrc } = await import("../media");
      const [mm] = rowsOf<{ id: string; filename: string }>(await db.execute(sql`select id, filename from media where id = ${m.id}`));
      if (await insertImage(db, item.post_id, img.section!, m.alt, mediaSrc(mm!), await actor())) {
        await db.execute(sql`update seo_draft_images set status = 'inserted', updated_at = now() where id = ${img.id}`);
        recordEditorialImage("article", "inserted");
      } else await fail("Its section is no longer in the draft.");
    } catch (err) {
      if ((err as { status?: number }).status === 409) continue; // the post was being edited: next call
      await fail(`${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const images = await listDraftImages(calendarId, item.draft_id, db);
  return {
    draftId: item.draft_id,
    images,
    pending: images.filter((i) => i.status === "requested" || i.status === "generated").length,
    /** Of those, the ones whose job has not started (the owner's limit on generations at once, or the pause). */
    waiting: images.filter((i) => i.status === "requested" && !i.jobId).length,
    inserted: images.filter((i) => i.status === "inserted").length,
    failed: images.filter((i) => i.status === "failed").length,
    held: !start,
  };
}

/**
 * A person's edited .drawio replaces a draft's diagram (D-209, the review page's upload): the file is checked like the
 * crew's (structure, safety, the subset the site draws), stored, drawn again, and the new image takes the old one's
 * place in the draft with the same alt text. Labels the section does not contain are returned as warnings, not refused:
 * the words are the editor's. Only while the post is a draft (or in review); a published post is edited in the editor.
 */
export async function replaceDiagramFromDrawio(actor: Actor, imageId: string, xml: string, opts: { db?: Db } = {}): Promise<{ image: DraftImage; warnings: string[] }> {
  const db = opts.db ?? (await getDb());
  if (!UUID.test(imageId)) throw new CallbackError("Diagram not found.", 404, "not_found");
  const [r] = rowsOf<Row>(await db.execute(sql`select * from seo_draft_images where id = ${imageId}`));
  if (!r || r.asset_type !== "technical_diagram") throw new CallbackError("Diagram not found.", 404, "not_found");
  const img = toImage(r);
  if (img.status !== "inserted" && img.status !== "generated") throw new CallbackError("This diagram is not in the draft yet: wait for it to be made, or retry the images.", 409, "conflict");
  const item = await itemFor(db, img.calendarId, img.draftId);
  const [post] = rowsOf<{ body: string; version: number; status: string }>(await db.execute(sql`select body, version, status from post where id = ${img.postId} and deleted_at is null`));
  if (!post || !["draft", "review"].includes(post.status)) throw new CallbackError("The post is no longer a draft: change its images in the editor.", 409, "conflict");
  const { checkedModel, saveDrawioDiagram } = await import("../diagrams/service");
  const { drawioLabels, labelsNotInText } = await import("../diagrams/drawio");
  const model = checkedModel(xml);
  const section = img.section ? (sectionsOf(item.body).find((x) => x.level === img.section!.level && x.heading === img.section!.heading && x.ordinal === img.section!.ordinal) ?? null) : null;
  const warnings = labelsNotInText(model, [item.title, item.description, section ? `${section.heading}\n\n${section.text}` : item.body].join("\n\n")).map((l) => `The label "${l.slice(0, 80)}" uses words the ${section ? "section" : "article"} does not contain.`);
  const saved = await saveDrawioDiagram(actor, { model, title: model.name, alt: img.alt, context: `posts/${img.postId}` });
  const { updatePost } = await import("../posts");
  const old = img.src ? `](${img.src})` : null;
  if (old && post.body.includes(old)) {
    await updatePost(actor, img.postId, { body: post.body.split(old).join(`](${saved.src})`) }, { baseVersion: Number(post.version), reason: "diagram-edit", incompleteDrafts: true, notifySearchEngines: false });
  } else if (!img.section || !(await insertImage(db, img.postId, img.section, saved.alt, saved.src, actor))) {
    throw new CallbackError("The diagram's place in the draft is gone (its section was removed): add the image in the editor.", 409, "conflict");
  }
  const previous = { mediaId: img.mediaId, src: img.src, format: (img.diagramSource?.format as string | undefined) ?? null };
  await record(
    db,
    img.id,
    saved.mediaId,
    { status: "inserted", jobId: img.jobId, diagramSource: { format: "drawio", title: saved.title, drawio: saved.drawio, cells: saved.cells, labels: drawioLabels(model), editedBy: actor.label, editedAt: new Date().toISOString(), previous }, credit: `Drawn by the site from a draw.io file edited by ${actor.label}; not drawn by an image model`, note: `Replaced from an edited .drawio file by ${actor.label}.` },
    keywordsOf(item.document),
  );
  const { audit } = await import("../audit");
  await audit(actor, "editorial.diagram.replace", img.id, { draftId: img.draftId, mediaId: saved.mediaId, drawio: saved.drawio.mediaId, previous: previous.mediaId, warnings: warnings.length });
  const [now] = rowsOf<Row>(await db.execute(sql`select * from seo_draft_images where id = ${imageId}`));
  return { image: toImage(now!), warnings };
}

/** One line for the calendar item's note: what the images came to. */
export function draftImagesNote(images: DraftImage[]): string | null {
  if (!images.length) return null;
  const made = images.filter((i) => i.status === "inserted" && i.assetType !== "inline_image");
  const failed = images.filter((i) => i.status === "failed");
  const label = (t: AssetType) => ({ featured_image: "cover", technical_diagram: "diagram", supporting_illustration: "illustration", inline_image: "image" })[t];
  return [made.length ? `${made.length} image${made.length === 1 ? "" : "s"} in the draft (${made.map((i) => label(i.assetType)).join(", ")})` : "", failed.length ? `${failed.length} not made (${failed.map((f) => `${label(f.assetType)}${f.section ? ` for "${f.section.heading}"` : ""}: ${f.note ?? "failed"}`).join("; ")})` : ""].filter(Boolean).join("; ") || null;
}

// --- callbacks (internal-server.ts) ---------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const bodySchema = z.object({ draftId: z.string().regex(UUID).nullable().default(null), runId: z.string().max(80).nullable().default(null) });

function parseBody(calendarId: string, body: unknown) {
  if (!UUID.test(calendarId)) throw new CallbackError("Invalid calendar id.", 400, "invalid");
  const p = bodySchema.safeParse(body ?? {});
  if (!p.success) throw new CallbackError(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return p.data;
}

/** POST /editorial/calendar/{id}/images/plan — add_images_to_draft_flow plans the draft's images and starts their jobs. */
export async function draftImagesPlanCallback(calendarId: string, body: unknown) {
  const b = parseBody(calendarId, body);
  return planDraftImages(calendarId, { draftId: b.draftId, runId: b.runId, start: await imagesMayStart() });
}

/** POST /editorial/calendar/{id}/images/settle — the flow follows the jobs; each call records and places what finished. */
export async function draftImagesSettleCallback(calendarId: string, body: unknown) {
  const b = parseBody(calendarId, body);
  return settleDraftImages(calendarId, { draftId: b.draftId, start: await imagesMayStart() });
}

/** False while the editorial calendar is paused with "also stop writing and images" (D-184): no image job starts. */
async function imagesMayStart(): Promise<boolean> {
  const [{ getEditorialSettings }, { workHalted }] = await Promise.all([import("./settings"), import("./policy")]);
  return !workHalted(await getEditorialSettings());
}
