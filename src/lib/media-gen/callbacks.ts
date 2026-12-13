import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { log } from "../log";
import { PostError } from "../posts";
import { CallbackError } from "../seo-agent/callbacks";
import { mediaCapabilities, mediaLimits } from "./capabilities";
import { composePrompt, presetClauses, purposeById } from "./catalog";
import { MediaGenError } from "./litellm";
import { completeJob, createJob, finish, jobForRun, jobInput, plainText, reportProgress, SupersededError } from "./jobs";
import { generateImageCandidates, jobOutputs, pollVideoCandidates, reviewCopy, startVideoCandidate } from "./service";

/**
 * The SEO agent's image_generation_flow and video_generation_flow (seo-agent/app/flows/media.py) call these. An
 * infographic draft (kind `infographic`, D-142) uses only job, progress, complete and fail: the crew drafts words and
 * this app checks them (lib/infographics/jobs.ts); nothing is generated. The
 * agent writes the prompt (through LiteLLM's text models) and judges the results; this app holds the job, calls
 * LiteLLM's media API, checks and stores the files and writes the media library. The agent never gets a storage key,
 * a LiteLLM media key or a file it did not ask for. Every call names its run: a run that is no longer the job's
 * (cancelled, or restarted after it stopped reporting) is told to stop with 409.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const runId = z.string().max(100).optional();

function parse<T>(schemaIn: z.ZodType<T>, body: unknown): T {
  const r = schemaIn.safeParse(body ?? {});
  if (!r.success) throw new CallbackError(`Invalid request: ${r.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  return r.data;
}

const id = (v: string) => {
  if (!UUID.test(v)) throw new CallbackError("not found", 404, "not_found");
  return v;
};

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SupersededError) throw new CallbackError(e.message, 409, e.status === "cancelled" ? "cancelled" : "superseded");
    if (e instanceof MediaGenError) throw new CallbackError(`${e.message}${e.detail ? ` (${e.detail})` : ""}`, e.code === "budget" ? 402 : e.retryable ? 503 : e.status === 400 ? 400 : 422, e.code);
    if (e instanceof PostError) throw new CallbackError(e.message, e.status, e.status === 404 ? "not_found" : "invalid");
    throw e;
  }
}

/** GET /media-gen/jobs/{id}: an image or video job's request (mediaJobForAgent), or an infographic draft's (D-142). */
export async function agentJob(jobId: string, run: string | null) {
  const j = await guarded(() => jobForRun(id(jobId), run));
  if (j.kind === "infographic") return (await import("../infographics/jobs")).infographicForAgent(j);
  return mediaJobForAgent(jobId, run);
}

/** What the crew works from: the request, the purpose's and preset's guidance, the article and the backend's options. */
export async function mediaJobForAgent(jobId: string, run: string | null) {
  return guarded(async () => {
    const j = await jobForRun(id(jobId), run);
    const db = await getDb();
    const [post] = j.postId
      ? await db.select({ id: schema.post.id, title: schema.post.title, description: schema.post.description, body: schema.post.body, category: schema.post.category, tags: schema.post.tags }).from(schema.post).where(eq(schema.post.id, j.postId))
      : [];
    // A static page's job (D-143) reads the page like an article: title, description and text (no category or tags).
    const [page] = !post && j.pageSlug ? await db.select({ title: schema.page.title, description: schema.page.description, body: schema.page.body }).from(schema.page).where(eq(schema.page.slug, j.pageSlug)) : [];
    const p = post ?? (page ? { ...page, category: null, tags: [] as string[] } : undefined);
    const env = await (await import("../runtime-settings")).effectiveEnv();
    const caps = await mediaCapabilities({ env, storage: true });
    const purpose = purposeById(j.purpose);
    const preset = j.preset ? (caps.presets.find((x) => x.id === j.preset) ?? null) : purpose.preset ? (caps.presets.find((x) => x.id === purpose.preset) ?? null) : null;
    const req = j.request as { size?: string; review?: boolean; enhance?: boolean; controls?: Record<string, string>; background?: string; referenceMediaId?: string; seconds?: string };
    const enhance = req.enhance !== false;
    // Without "Improve my prompt with AI": the person's words with their own style choice and options, the text the
    // runner without the agent sends too (composePrompt), never the purpose's default look.
    const own = j.preset ? (caps.presets.find((x) => x.id === j.preset) ?? null) : null;
    const c = req.controls ?? {};
    const asWritten = enhance ? null : composePrompt({ prompt: j.prompt, preset: own, composition: c.composition, lighting: c.lighting, camera: c.camera, background: c.setting, palette: c.palette, avoid: c.avoid });
    const article = p
      ? {
          title: p.title,
          summary: j.source === "title" ? null : p.description,
          // A labelled look copies its labels from the article, so it always gets the text, whatever the source says.
          content: j.source === "content" || preset?.labels ? plainText(p.body ?? "", 8_000) : null,
          category: p.category,
          tags: p.tags,
        }
      : null;
    const done = await jobOutputs(j.id);
    return {
      id: j.id,
      kind: j.kind,
      status: j.status,
      prompt: j.prompt,
      source: j.source,
      title: j.title,
      purpose: { id: purpose.id, label: purpose.label, guidance: purpose.guidance },
      preset: preset ? { id: preset.id, label: preset.label, clauses: presetClauses(preset), avoid: preset.avoid, labels: preset.labels === true } : null,
      controls: req.controls ?? {},
      size: req.size ?? null,
      transparent: req.background === "transparent",
      seconds: req.seconds ?? null,
      reference: Boolean(req.referenceMediaId),
      count: j.requestedCount,
      review: req.review !== false && j.kind === "image",
      enhance,
      asWritten,
      attempts: j.attempts,
      maxAttempts: j.maxAttempts,
      article,
      finalPrompt: j.finalPrompt,
      brief: j.brief,
      backend: { alias: j.kind === "image" ? caps.image.alias : caps.video.alias, model: j.kind === "image" ? caps.image.model : caps.video.model },
      videoTimeoutS: Math.round(mediaLimits(env).videoTimeoutMs / 1000),
      outputs: done.map((o) => ({ id: o.id, attempt: o.attempt ?? 1, variant: o.variant ?? 1, status: o.status, review: o.review })),
    };
  });
}

/** A run started without a job (the console, a schedule, another flow): its inputs become the job's request. */
const createBody = z.object({
  runId: z.string().min(1).max(100),
  flow: z.enum(["image_generation_flow", "video_generation_flow"]),
  triggeredBy: z.string().max(40).default("manual"),
  inputs: z.record(z.string(), z.unknown()),
});

export async function mediaCreateJob(body: unknown) {
  const b = parse(createBody, body);
  return guarded(async () => {
    const inputs = jobInput.partial().parse(b.inputs);
    const db = await getDb();
    const [existing] = await db.select({ id: schema.mediaGenerationJob.id }).from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.runId, b.runId));
    if (existing) return { jobId: existing.id }; // this run's own job, asked again on a retry
    const kind = b.flow === "video_generation_flow" ? "video" : "image";
    const { job } = await createJob({ kind: "flow", runId: b.runId, flow: b.flow, triggeredBy: b.triggeredBy }, { ...inputs, kind, mode: "crew", source: inputs.source ?? (inputs.postId ? "summary" : "prompt") });
    return { jobId: job.id };
  });
}

const progressBody = z.object({
  runId,
  status: z.enum(["running", "reviewing"]).optional(),
  step: z.string().max(60).optional(),
  progress: z.number().min(0).max(99).optional(),
  message: z.string().max(500).optional(),
  brief: z.record(z.string(), z.unknown()).optional(),
  finalPrompt: z.string().max(4_000).optional(),
  attempt: z.number().int().min(1).max(10).optional(),
});

export async function mediaProgress(jobId: string, body: unknown) {
  const b = parse(progressBody, body);
  return guarded(async () => {
    const row = await reportProgress(id(jobId), b.runId ?? null, b);
    return { status: row.status };
  });
}

const generateBody = z.object({ runId, prompt: z.string().min(10).max(4_000), attempt: z.number().int().min(1).max(10) });

/** One attempt: images are made now (this request waits for LiteLLM); a video is started and then polled. */
export async function mediaGenerate(jobId: string, body: unknown) {
  const b = parse(generateBody, body);
  return guarded(async () => {
    const j = await jobForRun(id(jobId), b.runId ?? null);
    if (j.kind === "infographic") throw new CallbackError("An infographic draft generates nothing: the site draws it from the words.", 400, "invalid");
    const already = (await jobOutputs(j.id)).filter((o) => o.attempt === b.attempt && o.status !== "failed");
    if (already.length) {
      // This attempt was already made (a retried call whose first answer was lost): never pay for it twice.
      return { outputs: already.map((o) => ({ id: o.id, variant: o.variant ?? 1, status: o.status, width: o.width, height: o.height, sizeBytes: o.sizeBytes })), reused: true };
    }
    await reportProgress(j.id, b.runId ?? null, { status: "running", step: "generate", progress: 35, attempt: b.attempt, finalPrompt: b.prompt, message: j.kind === "image" ? "Generating the images…" : "Starting the video…" });
    // A long LiteLLM call: the job keeps reporting while it waits, so the watchdog leaves it alone.
    const beat = setInterval(() => void reportProgress(j.id, b.runId ?? null, {}).catch(() => undefined), 30_000);
    beat.unref?.();
    try {
      const outputs = j.kind === "video" ? await startVideoCandidate(j, { prompt: b.prompt, attempt: b.attempt }) : await generateImageCandidates(j, { prompt: b.prompt, attempt: b.attempt });
      await reportProgress(j.id, b.runId ?? null, { progress: j.kind === "image" ? 65 : 40, message: j.kind === "image" ? `${outputs.length} image(s) generated` : "The video is being made" });
      return { outputs, reused: false };
    } finally {
      clearInterval(beat);
    }
  });
}

export async function mediaPoll(jobId: string, body: unknown) {
  const b = parse(z.object({ runId }), body);
  return guarded(async () => {
    const j = await jobForRun(id(jobId), b.runId ?? null);
    const r = await pollVideoCandidates(j);
    await reportProgress(j.id, b.runId ?? null, { progress: r.progress === null ? undefined : 40 + Math.round(r.progress * 0.5), step: "generate" });
    return { outputs: r.outputs.map((o) => ({ id: o.id, status: o.status, error: o.error, sizeBytes: o.sizeBytes })), progress: r.progress };
  });
}

/** One candidate's pixels (downscaled JPEG, base64) for the reviewer and metadata agents' vision calls. */
export async function mediaOutputData(outputId: string, q: URLSearchParams) {
  const jobId = q.get("jobId") ?? "";
  return guarded(async () => {
    const j = await jobForRun(id(jobId), q.get("runId"));
    const o = (await jobOutputs(j.id)).find((x) => x.id === id(outputId));
    if (!o) throw new CallbackError("not found", 404, "not_found");
    const copy = await reviewCopy(o);
    if (!copy) throw new CallbackError("This result has no image to look at.", 404, "not_found");
    return copy;
  });
}

const completeBody = z.object({
  runId,
  finalPrompt: z.string().max(4_000).optional(),
  brief: z.record(z.string(), z.unknown()).optional(),
  /** What the person should know about the result (e.g. the reviewer accepted nothing and the closest was kept). */
  note: z.string().max(500).nullish(),
  outputs: z
    .array(
      z.object({
        id: z.string().uuid(),
        keep: z.boolean(),
        review: z.record(z.string(), z.unknown()).nullish(),
        metadata: z
          .object({ filename: z.string().max(200).optional(), title: z.string().max(400).optional(), alt: z.string().max(600).optional(), caption: z.string().max(1000).optional(), description: z.string().max(4000).optional(), tags: z.array(z.string().max(80)).max(30).optional() })
          .nullish(),
      }),
    )
    .max(20)
    .default([]),
  /** An infographic draft's words (D-142): checked and kept on the job, never drawn here. */
  infographic: z.record(z.string(), z.unknown()).optional(),
  /** A technical diagram's draw.io file (D-209): checked and kept on the job, or refused with its problems. */
  drawio: z.object({ xml: z.string().max(400_000), title: z.string().max(300).optional() }).optional(),
  /** Sent with `infographic` when the crew's draw.io file was refused: the spec is the fallback, and why (D-209). */
  drawioRefused: z.array(z.string().max(600)).max(20).optional(),
});

export async function mediaComplete(jobId: string, body: unknown) {
  const b = parse(completeBody, body);
  return guarded(async () => {
    const db = await getDb();
    const [prior] = await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id(jobId)));
    if (prior?.kind === "infographic") {
      const ig = await import("../infographics/jobs");
      if (prior.status === "completed" && (!b.runId || prior.runId === b.runId)) return ig.completedInfographic(prior);
      if (b.drawio) return ig.completeDrawioJob(prior.id, b.runId ?? null, b.drawio);
      if (!b.infographic) throw new CallbackError("Send the infographic's words (infographic).", 400, "invalid");
      return ig.completeInfographicJob(prior.id, b.runId ?? null, b.infographic, { drawioRefused: b.drawioRefused });
    }
    if (prior?.status === "completed" && (!b.runId || prior.runId === b.runId)) {
      // A completion sent again after its answer was lost.
      const { keepOutputs } = await import("./service");
      return { status: "completed", media: await keepOutputs(prior, []) };
    }
    const r = await completeJob(id(jobId), b.runId ?? null, b.outputs, { finalPrompt: b.finalPrompt, brief: b.brief, note: b.note ?? undefined });
    log.info("media generation completed by the agent", { jobId: r.job.id, kept: r.kept.length });
    return { status: r.job.status, media: r.kept };
  });
}

export async function mediaFail(jobId: string, body: unknown) {
  const b = parse(z.object({ runId, code: z.string().max(60).default("failed"), message: z.string().max(1000).default("") }), body);
  return guarded(async () => {
    const j = await jobForRun(id(jobId), b.runId ?? null);
    const row = await finish(j.id, "failed", { code: b.code, message: b.message, runId: b.runId ?? null });
    return { status: row?.status ?? j.status };
  });
}
