import fs from "node:fs";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { CallbackError } from "@/lib/seo-agent/callbacks";
import { auditRow, editorialChecks, isTechnical, REVIEW_CHECKLIST, VISUAL_REQUIREMENTS, visualChecks, type ImageFact } from "./checks";
import { loadImages, loadPost, sectionText } from "./facts";
import { getRun, settleSource, writeAudits, writeChecks } from "./store";
import { VISUAL_ASPECTS, type AgentSource, type QualityRun, type VisualAuditRow } from "./types";

/**
 * Article quality validation (D-180): the callbacks the two agent flows use (seo-agent app/flows/visual_audit.py and
 * editorial_quality.py, through the web app's internal API).
 *
 * - GET  /editorial/quality/runs/:id/images         the images to audit, where each sits, and the requirements
 * - GET  /editorial/quality/runs/:id/images/:key    one image's actual file, as a downscaled JPEG (a run pod has no
 *                                                   internet and no storage credentials)
 * - POST /editorial/quality/runs/:id/visual         the Visual Auditor's result (or why there is none)
 * - GET  /editorial/quality/runs/:id/article        the article, its facts and sources, the style guide and checklist
 * - POST /editorial/quality/runs/:id/editorial      the Editorial Quality Reviewer's result (or why there is none)
 *
 * A result is taken only from the flow run the check run started, while that source is still pending: a late result
 * of a replaced run is refused (409). Nothing here changes the post or its images: an audit suggests, a person decides.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = (e: z.ZodError) => new CallbackError(`Invalid request: ${e.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");

async function runFor(db: Db, id: string): Promise<QualityRun> {
  if (!UUID.test(id)) throw new CallbackError("Not a check run id.", 400, "invalid");
  const run = await getRun(db, id);
  if (!run) throw new CallbackError("Check run not found.", 404, "not_found");
  return run;
}

/** The run must still wait for this source, and the result must come from the flow run it started. */
function assertPending(run: QualityRun, source: AgentSource, flowRunId: string | null | undefined) {
  if (run.status !== "running") throw new CallbackError(`This check run is ${run.status}: a newer one replaced it, or it already finished.`, 409, "conflict");
  if (!run.pending.includes(source)) throw new CallbackError(`This check run already has its ${source} result.`, 409, "conflict");
  const expected = run.agentRuns[source];
  if (expected && flowRunId && expected !== flowRunId) throw new CallbackError(`This check run waits for flow run ${expected}, not ${flowRunId}.`, 409, "conflict");
}

async function postAndImages(db: Db, run: QualityRun) {
  const post = await loadPost(db, run.postId);
  if (!post) throw new CallbackError("The post is gone (deleted or in the trash).", 404, "not_found");
  return { post, images: await loadImages(db, post) };
}

/** What the Visual Auditor's VisualAsset.purpose calls each image (it has no "social"). */
const purposeOf = (i: ImageFact): "featured" | "inline" | "infographic" => (i.role === "featured" || i.role === "social" ? "featured" : i.role === "infographic" ? "infographic" : "inline");

// --- the Visual Auditor ----------------------------------------------------------------------------------------------

export async function qualityImages(runId: string) {
  const db = await getDb();
  const run = await runFor(db, runId);
  const { post, images } = await postAndImages(db, run);
  return {
    runId: run.id,
    status: run.status,
    pending: run.pending,
    article: { title: post.title, summary: post.description, path: post.path },
    // Every aspect except the diagram one applies to every image; the diagram one only to infographics and diagrams.
    requirements: VISUAL_ASPECTS.filter((a) => a !== "diagram").map((a) => VISUAL_REQUIREMENTS[a]),
    diagramRequirements: [VISUAL_REQUIREMENTS.diagram],
    images: images.map((i) => ({
      key: i.key,
      src: i.src,
      role: i.role,
      purpose: purposeOf(i),
      alt: i.alt,
      caption: i.caption,
      section: i.section,
      // What the image must agree with (a diagram above all): the text of its section.
      sectionText: i.role === "inline" || i.role === "infographic" ? sectionText(post.body, i.section) : "",
      width: i.width,
      height: i.height,
      infographic: i.infographic,
      // D-209: drawn by the site from a draw.io file; the diagram in words (every part and arrow) for the auditor to
      // compare the picture with, alongside the section's text.
      drawio: Boolean(i.drawio),
      diagramText: i.drawio ? i.description.slice(0, 4000) : "",
      // A broken reference cannot be shown to the auditor: it is reported as failed without a model call.
      available: i.resolved,
    })),
  };
}

async function originalBytes(db: Db, img: ImageFact): Promise<Buffer | null> {
  if (img.mediaId) {
    const [m] = await db.select({ key: schema.media.storageKey }).from(schema.media).where(eq(schema.media.id, img.mediaId));
    if (!m?.key) return null;
    const { getObject } = await import("@/lib/storage");
    const obj = await getObject(m.key);
    return obj?.Body ? Buffer.from(await obj.Body.transformToByteArray()) : null;
  }
  const { readLocalImage } = await import("@/lib/images");
  const local = readLocalImage(img.src);
  if (local) return fs.readFileSync(local.file);
  const { findSiteImage, siteImageBody } = await import("@/lib/site-images");
  const row = await findSiteImage(img.src);
  if (!row) return null;
  return (await siteImageBody(row, row.servedPath))?.bytes ?? null;
}

/** One image's actual file as a JPEG no larger than the review copy the media reviewer sees (SVG and GIF rendered). */
export async function qualityImageData(runId: string, key: string) {
  const db = await getDb();
  const run = await runFor(db, runId);
  const { images } = await postAndImages(db, run);
  const img = images.find((i) => i.key === key);
  if (!img) throw new CallbackError(`The post shows no image "${key}" (it changed since the check run started).`, 404, "not_found");
  if (!img.resolved) throw new CallbackError(`${img.src} is not a stored, public image.`, 404, "not_found");
  const bytes = await originalBytes(db, img);
  if (!bytes) throw new CallbackError(`The file of ${img.src} could not be read from storage.`, 404, "not_found");
  const [{ default: sharp }, { REVIEW_SIDE }] = await Promise.all([import("sharp"), import("@/lib/media-gen/service")]);
  const out = await sharp(bytes, { animated: false }).rotate().resize({ width: REVIEW_SIDE, height: REVIEW_SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  return { key: img.key, contentType: "image/jpeg", data: out.data.toString("base64"), width: out.info.width, height: out.info.height, originalWidth: img.width, originalHeight: img.height };
}

const auditBody = z.object({
  flowRunId: z.string().max(100).nullish(),
  model: z.string().max(200).nullish(),
  /** Set when no audit could be made at all (the vision model failed, timed out or is not configured). */
  error: z.string().max(2000).nullish(),
  audits: z
    .array(
      z.object({
        key: z.string().min(1).max(40),
        verdict: z.string().max(20),
        score: z.number().min(0).max(1).nullish(),
        issues: z.array(z.string().max(1000)).max(30).default([]),
        altTextOk: z.boolean().nullish(),
        suggestedAlt: z.string().max(500).default(""),
        missing: z.array(z.string().max(300)).max(30).default([]),
      }),
    )
    .max(100)
    .default([]),
  /** Images the flow could not show the auditor, and why (unreadable file, too large, unsupported format). */
  unreadable: z.array(z.object({ key: z.string().min(1).max(40), reason: z.string().max(500) })).max(100).default([]),
  summary: z.string().max(4000).default(""),
});

/** A broken reference (no stored, public image at that address): failed, its aspects not judged. */
function brokenRow(img: ImageFact, flowRunId: string | null, model: string | null, reason: string): VisualAuditRow {
  const aspects: VisualAuditRow["aspects"] = {};
  for (const a of VISUAL_ASPECTS) if (a !== "diagram" || img.infographic) aspects[a] = "unverified";
  return { imageKey: img.key, src: img.src, mediaId: img.mediaId, role: img.role, verdict: "fail", score: null, aspects, issues: [reason], suggestedAlt: null, model, flowRunId };
}

/** POST /editorial/quality/runs/:id/visual: every image gets a row; one without a result is unverified, never passed. */
export async function qualityVisualResult(runId: string, raw: unknown) {
  const p = auditBody.safeParse(raw ?? {});
  if (!p.success) throw invalid(p.error);
  const b = p.data;
  const db = await getDb();
  const run = await runFor(db, runId);
  assertPending(run, "visual", b.flowRunId);
  const { images } = await postAndImages(db, run);
  const flowRunId = b.flowRunId ?? run.agentRuns.visual ?? null;
  const model = b.model ?? null;
  const byKey = new Map(b.audits.map((a) => [a.key, a]));
  const unreadable = new Map(b.unreadable.map((u) => [u.key, u.reason]));
  const rows = images.map((img) => {
    if (!img.resolved) return brokenRow(img, flowRunId, model, `Broken reference: ${img.src} is not a stored, public image.`);
    const a = byKey.get(img.key);
    if (a) return auditRow(img, { key: a.key, verdict: a.verdict, score: a.score ?? null, issues: a.issues, altTextOk: a.altTextOk ?? null, suggestedAlt: a.suggestedAlt, missing: a.missing }, { model, flowRunId });
    const why = unreadable.get(img.key) ?? b.error ?? "the Visual Auditor returned no result for this image";
    return auditRow(img, null, { model, flowRunId, error: why });
  });
  await writeAudits(db, run.id, run.postId, rows);
  await writeChecks(db, run.id, visualChecks(rows, b.error ?? null));
  const after = await settleSource(db, run.id, "visual");
  return { runId: run.id, images: rows.length, status: after?.status ?? run.status, readiness: after?.readiness ?? null };
}

// --- the Editorial Quality Reviewer ----------------------------------------------------------------------------------

type Fact = { claim: string; source_url: string; source_title: string; confidence?: number | null };

/** Phase 6's research brief, when that table exists: its claims with their sources. */
async function researchFacts(db: Db, calendarId: string | null): Promise<Fact[]> {
  if (!calendarId) return [];
  const [t] = rowsOf<{ t: string | null }>(await db.execute(sql`select to_regclass('public.seo_editorial_research')::text as t`));
  if (!t?.t) return [];
  const [row] = rowsOf<{ r: unknown }>(await db.execute(sql`select to_jsonb(x) as r from seo_editorial_research x where x.calendar_id = ${calendarId} order by x.created_at desc limit 1`));
  if (!row) return [];
  const r = (typeof row.r === "string" ? JSON.parse(row.r) : row.r) as Record<string, unknown>;
  const sources = Array.isArray(r.sources) ? (r.sources as Record<string, unknown>[]) : [];
  const claims = Array.isArray(r.claims) ? (r.claims as Record<string, unknown>[]) : [];
  const url = (c: Record<string, unknown>) => String(c.source_url ?? c.sourceUrl ?? c.url ?? "");
  const out: Fact[] = claims
    .filter((c) => c.verified !== false)
    .map((c) => ({ claim: String(c.claim ?? "").slice(0, 600), source_url: url(c).slice(0, 500), source_title: String(c.source_title ?? c.sourceTitle ?? "").slice(0, 200), confidence: typeof c.confidence === "number" ? c.confidence : null }))
    .filter((f) => f.claim);
  for (const s of sources) {
    const u = url(s);
    if (u && !out.some((f) => f.source_url === u)) out.push({ claim: String(s.summary ?? s.title ?? "Source").slice(0, 600), source_url: u.slice(0, 500), source_title: String(s.title ?? "").slice(0, 200) });
  }
  return out.slice(0, 80);
}

export async function qualityArticle(runId: string) {
  const db = await getDb();
  const run = await runFor(db, runId);
  const post = await loadPost(db, run.postId);
  if (!post) throw new CallbackError("The post is gone (deleted or in the trash).", 404, "not_found");
  const facts = await researchFacts(db, run.calendarId);
  for (const s of post.sources) {
    if (s.url && !facts.some((f) => f.source_url === s.url)) facts.push({ claim: s.title || s.publisher || s.url, source_url: s.url, source_title: s.title || s.publisher || "" });
  }
  const { siteStyleGuide } = await import("@/lib/seo-intel/site-style-guide");
  return {
    runId: run.id,
    status: run.status,
    pending: run.pending,
    title: post.title,
    body: post.body,
    facts: facts.slice(0, 100),
    styleGuide: siteStyleGuide(),
    checklist: REVIEW_CHECKLIST,
    technical: isTechnical(post),
  };
}

const reviewBody = z.object({
  flowRunId: z.string().max(100).nullish(),
  model: z.string().max(200).nullish(),
  /** Set when the reviewer gave no result (model failure, timeout, budget). */
  error: z.string().max(2000).nullish(),
  verdict: z.string().max(20).default(""),
  score: z.number().min(0).max(1).nullish(),
  issues: z
    .array(z.object({ severity: z.string().max(20), category: z.string().max(60).default(""), location: z.string().max(500).default(""), problem: z.string().max(2000), suggestion: z.string().max(2000).default("") }))
    .max(100)
    .default([]),
  unsupportedClaims: z.array(z.string().max(1000)).max(50).default([]),
  summary: z.string().max(4000).default(""),
});

/** POST /editorial/quality/runs/:id/editorial: the reviewer's result → the editorial checks. */
export async function qualityEditorialResult(runId: string, raw: unknown) {
  const p = reviewBody.safeParse(raw ?? {});
  if (!p.success) throw invalid(p.error);
  const b = p.data;
  const db = await getDb();
  const run = await runFor(db, runId);
  assertPending(run, "editorial", b.flowRunId);
  const post = await loadPost(db, run.postId);
  const technical = post ? isTechnical(post) : true;
  const checks = b.error ? editorialChecks({ error: b.error }, technical) : editorialChecks({ verdict: b.verdict, score: b.score ?? null, issues: b.issues, unsupportedClaims: b.unsupportedClaims, summary: b.summary, model: b.model ?? null }, technical);
  await writeChecks(db, run.id, checks);
  const after = await settleSource(db, run.id, "editorial");
  return { runId: run.id, checks: checks.length, status: after?.status ?? run.status, readiness: after?.readiness ?? null };
}
