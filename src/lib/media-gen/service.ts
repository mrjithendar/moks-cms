import { createHash } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { log } from "../log";
import { jobLog } from "./job-log";
import { inspectImage, mediaSrc, sanitizeFilename, sniffContentType } from "../media";
import { copyObject, deleteObject, getObject, headObject, mediaObjectKey, normaliseContext, putObject, tempObjectKey } from "../storage";
import { mediaCapabilities, mediaLimits, type ImageControls, type VideoControls } from "./capabilities";
import { aspectLabel } from "./catalog";
import { generateImages, mediaGateway, MediaGenError, startVideo, videoContent, videoStatus, type MediaGateway } from "./litellm";

/**
 * ImageGenerationService (D-112): the one place that talks to the image and video backend (LiteLLM's media API,
 * lib/media-gen/litellm.ts), checks what comes back and keeps it. The prompt work (brief, prompt engineering, review,
 * metadata) is the Visual crew's, in the SEO agent, through LiteLLM's text models; nothing here calls a text model.
 *
 * - generateImageCandidates: one attempt of a job: asks for the job's count (in as many requests as the model needs),
 *   verifies each file by its content (an allowed raster format, decodable, within the size limits), stores it under
 *   the private tmp prefix and records it in image_generation (status succeeded).
 * - startVideoCandidate / pollVideoCandidates: a clip takes minutes; its LiteLLM video id is kept and polled, and the
 *   first poll that finds it done downloads it (claimed with a status change, so only one replica does).
 * - reviewCopy: a downscaled JPEG of a candidate for the reviewer and metadata agents (computed, never stored).
 * - keepOutputs: the job's chosen results are copied into the media library (originals, with the metadata on the media
 *   row); the rest are dropped. Idempotent: a result already kept returns its media item, so a retried or reprocessed
 *   completion never makes a second media item.
 */

export type JobRow = typeof schema.mediaGenerationJob.$inferSelect;
export type OutputRow = typeof schema.imageGeneration.$inferSelect;
type Env = Record<string, string | undefined>;
export type ServiceDeps = { env?: Env; fetchImpl?: typeof fetch; signal?: AbortSignal };

export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
/** The longest side of the copy a vision model is shown (media reviewer, Visual Auditor). */
export const REVIEW_SIDE = 1280;
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const md5 = (b: Buffer) => createHash("md5").update(b).digest("base64");

async function env(deps: ServiceDeps): Promise<Env> {
  return deps.env ?? (await (await import("../runtime-settings")).effectiveEnv());
}

async function gateway(deps: ServiceDeps): Promise<MediaGateway> {
  const gw = mediaGateway(await env(deps));
  if (!gw) throw new MediaGenError("not_configured", 503);
  return gw;
}

export type OutputSummary = { id: string; kind: "image" | "video"; attempt: number; variant: number; status: string; width: number | null; height: number | null; contentType: string | null; sizeBytes: number | null; error?: string | null };

const summary = (r: OutputRow): OutputSummary => ({
  id: r.id,
  kind: r.kind === "video" ? "video" : "image",
  attempt: r.attempt ?? 1,
  variant: r.variant ?? 1,
  status: r.status,
  width: r.width,
  height: r.height,
  contentType: r.contentType,
  sizeBytes: r.sizeBytes,
  error: r.errorCode,
});

type Req = {
  size?: string;
  quality?: string;
  background?: string;
  outputFormat?: string;
  seconds?: string;
  referenceMediaId?: string;
};

/** The reference image a job names (a media library image), for edits and image-to-video. */
async function referenceOf(req: Req): Promise<{ bytes: Buffer; contentType: string; filename: string } | undefined> {
  if (!req.referenceMediaId) return undefined;
  const db = await getDb();
  const [m] = await db.select().from(schema.media).where(eq(schema.media.id, req.referenceMediaId));
  if (!m || m.kind !== "images" || m.status !== "ready") throw new MediaGenError("unsupported", 400, "the reference image is no longer in the media library");
  if (m.sizeBytes > MAX_REFERENCE_BYTES) throw new MediaGenError("unsupported", 400, "the reference image is larger than 20 MB");
  const obj = await getObject(m.storageKey);
  if (!obj?.Body) throw new MediaGenError("unsupported", 400, "the reference image's file is missing");
  const bytes = Buffer.from(await obj.Body.transformToByteArray());
  return { bytes, contentType: m.contentType, filename: m.filename };
}

async function addUsage(jobId: string, add: { requests?: number; images?: number; videos?: number; seconds?: number; costUsd?: number | null }) {
  const db = await getDb();
  const cost = add.costUsd ?? null;
  await db.execute(sql`update media_generation_job set usage = jsonb_strip_nulls(jsonb_build_object(
      'requests', coalesce((usage->>'requests')::int, 0) + ${add.requests ?? 0},
      'images', coalesce((usage->>'images')::int, 0) + ${add.images ?? 0},
      'videos', coalesce((usage->>'videos')::int, 0) + ${add.videos ?? 0},
      'seconds', coalesce((usage->>'seconds')::numeric, 0) + ${add.seconds ?? 0},
      'costUsd', case when ${cost}::numeric is null then (usage->>'costUsd')::numeric else round(coalesce((usage->>'costUsd')::numeric, 0) + ${cost}::numeric, 6) end
    )), updated_at = now() where id = ${jobId}`);
}

/**
 * One attempt: `count` images (the job's) for `prompt`, verified and kept as candidates. A model that returns fewer
 * images than asked is asked again, at most once per missing image.
 */
export async function generateImageCandidates(job: JobRow, input: { prompt: string; attempt: number }, deps: ServiceDeps = {}): Promise<OutputSummary[]> {
  if (job.kind !== "image") throw new MediaGenError("unsupported", 400, "not an image job");
  const e = await env(deps);
  const gw = await gateway({ ...deps, env: e });
  const caps = await mediaCapabilities({ env: e, fetchImpl: deps.fetchImpl, storage: true });
  if (!caps.image.enabled || !caps.image.controls) throw new MediaGenError("model", 503, caps.image.reason);
  const controls = caps.image.controls as ImageControls;
  const req = job.request as Req;
  const reference = await referenceOf(req);
  if (reference && !controls.reference) throw new MediaGenError("unsupported", 400, "this model does not take a reference image");
  const limits = mediaLimits(e);
  const want = Math.max(1, Math.min(job.requestedCount, controls.maxCount));
  const db = await getDb();
  const outputs: OutputSummary[] = [];
  let requests = 0;
  let cost: number | null = null;
  const started = Date.now();
  log.info("LiteLLM image request started", jobLog(job, { event: "media_litellm_request", attempt: input.attempt, count: want, size: req.size ?? null, modelAlias: gw.imageModel }));
  while (outputs.length < want && requests < want) {
    const n = Math.min(controls.perRequest, want - outputs.length);
    let result;
    try {
      result = await generateImages(gw, { prompt: input.prompt, n, size: req.size, quality: req.quality, background: req.background, outputFormat: req.outputFormat, reference, timeoutMs: limits.imageTimeoutMs, signal: deps.signal }, deps.fetchImpl);
    } catch (err) {
      requests += 1;
      await addUsage(job.id, { requests: 1 });
      if (outputs.length && err instanceof MediaGenError && err.code !== "cancelled") {
        log.warn("an extra image request failed; keeping the images already made", { jobId: job.id, code: err.code, detail: err.detail });
        break;
      }
      throw err;
    }
    requests += 1;
    if (result.costUsd !== null) cost = (cost ?? 0) + result.costUsd;
    for (const img of result.images) {
      if (outputs.length >= want) break;
      const check = inspectImage(img.bytes);
      if (!check.ok || !["image/jpeg", "image/png", "image/webp"].includes(check.contentType)) {
        log.warn("generated file is not an allowed image", { jobId: job.id, error: check.ok ? check.contentType : check.error });
        continue;
      }
      const id = crypto.randomUUID();
      const tempKey = tempObjectKey(id, check.ext);
      await putObject(tempKey, img.bytes, { contentType: check.contentType, cacheControl: "private, no-store", contentMd5: md5(img.bytes) });
      const variant = outputs.length + 1;
      await db.insert(schema.imageGeneration).values({
        id,
        kind: "image",
        userId: job.userId,
        jobId: job.id,
        attempt: input.attempt,
        variant,
        prompt: input.prompt,
        model: gw.imageModel,
        aspectRatio: req.size ? aspectLabel(req.size) : "auto",
        imageSize: req.size ?? "auto",
        promptSha256: sha256(Buffer.from(input.prompt)),
        promptChars: input.prompt.length,
        status: "succeeded",
        tempKey,
        contentType: check.contentType,
        sizeBytes: img.bytes.length,
        width: check.width,
        height: check.height,
        checksumSha256: sha256(img.bytes),
        latencyMs: Date.now() - started,
        details: { size: req.size ?? null, quality: req.quality ?? null, background: req.background ?? null, outputFormat: req.outputFormat ?? null, reference: req.referenceMediaId ?? null, ...(img.revisedPrompt ? { revisedPrompt: img.revisedPrompt } : {}) },
        completedAt: new Date(),
      });
      outputs.push({ id, kind: "image", attempt: input.attempt, variant, status: "succeeded", width: check.width, height: check.height, contentType: check.contentType, sizeBytes: img.bytes.length });
    }
  }
  await addUsage(job.id, { requests, images: outputs.length, costUsd: cost });
  await dropIfEnded(job.id);
  if (!outputs.length) throw new MediaGenError("invalid_image", 502);
  log.info("images generated", jobLog(job, { event: "media_image_generated", attempt: input.attempt, images: outputs.length, requests, durationMs: Date.now() - started, size: req.size ?? null }));
  return outputs;
}

/** Start one clip (videos are one per job). Its LiteLLM video id is kept in `operation`. */
export async function startVideoCandidate(job: JobRow, input: { prompt: string; attempt: number }, deps: ServiceDeps = {}): Promise<OutputSummary[]> {
  if (job.kind !== "video") throw new MediaGenError("unsupported", 400, "not a video job");
  const e = await env(deps);
  const gw = await gateway({ ...deps, env: e });
  const caps = await mediaCapabilities({ env: e, fetchImpl: deps.fetchImpl, storage: true });
  if (!caps.video.enabled || !caps.video.controls) throw new MediaGenError("model", 503, caps.video.reason);
  const controls = caps.video.controls as VideoControls;
  const req = job.request as Req;
  const reference = await referenceOf(req);
  if (reference && !controls.reference) throw new MediaGenError("unsupported", 400, "this video model does not take a reference image");
  const limits = mediaLimits(e);
  const started = await startVideo(gw, { prompt: input.prompt, size: req.size, seconds: req.seconds, reference, timeoutMs: Math.min(limits.imageTimeoutMs, 120_000) }, deps.fetchImpl);
  const id = crypto.randomUUID();
  const db = await getDb();
  await db.insert(schema.imageGeneration).values({
    id,
    kind: "video",
    userId: job.userId,
    jobId: job.id,
    attempt: input.attempt,
    variant: 1,
    prompt: input.prompt,
    model: gw.videoModel,
    aspectRatio: req.size ? aspectLabel(req.size) : "auto",
    imageSize: req.size ?? "auto",
    durationSeconds: req.seconds ? Number(req.seconds) : null,
    promptSha256: sha256(Buffer.from(input.prompt)),
    promptChars: input.prompt.length,
    status: started.status === "failed" ? "failed" : "running",
    errorCode: started.status === "failed" ? "refused" : null,
    operation: started.id,
    details: { size: req.size ?? null, seconds: req.seconds ?? null, reference: req.referenceMediaId ?? null },
  });
  await addUsage(job.id, { requests: 1, costUsd: started.costUsd });
  await dropIfEnded(job.id);
  if (started.status === "failed") throw new MediaGenError("refused", 422, started.error);
  return [{ id, kind: "video", attempt: input.attempt, variant: 1, status: "running", width: null, height: null, contentType: null, sizeBytes: null }];
}

/**
 * Check the job's clips that are still being made; download the ones that are done. Safe from several replicas:
 * a clip is claimed (running → finalizing) before it is downloaded, and handed back if the download fails.
 */
export async function pollVideoCandidates(job: JobRow, deps: ServiceDeps = {}, now = Date.now()): Promise<{ outputs: OutputSummary[]; progress: number | null }> {
  const e = await env(deps);
  const gw = await gateway({ ...deps, env: e });
  const limits = mediaLimits(e);
  const db = await getDb();
  const rows = await db.select().from(schema.imageGeneration).where(and(eq(schema.imageGeneration.jobId, job.id), eq(schema.imageGeneration.kind, "video"), eq(schema.imageGeneration.status, "running")));
  let progress: number | null = null;
  for (const r of rows) {
    if (!r.operation) continue;
    if (now - r.createdAt.getTime() > limits.videoTimeoutMs) {
      await db.update(schema.imageGeneration).set({ status: "failed", errorCode: "timeout", completedAt: new Date(now) }).where(and(eq(schema.imageGeneration.id, r.id), eq(schema.imageGeneration.status, "running")));
      continue;
    }
    const st = await videoStatus(gw, r.operation, 30_000, deps.fetchImpl);
    if (st.progress !== null) progress = st.progress;
    if (st.status === "failed") {
      await db.update(schema.imageGeneration).set({ status: "failed", errorCode: /policy|safety|block/i.test(st.error ?? "") ? "refused" : "unavailable", details: { ...(r.details ?? {}), error: st.error ?? null }, completedAt: new Date(now) }).where(and(eq(schema.imageGeneration.id, r.id), eq(schema.imageGeneration.status, "running")));
      continue;
    }
    if (st.status !== "completed") continue;
    const [claimed] = await db.update(schema.imageGeneration).set({ status: "finalizing" }).where(and(eq(schema.imageGeneration.id, r.id), eq(schema.imageGeneration.status, "running"))).returning();
    if (!claimed) continue;
    try {
      const { bytes, costUsd } = await videoContent(gw, r.operation, MAX_VIDEO_BYTES, 120_000, deps.fetchImpl);
      if (sniffContentType(bytes.subarray(0, 32)) !== "video/mp4") throw new MediaGenError("invalid_video", 502);
      const tempKey = tempObjectKey(r.id, "mp4");
      await putObject(tempKey, bytes, { contentType: "video/mp4", cacheControl: "private, no-store", contentMd5: md5(bytes) });
      await db
        .update(schema.imageGeneration)
        .set({ status: "succeeded", tempKey, contentType: "video/mp4", sizeBytes: bytes.length, checksumSha256: sha256(bytes), latencyMs: now - r.createdAt.getTime(), completedAt: new Date(now) })
        .where(eq(schema.imageGeneration.id, r.id));
      await addUsage(job.id, { requests: 1, videos: 1, seconds: r.durationSeconds ?? 0, costUsd });
    } catch (err) {
      const invalid = err instanceof MediaGenError && (err.code === "invalid_video" || err.code === "too_large");
      await db.update(schema.imageGeneration).set(invalid ? { status: "failed", errorCode: err.code, completedAt: new Date(now) } : { status: "running" }).where(eq(schema.imageGeneration.id, r.id));
      if (!invalid) throw err;
    }
  }
  const all = await db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.jobId, job.id)).orderBy(asc(schema.imageGeneration.attempt), asc(schema.imageGeneration.variant));
  return { outputs: all.map(summary), progress };
}

export async function jobOutputs(jobId: string): Promise<OutputRow[]> {
  const db = await getDb();
  return db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.jobId, jobId)).orderBy(asc(schema.imageGeneration.attempt), asc(schema.imageGeneration.variant));
}

/** A candidate's pixels for the reviewer and the metadata agent: at most 1280 px on a side, JPEG. Never stored. */
export async function reviewCopy(output: OutputRow): Promise<{ contentType: string; data: string; width: number; height: number } | null> {
  if (output.kind !== "image") return null;
  const key = output.tempKey ?? (output.mediaId ? (await (await getDb()).select({ k: schema.media.storageKey }).from(schema.media).where(eq(schema.media.id, output.mediaId)))[0]?.k : null);
  if (!key) return null;
  const obj = await getObject(key);
  if (!obj?.Body) return null;
  const bytes = Buffer.from(await obj.Body.transformToByteArray());
  const sharp = (await import("sharp")).default;
  const out = await sharp(bytes).rotate().resize({ width: REVIEW_SIDE, height: REVIEW_SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  return { contentType: "image/jpeg", data: out.data.toString("base64"), width: out.info.width, height: out.info.height };
}

export type OutputMetadata = { filename?: string; title?: string; alt?: string; caption?: string; description?: string; tags?: string[] };
export type Decision = { id: string; keep: boolean; review?: Record<string, unknown> | null; metadata?: OutputMetadata | null };
export type KeptMedia = { outputId: string; mediaId: string; src: string; kind: "images" | "videos"; width: number | null; height: number | null; alt: string };

const LIMITS = { filename: 80, title: 200, alt: 300, caption: 500, description: 2000 } as const;
const clip = (v: unknown, n: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
const tagsOf = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((t) => clip(t, 40).toLowerCase()).filter(Boolean))].slice(0, 15) : []);

/**
 * Keep the chosen results in the media library, with their metadata; drop the others. Results already kept (a
 * completion sent twice) return their media item again.
 */
export async function keepOutputs(job: JobRow, decisions: Decision[]): Promise<KeptMedia[]> {
  const db = await getDb();
  const rows = await jobOutputs(job.id);
  const byId = new Map(decisions.map((d) => [d.id, d]));
  const kept: KeptMedia[] = [];
  const context = normaliseContext(typeof (job.request as { context?: unknown }).context === "string" ? String((job.request as { context?: unknown }).context) : "generated");
  for (const r of rows) {
    const d = byId.get(r.id);
    if (r.status === "accepted" && r.mediaId) {
      const [m] = await db.select().from(schema.media).where(eq(schema.media.id, r.mediaId));
      if (m) kept.push({ outputId: r.id, mediaId: m.id, src: mediaSrc(m), kind: m.kind === "videos" ? "videos" : "images", width: m.width, height: m.height, alt: m.alt });
      continue;
    }
    if (r.status !== "succeeded") continue;
    if (!d?.keep) {
      if (r.tempKey) await deleteObject(r.tempKey).catch(() => undefined);
      await db.update(schema.imageGeneration).set({ status: d ? "rejected" : "discarded", tempKey: null, review: d?.review ?? r.review }).where(and(eq(schema.imageGeneration.id, r.id), eq(schema.imageGeneration.status, "succeeded")));
      continue;
    }
    // Claim the row so two completions racing cannot both copy it.
    const [claimed] = await db.update(schema.imageGeneration).set({ status: "accepting" }).where(and(eq(schema.imageGeneration.id, r.id), eq(schema.imageGeneration.status, "succeeded"))).returning();
    if (!claimed?.tempKey || !claimed.contentType || !claimed.sizeBytes || !claimed.checksumSha256) continue;
    const video = claimed.kind === "video";
    const ext = video ? "mp4" : claimed.contentType === "image/png" ? "png" : claimed.contentType === "image/webp" ? "webp" : "jpg";
    const mediaId = crypto.randomUUID();
    const key = mediaObjectKey(video ? "videos" : "images", mediaId, ext);
    const meta = d.metadata ?? {};
    const alt = clip(meta.alt, LIMITS.alt);
    const title = clip(meta.title, LIMITS.title) || clip(job.title, LIMITS.title) || clip(job.prompt, 80);
    const filename = sanitizeFilename(clip(meta.filename, LIMITS.filename) || title || (video ? "generated-video" : "generated-image"), ext);
    const backend = `${claimed.model}${(job.backend as { model?: string } | null)?.model ? ` → ${(job.backend as { model?: string }).model}` : ""}`;
    const description = clip(meta.description, LIMITS.description - 80) || clip(job.prompt, 600);
    try {
      await copyObject(claimed.tempKey, key, { contentType: claimed.contentType });
      const head = await headObject(key);
      if (!head || head.size !== claimed.sizeBytes) throw new Error("copied object does not match");
      await db.insert(schema.media).values({
        id: mediaId,
        filename,
        contentType: claimed.contentType,
        storageKey: key,
        storageBackend: "r2",
        kind: video ? "videos" : "images",
        checksumSha256: claimed.checksumSha256,
        context,
        sizeBytes: claimed.sizeBytes,
        width: claimed.width,
        height: claimed.height,
        alt,
        title,
        caption: clip(meta.caption, LIMITS.caption),
        description: `${description}\n\nAI-generated ${video ? "video" : "image"} (${backend}).`.slice(0, LIMITS.description),
        tags: tagsOf(meta.tags),
        aiGenerated: true,
        uploadedBy: job.userId,
      });
      await db
        .update(schema.imageGeneration)
        .set({ status: "accepted", mediaId, tempKey: null, destination: video ? "r2" : null, review: d.review ?? claimed.review, details: { ...(claimed.details ?? {}), metadata: { filename, title, alt, caption: clip(meta.caption, LIMITS.caption), tags: tagsOf(meta.tags) } } })
        .where(eq(schema.imageGeneration.id, r.id));
      await deleteObject(claimed.tempKey).catch(() => undefined);
      kept.push({ outputId: r.id, mediaId, src: mediaSrc({ id: mediaId, filename }), kind: video ? "videos" : "images", width: claimed.width, height: claimed.height, alt });
    } catch (e) {
      await db.update(schema.imageGeneration).set({ status: "succeeded" }).where(eq(schema.imageGeneration.id, r.id));
      log.error("keeping a generated result failed", { jobId: job.id, outputId: r.id, err: e });
      throw e;
    }
  }
  return kept;
}

/**
 * A job cancelled (or failed) while the model was still working: what arrived after it ended is dropped at once. A job
 * handed to another runner is still active, and that runner reuses the results.
 */
async function dropIfEnded(jobId: string): Promise<void> {
  const db = await getDb();
  const [j] = await db.select({ status: schema.mediaGenerationJob.status }).from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, jobId));
  if (j && (j.status === "cancelled" || j.status === "failed")) await dropCandidates(jobId);
}

/** Drop every candidate of a job that was not kept (a cancelled or failed job). */
export async function dropCandidates(jobId: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select({ id: schema.imageGeneration.id, tempKey: schema.imageGeneration.tempKey }).from(schema.imageGeneration).where(and(eq(schema.imageGeneration.jobId, jobId), inArray(schema.imageGeneration.status, ["succeeded", "running", "finalizing"])));
  for (const r of rows) if (r.tempKey) await deleteObject(r.tempKey).catch(() => undefined);
  if (rows.length) await db.update(schema.imageGeneration).set({ status: "discarded", tempKey: null, completedAt: new Date() }).where(inArray(schema.imageGeneration.id, rows.map((r) => r.id)));
  return rows.length;
}
