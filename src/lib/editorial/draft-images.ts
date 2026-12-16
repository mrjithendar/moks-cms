import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordEditorialImage, recordEditorialImagePlan } from "../metrics";
import { sectionsOf, type SectionTarget } from "../media-gen/plan";
import type { Actor } from "../posts";
import { CallbackError } from "../seo-agent/callbacks";
import { GIT_DRAFT_KIND } from "./git-import";
import { evidenceImageIssue } from "../media-gen/evidence";
import { headingKey, mapRequirements, recordOf, requirementReason, requirementsOf, type ImageRequirement, type RequirementRecord } from "./image-requirements";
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

export type PlannedImage = {
  assetType: AssetType;
  placement: "featured" | "inline";
  position: number;
  section: SectionTarget | null;
  src?: string;
  /** Why this section gets a visual (D-348). */
  reason?: string;
  /** KAN-174: where the entry comes from: the writer's requirement, the planner's choice of heading, or the body itself. */
  source?: PlanSource;
  /** KAN-174: the writer's requirement this entry answers. */
  requirement?: RequirementRecord;
  /** KAN-174: a requirement that is not made, and why: the row is recorded as failed with this note, and no job starts. */
  unmet?: string;
};
export type PlanSource = "requirement" | "heading" | "body";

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
 *
 * KAN-174 (D-390): the writer's image requirements come first (image-requirements.ts mapRequirements): each describes
 * the cover, is met by an image already in its section, or puts a diagram or an illustration in its section within the
 * owner's numbers. Only then are the numbers left filled from the headings (chooseSections). A requirement that cannot
 * be made (its section is gone, a screenshot, a number used up, a second image for a section) is still an entry, with
 * `unmet` saying why, at the end of the plan: every requirement maps to an entry.
 */
export function planImages(body: string, settings: Pick<ImagesSettings, "articleImages" | "infographics">, coverSrc: string | null, requirements: readonly ImageRequirement[] = [], opts: { onlyWhenNone?: boolean; newCover?: boolean } = {}): PlannedImage[] {
  // D-228: an article pushed from Git that brings any image of its own gets no new diagrams or illustrations (only a
  // cover when it has none); one with no images gets them as every other article does.
  const own = bodyImages(body);
  const ownOnly = Boolean(opts.onlyWhenNone && own.length > 0);
  const sections = sectionsOf(body);
  const withImages = new Set(own.flatMap((i) => (i.section ? [i.section.index] : [])));
  const { matches, left, taken } = mapRequirements(sections, withImages, requirements, { infographics: settings.infographics ?? 0, articleImages: settings.articleImages ?? 0 }, { ownImagesOnly: ownOnly });
  const coverReq = matches.find((m) => m.outcome === "cover");
  // D-228: `newCover` (a Git article) always gets a generated cover, even when its file names one.
  const plan: PlannedImage[] = [
    {
      assetType: "featured_image",
      placement: "featured",
      position: 0,
      section: null,
      ...(coverSrc && !opts.newCover ? { src: coverSrc } : {}),
      ...(coverReq ? { source: "requirement" as const, requirement: recordOf(coverReq.requirement), reason: requirementReason(coverReq.requirement, "cover") } : {}),
    },
  ];
  const fromHeadings = ownOnly ? { infographic: [], article: [], reasons: new Map<number, string>() } : chooseSections(body, { infographics: left.infographics || null, articleImages: left.articleImages || null }, taken);
  const metBy = new Map(matches.flatMap((m) => (m.outcome === "existing" ? [[m.section.index, m.requirement] as const] : [])));
  type Inline = Omit<PlannedImage, "position"> & { order: number };
  const inline: Inline[] = [
    ...own.map((i, n): Inline => {
      const req = i.section ? metBy.get(i.section.index) : undefined;
      if (req && i.section) metBy.delete(i.section.index); // one requirement per image already there
      return { assetType: "inline_image", placement: "inline", section: i.section, src: i.src, source: req ? "requirement" : "body", ...(req ? { requirement: recordOf(req), reason: requirementReason(req, "existing") } : {}), order: (i.section?.index ?? 0) * 1000 + n };
    }),
    ...matches.flatMap((m): Inline[] => (m.outcome === "new" ? [{ assetType: m.assetType, placement: "inline", section: m.section, source: "requirement", requirement: recordOf(m.requirement), reason: requirementReason(m.requirement, "new"), order: m.section.index * 1000 + 500 }] : [])),
    ...fromHeadings.infographic.map((t): Inline => ({ assetType: "technical_diagram", placement: "inline", section: t, reason: fromHeadings.reasons.get(t.index), source: "heading", order: t.index * 1000 + 500 })),
    ...fromHeadings.article.map((t): Inline => ({ assetType: "supporting_illustration", placement: "inline", section: t, reason: fromHeadings.reasons.get(t.index), source: "heading", order: t.index * 1000 + 500 })),
  ].sort((a, b) => a.order - b.order);
  for (const i of inline) {
    const { order, ...entry } = i;
    void order;
    plan.push({ ...entry, position: plan.length });
  }
  for (const m of matches) {
    if (m.outcome !== "unmet") continue;
    plan.push({ assetType: m.assetType, placement: m.assetType === "featured_image" ? "featured" : "inline", section: m.section, source: "requirement", requirement: recordOf(m.requirement), unmet: m.reason, position: plan.length });
  }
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

/** Keys of a row's `generation` that outlive one job: the plan's reason, earlier versions, what a regeneration replaces. */
const KEPT_GENERATION_KEYS = ["plan", "history", "replaces", "coverAtPlan", "personChose", "reusedFrom"] as const;

/** Where an image came from, for the review page and the publication record (D-348). Pure. */
export function provenanceOf(m: { ai_generated: boolean; context: string | null; description?: string | null }, g: { model?: string | null; jobId?: string | null; flowRunId?: string | null } | null, diagramFormat: string | null) {
  if ((m.context ?? "").startsWith("seo/captures") || /^Verified terminal output\b/.test(m.description ?? "")) return { origin: "lab_capture" as const, disclosure: null, detail: "Recorded from a real run in the Lab, not drawn by a model." };
  if (diagramFormat) return { origin: "site_drawn" as const, disclosure: null, detail: `Drawn by the site from ${diagramFormat === "drawio" ? "a draw.io file" : "an infographic spec"} whose labels come from the article.` };
  if (m.ai_generated) return { origin: "ai_model" as const, disclosure: "AI-generated", detail: `Made by an image model${g?.model ? ` (${g.model})` : ""} through LiteLLM${g?.jobId ? `, job ${g.jobId}` : ""}.` };
  return { origin: "media_library" as const, disclosure: null, detail: "From the media library." };
}

/**
 * Fill a row's metadata from its media library image (and the generation that made it, if any): cost, duration and
 * provenance included (D-348). `expectJobId` (D-348): only while the row still waits on that job, so a stale job that
 * finishes after a regeneration never overwrites the newer request. Returns false when nothing was written.
 */
async function record(db: Db, rowId: string, mediaId: string, extra: { status: ImageStatus; jobId?: string | null; diagramSource?: unknown; credit?: string; note?: string | null; fingerprint?: string | null; expectJobId?: string | null; personChose?: boolean }, keywords: string[]) {
  const [m] = rowsOf<{ id: string; filename: string; alt: string; title: string; caption: string; description: string; content_type: string; width: number | null; height: number | null; size_bytes: number; ai_generated: boolean; context: string | null }>(
    await db.execute(sql`select id, filename, alt, title, caption, description, content_type, width, height, size_bytes, ai_generated, context from media where id = ${mediaId}`),
  );
  if (!m) return false;
  const [g] = extra.jobId
    ? rowsOf<{ model: string | null; prompt: string | null; details: unknown; review: unknown; image_size: string | null; aspect_ratio: string | null; job_prompt: string; final_prompt: string | null; backend: unknown; run_id: string | null; purpose: string; flow: string | null; completed_at: string | null; usage: unknown; attempts: number | null; duration_ms: number | null }>(
        await db.execute(sql`
          select g.model, g.prompt, g.details, g.review, g.image_size, g.aspect_ratio, j.prompt as job_prompt, j.final_prompt, j.backend, j.run_id, j.purpose, j.flow, j.completed_at::text, j.usage, j.attempts,
            (extract(epoch from (coalesce(j.completed_at, now()) - coalesce(j.started_at, j.created_at))) * 1000)::bigint as duration_ms
          from media_generation_job j left join image_generation g on g.job_id = j.id and g.media_id = ${mediaId} where j.id = ${extra.jobId} limit 1`),
      )
    : [];
  const [cur] = rowsOf<{ generation: unknown }>(await db.execute(sql`select generation from seo_draft_images where id = ${rowId}`));
  const before = obj(cur?.generation) ?? {};
  const kept = Object.fromEntries(KEPT_GENERATION_KEYS.filter((k) => before[k] !== undefined).map((k) => [k, before[k]]));
  const usage = obj(g?.usage) ?? {};
  const costUsd = typeof usage.costUsd === "number" ? usage.costUsd : null;
  const model = g ? (g.model ?? (obj(g.backend)?.model as string | undefined) ?? null) : null;
  const generation = {
    ...kept,
    ...(g
      ? {
          jobId: extra.jobId,
          flow: g.flow,
          flowRunId: g.run_id,
          purpose: g.purpose,
          model,
          backend: obj(g.backend),
          prompt: g.prompt ?? g.final_prompt ?? g.job_prompt,
          size: g.image_size,
          aspectRatio: g.aspect_ratio,
          details: obj(g.details),
          review: obj(g.review),
          completedAt: g.completed_at,
          // D-348: what this image cost and how long it took (LiteLLM's reported cost; null when it did not say).
          costUsd,
          requests: typeof usage.requests === "number" ? usage.requests : null,
          attempts: g.attempts === null ? null : Number(g.attempts),
          durationMs: g.duration_ms === null ? null : Number(g.duration_ms),
        }
      : {}),
    ...(extra.fingerprint ? { fingerprint: extra.fingerprint } : before.fingerprint && before.mediaId === m.id ? { fingerprint: before.fingerprint } : {}),
    ...(extra.personChose ? { personChose: true } : {}),
    mediaId: m.id,
    provenance: provenanceOf(m, g ? { model, jobId: extra.jobId ?? null, flowRunId: g.run_id } : null, (obj(extra.diagramSource as Record<string, unknown> | null)?.format as string | undefined) ?? null),
  };
  const { mediaSrc } = await import("../media");
  const credit = extra.credit ?? (m.ai_generated ? `AI-generated${model ? ` (${model})` : ""}` : (m.context ?? "").startsWith("seo/captures") ? "Recorded in the Lab" : "Media library");
  const evidence = evidenceImageIssue({ alt: m.alt, title: m.title, aiGenerated: m.ai_generated, labCapture: (m.context ?? "").startsWith("seo/captures") });
  const issues = [...altTextIssues(m.alt, keywords), ...(evidence ? [evidence] : [])];
  const expect = extra.expectJobId ?? null;
  const written = rowsOf<{ id: string }>(
    await db.execute(sql`
    update seo_draft_images set status = ${extra.status}, media_id = ${m.id}, src = ${mediaSrc(m)}, filename = ${m.filename}, alt = ${m.alt}, title = ${m.title}, caption = ${m.caption}, description = ${m.description},
      mime = ${m.content_type}, width = ${m.width}, height = ${m.height}, bytes = ${m.size_bytes}, credit = ${credit}, generation = ${JSON.stringify(generation)}::jsonb,
      diagram_source = coalesce(${extra.diagramSource === undefined ? null : JSON.stringify(extra.diagramSource)}::jsonb, diagram_source), alt_issues = ${JSON.stringify(issues)}::jsonb,
      note = ${extra.note ?? null}, updated_at = now()
    where id = ${rowId} and (${expect}::uuid is null or job_id = ${expect}::uuid) returning id`),
  );
  return written.length > 0;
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
  const requirements = requirementsOf(item.document);
  const plan = planImages(item.body, settings, item.featured_image?.src ?? null, requirements, { onlyWhenNone: item.draft_kind === GIT_DRAFT_KIND, newCover: item.draft_kind === GIT_DRAFT_KIND });
  // KAN-174 (D-390): an image an earlier draft of this article already put in the same section, of the same kind, is
  // reused (no new job); only images still in the media library with alt text, not already in this body.
  const reuse = await reusableImages(db, item, plan);
  // Rows first, under a lock on the item: a second planner at the same moment finds them and starts nothing.
  const inserted = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`draft-images:${item.draft_id}`}))`);
    const [any] = rowsOf<{ n: number }>(await tx.execute(sql`select count(*)::int as n from seo_draft_images where draft_id = ${item.draft_id}`));
    if (Number(any?.n ?? 0) > 0) return [];
    const out: { id: string; p: PlannedImage }[] = [];
    for (const p of plan) {
      const status: ImageStatus = p.unmet ? "failed" : p.src ? "inserted" : "requested";
      // D-348: why the section gets a visual, and (a Git article's cover) the cover it may replace, nothing a person chose later.
      // KAN-174: where the entry comes from, the writer's requirement it answers, and why a requirement is not made.
      const planInfo = { ...(p.reason ? { reason: p.reason } : {}), ...(p.source ? { source: p.source } : {}), ...(p.requirement ? { requirement: p.requirement } : {}), ...(p.unmet ? { unmet: p.unmet } : {}) };
      const generation = { ...(Object.keys(planInfo).length ? { plan: planInfo } : {}), ...(p.assetType === "featured_image" && !p.src && !p.unmet && item.featured_image?.src ? { coverAtPlan: item.featured_image.src } : {}) };
      const note = p.unmet ? `Not planned: ${p.unmet}`.slice(0, 500) : null;
      const [r] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          insert into seo_draft_images (calendar_id, post_id, draft_id, run_id, asset_type, placement, position, section, status, src, generation, note)
          values (${calendarId}, ${item.post_id}, ${item.draft_id}, ${opts.runId ?? null}, ${p.assetType}, ${p.placement}, ${p.position}, ${p.section ? JSON.stringify(p.section) : null}::jsonb, ${status}, ${p.src ?? null}, ${JSON.stringify(generation)}::jsonb, ${note})
          on conflict (draft_id, position) do nothing returning id`),
      );
      if (r) out.push({ id: r.id, p });
    }
    return out;
  });
  if (!inserted.length) return { draftId: item.draft_id, planned: false, held: false, images: await listDraftImages(calendarId, item.draft_id, db) };
  const actor = await automationActor(db, [item.owner_id, item.author_id]);
  const keywords = keywordsOf(item.document);
  const counts = { requirement: 0, heading: 0, body: 0, reused: 0, unmet: 0 };
  for (const { id, p } of inserted) {
    const source = p.source ?? "body";
    if (p.unmet) {
      counts.unmet++;
      recordEditorialImagePlan(source, "unmet");
      continue;
    }
    if (p.src) {
      if (p.placement === "inline") recordEditorialImagePlan(source, "planned");
      const mediaId = mediaIdOf(p.src);
      if (!mediaId || !(await record(db, id, mediaId, { status: "inserted" }, keywords))) await db.execute(sql`update seo_draft_images set note = ${"Not from the media library: no metadata to record."}, updated_at = now() where id = ${id}`);
      continue;
    }
    if (p.placement === "inline") counts[source]++;
    const earlier = reuse.get(p.position);
    if (earlier) {
      // Recorded as made; the settle that follows puts it in the section (the "generated" path), no job and no cost.
      await db.execute(sql`update seo_draft_images set generation = generation || ${JSON.stringify({ reusedFrom: { imageId: earlier.id, draftId: earlier.draftId } })}::jsonb where id = ${id}`);
      if (await record(db, id, earlier.mediaId, { status: "generated", diagramSource: earlier.diagramSource ?? undefined, fingerprint: earlier.fingerprint, note: REUSED_NOTE }, keywords)) {
        counts.reused++;
        recordEditorialImagePlan(source, "reused");
        continue;
      }
    }
    if (p.placement === "inline") recordEditorialImagePlan(source, "planned");
    await requestImage(db, item, id, p.assetType, p.section, actor, p.requirement ?? null);
  }
  log.info("draft images planned", { operation: "draft_images", outcome: `${inserted.length} planned`, requirements: requirements.length, fromRequirements: counts.requirement, fromHeadings: counts.heading, reused: counts.reused, unmet: counts.unmet });
  return { draftId: item.draft_id, planned: true, held: false, images: await listDraftImages(calendarId, item.draft_id, db) };
}

const REUSED_NOTE = "Reused from an earlier draft of this article: the same kind of image for the same section, so no new image was made.";
/** How many earlier rows of the article are read to find images to reuse (newest first). */
const REUSE_SCAN_LIMIT = 50;

/**
 * KAN-174 (D-390): for each new diagram or illustration in the plan, an image an earlier draft of the same article put
 * in a section with the same heading, of the same kind (a diagram for a diagram, an illustration for an illustration),
 * that is still in the media library with alt text and not already in this body. Two plan entries never get the same
 * image, and images that look the same (one fingerprint) count once. Keyed by plan position.
 */
async function reusableImages(db: Db, item: Item, plan: readonly PlannedImage[]): Promise<Map<number, { id: string; draftId: string; mediaId: string; fingerprint: string | null; diagramSource: unknown }>> {
  const out = new Map<number, { id: string; draftId: string; mediaId: string; fingerprint: string | null; diagramSource: unknown }>();
  const wanted = plan.filter((p) => !p.src && !p.unmet && p.section && (p.assetType === "technical_diagram" || p.assetType === "supporting_illustration"));
  if (!wanted.length) return out;
  const rows = rowsOf<{ id: string; draft_id: string; asset_type: string; section: unknown; media_id: string; generation: unknown; diagram_source: unknown }>(
    await db.execute(sql`
      select i.id, i.draft_id, i.asset_type, i.section, i.media_id, i.generation, i.diagram_source
      from seo_draft_images i join media m on m.id = i.media_id
      where i.post_id = ${item.post_id} and i.draft_id <> ${item.draft_id} and i.status = 'inserted'
        and i.asset_type in ('technical_diagram', 'supporting_illustration') and m.status = 'ready' and btrim(m.alt) <> ''
      order by i.updated_at desc limit ${REUSE_SCAN_LIMIT}`),
  );
  const inBody = new Set(bodyImages(item.body).map((i) => i.mediaId));
  const used = new Set<string>();
  for (const p of wanted) {
    const key = headingKey(p.section!.heading);
    const hit = rows.find((r) => {
      const sec = obj(r.section) as { heading?: string } | null;
      const fp = (obj(r.generation)?.fingerprint as string | undefined) ?? null;
      return r.asset_type === p.assetType && typeof sec?.heading === "string" && headingKey(sec.heading) === key && !inBody.has(r.media_id) && !used.has(r.media_id) && !(fp && used.has(`fp:${fp}`));
    });
    if (!hit) continue;
    const fingerprint = (obj(hit.generation)?.fingerprint as string | undefined) ?? null;
    used.add(hit.media_id);
    if (fingerprint) used.add(`fp:${fingerprint}`);
    out.set(p.position, { id: hit.id, draftId: hit.draft_id, mediaId: hit.media_id, fingerprint, diagramSource: obj(hit.diagram_source) });
  }
  return out;
}

/**
 * Start the job that makes one planned image, through the same requests as the editor's Generate buttons. "waiting":
 * the owner's limit on generations running at once (Media → Image generation limits) refused it for now; the row stays
 * requested and the next settle asks again, so the images are made one after another instead of failing.
 */
async function requestImage(db: Db, item: Item, rowId: string, assetType: AssetType, section: SectionTarget | null, actor: Actor, requirement: RequirementRecord | null = null): Promise<"requested" | "waiting" | "failed"> {
  const [{ createJob, FakeEvidenceError }, { defaultPrompt, inlinePrompt, simpleRequest }, { createInfographicJob }] = await Promise.all([import("../media-gen/jobs"), import("../media-gen/simple"), import("../infographics/jobs")]);
  const sectionText = (t: SectionTarget) => {
    const s = sectionsOf(item.body).find((x) => x.level === t.level && x.heading === t.heading && x.ordinal === t.ordinal) ?? sectionsOf(item.body)[t.index];
    return s ? `${s.heading}\n\n${s.text}` : "";
  };
  // KAN-174 (D-390): the writer's description of the image leads the request; the owner's site visual style (Editorial
  // Settings → Images) goes in the model's prompts. A diagram is drawn by the site from its labels, so it takes no style.
  const asked = requirement?.description?.trim() ?? "";
  const style = (await getImagesSettings(db)).styleProfile;
  try {
    let jobId: string;
    if (assetType === "featured_image") {
      const summary = asked ? `${asked} ${item.description}`.trim() : item.description;
      jobId = (await createJob({ kind: "person", actor }, simpleRequest(defaultPrompt(item.title, summary, [item.category, ...item.tags.slice(0, 3)], style), null, { purpose: "featured", postId: item.post_id }), { sitePrompt: true })).job.id;
    } else if (assetType === "technical_diagram") {
      const focus = (asked ? `${section!.heading}: ${asked}` : section!.heading).slice(0, 600);
      jobId = (await createInfographicJob(actor, { title: item.title, summary: item.description, body: sectionText(section!), focus, format: "drawio" })).job.id;
    } else {
      const hint = asked ? `${asked}\n\n${sectionText(section!)}` : sectionText(section!);
      jobId = (await createJob({ kind: "person", actor }, simpleRequest(inlinePrompt(item.title, hint, style), null, { purpose: "illustration", postId: item.post_id }), { sitePrompt: true })).job.id;
    }
    await db.execute(sql`update seo_draft_images set status = 'requested', job_id = ${jobId}, note = null, updated_at = now() where id = ${rowId}`);
    recordEditorialImage(assetType === "technical_diagram" ? "infographic" : "article", "requested");
    return "requested";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (err instanceof FakeEvidenceError) {
      // KAN-179: the article's words ask for invented evidence (a badge, a test count, a screenshot of output). The image
      // is skipped with the reason and no model call; Retry images checks the article's words again (an edited title passes).
      await db.execute(sql`
        update seo_draft_images set status = 'failed', note = ${`Skipped: ${message}`.slice(0, 500)},
          generation = coalesce(generation, '{}'::jsonb) || ${JSON.stringify({ evidenceRefused: { rule: err.rule, at: new Date().toISOString() } })}::jsonb, updated_at = now()
        where id = ${rowId}`);
      recordEditorialImage(assetType === "technical_diagram" ? "infographic" : "article", "failed");
      return "failed";
    }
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
    // D-348: a person's choice made this image unwanted (they put their own there): Retry images leaves it alone.
    if (img.generation.personChose === true) continue;
    // KAN-174: a requirement the plan could not make (its section gone, a screenshot, a number used up) is not asked again.
    if (planOf(img).unmet) continue;
    if (img.assetType === "featured_image" && item.featured_image && item.draft_kind !== GIT_DRAFT_KIND) continue;
    if (img.assetType !== "featured_image" && !img.section) continue;
    if ((await requestImage(db, item, img.id, img.assetType, img.section, actor, planOf(img).requirement)) !== "failed") requested++;
  }
  return { draftId: item.draft_id, requested };
}

/** What the plan recorded on a row (generation.plan, D-348 and KAN-174). */
function planOf(img: Pick<DraftImage, "generation">): { reason?: string; unmet?: string; requirement: RequirementRecord | null } {
  const p = obj(img.generation.plan) ?? {};
  const r = obj(p.requirement);
  return {
    ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
    ...(typeof p.unmet === "string" ? { unmet: p.unmet } : {}),
    requirement: r && typeof r.description === "string" ? (r as RequirementRecord) : null,
  };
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

/**
 * Why a stored image could not take its place in the draft:
 * - gone: its section is no longer in the draft;
 * - occupied: a person put another image in that section meanwhile (their choice is kept, D-348);
 * - changed: a regenerated image's old one is no longer in the draft (a person replaced or removed it, D-348);
 * - closed: the post is no longer a draft.
 */
type Placed = "placed" | "gone" | "occupied" | "changed" | "closed";

const PLACE_NOTES: Record<Exclude<Placed, "placed">, string> = {
  gone: "Its section is no longer in the draft.",
  occupied: "A person added another image to this section meanwhile; theirs is kept and this one stays in the media library.",
  changed: "A person replaced or removed the earlier image meanwhile; their choice is kept and this one stays in the media library.",
  closed: "The post is no longer a draft; this image stays in the media library.",
};

/**
 * Put a stored image in its place in the post (a draft). A new image goes at the end of its section, unless a person put
 * an image there meanwhile. A regenerated image (`replaces`: the earlier image's address) swaps the earlier one where
 * it still stands, and otherwise is not placed: a person's change since the request wins (D-348).
 */
async function placeInline(db: Db, postId: string, target: SectionTarget, alt: string, src: string, actor: Actor, replaces: string | null = null): Promise<Placed> {
  const { insertAtSectionEnd } = await import("../media-gen/plan");
  const { updatePost } = await import("../posts");
  const [post] = rowsOf<{ body: string; version: number; status: string }>(await db.execute(sql`select body, version, status from post where id = ${postId} and deleted_at is null`));
  if (!post || !["draft", "review"].includes(post.status)) return "closed";
  if (post.body.includes(`](${src})`)) return "placed";
  if (replaces) {
    const old = `](${replaces})`;
    if (!post.body.includes(old)) return "changed";
    await updatePost(actor, postId, { body: post.body.split(old).join(`](${src})`) }, { baseVersion: Number(post.version), reason: "ai-image-regenerated", incompleteDrafts: true, notifySearchEngines: false });
    return "placed";
  }
  const sections = sectionsOf(post.body);
  const section = sections.find((x) => x.level === target.level && x.heading.trim() === target.heading.trim() && x.ordinal === target.ordinal);
  if (!section) return "gone";
  if (section.visuals > 0) return "occupied";
  const next = insertAtSectionEnd(post.body, target, imageMarkdown(alt, src));
  if (!next) return "gone";
  await updatePost(actor, postId, { body: next }, { baseVersion: Number(post.version), reason: "ai-image", incompleteDrafts: true, notifySearchEngines: false });
  return "placed";
}

/** Make a stored image the cover of a post (a draft): false when the post is not a draft or the image has no size. */
async function setCover(db: Db, postId: string, mediaId: string, actor: Actor): Promise<boolean> {
  const { mediaSrc } = await import("../media");
  const { updatePost } = await import("../posts");
  const [m] = rowsOf<{ id: string; filename: string; alt: string; width: number | null; height: number | null }>(await db.execute(sql`select id, filename, alt, width, height from media where id = ${mediaId}`));
  const [post] = rowsOf<{ version: number; status: string }>(await db.execute(sql`select version, status from post where id = ${postId} and deleted_at is null`));
  if (!m || !post || !["draft", "review"].includes(post.status) || !m.width || !m.height) return false;
  await updatePost(actor, postId, { featuredImage: { src: mediaSrc(m), alt: m.alt, width: m.width, height: m.height } }, { baseVersion: Number(post.version), reason: "ai-image", incompleteDrafts: true, notifySearchEngines: false });
  return true;
}

/**
 * Whether a finished cover may become the post's cover (pure, D-348). It may when it already is, or when the post's
 * cover is still the one this request expected to replace: none (an ordinary draft), the cover the Git file named when
 * the images were planned (D-228), or the earlier image a regeneration replaces. A cover a person chose meanwhile is
 * never replaced.
 */
export function coverDecision(current: string | null | undefined, ours: string, opts: { git: boolean; coverAtPlan: string | null; replaces: string | null }): "ours" | "set" | "kept" {
  const cur = current || null;
  if (cur && mediaIdOf(cur) === ours) return "ours";
  if (opts.replaces) return cur === opts.replaces || !cur ? "set" : "kept";
  if (!cur) return "set";
  if (opts.git && cur === opts.coverAtPlan) return "set";
  return "kept";
}

/** Did the reviewer turn every image down, so the job kept the closest one anyway (G-QC-3, D-348)? Pure. */
export function keptWithoutAcceptance(review: unknown): boolean {
  const r = review && typeof review === "object" ? (review as Record<string, unknown>) : null;
  return Boolean(r && r.checked === true && r.accept === false);
}

/**
 * Another article's image that looks the same as this one (D-348): the same file (checksum) or a near-identical picture
 * (fingerprint.ts). Compared with the images of other posts' drafts, the newest first, bounded. Null when none.
 */
async function duplicateElsewhere(db: Db, postId: string, mediaId: string, fingerprint: string | null): Promise<{ title: string; distance: number } | null> {
  const [same] = rowsOf<{ title: string }>(
    await db.execute(sql`
      select p.title from media m join media o on o.checksum_sha256 = m.checksum_sha256 and o.id <> m.id
      join seo_draft_images i on i.media_id = o.id and i.post_id <> ${postId} join post p on p.id = i.post_id and p.deleted_at is null
      where m.id = ${mediaId} and m.checksum_sha256 is not null limit 1`),
  );
  if (same) return { title: same.title, distance: 0 };
  if (!fingerprint) return null;
  const others = rowsOf<{ fingerprint: string; title: string }>(
    await db.execute(sql`
      select i.generation->>'fingerprint' as fingerprint, p.title from seo_draft_images i join post p on p.id = i.post_id and p.deleted_at is null
      where i.post_id <> ${postId} and i.generation ? 'fingerprint' and i.media_id is not null and i.media_id <> ${mediaId}
      order by i.updated_at desc limit ${DUPLICATE_SCAN_LIMIT}`),
  );
  const { nearestDuplicate } = await import("../media-gen/fingerprint");
  const hit = nearestDuplicate(fingerprint, others);
  return hit ? { title: hit.title, distance: hit.distance } : null;
}

/** How many other drafts' images a new one is compared with (newest first): enough for a year of articles. */
const DUPLICATE_SCAN_LIMIT = 5000;

async function fingerprintOf(db: Db, mediaId: string): Promise<string | null> {
  const [m] = rowsOf<{ storage_key: string; content_type: string }>(await db.execute(sql`select storage_key, content_type from media where id = ${mediaId}`));
  if (!m || !m.content_type.startsWith("image/") || m.content_type === "image/svg+xml") return null;
  try {
    const [{ getObject }, { imageFingerprint }, { MAX_IMAGE_BYTES }] = await Promise.all([import("../storage"), import("../media-gen/fingerprint"), import("../media")]);
    const res = await getObject(m.storage_key);
    if (!res?.Body || Number(res.ContentLength ?? 0) > MAX_IMAGE_BYTES) return null;
    return await imageFingerprint(Buffer.from(await res.Body.transformToByteArray()));
  } catch (err) {
    log.warn("image fingerprint skipped", { operation: "draft_images", err });
    return null;
  }
}

const duplicateNote = (d: { title: string; distance: number }) =>
  `${d.distance === 0 ? "The same image is" : "An almost identical image is"} already in "${d.title.slice(0, 120)}". Regenerate it for a picture of its own.`;

/**
 * Follow the draft's image jobs: record each finished image, put it in place, mark failures with the reason. A post
 * edited at the same moment is tried again on the next call. Returns the rows and how many are still being made.
 * `start: false` (D-184 pause): images waiting to start are not asked for again (`waiting` counts them); what finishes
 * is still recorded and placed.
 *
 * D-348: only the job a row waits on now is read (a regeneration's earlier job is ignored, and every write checks the
 * row still waits on it); a person's choice since the request (another image in the section, another cover, the old
 * image replaced) is kept; an image the reviewer turned down, or one that looks the same as another article's, is not
 * put in the draft; the row keeps the plan's reason, the cost, the duration and the image's provenance.
 */
export async function settleDraftImages(calendarId: string, opts: { draftId?: string | null; db?: Db; start?: boolean } = {}) {
  const db = opts.db ?? (await getDb());
  const start = opts.start ?? true;
  const item = await itemFor(db, calendarId, opts.draftId ?? null);
  const keywords = keywordsOf(item.document);
  // D-228: a Git article's generated cover replaces the one its file named (and only that one, D-348).
  const git = item.draft_kind === GIT_DRAFT_KIND;
  let actorCache: Actor | null = null;
  const actor = async () => (actorCache ??= await automationActor(db, [item.owner_id, item.author_id]));
  for (const img of await listDraftImages(calendarId, item.draft_id, db)) {
    if (img.status === "inserted" || img.status === "failed") continue;
    const replaces = typeof img.generation.replaces === "string" ? img.generation.replaces : null;
    const coverAtPlan = typeof img.generation.coverAtPlan === "string" ? img.generation.coverAtPlan : null;
    const kind = img.assetType === "technical_diagram" ? "infographic" : "article";
    /** Set the row's status only while it still waits on the job this pass read (D-348). */
    /** `note` undefined keeps the row's note (e.g. why a diagram was drawn from its spec). */
    const setStatus = async (status: ImageStatus, note: string | null | undefined, extra: { personChose?: boolean } = {}) => {
      const done = rowsOf<{ id: string }>(
        await db.execute(sql`
          update seo_draft_images set status = ${status}, note = case when ${note === undefined} then note else ${note === undefined || note === null ? null : note.slice(0, 500)} end,
            generation = case when ${extra.personChose ?? false} then generation || '{"personChose": true}'::jsonb else generation end, updated_at = now()
          where id = ${img.id} and job_id is not distinct from ${img.jobId}::uuid returning id`),
      );
      return done.length > 0;
    };
    const fail = async (note: string, extra: { personChose?: boolean } = {}) => {
      if (await setStatus("failed", note, extra)) recordEditorialImage(kind, "failed");
    };
    /** Put an inline image in place and mark the row by what happened. */
    const place = async (alt: string, src: string) => {
      const r = await placeInline(db, item.post_id, img.section!, alt, src, await actor(), replaces);
      if (r === "placed") {
        if (await setStatus("inserted", undefined)) recordEditorialImage(kind, "inserted");
      } else await fail(PLACE_NOTES[r], { personChose: r === "occupied" || r === "changed" });
    };
    /** Make a finished image the cover when that is still wanted; a cover a person chose is kept. */
    const placeCover = async (mediaId: string): Promise<"placed" | "kept" | "closed"> => {
      const [p] = rowsOf<{ featured_image: { src?: string } | null }>(await db.execute(sql`select featured_image from post where id = ${item.post_id}`));
      const decision = coverDecision(obj(p?.featured_image)?.src as string | undefined, mediaId, { git, coverAtPlan, replaces });
      if (decision === "ours") return "placed";
      if (decision === "kept") return "kept";
      return (await setCover(db, item.post_id, mediaId, await actor())) ? "placed" : "closed";
    };
    try {
      if (img.status === "generated" && img.mediaId && img.src) {
        // Made and stored, but not yet in place (the post was being edited): place it now.
        if (img.assetType === "featured_image") {
          const r = await placeCover(img.mediaId);
          if (r === "placed") await setStatus("inserted", img.note);
          else if (r === "kept") await (replaces ? fail(PLACE_NOTES.changed, { personChose: true }) : setStatus("inserted", "The post got another cover before this one was made; this image stays in the media library."));
          else await fail(PLACE_NOTES.closed);
          continue;
        }
        await place(img.alt ?? "", img.src);
        continue;
      }
      if (!img.jobId) {
        // Waiting for the owner's limit on generations at once, or never requested: ask again, once per pause.
        if (img.assetType === "featured_image" && item.featured_image?.src && !git && !replaces) {
          const mediaId = mediaIdOf(item.featured_image.src);
          if (!mediaId || !(await record(db, img.id, mediaId, { status: "inserted", note: "The post got a cover before this one was made." }, keywords))) await db.execute(sql`update seo_draft_images set status = 'inserted', note = ${"The post got a cover before this one was made."}, updated_at = now() where id = ${img.id}`);
          continue;
        }
        if (!start) continue;
        const [claimed] = rowsOf<{ id: string }>(await db.execute(sql`update seo_draft_images set updated_at = now() where id = ${img.id} and job_id is null and updated_at < now() - make_interval(secs => ${REQUEST_AGAIN_MS / 1000}) returning id`));
        if (claimed && (img.assetType === "featured_image" || img.section)) await requestImage(db, item, img.id, img.assetType, img.section, await actor(), planOf(img).requirement);
        continue;
      }
      const [job] = rowsOf<{ status: string; error_code: string | null; error_message: string | null; brief: Record<string, unknown> | null }>(await db.execute(sql`select status, error_code, error_message, brief from media_generation_job where id = ${img.jobId}`));
      if (!job) {
        await fail("The job no longer exists.");
        continue;
      }
      if (["failed", "cancelled"].includes(job.status)) {
        const note = job.error_message ?? `The job was ${job.status}.`;
        if (job.error_code === "review_rejected") {
          // G-QC-3 (KAN-174, D-390): the reviewer accepted none of the images and the job kept none: no image, a note and a flag.
          if (await setStatus("failed", note)) {
            recordEditorialImage(kind, "failed");
            await flagDraft(db, item.draft_id, { code: "visual_review_rejected", severity: "warning", message: `${img.assetType === "featured_image" ? "Cover" : img.section ? `Image for "${img.section.heading}"` : "Image"}: ${note}`.slice(0, 500) });
          }
          continue;
        }
        await fail(note);
        continue;
      }
      if (job.status !== "completed") continue;
      if (img.assetType === "technical_diagram") {
        const brief = obj(job.brief) as { spec?: unknown; format?: string; drawio?: { xml?: string; title?: string; labels?: string[]; cells?: number }; drawioRefused?: string[] } | null;
        let saved: { mediaId: string; src: string; alt: string };
        let recorded: boolean;
        if (brief?.format === "drawio" && typeof brief.drawio?.xml === "string") {
          // D-209: the crew's draw.io file (checked when the job completed) is stored and the image drawn from it.
          const { checkedModel, saveDrawioDiagram } = await import("../diagrams/service");
          const { drawioToMermaid } = await import("../diagrams/mermaid");
          const model = checkedModel(brief.drawio.xml);
          const d = await saveDrawioDiagram(await actor(), { model, title: brief.drawio.title, context: `posts/${item.post_id}` });
          saved = d;
          // D-348: the same diagram as Mermaid text, written from the checked model (no new labels), kept as a second editable source.
          recorded = await record(db, img.id, d.mediaId, { status: "generated", jobId: img.jobId, expectJobId: img.jobId, diagramSource: { format: "drawio", title: d.title, drawio: d.drawio, cells: d.cells, labels: brief.drawio.labels ?? [], mermaid: drawioToMermaid(model) }, credit: DRAWIO_CREDIT }, keywords);
        } else {
          const spec = brief?.spec;
          if (!spec) {
            await fail("The Visual crew's infographic draft is missing.");
            continue;
          }
          const refused = Array.isArray(brief?.drawioRefused) ? brief.drawioRefused.map(String) : [];
          const note = refused.length ? drawioFallbackNote(refused) : null;
          const { saveInfographic } = await import("../infographics/service");
          const { specToMermaid } = await import("../diagrams/mermaid");
          saved = await saveInfographic(await actor(), { spec, context: `posts/${item.post_id}` });
          const mermaid = specToMermaid(spec as Parameters<typeof specToMermaid>[0]);
          recorded = await record(db, img.id, saved.mediaId, { status: "generated", jobId: img.jobId, expectJobId: img.jobId, diagramSource: { format: "infographic-spec", spec, ...(mermaid ? { mermaid } : {}), ...(refused.length ? { drawioRefused: refused } : {}) }, credit: "Drawn by the site from the article's own text (infographic); not drawn by an image model", note }, keywords);
          if (note && recorded) await flagDraft(db, item.draft_id, { code: "diagram_drawio_refused", severity: "warning", message: `${img.section ? `Diagram for "${img.section.heading}": ` : ""}${note}` });
        }
        if (!recorded) continue; // regenerated meanwhile: this job's diagram stays in the media library
        const dup = await duplicateElsewhere(db, item.post_id, saved.mediaId, null);
        if (dup) {
          await fail(duplicateNote(dup));
          await flagDraft(db, item.draft_id, { code: "visual_duplicate", severity: "warning", message: `${img.section ? `Diagram for "${img.section.heading}": ` : ""}${duplicateNote(dup)}` });
          continue;
        }
        await place(saved.alt, saved.src);
        continue;
      }
      const [m] = rowsOf<{ id: string; alt: string; filename: string; review: unknown }>(
        await db.execute(sql`select m.id, m.alt, m.filename, g.review from image_generation g join media m on m.id = g.media_id where g.job_id = ${img.jobId} and m.status = 'ready' order by g.attempt desc, g.variant limit 1`),
      );
      if (!m) {
        await fail("The job kept no image.");
        continue;
      }
      const label = img.assetType === "featured_image" ? "Cover" : img.section ? `Image for "${img.section.heading}"` : "Image";
      // G-QC-3: a job from before D-390 kept the closest image the reviewer turned down: a hold, never a silent keep.
      if (keptWithoutAcceptance(m.review)) {
        const note = "The image reviewer accepted none of the images; the closest one stays in the media library and is not put in the draft. Regenerate it or choose one.";
        if (await record(db, img.id, m.id, { status: "failed", jobId: img.jobId, expectJobId: img.jobId, note }, keywords)) {
          recordEditorialImage(kind, "failed");
          await flagDraft(db, item.draft_id, { code: "visual_review_rejected", severity: "warning", message: `${label}: ${note}` });
        }
        continue;
      }
      const fingerprint = await fingerprintOf(db, m.id);
      const dup = await duplicateElsewhere(db, item.post_id, m.id, fingerprint);
      if (img.assetType === "featured_image") {
        if (!(await record(db, img.id, m.id, { status: "generated", jobId: img.jobId, expectJobId: img.jobId, fingerprint, note: dup ? duplicateNote(dup) : null }, keywords))) continue;
        if (dup) await flagDraft(db, item.draft_id, { code: "visual_duplicate", severity: "warning", message: `${label}: ${duplicateNote(dup)}` });
        // The job sets the cover itself on a post without one; otherwise it is set here when still wanted.
        const r = await placeCover(m.id);
        if (r === "placed") {
          if (await setStatus("inserted", dup ? duplicateNote(dup) : null)) recordEditorialImage("article", "inserted");
        } else if (r === "kept") {
          if (replaces) await fail(PLACE_NOTES.changed, { personChose: true });
          else await setStatus("inserted", "The post already had another cover when this one finished; this image stays in the media library.");
        } else await fail(PLACE_NOTES.closed);
        continue;
      }
      if (!m.alt.trim()) {
        if (await record(db, img.id, m.id, { status: "failed", jobId: img.jobId, expectJobId: img.jobId, fingerprint, note: "The image has no alt text, so it was not put in the draft." }, keywords)) recordEditorialImage("article", "failed");
        continue;
      }
      if (dup) {
        if (await record(db, img.id, m.id, { status: "failed", jobId: img.jobId, expectJobId: img.jobId, fingerprint, note: duplicateNote(dup) }, keywords)) {
          recordEditorialImage("article", "failed");
          await flagDraft(db, item.draft_id, { code: "visual_duplicate", severity: "warning", message: `${label}: ${duplicateNote(dup)}` });
        }
        continue;
      }
      if (!(await record(db, img.id, m.id, { status: "generated", jobId: img.jobId, expectJobId: img.jobId, fingerprint }, keywords))) continue;
      const { mediaSrc } = await import("../media");
      await place(m.alt, mediaSrc(m));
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

/** Versions of a draft image kept in its history (newest last). */
const HISTORY_MAX = 10;

/**
 * Regenerate one of a draft's images (D-348, the review page's Regenerate): a new job of the same kind for the same
 * place. The earlier version is kept in the row's history and stays in the media library; when the new one is made it
 * takes the earlier one's place only if that is still where it was (a person's change meanwhile wins). Only one
 * regeneration at a time per image: a second request while one is being made is refused (409), and a job from an
 * earlier request never writes over a later one (settleDraftImages reads only the row's current job).
 */
export async function regenerateDraftImage(actor: Actor, imageId: string, opts: { db?: Db } = {}): Promise<{ image: DraftImage }> {
  const db = opts.db ?? (await getDb());
  if (!UUID.test(imageId)) throw new CallbackError("Image not found.", 404, "not_found");
  const [r] = rowsOf<Row>(await db.execute(sql`select * from seo_draft_images where id = ${imageId}`));
  if (!r) throw new CallbackError("Image not found.", 404, "not_found");
  const img = toImage(r);
  if (img.assetType === "inline_image") throw new CallbackError("This image was not made by the pipeline (a Lab capture or a person's upload): change it in the editor.", 409, "conflict");
  if (img.assetType !== "featured_image" && !img.section) throw new CallbackError("This image has no section to be made for.", 409, "conflict");
  if (img.status === "requested" || img.status === "generated") throw new CallbackError("This image is already being made: wait for it to finish.", 409, "conflict");
  const [post] = rowsOf<{ status: string; featured_image: unknown }>(await db.execute(sql`select status, featured_image from post where id = ${img.postId} and deleted_at is null`));
  if (!post || !["draft", "review"].includes(post.status)) throw new CallbackError("The post is no longer a draft: change its images in the editor.", 409, "conflict");
  // An approved draft is not changed under its approval (D-340 would make that approval stale and refuse the publish).
  const [draft] = rowsOf<{ status: string }>(await db.execute(sql`select status from seo_drafts where id = ${img.draftId}`));
  if (draft && ["scheduled", "publishing", "published"].includes(draft.status)) throw new CallbackError("This draft is approved: reopen it before changing its images, so the change is reviewed.", 409, "conflict");
  // What the new image replaces: the earlier one where it stands (the cover: the post's current cover if it is ours).
  const cover = (obj(post.featured_image)?.src as string | undefined) ?? null;
  const replaces = img.assetType === "featured_image" ? (img.mediaId && mediaIdOf(cover) === img.mediaId ? cover : null) : img.status === "inserted" ? img.src : null;
  const history = [...(Array.isArray(img.generation.history) ? (img.generation.history as unknown[]) : []), { jobId: img.jobId, mediaId: img.mediaId, src: img.src, status: img.status, note: img.note, costUsd: img.generation.costUsd ?? null, replacedAt: new Date().toISOString(), by: actor.label }].slice(-HISTORY_MAX);
  // Claim: only a row that is not being made, and only the version this request read (two clicks start one job).
  const claimed = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_draft_images set status = 'requested', job_id = null, note = ${"Regenerating."},
        generation = ((generation - 'replaces' - 'personChose' - 'reusedFrom') #- '{plan,unmet}') || ${JSON.stringify({ history, ...(replaces ? { replaces } : {}) })}::jsonb, updated_at = now()
      where id = ${imageId} and status in ('inserted', 'failed') and job_id is not distinct from ${img.jobId}::uuid returning id`),
  );
  if (!claimed.length) throw new CallbackError("This image changed meanwhile (another regeneration started): reload and try again.", 409, "conflict");
  const item = await itemFor(db, img.calendarId, img.draftId);
  const outcome = await requestImage(db, item, imageId, img.assetType, img.section, actor, planOf(img).requirement);
  const { audit } = await import("../audit");
  await audit(actor, "editorial.image.regenerate", imageId, { draftId: img.draftId, assetType: img.assetType, previous: img.mediaId, outcome });
  log.info("draft image regeneration requested", { operation: "draft_images", outcome });
  const [now] = rowsOf<Row>(await db.execute(sql`select * from seo_draft_images where id = ${imageId}`));
  return { image: toImage(now!) };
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
  } else if (!img.section || (await placeInline(db, img.postId, img.section, saved.alt, saved.src, actor)) !== "placed") {
    throw new CallbackError("The diagram's place in the draft is gone (its section was removed): add the image in the editor.", 409, "conflict");
  }
  const previous = { mediaId: img.mediaId, src: img.src, format: (img.diagramSource?.format as string | undefined) ?? null };
  const { drawioToMermaid } = await import("../diagrams/mermaid");
  await record(
    db,
    img.id,
    saved.mediaId,
    { status: "inserted", jobId: img.jobId, diagramSource: { format: "drawio", title: saved.title, drawio: saved.drawio, cells: saved.cells, labels: drawioLabels(model), mermaid: drawioToMermaid(model), editedBy: actor.label, editedAt: new Date().toISOString(), previous }, credit: `Drawn by the site from a draw.io file edited by ${actor.label}; not drawn by an image model`, note: `Replaced from an edited .drawio file by ${actor.label}.` },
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
