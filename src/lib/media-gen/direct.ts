import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { PermanentJobError, enqueue, type JobHandler } from "../jobs";
import { log } from "../log";
import { presets } from "./capabilities";
import { composePrompt, purposeById } from "./catalog";
import { completeJob, finish, jobForRun, MEDIA_JOB_KIND, reportProgress, SupersededError } from "./jobs";
import { MediaGenError } from "./litellm";
import { generateImageCandidates, jobOutputs, pollVideoCandidates, startVideoCandidate, type ServiceDeps } from "./service";

/**
 * The runner without the SEO agent (D-112): this app's job queue makes the image or video from the person's prompt,
 * with the chosen preset and controls (composePrompt). No text model is called, so there is no brief, no review and no
 * written metadata: the alt text stays empty for the author to write (never guessed from the prompt).
 */
const VIDEO_POLL_MS = 15_000;
const MAX_TRIES = 3;

export function mediaJobHandler(deps: ServiceDeps = {}): JobHandler {
  return async (payload) => {
    const jobId = String(payload.jobId ?? "");
    let j;
    try {
      j = await jobForRun(jobId, null);
    } catch (e) {
      if (e instanceof SupersededError) return; // cancelled, or already finished
      throw new PermanentJobError((e as Error).message);
    }
    if (j.mode !== "direct") return;
    try {
      const list = await presets();
      const preset = j.preset ? (list.find((p) => p.id === j.preset) ?? null) : null;
      const req = j.request as { controls?: Record<string, string> };
      const c = req.controls ?? {};
      const prompt = j.finalPrompt ?? composePrompt({ prompt: j.prompt, preset, composition: c.composition, lighting: c.lighting, camera: c.camera, background: c.setting, palette: c.palette, avoid: c.avoid });
      const outputs = await jobOutputs(j.id);
      if (!outputs.some((o) => o.status !== "failed")) {
        await reportProgress(j.id, null, { status: "running", step: "generate", progress: 35, attempt: 1, finalPrompt: prompt, message: j.kind === "image" ? "Generating the images…" : "Starting the video…" });
        if (j.kind === "image") await generateImageCandidates(j, { prompt, attempt: 1 }, deps);
        else await startVideoCandidate(j, { prompt, attempt: 1 }, deps);
      }
      if (j.kind === "video") {
        const r = await pollVideoCandidates(j, deps);
        const clip = r.outputs[0];
        if (clip && (clip.status === "running" || clip.status === "finalizing")) {
          await reportProgress(j.id, null, { step: "generate", progress: r.progress === null ? 40 : 40 + Math.round(r.progress * 0.5), message: "The video is being made" });
          await enqueue(MEDIA_JOB_KIND, { jobId }, { dedupeKey: `media:${jobId}:poll:${Math.floor(Date.now() / VIDEO_POLL_MS)}`, runAt: new Date(Date.now() + VIDEO_POLL_MS), maxAttempts: 3 });
          return;
        }
        if (!clip || clip.status !== "succeeded") {
          await finish(j.id, "failed", { code: clip?.error ?? "failed", message: "The video could not be made. Try again, or change the prompt." });
          return;
        }
      }
      const title = j.title.replace(new RegExp(`^${purposeById(j.purpose).label}: `), "");
      const done = await jobOutputs(j.id);
      await completeJob(
        j.id,
        null,
        done.filter((o) => o.status === "succeeded").map((o) => ({ id: o.id, keep: true, metadata: { title } })),
        { finalPrompt: prompt },
      );
    } catch (e) {
      if (e instanceof SupersededError) return;
      const err = e instanceof MediaGenError ? e : null;
      if (err && !err.retryable) {
        await finish(j.id, "failed", { code: err.code, message: err.message });
        throw new PermanentJobError(err.message);
      }
      // A temporary failure: the queue retries with backoff, up to MAX_TRIES backend requests in all.
      const db = await getDb();
      const [row] = await db.select({ usage: schema.mediaGenerationJob.usage }).from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, jobId));
      const requests = Number((row?.usage as { requests?: number } | undefined)?.requests ?? 0);
      if (requests >= MAX_TRIES) {
        await finish(j.id, "failed", { code: err?.code ?? "failed", message: `${err?.message ?? "Something went wrong."} Tried ${requests} times.` });
        throw new PermanentJobError(err?.message ?? (e as Error).message);
      }
      log.warn("direct media job failed; retrying", { jobId, code: err?.code, requests, err: e });
      await reportProgress(j.id, null, { message: `${err?.message ?? "Something went wrong."} Retrying…` }).catch(() => undefined);
      throw e;
    }
  };
}
