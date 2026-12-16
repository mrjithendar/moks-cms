import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordEditorialImage } from "../metrics";
import { sectionsOf, type Section, type SectionTarget } from "../media-gen/plan";
import { visualNeed } from "./visual-need";
import type { Actor } from "../posts";

/**
 * Images in the editorial pipeline (D-153). After a calendar draft is written into its post, besides the cover
 * (handoff.ts), the pipeline asks for the owner's number of article images and infographics, the same job types the
 * editor's one-click buttons make (D-147): an article image is an image_generation_flow job from the section's own
 * text (3:2); an infographic is drafted by the Visual crew from the section and drawn by the site, so its words and
 * numbers are checked against the text (D-141, D-142) and never drawn by an image model. Each finished image is
 * inserted at the end of its section in the draft, which is never a published post; the publishing checks then
 * validate it (alt text, a stored local image) like any image, and a person sees and can remove it in the editor.
 * Both numbers start empty: no article image or infographic is made until the owner sets them.
 */
export const IMAGES_SETTINGS_KEY = "editorial_images";

const count = (max: number) => z.union([z.number().int().min(1).max(max), z.null()]);
/** KAN-174 (D-390): the site's visual style, added to every cover and illustration prompt of a draft. */
export const STYLE_PROFILE_MAX = 300;
export const imagesSettingsSchema = z.object({
  articleImages: count(6),
  infographics: count(3),
  styleProfile: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.union([z.string().trim().max(STYLE_PROFILE_MAX), z.null()])).default(null),
});
export type ImagesSettings = z.infer<typeof imagesSettingsSchema>;
export const DEFAULT_IMAGES_SETTINGS: ImagesSettings = { articleImages: null, infographics: null, styleProfile: null };

export async function getImagesSettings(db?: Db): Promise<ImagesSettings> {
  db ??= await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, IMAGES_SETTINGS_KEY));
  const parsed = imagesSettingsSchema.safeParse({ ...DEFAULT_IMAGES_SETTINGS, ...((row?.value as object | undefined) ?? {}) });
  return parsed.success ? parsed.data : DEFAULT_IMAGES_SETTINGS;
}

export class ImagesSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveImagesSettings(raw: unknown, actorId: string | null) {
  const before = await getImagesSettings();
  // KAN-174: a request without the style profile (an older form or script) keeps the saved one.
  const body = raw && typeof raw === "object" && !("styleProfile" in raw) ? { ...raw, styleProfile: before.styleProfile } : (raw ?? {});
  const parsed = imagesSettingsSchema.safeParse(body);
  if (!parsed.success) throw new ImagesSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: IMAGES_SETTINGS_KEY, value: parsed.data, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: parsed.data, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after: parsed.data };
}

export type PipelineImage = {
  kind: "article" | "infographic";
  target: SectionTarget;
  jobId: string | null;
  status: "requested" | "inserted" | "failed";
  note?: string;
  mediaId?: string;
};

const targetOf = (s: Section): SectionTarget => ({ heading: s.heading, level: s.level, ordinal: s.ordinal, index: s.index });

/**
 * Which sections get images (pure): only headed sections without a visual, and only where a visual helps the reader
 * (visual-need.ts, D-348): the owner's numbers are a maximum. Diagrams go to the sections that relate the most terms,
 * figures, dates or steps; illustrations to the longest of the rest that explain how or why something works. Never two
 * images in one section, never a framing section (introduction, conclusion, FAQ…). `reasons` says why each was chosen.
 */
export function chooseSections(body: string, settings: Pick<ImagesSettings, "articleImages" | "infographics">, exclude: ReadonlySet<number> = new Set()): { article: SectionTarget[]; infographic: SectionTarget[]; reasons: Map<number, string> } {
  // KAN-174: `exclude`, sections the writer's image requirements already gave an image.
  const needs = sectionsOf(body)
    .filter((s) => !exclude.has(s.index))
    .map((s) => ({ s, need: visualNeed(s) }));
  const infographic = settings.infographics
    ? needs
        .filter((n) => n.need.diagramScore > 0)
        .sort((a, b) => b.need.diagramScore - a.need.diagramScore)
        .slice(0, settings.infographics)
    : [];
  const taken = new Set(infographic.map((n) => n.s.index));
  const article = settings.articleImages
    ? needs
        .filter((n) => !taken.has(n.s.index) && n.need.illustrationScore > 0)
        .sort((a, b) => b.need.illustrationScore - a.need.illustrationScore)
        .slice(0, settings.articleImages)
    : [];
  const reasons = new Map<number, string>();
  for (const n of infographic) reasons.set(n.s.index, n.need.reason);
  for (const n of article) reasons.set(n.s.index, n.need.kind === "illustration" ? n.need.reason : `${n.s.words} words explaining the section's idea: one picture can show it.`);
  return { article: article.map((n) => targetOf(n.s)), infographic: infographic.map((n) => targetOf(n.s)), reasons };
}

/** The sections' text (heading and body) by target, for prompts and infographic drafts. */
function sectionText(body: string, t: SectionTarget): string {
  const s = sectionsOf(body).find((x) => x.level === t.level && x.heading === t.heading && x.ordinal === t.ordinal) ?? sectionsOf(body)[t.index];
  return s ? `${s.heading}\n\n${s.text}` : "";
}

/** Ask for the article images and infographics of a drafted post (once per draft). Returns what was requested. */
export async function requestPipelineImages(db: Db, item: { id: string; post_id: string }, actor: Actor): Promise<PipelineImage[]> {
  const settings = await getImagesSettings(db);
  if (!settings.articleImages && !settings.infographics) return [];
  const [post] = rowsOf<{ title: string; description: string; body: string }>(await db.execute(sql`select title, description, body from post where id = ${item.post_id}`));
  if (!post) return [];
  const chosen = chooseSections(post.body, settings);
  const images: PipelineImage[] = [];
  const [{ createJob }, { inlinePrompt, simpleRequest }, { createInfographicJob }] = await Promise.all([import("../media-gen/jobs"), import("../media-gen/simple"), import("../infographics/jobs")]);
  for (const target of chosen.infographic) {
    try {
      const { job } = await createInfographicJob(actor, { title: post.title, summary: post.description, body: sectionText(post.body, target), focus: target.heading });
      images.push({ kind: "infographic", target, jobId: job.id, status: "requested" });
    } catch (err) {
      images.push({ kind: "infographic", target, jobId: null, status: "failed", note: `not requested: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) });
    }
  }
  for (const target of chosen.article) {
    try {
      const created = await createJob({ kind: "person", actor }, simpleRequest(inlinePrompt(post.title, sectionText(post.body, target)), null, { purpose: "illustration", postId: item.post_id }), { sitePrompt: true });
      images.push({ kind: "article", target, jobId: created.job.id, status: "requested" });
    } catch (err) {
      images.push({ kind: "article", target, jobId: null, status: "failed", note: `not requested: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) });
    }
  }
  await saveImages(db, item.id, images);
  for (const i of images) recordEditorialImage(i.kind, i.status === "requested" ? "requested" : "failed");
  log.info("pipeline images requested", { operation: "editorial_images", outcome: `${images.filter((i) => i.status === "requested").length} requested` });
  return images;
}

async function saveImages(db: Db, calendarId: string, images: PipelineImage[]) {
  await db.execute(sql`update seo_editorial_calendar set brief = brief || ${JSON.stringify({ images })}::jsonb, updated_at = now() where id = ${calendarId}`);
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

/**
 * Follow the requested images: insert each finished one, mark failures. Returns how many are still running. A
 * failed article image or infographic never blocks publishing (only the cover is required); its reason is kept.
 */
export async function settlePipelineImages(db: Db, item: { id: string; post_id: string; brief: Record<string, unknown> | null }, actor: Actor): Promise<{ pending: number; inserted: number; failed: number; images: PipelineImage[] }> {
  const images = (Array.isArray(item.brief?.images) ? (item.brief!.images as PipelineImage[]) : []).map((i) => ({ ...i }));
  let changed = false;
  const before = new Map(images.map((i, n) => [n, i.status]));
  for (const img of images) {
    if (img.status !== "requested" || !img.jobId) continue;
    const [job] = rowsOf<{ status: string; error_message: string | null; brief: Record<string, unknown> | null }>(await db.execute(sql`select status, error_message, brief from media_generation_job where id = ${img.jobId}`));
    if (!job) {
      Object.assign(img, { status: "failed", note: "the job no longer exists" });
      changed = true;
      continue;
    }
    if (["failed", "cancelled"].includes(job.status)) {
      Object.assign(img, { status: "failed", note: (job.error_message ?? job.status).slice(0, 300) });
      changed = true;
      continue;
    }
    if (job.status !== "completed") continue;
    try {
      if (img.kind === "article") {
        const [m] = rowsOf<{ id: string; filename: string; alt: string }>(
          await db.execute(sql`select m.id, m.filename, m.alt from image_generation g join media m on m.id = g.media_id where g.job_id = ${img.jobId} and m.status = 'ready' order by g.attempt desc, g.variant limit 1`),
        );
        if (!m || !m.alt.trim()) {
          Object.assign(img, { status: "failed", note: m ? "the image has no alt text" : "the job kept no image" });
        } else {
          const { mediaSrc } = await import("../media");
          const ok = await insertImage(db, item.post_id, img.target, m.alt, mediaSrc(m), actor);
          Object.assign(img, ok ? { status: "inserted", mediaId: m.id } : { status: "failed", note: "its section is no longer in the draft" });
        }
      } else {
        const spec = (job.brief as { spec?: unknown } | null)?.spec;
        if (!spec) {
          Object.assign(img, { status: "failed", note: "the Visual crew's draft is missing" });
        } else {
          const { saveInfographic } = await import("../infographics/service");
          const saved = await saveInfographic(actor, { spec, context: `posts/${item.post_id}` });
          const ok = await insertImage(db, item.post_id, img.target, saved.alt, saved.src, actor);
          Object.assign(img, ok ? { status: "inserted", mediaId: saved.mediaId } : { status: "failed", note: "its section is no longer in the draft" });
        }
      }
    } catch (err) {
      // A post edited at the same moment (version conflict) is tried again on the next tick.
      if ((err as { status?: number }).status === 409) continue;
      Object.assign(img, { status: "failed", note: `${err instanceof Error ? err.message : String(err)}`.slice(0, 300) });
    }
    changed = true;
  }
  if (changed) {
    await saveImages(db, item.id, images);
    images.forEach((i, n) => {
      if (before.get(n) === "requested" && i.status !== "requested") recordEditorialImage(i.kind, i.status);
    });
  }
  return {
    pending: images.filter((i) => i.status === "requested").length,
    inserted: images.filter((i) => i.status === "inserted").length,
    failed: images.filter((i) => i.status === "failed").length,
    images,
  };
}

/** One line for the item's note: what the images came to. */
export function imagesNote(s: { inserted: number; failed: number; images: PipelineImage[] }): string | null {
  if (!s.images.length) return null;
  const failed = s.images.filter((i) => i.status === "failed");
  return [s.inserted ? `${s.inserted} image${s.inserted === 1 ? "" : "s"} added to the draft` : "", failed.length ? `${failed.length} not made (${failed.map((f) => `${f.kind} for "${f.target.heading}": ${f.note ?? "failed"}`).join("; ")})` : ""].filter(Boolean).join("; ") || null;
}
