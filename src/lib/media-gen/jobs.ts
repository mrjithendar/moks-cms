import { createHash } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { log } from "../log";
import { recordFakeEvidenceRefusal, recordMediaAssetStored, recordMediaJobFinished, recordMediaJobSubmitted, recordMediaQueueWait, recordMediaRetry } from "../metrics";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { withSpan } from "../trace";
import { jobLog } from "./job-log";
import { errorCategory, jobStage, jobTypeOf, type JobType, type Stage } from "./job-types";
import { mediaCapabilities, type MediaCapabilities } from "./capabilities";
import { nearestSize, purposeById, type MediaKind, type Preset } from "./catalog";
import { fakeEvidence, fakeEvidenceInArticleWords, type EvidenceRule } from "./evidence";
import { siteTemplateWords } from "./simple";
import { dropCandidates, jobOutputs, keepOutputs, type Decision, type JobRow, type KeptMedia, type OutputRow } from "./service";

/**
 * Image and video generation jobs (D-112). A request is validated, recorded and handed to a runner at once; the
 * admin gets the job's id back immediately and follows it (GET /api/admin/media-gen/jobs/{id}), so nothing waits in a
 * request.
 *
 * Runners:
 * - crew (the default, with the SEO agent): the agent's image_generation_flow / video_generation_flow, which runs the
 *   Visual crew (brief → prompt → generate → review → metadata) and calls back (lib/media-gen/callbacks.ts). Every
 *   callback names its run; a callback from a run that is no longer the job's (a restarted job) is refused.
 * - direct (no SEO agent, or "Use my prompt as written" without it): this app's job queue (kind media_generation)
 *   generates from the prompt as written, with the preset's clauses; no text model is called.
 *
 * Reliability: the flow runs in the agent of the pod that started it. Each callback is a heartbeat; the watchdog
 * (every worker tick, every replica) hands a job whose runner stopped reporting to a runner again (up to
 * MAX_DISPATCHES times), and fails it after that. A job waiting for an agent that is down is dispatched again until
 * PENDING_GIVE_UP. One active job per identical request (dedupe_key): a double click gets the running job. A run still
 * waiting for its own pod (D-114) has not stopped reporting: its job's clock starts when the pod does.
 */

export const ACTIVE = ["pending", "queued", "running", "reviewing"] as const;
export const DONE = ["completed", "failed", "cancelled"] as const;
export type JobStatus = (typeof ACTIVE)[number] | (typeof DONE)[number];
export const MEDIA_JOB_KIND = "media_generation";
/** A job's kind: an image or a video, or the words of an infographic (D-142, lib/infographics/jobs.ts), which the site draws. */
export type JobKind = MediaKind | "infographic";
export const FLOW: Record<JobKind, "image_generation_flow" | "video_generation_flow"> = { image: "image_generation_flow", video: "video_generation_flow", infographic: "image_generation_flow" };

const MAX_DISPATCHES = 3;
/** A restarted job keeps the replaced run's id behind this mark, so that run cannot claim it back. */
const SUPERSEDED = "superseded:";
const PENDING_RETRY_MS = 60_000;
const PENDING_GIVE_UP_MS = 15 * 60_000;
const IMAGE_STALE_MS = 10 * 60_000;
const VIDEO_STALE_EXTRA_MS = 5 * 60_000;
const PROMPT_MIN = 10;
/** Looks that read as real photographs or film footage: refused for news (D-143). */
const PHOTO_LOOKS = new Set(["photorealistic", "cinematic"]);
const PROMPT_MAX = 4_000;

const control = z.string().trim().max(200).optional();
export const jobInput = z.object({
  kind: z.enum(["image", "video"]),
  prompt: z.string().trim().max(PROMPT_MAX).default(""),
  title: z.string().trim().max(120).optional(),
  purpose: z.string().trim().max(40).default("custom"),
  preset: z.string().trim().max(40).nullish(),
  size: z.string().trim().max(20).optional(),
  count: z.coerce.number().int().min(1).max(4).default(1),
  quality: z.string().trim().max(30).optional(),
  transparent: z.boolean().optional(),
  outputFormat: z.string().trim().max(10).optional(),
  seconds: z.string().trim().max(4).optional(),
  referenceMediaId: z.string().uuid().optional(),
  postId: z.string().uuid().optional(),
  /** A static page (D-143): its text is the brief's article, like a post's. A job is for a post or a page, not both. */
  pageSlug: z
    .string()
    .trim()
    .max(100)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  source: z.enum(["prompt", "title", "summary", "content"]).default("prompt"),
  /** crew: the Visual crew writes the brief and the prompt; direct: the prompt as written (plus the preset). */
  mode: z.enum(["crew", "direct"]).default("crew"),
  /** The quality review (crew only). */
  review: z.boolean().default(true),
  /**
   * "Improve my prompt with AI" (crew only; owner request 2026-12-01: the crew's rewrites made "comedy" images). false:
   * the same flow runs (logged in the CrewAI console, reviewed, alt text written from the image) but skips the brief and
   * the prompt writing, and the model gets the person's prompt as written with their own style and options.
   */
  enhance: z.boolean().default(true),
  composition: control,
  lighting: control,
  camera: control,
  setting: control,
  palette: control,
  avoid: control,
  /** Media library folder for the results, e.g. posts/blog/my-post. */
  context: z.string().trim().max(200).optional(),
});
export type JobInput = z.infer<typeof jobInput>;

export type Starter = { kind: "person"; actor: Actor } | { kind: "flow"; runId: string; flow: string; triggeredBy: string; actor?: string };

type Env = Record<string, string | undefined>;
/**
 * `sitePrompt`: the prompt was built on the server by the site's own template from an article (simple.ts
 * defaultPrompt or inlinePrompt), so the article's words may name kubectl or a dashboard while the template forbids
 * drawing them. Set only by server code, never from a request body: text that merely starts like the template is
 * checked like any other prompt. KAN-179: the article's words inside it (title, summary, topics, section text) are still
 * checked, with the rules that fit an article (fakeEvidenceInArticleWords): a badge, a test count or a screenshot of
 * output in an edited title is refused.
 */
export type JobDeps = { env?: Env; caps?: MediaCapabilities; now?: number; dispatch?: (job: JobRow) => Promise<void>; sitePrompt?: boolean };

const staff = (a: Actor) => a.role === "admin" || a.role === "author";

/** KAN-179: a request refused because an image model would invent evidence. `rule` is the refusal counter's label. */
export class FakeEvidenceError extends PostError {
  constructor(
    message: string,
    readonly rule: EvidenceRule,
  ) {
    super(message, 400);
  }
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A stable key for "the same request": the person, the kind and every parameter, in a fixed order. */
function dedupeKey(owner: string, input: JobInput): string {
  const sorted = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined && v !== null && v !== "").sort(([a], [b]) => a.localeCompare(b)));
  return sha(`${owner}|${JSON.stringify(sorted)}`);
}

async function articleOf(postId: string) {
  const db = await getDb();
  const [p] = await db.select({ id: schema.post.id, title: schema.post.title, description: schema.post.description, body: schema.post.body, collection: schema.post.collection, slug: schema.post.slug, category: schema.post.category, tags: schema.post.tags, status: schema.post.status, deletedAt: schema.post.deletedAt }).from(schema.post).where(eq(schema.post.id, postId));
  return p && !p.deletedAt ? p : null;
}

/** A static page as the brief's article (D-143): the same fields a post gives. */
async function pageOf(slug: string) {
  const db = await getDb();
  const [p] = await db.select({ slug: schema.page.slug, title: schema.page.title, description: schema.page.description, body: schema.page.body, deletedAt: schema.page.deletedAt }).from(schema.page).where(eq(schema.page.slug, slug));
  return p && !p.deletedAt ? p : null;
}

/** Markdown/MDX to plain text, for the brief (never shown as HTML). */
export function plainText(md: string, max = 6_000): string {
  return md
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/^:{2,3}[a-z-]+.*$/gim, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[#>*_`|~-]{1,}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** The words the direct runner sends when the brief starts from the article (no crew to write it). */
function articlePrompt(source: string, a: { title: string; description: string | null; body: string | null }): string {
  const parts = [`An image for the article “${a.title}”.`];
  if (source !== "title" && a.description) parts.push(a.description);
  if (source === "content" && a.body) parts.push(`It covers: ${plainText(a.body, 600)}`);
  return parts.join(" ");
}

function validate(input: JobInput, caps: MediaCapabilities, article: { title: string } | null, sitePrompt = false): { request: Record<string, unknown>; preset: Preset | null; count: number; size?: string } {
  const kc = input.kind === "image" ? caps.image : caps.video;
  if (!kc.enabled || !kc.controls) throw new PostError(kc.reason ?? `${input.kind === "image" ? "Image" : "Video"} generation is not available.`, 503);
  const purpose = purposeById(input.purpose);
  if (purpose.id !== input.purpose && input.purpose !== "custom") throw new PostError(`Unknown image type “${input.purpose}”.`, 400);
  if (!purpose.kinds.includes(input.kind)) throw new PostError(`“${purpose.label}” is not a ${input.kind} type.`, 400);
  if (input.source === "prompt") {
    if (input.prompt.length < PROMPT_MIN) throw new PostError(`Describe the ${input.kind} in at least ${PROMPT_MIN} characters.`, 400);
    // D-348, KAN-179: screenshots, terminal output, dashboards, metric charts, badges and test counts come from a
    // genuine run, never a model. A site prompt is checked on the article's own words inside it.
    const fake = sitePrompt ? fakeEvidenceInArticleWords(siteTemplateWords(input.prompt)) : fakeEvidence(input.prompt);
    if (fake) {
      recordFakeEvidenceRefusal(fake.rule, sitePrompt ? "site_prompt" : "request");
      log.info("media request refused: fake evidence", { event: "media_fake_evidence_refused", rule: fake.rule, source: sitePrompt ? "site_prompt" : "request", purpose: input.purpose, prompt: input.prompt.slice(0, 200) });
      throw new FakeEvidenceError(fake.reason, fake.rule);
    }
  } else if (!article) {
    throw new PostError("Choose the article to start from.", 400);
  }
  const preset = input.preset ? (caps.presets.find((p) => p.id === input.preset) ?? null) : null;
  if (input.preset && !preset) throw new PostError(`The style preset “${input.preset}” is not available.`, 400);
  // D-143: a news illustration must never pass for a photograph of a real event (or a still from footage of one).
  if (purpose.id === "news" && preset && PHOTO_LOOKS.has(preset.id)) throw new PostError(`A news illustration must not look like a photograph: choose another look than “${preset.label}”.`, 400);
  const c = kc.controls as { sizes: string[]; quality?: string[]; outputFormat?: string[]; background?: boolean; reference: boolean; maxCount?: number; seconds?: string[] };
  const size = input.size ?? nearestSize(c.sizes, purpose.aspect);
  if (size && !c.sizes.includes(size)) throw new PostError(`Choose one of the sizes this model offers: ${c.sizes.join(", ")}.`, 400);
  if (input.quality && !(c.quality ?? []).includes(input.quality)) throw new PostError("This model does not offer that quality.", 400);
  if (input.outputFormat && !(c.outputFormat ?? []).includes(input.outputFormat)) throw new PostError("This model does not offer that file format.", 400);
  if (input.transparent && !c.background) throw new PostError("This model cannot make a transparent background.", 400);
  if (input.transparent && input.outputFormat === "jpeg") throw new PostError("A transparent background needs PNG or WebP.", 400);
  if (input.referenceMediaId && !c.reference) throw new PostError(`This ${input.kind} model does not take a reference image.`, 400);
  if (input.seconds && !(c.seconds ?? []).includes(input.seconds)) throw new PostError("This video model does not offer that length.", 400);
  const count = input.kind === "video" ? 1 : Math.min(input.count, c.maxCount ?? 4);
  const request: Record<string, unknown> = {
    size,
    quality: input.quality,
    background: input.transparent ? "transparent" : undefined,
    outputFormat: input.outputFormat,
    seconds: input.seconds,
    referenceMediaId: input.referenceMediaId,
    review: input.review,
    enhance: input.enhance,
    controls: Object.fromEntries((["composition", "lighting", "camera", "setting", "palette", "avoid"] as const).filter((k) => input[k]).map((k) => [k, input[k]])),
    context: input.context,
  };
  return { request: JSON.parse(JSON.stringify(request)) as Record<string, unknown>, preset, count, size };
}

async function countSince(where: SQL): Promise<number> {
  const db = await getDb();
  const [r] = rowsOf<{ n: number }>(await db.execute(sql`select coalesce(sum(requested_count), 0)::int as n from media_generation_job where ${where}`));
  return Number(r?.n ?? 0);
}

async function checkLimits(kind: MediaKind, userId: string | null, count: number, caps: MediaCapabilities, now: number) {
  const l = caps.limits;
  const hour = new Date(now - 3_600_000).toISOString();
  const day = new Date(now - 86_400_000).toISOString();
  const counted = sql`kind = ${kind} and not (status = 'cancelled' and attempts = 0)`;
  const perHour = kind === "image" ? l.imagesPerUserHourly : l.videosPerUserHourly;
  const perDay = kind === "image" ? l.imagesDaily : l.videosDaily;
  const noun = kind === "image" ? "images" : "videos";
  if (userId && (await countSince(sql`${counted} and user_id = ${userId} and created_at > ${hour}`)) + count > perHour) throw new PostError(`You have reached the limit of ${perHour} generated ${noun} per hour. Try again later.`, 429);
  if ((await countSince(sql`${counted} and created_at > ${day}`)) + count > perDay) throw new PostError(`The site's daily limit of ${perDay} generated ${noun} has been reached. Try again tomorrow.`, 429);
  const db = await getDb();
  const active = rowsOf<{ mine: number; all: number }>(
    // Infographic drafts are text jobs (D-142): they do not hold an image or video generation's place (D-147).
    await db.execute(sql`select count(*) filter (where user_id = ${userId})::int as mine, count(*)::int as "all" from media_generation_job where status in ('pending', 'queued', 'running', 'reviewing') and kind <> 'infographic'`),
  )[0] ?? { mine: 0, all: 0 };
  if (userId && Number(active.mine) >= l.perUserConcurrent) throw new PostError(l.perUserConcurrent === 1 ? "A generation of yours is still running. Wait for it to finish, or cancel it." : `You already have ${l.perUserConcurrent} generations running. Wait for one to finish, or cancel it.`, 409);
  if (l.siteConcurrent !== null && Number(active.all) >= l.siteConcurrent) throw new PostError(`The site is already running ${l.siteConcurrent} generations at once. Try again in a minute.`, 409);
}

export type CreatedJob = { job: JobView; existing: boolean };

/**
 * Validate and record a request, hand it to a runner, and return at once. A person's request runs as `crew` when the
 * SEO agent is set up (else `direct`); a flow's own request (started from the console, a schedule or another flow)
 * already has its run.
 */
export function createJob(starter: Starter, raw: unknown, deps: JobDeps = {}): Promise<CreatedJob> {
  // The request's span (D-147): the kickoff carries its traceparent, so the run's pod and every callback join this trace.
  return withSpan("media.job.create", { "media.starter": starter.kind }, async (span) => {
    const created = await createJobInSpan(starter, raw, deps);
    span.setAttributes({ "media.job_id": created.job.id, "media.job_type": jobTypeOf(created.job), "media.existing": created.existing });
    return created;
  });
}

async function createJobInSpan(starter: Starter, raw: unknown, deps: JobDeps): Promise<CreatedJob> {
  if (starter.kind === "person" && !staff(starter.actor)) throw new PostError("Not allowed.", 403);
  const parsed = jobInput.safeParse(raw);
  if (!parsed.success) throw new PostError("Check the request.", 400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`));
  const input = parsed.data;
  const caps = deps.caps ?? (await mediaCapabilities({ env: deps.env }));
  // Its text goes into the brief and the prompt: only for a post the person may open (authors: their own).
  if (input.postId && input.pageSlug) throw new PostError("A generation is for an article or a page, not both.", 400);
  if (input.postId && starter.kind === "person") await (await import("../posts")).getPostRow(starter.actor, input.postId);
  const article = input.postId ? await articleOf(input.postId) : input.pageSlug ? await pageOf(input.pageSlug) : null;
  if (input.postId && !article) throw new PostError("That article no longer exists.", 404);
  if (input.pageSlug && !article) throw new PostError("That page no longer exists (save it first).", 404);
  const { request, preset, count } = validate(input, caps, article, deps.sitePrompt === true);
  const now = deps.now ?? Date.now();
  const userId = starter.kind === "person" ? starter.actor.id : null;
  const owner = userId ?? `flow:${starter.kind === "flow" ? starter.runId : ""}`;
  const key = dedupeKey(owner, input);
  const db = await getDb();
  const [existing] = await db.select().from(schema.mediaGenerationJob).where(and(eq(schema.mediaGenerationJob.dedupeKey, key), inArray(schema.mediaGenerationJob.status, [...ACTIVE])));
  if (existing) return { job: view(existing, []), existing: true };
  await checkLimits(input.kind, userId, count, caps, now);
  const agentReady = deps.dispatch ? true : await agentInstalled();
  const mode = starter.kind === "flow" ? "crew" : input.mode === "crew" && agentReady ? "crew" : "direct";
  const purpose = purposeById(input.purpose);
  const prompt = input.source === "prompt" ? input.prompt : input.prompt || articlePrompt(input.source, article!);
  const title = input.title || `${purpose.label}: ${(article?.title ?? prompt).slice(0, 70)}`;
  const kc = input.kind === "image" ? caps.image : caps.video;
  const fromFlow = starter.kind === "flow";
  let row: JobRow | undefined;
  try {
    [row] = await db
      .insert(schema.mediaGenerationJob)
      .values({
        kind: input.kind,
        userId,
        status: fromFlow ? "running" : "pending",
        purpose: purpose.id,
        preset: preset?.id ?? null,
        title,
        prompt,
        request,
        postId: input.postId ?? null,
        pageSlug: input.pageSlug ?? null,
        source: input.source,
        mode,
        // A direct job runs in this app's queue, not as a flow.
        flow: mode === "crew" ? FLOW[input.kind] : null,
        runId: fromFlow ? starter.runId : null,
        triggeredBy: fromFlow ? starter.triggeredBy : "manual",
        maxAttempts: input.kind === "video" ? 1 : caps.limits.maxAttempts,
        dispatches: fromFlow ? 1 : 0,
        requestedCount: count,
        backend: { alias: kc.alias, model: kc.model },
        dedupeKey: key,
        startedAt: fromFlow ? new Date(now) : null,
        heartbeatAt: fromFlow ? new Date(now) : null,
        message: mode === "direct" && input.mode === "crew" ? "The SEO agent is not set up here: the prompt is used as written, without the Visual crew." : null,
      })
      .returning();
  } catch (e) {
    // Two identical requests racing past the check above: the unique index keeps one; the other gets it.
    const [again] = await db.select().from(schema.mediaGenerationJob).where(and(eq(schema.mediaGenerationJob.dedupeKey, key), inArray(schema.mediaGenerationJob.status, [...ACTIVE])));
    if (again) return { job: view(again, []), existing: true };
    throw e;
  }
  if (!row) throw new Error("job not recorded");
  if (starter.kind === "person") await audit(starter.actor, "media.generate.job", row.id, { kind: row.kind, purpose: row.purpose, preset: row.preset, count, mode, postId: row.postId, pageSlug: row.pageSlug });
  recordMediaJobSubmitted(jobTypeOf(row));
  log.info("media generation job submitted", jobLog(row, { event: "media_job_submitted", mode, purpose: row.purpose, count, triggeredBy: row.triggeredBy }));
  if (!fromFlow) {
    try {
      await (deps.dispatch ?? dispatch)(row);
    } catch (e) {
      log.warn("dispatching a media job failed; the watchdog retries", { jobId: row.id, err: e });
    }
  }
  const [fresh] = await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, row.id));
  return { job: view(fresh ?? row, []), existing: false };
}

async function agentInstalled(): Promise<boolean> {
  try {
    const [{ seoAgentInstalled }, { agentStatus }] = await Promise.all([import("../modules"), import("../seo-agent/endpoint")]);
    return seoAgentInstalled(await agentStatus());
  } catch {
    return false;
  }
}

/** Whether an admin switched the flow off in AI & automation → Flows (the agent refuses its kickoff then). */
async function flowSwitchedOff(flow: string): Promise<string | null> {
  try {
    const { flowSwitches } = await import("../crewai/catalog");
    const off = (await flowSwitches()).disabled.find((d) => d.flow === flow);
    return off ? off.reason || "switched off" : null;
  } catch {
    return null;
  }
}

/** Hand a pending job to its runner: the agent's flow (crew) or this app's job queue (direct). */
export async function dispatch(job: JobRow): Promise<void> {
  const db = await getDb();
  const claimed = await db
    .update(schema.mediaGenerationJob)
    .set({ dispatches: sql`${schema.mediaGenerationJob.dispatches} + 1`, updatedAt: new Date() })
    .where(and(eq(schema.mediaGenerationJob.id, job.id), eq(schema.mediaGenerationJob.status, "pending"), eq(schema.mediaGenerationJob.dispatches, job.dispatches)))
    .returning();
  if (!claimed.length) return; // another replica dispatched it
  if (job.mode === "direct") {
    const { enqueue } = await import("../jobs");
    await enqueue(MEDIA_JOB_KIND, { jobId: job.id }, { dedupeKey: `media:${job.id}:${job.dispatches + 1}`, maxAttempts: 3 });
    await db.update(schema.mediaGenerationJob).set({ status: "queued", heartbeatAt: new Date(), updatedAt: new Date() }).where(and(eq(schema.mediaGenerationJob.id, job.id), eq(schema.mediaGenerationJob.status, "pending")));
    log.info("media generation job queued", jobLog({ ...job, status: "queued" }, { event: "media_job_queued" }));
    return;
  }
  const flow = FLOW[job.kind as JobKind];
  const off = await flowSwitchedOff(flow);
  if (off) {
    const instead = job.kind === "infographic" ? "start from a blank infographic" : "generate with your prompt as written";
    await finish(job.id, "failed", { code: "flow_off", message: `The ${job.kind === "video" ? "Video" : "Image"} generation flow is switched off in AI & automation → Flows (${off}). Switch it on, or ${instead}.` });
    return;
  }
  const { kickoff, AgentError } = await import("../seo-agent/client");
  const [who] = job.userId ? await db.select({ email: schema.user.email }).from(schema.user).where(eq(schema.user.id, job.userId)) : [];
  try {
    const r = await kickoff(flow, { job_id: job.id }, { triggeredBy: "manual", actor: who?.email ?? "media generation" });
    await db
      .update(schema.mediaGenerationJob)
      .set({ status: "queued", runId: r.run_id, heartbeatAt: new Date(), message: null, updatedAt: new Date() })
      .where(and(eq(schema.mediaGenerationJob.id, job.id), eq(schema.mediaGenerationJob.status, "pending")));
    log.info("media generation job queued", jobLog({ ...job, status: "queued", runId: r.run_id }, { event: "media_job_queued" }));
  } catch (e) {
    const status = e instanceof AgentError ? e.status : 503;
    if (status === 409 || status === 403 || status === 404 || status === 422) {
      await finish(job.id, "failed", { code: "agent_refused", message: `The SEO agent did not start the flow: ${(e as Error).message}` });
      return;
    }
    await db.update(schema.mediaGenerationJob).set({ message: "Waiting for the SEO agent…", updatedAt: new Date() }).where(eq(schema.mediaGenerationJob.id, job.id));
    throw e;
  }
}

/** Every worker tick: dispatch what is waiting, restart what stopped reporting, give up on what cannot run. */
export async function mediaJobsWatchdog(now = Date.now(), deps: { dispatch?: (job: JobRow) => Promise<void>; stallTimeoutMs?: number | null } = {}): Promise<{ dispatched: number; restarted: number; failed: number }> {
  const db = await getDb();
  const out = { dispatched: 0, restarted: 0, failed: 0 };
  const pending = await db
    .select()
    .from(schema.mediaGenerationJob)
    .where(and(eq(schema.mediaGenerationJob.status, "pending"), or(eq(schema.mediaGenerationJob.dispatches, 0), lt(schema.mediaGenerationJob.updatedAt, new Date(now - PENDING_RETRY_MS)))))
    .limit(20);
  for (const j of pending) {
    if (now - j.createdAt.getTime() > PENDING_GIVE_UP_MS && j.dispatches > 0) {
      await finish(j.id, "failed", { code: "agent_unavailable", message: "The SEO agent did not take the job within 15 minutes. Check AI & SEO (is the agent running?) and try again." });
      out.failed++;
      continue;
    }
    await (deps.dispatch ?? dispatch)(j).then(() => out.dispatched++).catch(() => undefined);
  }
  // Isolated execution (D-114, docs/seo/EXECUTION.md): a queued run is waiting for a pod slot or a node, not silent.
  await db.execute(sql`
    update media_generation_job set heartbeat_at = ${new Date(now).toISOString()}::timestamptz
    where status in ('queued', 'running', 'reviewing')
      and run_id in (select run_id::text from seo_flow_runs where executor = 'kubernetes' and status = 'queued')`);
  const stallMs = deps.stallTimeoutMs !== undefined ? deps.stallTimeoutMs : await ownerStallTimeout();
  if (stallMs !== null) {
    const r = await stalledJobs(now, stallMs, deps);
    out.restarted += r.restarted;
    out.failed += r.failed;
  }
  const stale = await db
    .select()
    .from(schema.mediaGenerationJob)
    .where(and(inArray(schema.mediaGenerationJob.status, ["queued", "running", "reviewing"]), lt(schema.mediaGenerationJob.heartbeatAt, new Date(now - IMAGE_STALE_MS))))
    .limit(20);
  for (const j of stale) {
    // With the owner's stall timeout set (D-192), images and infographics follow it instead of the fixed rule below.
    if (stallMs !== null && j.kind !== "video") continue;
    const limit = j.kind === "video" ? Number((await mediaCapabilities().catch(() => null))?.limits.videoTimeoutMs ?? 600_000) + VIDEO_STALE_EXTRA_MS : IMAGE_STALE_MS;
    if (!j.heartbeatAt || now - j.heartbeatAt.getTime() < limit) continue;
    if (j.dispatches >= MAX_DISPATCHES) {
      await finish(j.id, "failed", { code: "stalled", message: `The job stopped reporting progress ${Math.round(limit / 60_000)} minutes ago, ${j.dispatches} times. Try again.` });
      out.failed++;
      continue;
    }
    // The runner went away (its pod was replaced): fence its run off and hand the job to a runner again.
    const previous = j.runId?.replace(SUPERSEDED, "") ?? null;
    const [reset] = await db
      .update(schema.mediaGenerationJob)
      .set({ status: "pending", runId: previous ? `${SUPERSEDED}${previous}` : null, step: null, message: "The runner stopped reporting; starting the job again.", updatedAt: new Date(now) })
      .where(and(eq(schema.mediaGenerationJob.id, j.id), eq(schema.mediaGenerationJob.status, j.status), eq(schema.mediaGenerationJob.dispatches, j.dispatches)))
      .returning();
    if (!reset) continue;
    if (previous) await import("../seo-agent/client").then((c) => c.cancelRun(previous)).catch(() => undefined);
    recordMediaRetry(jobTypeOf(j), "restart");
    log.warn("media job restarted after its runner stopped reporting", jobLog(j, { event: "media_job_retried", reason: "restart" }));
    await (deps.dispatch ?? dispatch)(reset).then(() => out.restarted++).catch(() => undefined);
  }
  return out;
}

/** Generation limits → Fail a stuck image job after (MEDIA_JOB_STALL_TIMEOUT_MS), or null when it is not set. */
async function ownerStallTimeout(): Promise<number | null> {
  try {
    const [{ effectiveEnv }, { mediaLimits }] = await Promise.all([import("../runtime-settings"), import("./capabilities")]);
    return mediaLimits(await effectiveEnv()).stallTimeoutMs;
  } catch {
    return null;
  }
}

/** The mark a job carries while it runs again after one stall (D-192); finish() replaces it. */
export const STALLED = "stalled";

/**
 * D-192, the owner's stall timeout: an image or infographic job in pending, queued, running or reviewing whose last
 * sign of progress (its heartbeat; its last change when it has none) is older than `stallMs` is stalled. The first
 * time it is started again once (its run fenced off and cancelled, back to pending, dispatched: the restart the fixed
 * rule uses, within MAX_DISPATCHES), marked with error code "stalled"; a job that stalls again, or has used its
 * dispatches, fails with error code "stalled". Its draft image row and the calendar item follow through the pipeline's
 * existing image checks (draft-images.ts, pipeline.ts checkImages → image_generation_failed for the cover).
 */
async function stalledJobs(now: number, stallMs: number, deps: { dispatch?: (job: JobRow) => Promise<void> }): Promise<{ restarted: number; failed: number }> {
  const db = await getDb();
  const out = { restarted: 0, failed: 0 };
  const minutes = Math.round(stallMs / 60_000);
  const lastSign = sql`coalesce(${schema.mediaGenerationJob.heartbeatAt}, ${schema.mediaGenerationJob.updatedAt})`;
  const stalled = await db
    .select()
    .from(schema.mediaGenerationJob)
    .where(and(inArray(schema.mediaGenerationJob.status, [...ACTIVE]), sql`${schema.mediaGenerationJob.kind} <> 'video'`, lt(lastSign, new Date(now - stallMs))))
    .limit(20);
  for (const j of stalled) {
    if (j.errorCode === STALLED || j.dispatches >= MAX_DISPATCHES) {
      const row = await finish(j.id, "failed", { code: STALLED, message: `No progress for ${minutes} minutes${j.errorCode === STALLED ? ", again after it was started once more" : ""}. Try again.` });
      if (row) out.failed++;
      if (row && j.runId && !j.runId.startsWith(SUPERSEDED)) await import("../seo-agent/client").then((c) => c.cancelRun(j.runId!)).catch(() => undefined);
      continue;
    }
    const previous = j.runId?.replace(SUPERSEDED, "") ?? null;
    const [reset] = await db
      .update(schema.mediaGenerationJob)
      .set({ status: "pending", runId: previous ? `${SUPERSEDED}${previous}` : null, step: null, errorCode: STALLED, errorMessage: `No progress for ${minutes} minutes; started again once.`, message: "It stopped making progress; starting it again once.", updatedAt: new Date(now) })
      .where(and(eq(schema.mediaGenerationJob.id, j.id), eq(schema.mediaGenerationJob.status, j.status), eq(schema.mediaGenerationJob.dispatches, j.dispatches)))
      .returning();
    if (!reset) continue;
    if (previous && j.status !== "pending") await import("../seo-agent/client").then((c) => c.cancelRun(previous)).catch(() => undefined);
    recordMediaRetry(jobTypeOf(j), "restart");
    log.warn("media job stalled; started again once", jobLog(j, { event: "media_job_retried", reason: "stalled" }));
    await (deps.dispatch ?? dispatch)(reset).then(() => out.restarted++).catch(() => undefined);
  }
  return out;
}

/** End a job. Candidates not kept are dropped (completed jobs drop theirs in keepOutputs). */
export async function finish(id: string, status: "completed" | "failed" | "cancelled", opts: { code?: string; message?: string; runId?: string | null } = {}): Promise<JobRow | null> {
  const db = await getDb();
  const where = [eq(schema.mediaGenerationJob.id, id), inArray(schema.mediaGenerationJob.status, [...ACTIVE])];
  if (opts.runId) where.push(eq(schema.mediaGenerationJob.runId, opts.runId));
  const [row] = await db
    .update(schema.mediaGenerationJob)
    // A completed job keeps only what the person should know (the runner's note); "Generating…" is over.
    .set({ status, step: null, message: status === "completed" ? (opts.message?.slice(0, 500) ?? null) : null, errorCode: status === "completed" ? null : (opts.code ?? status), errorMessage: status === "completed" ? null : (opts.message ?? null)?.slice(0, 1000), progress: status === "completed" ? 100 : sql`${schema.mediaGenerationJob.progress}`, completedAt: new Date(), updatedAt: new Date() })
    .where(and(...where))
    .returning();
  if (row && status !== "completed") await dropCandidates(id).catch((e) => log.warn("dropping candidates failed", { jobId: id, err: e }));
  if (row) {
    const seconds = ((row.completedAt ?? new Date()).getTime() - row.createdAt.getTime()) / 1000;
    recordMediaJobFinished(jobTypeOf(row), status, seconds, errorCategory(row.errorCode));
    const event = status === "completed" ? "media_job_completed" : status === "cancelled" ? "media_job_cancelled" : "media_job_failed";
    const fields = jobLog(row, { event, outcome: status, durationMs: Math.round(seconds * 1000), ...(status === "failed" ? { errorMessage: row.errorMessage?.slice(0, 300) } : {}) });
    if (status === "failed") log.warn("media generation job failed", fields);
    else log.info(`media generation job ${status}`, fields);
  }
  return row ?? null;
}

export async function cancelJob(actor: Actor, id: string): Promise<JobView> {
  const job = await ownJob(actor, id);
  if (!(ACTIVE as readonly string[]).includes(job.status)) return view(job, await jobOutputs(id));
  const row = await finish(id, "cancelled", { code: "cancelled", message: "Cancelled." });
  if (job.runId) await import("../seo-agent/client").then((c) => c.cancelRun(job.runId!)).catch(() => undefined);
  await audit(actor, "media.generate.cancel", id, { runId: job.runId });
  return view(row ?? job, await jobOutputs(id));
}

/** Run the same request again as a new job (the history's Regenerate). */
export async function retryJob(actor: Actor, id: string, deps: JobDeps = {}): Promise<CreatedJob> {
  const job = await ownJob(actor, id);
  if (job.kind === "infographic") throw new PostError("Draft the infographic again from the editor: it drafts from the article as it is now.", 400);
  const r = job.request as Record<string, unknown>;
  const controls = (r.controls ?? {}) as Record<string, string>;
  const created = await createJob(
    { kind: "person", actor },
    {
      kind: job.kind,
      prompt: job.prompt,
      title: job.title.slice(0, 120),
      purpose: job.purpose,
      preset: job.preset,
      size: r.size,
      count: job.requestedCount,
      quality: r.quality,
      transparent: r.background === "transparent" || undefined,
      outputFormat: r.outputFormat,
      seconds: r.seconds,
      referenceMediaId: r.referenceMediaId,
      postId: job.postId ?? undefined,
      pageSlug: job.pageSlug ?? undefined,
      source: job.source,
      mode: job.mode,
      review: r.review !== false,
      enhance: r.enhance !== false,
      context: r.context,
      ...controls,
    },
    deps,
  );
  if (!created.existing) await (await getDb()).update(schema.mediaGenerationJob).set({ retryOf: job.id }).where(eq(schema.mediaGenerationJob.id, created.job.id));
  return created;
}

async function ownJob(actor: Actor, id: string): Promise<JobRow> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new PostError("Job not found.", 404);
  const db = await getDb();
  const [row] = await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id));
  if (!row || (row.userId !== actor.id && actor.role !== "admin")) throw new PostError("Job not found.", 404);
  return row;
}

export type OutputView = {
  id: string;
  kind: "image" | "video";
  attempt: number;
  variant: number;
  status: string;
  /** A candidate's private preview, or the media library address once kept. */
  src: string | null;
  previewUrl: string | null;
  mediaId: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  contentType: string | null;
  prompt: string | null;
  review: Record<string, unknown> | null;
  metadata: Record<string, unknown> | null;
  error: string | null;
};

export type JobView = {
  id: string;
  kind: JobKind;
  /** featured_image_generation | article_image_generation | infographic_generation | video_generation (D-147). */
  jobType: JobType;
  /** What the author sees: queued, preparing, generating, validating, storing, completed (or failed, cancelled). */
  stage: Stage;
  status: JobStatus;
  title: string;
  prompt: string;
  finalPrompt: string | null;
  brief: Record<string, unknown> | null;
  purpose: string;
  preset: string | null;
  request: Record<string, unknown>;
  postId: string | null;
  pageSlug: string | null;
  source: string;
  mode: "crew" | "direct";
  flow: string | null;
  runId: string | null;
  triggeredBy: string;
  step: string | null;
  progress: number;
  message: string | null;
  attempts: number;
  maxAttempts: number;
  dispatches: number;
  requestedCount: number;
  outputCount: number;
  backend: Record<string, unknown> | null;
  usage: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  outputs: OutputView[];
};

function outputView(o: OutputRow, media: Map<string, { src: string }>): OutputView {
  const kept = o.mediaId ? media.get(o.mediaId) : undefined;
  const details = (o.details ?? {}) as Record<string, unknown>;
  return {
    id: o.id,
    kind: o.kind === "video" ? "video" : "image",
    attempt: o.attempt ?? 1,
    variant: o.variant ?? 1,
    status: o.status,
    src: kept?.src ?? null,
    previewUrl: o.status === "succeeded" && o.tempKey ? `/api/admin/media-gen/outputs/${o.id}` : null,
    mediaId: o.mediaId,
    width: o.width,
    height: o.height,
    sizeBytes: o.sizeBytes,
    contentType: o.contentType,
    prompt: o.prompt,
    review: o.review ?? null,
    metadata: (details.metadata as Record<string, unknown> | undefined) ?? null,
    error: o.errorCode,
  };
}

export function view(j: JobRow, outputs: OutputRow[], media: Map<string, { src: string }> = new Map()): JobView {
  const end = j.completedAt ?? null;
  return {
    id: j.id,
    kind: j.kind as JobKind,
    jobType: jobTypeOf(j),
    stage: jobStage(j),
    status: j.status as JobStatus,
    title: j.title,
    prompt: j.prompt,
    finalPrompt: j.finalPrompt,
    brief: j.brief ?? null,
    purpose: j.purpose,
    preset: j.preset,
    request: j.request,
    postId: j.postId,
    pageSlug: j.pageSlug ?? null,
    source: j.source,
    mode: j.mode === "direct" ? "direct" : "crew",
    flow: j.flow,
    runId: j.runId?.startsWith(SUPERSEDED) ? null : j.runId,
    triggeredBy: j.triggeredBy,
    step: j.step,
    progress: j.progress,
    message: j.message,
    attempts: j.attempts,
    maxAttempts: j.maxAttempts,
    dispatches: j.dispatches,
    requestedCount: j.requestedCount,
    outputCount: j.outputCount,
    backend: j.backend ?? null,
    usage: j.usage,
    errorCode: j.errorCode,
    errorMessage: j.errorMessage,
    createdAt: j.createdAt.toISOString(),
    startedAt: j.startedAt?.toISOString() ?? null,
    completedAt: end?.toISOString() ?? null,
    durationMs: end && j.startedAt ? end.getTime() - j.startedAt.getTime() : end ? end.getTime() - j.createdAt.getTime() : null,
    outputs: outputs.map((o) => outputView(o, media)),
  };
}

async function mediaSrcs(outputs: OutputRow[]): Promise<Map<string, { src: string }>> {
  const ids = outputs.map((o) => o.mediaId).filter((x): x is string => Boolean(x));
  if (!ids.length) return new Map();
  const db = await getDb();
  const { mediaSrc } = await import("../media");
  const rows = await db.select({ id: schema.media.id, filename: schema.media.filename }).from(schema.media).where(inArray(schema.media.id, ids));
  return new Map(rows.map((m) => [m.id, { src: mediaSrc(m) }]));
}

export async function jobDetail(actor: Actor, id: string): Promise<JobView> {
  const job = await ownJob(actor, id);
  const outputs = await jobOutputs(id);
  return view(job, outputs, await mediaSrcs(outputs));
}

export type JobListItem = Omit<JobView, "outputs" | "brief" | "request"> & { thumbnails: string[] };

/** A job as lists show it: without its outputs, brief and request. */
function listItem(row: JobRow, thumbnails: string[] = []): JobListItem {
  const item: Partial<JobView> = view(row, []);
  delete item.outputs;
  delete item.brief;
  delete item.request;
  return { ...(item as Omit<JobView, "outputs" | "brief" | "request">), thumbnails };
}

export async function listJobs(actor: Actor, filter: { kind?: string; postId?: string; pageSlug?: string; mine?: boolean; status?: string; limit?: number; before?: string } = {}): Promise<JobListItem[]> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const db = await getDb();
  const where: SQL[] = [];
  if (actor.role !== "admin" || filter.mine) where.push(eq(schema.mediaGenerationJob.userId, actor.id));
  // Infographic drafts (D-142) are the editor's, not Media → Generate's: listed only when asked for.
  if (filter.kind === "image" || filter.kind === "video" || filter.kind === "infographic") where.push(eq(schema.mediaGenerationJob.kind, filter.kind));
  else where.push(inArray(schema.mediaGenerationJob.kind, ["image", "video"]));
  if (filter.postId && /^[0-9a-f-]{36}$/.test(filter.postId)) where.push(eq(schema.mediaGenerationJob.postId, filter.postId));
  if (filter.pageSlug && /^[a-z0-9-]{1,100}$/.test(filter.pageSlug)) where.push(eq(schema.mediaGenerationJob.pageSlug, filter.pageSlug));
  if (filter.status === "active") where.push(inArray(schema.mediaGenerationJob.status, [...ACTIVE]));
  else if (filter.status && ([...ACTIVE, ...DONE] as string[]).includes(filter.status)) where.push(eq(schema.mediaGenerationJob.status, filter.status));
  if (filter.before && !Number.isNaN(Date.parse(filter.before))) where.push(lt(schema.mediaGenerationJob.createdAt, new Date(filter.before)));
  const rows = await db
    .select()
    .from(schema.mediaGenerationJob)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(schema.mediaGenerationJob.createdAt))
    .limit(Math.min(Math.max(filter.limit ?? 30, 1), 100));
  const outputs = rows.length ? await db.select().from(schema.imageGeneration).where(inArray(schema.imageGeneration.jobId, rows.map((r) => r.id))) : [];
  const media = await mediaSrcs(outputs);
  return rows.map((r) => listItem(r, outputs.filter((o) => o.jobId === r.id && o.kind === "image" && o.mediaId && media.has(o.mediaId)).map((o) => media.get(o.mediaId!)!.src).slice(0, 4)));
}

/** The generation that made a media item, for the library's details panel. */
export async function generationOfMedia(actor: Actor, mediaId: string): Promise<{ job: JobListItem | null; output: OutputView } | null> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const db = await getDb();
  const [o] = await db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.mediaId, mediaId)).limit(1);
  // The prompt and request are their author's (and an admin's), like the job itself.
  if (!o || (o.userId !== actor.id && actor.role !== "admin")) return null;
  const [j] = o.jobId ? await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, o.jobId)) : [];
  const ov = outputView(o, new Map());
  return { job: j ? listItem(j) : null, output: ov };
}

// --- what runners report (the agent's callbacks and the direct runner) -----------------------------------------------

export class SupersededError extends Error {
  constructor(readonly status: string) {
    super(status === "cancelled" ? "The job was cancelled." : "This run is no longer the job's runner.");
  }
}

/** The job, for its current runner only. Throws SupersededError for a cancelled job or another run. */
export async function jobForRun(id: string, runId: string | null): Promise<JobRow> {
  const db = await getDb();
  const [j] = await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id));
  if (!j) throw new PostError("Job not found.", 404);
  if (!(ACTIVE as readonly string[]).includes(j.status)) throw new SupersededError(j.status);
  if (j.mode !== "crew" || !runId) return j;
  // A job with no run yet (or one fenced off from a runner that went away) takes its first caller: the kickoff's
  // answer may not have been recorded when the run first calls back. The fenced-off run stays refused.
  const unclaimed = !j.runId || (j.runId.startsWith(SUPERSEDED) && j.runId !== `${SUPERSEDED}${runId}`);
  if (unclaimed) {
    const [claimed] = await db
      .update(schema.mediaGenerationJob)
      .set({ runId })
      .where(and(eq(schema.mediaGenerationJob.id, id), j.runId ? eq(schema.mediaGenerationJob.runId, j.runId) : sql`run_id is null`))
      .returning({ runId: schema.mediaGenerationJob.runId });
    if (!claimed) throw new SupersededError("superseded");
    j.runId = runId;
  }
  if (j.runId !== runId) throw new SupersededError("superseded");
  return j;
}

export type Progress = { status?: "running" | "reviewing"; step?: string; progress?: number; message?: string; brief?: Record<string, unknown>; finalPrompt?: string; attempt?: number };

export async function reportProgress(id: string, runId: string | null, p: Progress): Promise<JobRow> {
  const j = await jobForRun(id, runId);
  const db = await getDb();
  const now = new Date();
  if (!j.startedAt) {
    recordMediaQueueWait(jobTypeOf(j), (now.getTime() - j.createdAt.getTime()) / 1000);
    log.info("media generation job started", jobLog(j, { event: "media_job_started", step: p.step ?? null, durationMs: now.getTime() - j.createdAt.getTime() }));
  }
  if (p.attempt !== undefined && p.attempt > 1 && p.attempt > j.attempts) {
    recordMediaRetry(jobTypeOf(j), "attempt");
    log.info("media generation job retried", jobLog(j, { event: "media_job_retried", reason: "attempt", attempt: p.attempt }));
  }
  const [row] = await db
    .update(schema.mediaGenerationJob)
    .set({
      status: p.status ?? (j.status === "pending" || j.status === "queued" ? "running" : (j.status as "running" | "reviewing")),
      step: p.step ?? j.step,
      progress: p.progress === undefined ? j.progress : Math.max(j.progress, Math.min(99, Math.round(p.progress))),
      message: p.message === undefined ? j.message : p.message.slice(0, 500),
      brief: p.brief ?? j.brief,
      finalPrompt: p.finalPrompt?.slice(0, 4_000) ?? j.finalPrompt,
      attempts: p.attempt !== undefined ? Math.max(j.attempts, p.attempt) : j.attempts,
      startedAt: j.startedAt ?? now,
      heartbeatAt: now,
      updatedAt: now,
    })
    .where(and(eq(schema.mediaGenerationJob.id, id), inArray(schema.mediaGenerationJob.status, [...ACTIVE])))
    .returning();
  if (!row) throw new SupersededError("cancelled");
  return row;
}

/** The runner's last word: keep these results (with their metadata), drop the rest, and close the job. */
export async function completeJob(id: string, runId: string | null, decisions: Decision[], extra: { finalPrompt?: string; brief?: Record<string, unknown>; note?: string } = {}): Promise<{ job: JobRow; kept: KeptMedia[] }> {
  const j = await jobForRun(id, runId);
  if (extra.finalPrompt || extra.brief) await reportProgress(id, runId, { finalPrompt: extra.finalPrompt, brief: extra.brief, step: "store", progress: 95 });
  const kept = await withSpan("media.store", { "media.job_id": id }, () => keepOutputs(j, decisions));
  const db = await getDb();
  await db.update(schema.mediaGenerationJob).set({ outputCount: kept.length }).where(eq(schema.mediaGenerationJob.id, id));
  if (kept.length) {
    recordMediaAssetStored(jobTypeOf(j), kept.length);
    log.info("generated media stored", jobLog(j, { event: "media_asset_stored", kept: kept.length, mediaIds: kept.map((k) => k.mediaId) }));
  }
  const done = kept.length ? await finish(id, "completed", { message: extra.note ?? (j.mode === "direct" && j.kind === "image" ? "Write the alt text before using these images: nothing has looked at them." : undefined), runId: j.mode === "crew" ? runId : null }) : await finish(id, "failed", { code: "no_output", message: "No result was kept.", runId: j.mode === "crew" ? runId : null });
  // When `image_generation_flow` finishes a featured image for a linked post that has no featured image yet, attach it automatically.
  if (j.kind === "image" && j.purpose === "featured" && j.postId && kept.length > 0) {
    try {
      const [p] = await db
        .select({ id: schema.post.id, featuredImage: schema.post.featuredImage, deletedAt: schema.post.deletedAt, authorId: schema.post.authorId, title: schema.post.title })
        .from(schema.post)
        .where(eq(schema.post.id, j.postId));
      if (p && !p.deletedAt && !p.featuredImage) {
        const first = kept[0]!;
        const [u] = await db.select({ id: schema.user.id, role: schema.user.role, email: schema.user.email }).from(schema.user).where(eq(schema.user.id, p.authorId));
        if (u && first.src && first.width && first.height) {
          const { updatePost } = await import("../posts");
          const alt = (first.alt || p.title || "Article cover image").trim().slice(0, 300);
          await updatePost(
            { id: u.id, role: u.role === "author" ? "author" : "admin", label: u.email },
            p.id,
            { featuredImage: { src: first.src, alt, width: first.width, height: first.height } },
            { reason: "featured image (image_generation_flow)", incompleteDrafts: true, notifySearchEngines: false },
          );
        }
      }
    } catch (err) {
      log.warn("auto-attach cover image to post skipped", { operation: "media_gen_auto_featured", jobId: id, postId: j.postId, err });
    }
  }
  return { job: done ?? j, kept };
}

/** Set a kept image as its article's featured image (the workspace's "Set as featured image"). */
export async function setFeatured(actor: Actor, outputId: string, postIdInput?: string): Promise<{ postId: string; src: string }> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const db = await getDb();
  const [o] = await db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.id, outputId));
  if (!o?.mediaId || o.kind !== "image") throw new PostError("Only an image kept in the media library can be a featured image.", 409);
  const [j] = o.jobId ? await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, o.jobId)) : [];
  if (j && j.userId !== actor.id && actor.role !== "admin") throw new PostError("Job not found.", 404);
  const postId = postIdInput ?? j?.postId;
  if (!postId) throw new PostError("This image was not made for an article. Choose the article.", 400);
  const [m] = await db.select().from(schema.media).where(eq(schema.media.id, o.mediaId));
  if (!m) throw new PostError("The image is no longer in the media library.", 410);
  if (!m.alt.trim()) throw new PostError("Write the image's alt text first (in the media library), then set it as the featured image.", 400);
  if (!m.width || !m.height) throw new PostError("The image's size is unknown; upload it again.", 409);
  const { mediaSrc } = await import("../media");
  const { updatePost } = await import("../posts");
  const src = mediaSrc(m);
  await updatePost(actor, postId, { featuredImage: { src, alt: m.alt.trim().slice(0, 300), width: m.width, height: m.height } }, { reason: "featured image (generated)", incompleteDrafts: true });
  return { postId, src };
}

/**
 * The author approved a kept image (D-147): used as the featured image or inserted into the text. The post changes only
 * when it is saved; this records who approved what, for the audit log and the job's log.
 */
export async function markUsed(actor: Actor, outputId: string, target: "featured" | "inline"): Promise<{ ok: true }> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  if (!/^[0-9a-f-]{36}$/.test(outputId)) throw new PostError("Not found.", 404);
  const db = await getDb();
  const [o] = await db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.id, outputId));
  if (!o?.mediaId || !o.jobId) throw new PostError("Only a kept image can be used.", 409);
  const job = await ownJob(actor, o.jobId);
  await audit(actor, "media.generate.used", o.mediaId, { jobId: job.id, outputId, target });
  log.info(target === "featured" ? "generated image approved as the featured image" : "generated image inserted", jobLog(job, { event: "media_asset_approved", target, mediaId: o.mediaId }));
  return { ok: true };
}

export type { Decision, KeptMedia };
