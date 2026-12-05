import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { schema, setDbForTests, type Db } from "@/db";
import type { Actor } from "@/lib/posts";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const { clearCapabilitiesCache, mediaCapabilities, mediaLimits, savePresets } = await import("@/lib/media-gen/capabilities");
const { composePrompt, mergePresets, nearestSize } = await import("@/lib/media-gen/catalog");
const { aliasInfo, errorFor, generateImages, mediaGateway, MediaGenError } = await import("@/lib/media-gen/litellm");
const jobs = await import("@/lib/media-gen/jobs");
const service = await import("@/lib/media-gen/service");
const { mediaJobHandler } = await import("@/lib/media-gen/direct");
const callbacks = await import("@/lib/media-gen/callbacks");
const usage = await import("@/lib/media-gen/usage");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };
const other: Actor = { id: "other", role: "author", label: "o@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "r@example.com" };

const KEY = "sk-site-virtual-key-0123456789";
const ENV = { LITELLM_BASE_URL: "http://litellm.test:4000/v1", LITELLM_API_KEY: KEY };
const PROMPT = "A calm isometric picture of three Kubernetes nodes passing work to each other";
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(32, 1)]);
let PNG: Buffer;

type Call = { path: string; method: string; headers: Headers; body: unknown };

/** A LiteLLM proxy as this code sees it: model info, images, edits and videos. Records what it was sent. */
function litellm(opts: { info?: unknown[]; images?: (body: Record<string, unknown>) => Response | Promise<Response>; video?: () => string } = {}) {
  const calls: Call[] = [];
  const info = opts.info ?? [
    { model_name: "moks-cms-image", model_info: { mode: "image_generation", supported_endpoints: ["/v1/images/generations", "/v1/images/edits"], media_controls: { sizes: ["1024x1024", "1536x1024"], quality: ["low", "high"], background: true, max_n: 2 } }, litellm_params: { model: "openai/gpt-image-1" } },
    { model_name: "moks-cms-video", model_info: { mode: "video_generation" }, litellm_params: { model: "gemini/veo" } },
  ];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname.replace(/^\/v1/, "");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ path, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
    if (path === "/model/info") return Response.json({ data: info });
    if (path === "/images/generations" || path === "/images/edits") {
      if (opts.images) return opts.images(body instanceof FormData ? Object.fromEntries(body.entries()) : (body as Record<string, unknown>));
      const n = Number(body instanceof FormData ? body.get("n") : (body as { n?: number }).n);
      return Response.json({ data: Array.from({ length: n }, () => ({ b64_json: PNG.toString("base64") })) }, { headers: { "x-litellm-response-cost": "0.02" } });
    }
    if (path === "/videos") return Response.json({ id: "video_abc123", status: "queued" });
    if (path === "/videos/video_abc123") return Response.json({ id: "video_abc123", status: opts.video?.() ?? "completed", progress: 100 });
    if (path === "/videos/video_abc123/content") return new Response(new Uint8Array(MP4), { headers: { "content-type": "video/mp4" } });
    return new Response("not found", { status: 404 });
  });
  return { calls, fetchImpl };
}

let db: Db;
let proxy: ReturnType<typeof litellm>;

async function caps(env: Record<string, string> = ENV) {
  return mediaCapabilities({ env, fetchImpl: proxy.fetchImpl, storage: true });
}

beforeEach(async () => {
  PNG ??= await sharp({ create: { width: 96, height: 64, channels: 3, background: "#2266aa" } }).png().toBuffer();
  r2.objects.clear();
  clearCapabilitiesCache();
  proxy = litellm();
  db = await freshDb();
  for (const a of [admin, author, other, reader]) await db.insert(schema.user).values({ id: a.id, name: a.id, email: a.label, role: a.role });
  vi.stubEnv("LITELLM_BASE_URL", ENV.LITELLM_BASE_URL);
  vi.stubEnv("LITELLM_API_KEY", KEY);
  vi.stubGlobal("fetch", proxy.fetchImpl);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setDbForTests(undefined);
});

const dispatched: string[] = [];
const deps = async (over: Record<string, unknown> = {}) => ({ caps: await caps(), dispatch: async (j: { id: string }) => void dispatched.push(j.id), ...over });
const person = (actor: Actor) => ({ kind: "person" as const, actor });
const jobRow = async (id: string) => (await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id)))[0]!;

describe("the LiteLLM media client", () => {
  it("is off without LiteLLM's address and a key, and never uses another provider", () => {
    expect(mediaGateway({})).toBeNull();
    expect(mediaGateway({ LITELLM_BASE_URL: "http://x/v1" })).toBeNull();
    expect(mediaGateway({ ...ENV, GEMINI_API_KEY: "g", OPENAI_API_KEY: "o" })).toMatchObject({ imageModel: "moks-cms-image", videoModel: "moks-cms-video", key: KEY });
    expect(mediaGateway({ ...ENV, LITELLM_MEDIA_API_KEY: "sk-media", LITELLM_MODEL_IMAGE: "pictures" })).toMatchObject({ key: "sk-media", imageModel: "pictures" });
  });

  it("asks for the alias with the virtual key and reads LiteLLM's cost", async () => {
    const r = await generateImages(mediaGateway(ENV)!, { prompt: PROMPT, n: 2, size: "1536x1024", quality: "high", timeoutMs: 5_000 }, proxy.fetchImpl);
    expect(r.images).toHaveLength(2);
    expect(r.costUsd).toBe(0.02);
    expect(proxy.calls[0]).toMatchObject({ path: "/images/generations", body: { model: "moks-cms-image", prompt: PROMPT, n: 2, size: "1536x1024", quality: "high" } });
    expect(proxy.calls[0]!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
  });

  it("names what went wrong, and never repeats a key", () => {
    expect(errorFor(422, { error: { type: "budget_exceeded", message: "Budget has been exceeded!" } })).toMatchObject({ code: "budget" });
    expect(errorFor(400, { error: { message: "400: Invalid model name passed in model=moks-cms-image" } })).toMatchObject({ code: "model" });
    expect(errorFor(400, { error: { message: "Your request was rejected by the safety system" } })).toMatchObject({ code: "refused" });
    expect(errorFor(401, { error: { message: "Authentication Error, invalid api key sk-abcdef123456" } })).toMatchObject({ code: "auth" });
    expect(errorFor(401, { error: { message: "Authentication Error, invalid api key sk-abcdef123456" } }).detail).not.toContain("sk-abcdef123456");
    expect(errorFor(429, {}).retryable).toBe(true);
    expect(errorFor(500, {})).toMatchObject({ code: "unavailable", retryable: true });
    expect(errorFor(400, { error: { message: "size not supported" } })).toMatchObject({ code: "unsupported", retryable: false });
  });

  it("reads each alias's model info", async () => {
    expect((await aliasInfo(mediaGateway(ENV)!, 5_000, proxy.fetchImpl))[0]).toMatchObject({ alias: "moks-cms-image", mode: "image_generation", model: "openai/gpt-image-1" });
  });
});

describe("what the workspace offers", () => {
  it("shows only the controls LiteLLM describes", async () => {
    const c = await caps();
    expect(c.image).toMatchObject({ enabled: true, alias: "moks-cms-image", controls: { sizes: ["1024x1024", "1536x1024"], quality: ["low", "high"], background: true, reference: true, perRequest: 2, outputFormat: [] } });
    expect(c.video).toMatchObject({ enabled: true, controls: { sizes: ["1280x720", "720x1280"], seconds: [], reference: false } });
    expect(JSON.stringify(c)).not.toContain(KEY);
  });

  it("explains a missing or wrong alias instead of offering it", async () => {
    clearCapabilitiesCache();
    proxy = litellm({ info: [{ model_name: "moks-cms-video", model_info: { mode: "chat" } }] });
    const c = await caps();
    expect(c.image).toMatchObject({ enabled: false, reason: expect.stringContaining("moks-cms-image") });
    expect(c.video).toMatchObject({ enabled: false, reason: expect.stringContaining("not video generation") });
    expect((await mediaCapabilities({ env: {}, storage: true })).image.reason).toMatch(/LITELLM_BASE_URL/);
  });

  it("keeps the old GEMINI_* limits until the new ones are set, and invents no site-wide limit", () => {
    expect(mediaLimits({ GEMINI_IMAGE_DAILY_LIMIT: "7" })).toMatchObject({ imagesDaily: 7, siteConcurrent: null, maxAttempts: 1 });
    expect(mediaLimits({ GEMINI_IMAGE_DAILY_LIMIT: "7", MEDIA_IMAGE_DAILY_LIMIT: "9" }).imagesDaily).toBe(9);
  });

  it("lets admins edit, switch off and add style presets", async () => {
    await expect(savePresets(author, [])).rejects.toMatchObject({ status: 403 });
    await savePresets(admin, [{ id: "watercolor", enabled: false }, { id: "cinematic", lighting: "golden hour" }, { id: "blueprint", label: "Blueprint", style: "white lines on blue paper" }]);
    const all = (await (await import("@/lib/media-gen/capabilities")).presets());
    expect(all.find((p) => p.id === "watercolor")).toMatchObject({ enabled: false, builtin: true });
    expect(all.find((p) => p.id === "cinematic")).toMatchObject({ lighting: "golden hour" });
    expect(all.find((p) => p.id === "blueprint")).toMatchObject({ builtin: false });
    expect((await caps()).presets.map((p) => p.id)).not.toContain("watercolor");
  });

  it("builds a prompt from the words, the controls and the preset's clauses", () => {
    const preset = mergePresets(null).find((p) => p.id === "isometric")!;
    const text = composePrompt({ prompt: "Three nodes.", preset, lighting: "dusk", avoid: "clutter" });
    expect(text).toContain("Three nodes.");
    expect(text).toContain("Lighting: dusk.");
    expect(text).not.toContain(preset.lighting);
    expect(text).toContain("isometric 3D illustration");
    expect(text).toMatch(/Avoid: clutter, perspective distortion, text, logos, brand marks, mascots\.$/); // logos listed once
    // Whatever the preset: the reviewer turns a logo down as unsafe (image generation #24, the Docker whale).
    const infographic = mergePresets(null).find((p) => p.id === "infographic")!;
    expect(composePrompt({ prompt: "Container images.", preset: infographic })).toMatch(/Avoid: titles, section headings, numbered banners, captions, placeholder text lines, readable text, numbers, gibberish lettering, logos, brand marks, mascots\.$/);
    expect(composePrompt({ prompt: "Container images." })).toBe("Container images. Avoid: logos, brand marks, mascots.");
    expect(nearestSize(["1024x1024", "1536x1024", "1024x1536"], 16 / 9)).toBe("1536x1024");
  });
});

describe("creating a job", () => {
  it("validates the request against what the model offers", async () => {
    const d = await deps();
    const bad = (body: Record<string, unknown>, status = 400) => expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, ...body }, d)).rejects.toMatchObject({ status });
    await bad({ prompt: "short" });
    await bad({ size: "4096x4096" });
    await bad({ outputFormat: "png" });
    await bad({ transparent: true, outputFormat: "jpeg" });
    await bad({ quality: "ultra" });
    await bad({ purpose: "clip" });
    await bad({ preset: "nope" });
    await bad({ count: 9 });
    await bad({ source: "content" });
    await bad({ postId: "0f8fad5b-d9cb-469f-a165-70867728950e" }, 404);
    await expect(jobs.createJob(person(reader), { kind: "image", prompt: PROMPT }, d)).rejects.toMatchObject({ status: 403 });
  });

  it("records it and returns at once, without calling the image model", async () => {
    dispatched.length = 0;
    const { job, existing } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, count: 2, purpose: "linkedin" }, await deps());
    expect(existing).toBe(false);
    expect(job).toMatchObject({ status: "pending", mode: "crew", flow: "image_generation_flow", requestedCount: 2, outputs: [] });
    expect(job.request).toMatchObject({ size: "1536x1024" });
    expect(dispatched).toEqual([job.id]);
    expect(proxy.calls.filter((c) => c.path.startsWith("/images"))).toEqual([]);
    expect(await db.select().from(schema.auditLog)).toEqual(expect.arrayContaining([expect.objectContaining({ action: "media.generate.job", target: job.id })]));
  });

  it("gives a double click the running job, and enforces the limits", async () => {
    const d = await deps();
    const first = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT }, d);
    const again = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT }, d);
    expect(again).toMatchObject({ existing: true, job: { id: first.job.id } });
    await expect(jobs.createJob(person(author), { kind: "image", prompt: `${PROMPT} at night` }, d)).rejects.toMatchObject({ status: 409 });
    await jobs.finish(first.job.id, "completed");
    vi.stubEnv("MEDIA_IMAGE_USER_HOURLY_LIMIT", "2");
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, count: 2 }, { ...d, caps: await caps({ ...ENV, MEDIA_IMAGE_USER_HOURLY_LIMIT: "2" }) })).rejects.toMatchObject({ status: 429 });
  });

  it("starts from an article only for someone who may open it", async () => {
    await db.insert(schema.authorProfile).values({ userId: "author", slug: "writer", displayName: "A" });
    const [p] = await db.insert(schema.post).values({ collection: "blog", slug: "draft", title: "A private draft", description: "Not ready.", body: "Secret plans.", category: "kubernetes", contentType: "tutorial", authorId: "author", status: "draft" }).returning();
    const d = await deps();
    await expect(jobs.createJob(person(other), { kind: "image", postId: p!.id, source: "content" }, d)).rejects.toMatchObject({ status: 404 });
    expect(await db.select().from(schema.mediaGenerationJob)).toEqual([]);
    expect((await jobs.createJob(person(admin), { kind: "image", postId: p!.id, source: "content" }, d)).job.postId).toBe(p!.id);
  });

  it("is only visible to its author and admins", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT }, await deps());
    await expect(jobs.jobDetail(other, job.id)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.cancelJob(other, job.id)).rejects.toMatchObject({ status: 404 });
    expect(await jobs.listJobs(other)).toEqual([]);
    expect(await jobs.listJobs(admin)).toHaveLength(1);
  });
});

describe("without the SEO agent (the prompt as written)", () => {
  it("generates in the job queue and puts every image in the media library", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, count: 3, preset: "isometric", mode: "direct" }, { caps: await caps() });
    expect(job).toMatchObject({ mode: "direct", status: "queued", flow: null });
    const [queued] = await db.select().from(schema.job).where(eq(schema.job.kind, "media_generation"));
    expect(queued!.payload).toEqual({ jobId: job.id });
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })(queued!.payload as Record<string, unknown>);

    const done = await jobs.jobDetail(author, job.id);
    expect(done).toMatchObject({ status: "completed", outputCount: 3, progress: 100, usage: { requests: 2, images: 3, costUsd: 0.04 } });
    const images = proxy.calls.filter((c) => c.path === "/images/generations").map((c) => c.body as { n: number; prompt: string });
    expect(images.map((b) => b.n)).toEqual([2, 1]); // max_n = 2
    expect(images[0]!.prompt).toContain("isometric 3D illustration");
    const media = await db.select().from(schema.media);
    expect(media).toHaveLength(3);
    // No model looked at them, so no alt text is invented.
    expect(media.every((m) => m.alt === "" && m.width === 96 && m.storageKey.includes("/media/images/"))).toBe(true);
    expect(media[0]!.description).toContain("AI-generated image (moks-cms-image → openai/gpt-image-1)");
    expect([...r2.objects.keys()].some((k) => k.includes("/tmp/"))).toBe(false);

    // Handled again (a retried queue entry): nothing new, no second media item.
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })(queued!.payload as Record<string, unknown>);
    expect(await db.select().from(schema.media)).toHaveLength(3);
  });

  it("fails a refused prompt at once and keeps nothing", async () => {
    proxy = litellm({ images: () => Response.json({ error: { message: "blocked by the content policy" } }, { status: 400 }) });
    vi.stubGlobal("fetch", proxy.fetchImpl);
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: await caps() });
    await expect(mediaJobHandler({ fetchImpl: proxy.fetchImpl })({ jobId: job.id })).rejects.toThrow();
    expect(await jobRow(job.id)).toMatchObject({ status: "failed", errorCode: "refused" });
    expect(await db.select().from(schema.media)).toEqual([]);
  });

  it("retries a temporary failure and gives up after three requests", async () => {
    proxy = litellm({ images: () => new Response("{}", { status: 503 }) });
    vi.stubGlobal("fetch", proxy.fetchImpl);
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: await caps() });
    const run = () => mediaJobHandler({ fetchImpl: proxy.fetchImpl })({ jobId: job.id });
    await expect(run()).rejects.toThrow();
    expect(await jobRow(job.id)).toMatchObject({ status: "running", message: expect.stringContaining("Retrying") });
    await expect(run()).rejects.toThrow();
    await expect(run()).rejects.toThrow();
    expect(await jobRow(job.id)).toMatchObject({ status: "failed", errorCode: "unavailable" });
    await run(); // a job that has ended is left alone
    expect(proxy.calls.filter((c) => c.path === "/images/generations")).toHaveLength(3);
  });

  it("rejects a file that is not an image", async () => {
    proxy = litellm({ images: () => Response.json({ data: [{ b64_json: Buffer.from("<svg/>").toString("base64") }] }) });
    vi.stubGlobal("fetch", proxy.fetchImpl);
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: await caps() });
    await expect(mediaJobHandler({ fetchImpl: proxy.fetchImpl })({ jobId: job.id })).rejects.toThrow();
    expect(r2.objects.size).toBe(0);
  });

  it("makes a video: started, polled, kept in the library", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "video", prompt: PROMPT, mode: "direct" }, { caps: await caps() });
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })({ jobId: job.id });
    expect(await jobRow(job.id)).toMatchObject({ status: "completed", outputCount: 1 });
    expect((await db.select().from(schema.media))[0]).toMatchObject({ kind: "videos", contentType: "video/mp4" });
  });
});

describe("the SEO agent's flow (callbacks)", () => {
  async function crewJob(body: Record<string, unknown> = {}) {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, count: 2, ...body }, await deps());
    await db.update(schema.mediaGenerationJob).set({ status: "queued", runId: "run-1" }).where(eq(schema.mediaGenerationJob.id, job.id));
    return job.id;
  }

  async function post(collection = "blog") {
    await db.insert(schema.authorProfile).values({ userId: "author", slug: "writer", displayName: "A" });
    await db.insert(schema.post).values({ collection, slug: "nodes", title: "How nodes share work", description: "Scheduling across three nodes.", body: "## Heading\nThe **scheduler** places pods.", category: "kubernetes", contentType: "tutorial", authorId: "author", status: "draft" });
    return (await db.select().from(schema.post))[0]!.id;
  }

  it("gives the crew the article, the preset and the options, never a key", async () => {
    const postId = await post();
    const id = await crewJob({ postId, source: "content", prompt: "", purpose: "featured" });
    const j = await callbacks.mediaJobForAgent(id, "run-1");
    expect(j).toMatchObject({ kind: "image", purpose: { id: "featured" }, preset: { id: "explainer", labels: true }, review: true, count: 2, article: { title: "How nodes share work", content: expect.stringContaining("The scheduler places pods.") }, backend: { alias: "moks-cms-image" } });
    expect(JSON.stringify(j)).not.toContain(KEY);
  });

  // 2026-12-01: "Improve my prompt with AI" off. Still the crew's flow (CrewAI console, review, alt text from the image),
  // but the agent gets the prompt as written: the person's words, their own style choice and options, never the purpose's
  // default look.
  it("sends a prompt as written through the crew's flow when Improve my prompt with AI is off", async () => {
    const postId = await post();
    const words = "An image for the article “How nodes share work”. Three nodes on a desk.";
    const id = await crewJob({ postId, source: "prompt", prompt: words, purpose: "featured", enhance: false, avoid: "purple" });
    const row = (await db.select().from(schema.mediaGenerationJob).where(eq(schema.mediaGenerationJob.id, id)))[0]!;
    expect(row).toMatchObject({ mode: "crew", flow: "image_generation_flow", request: expect.objectContaining({ enhance: false }) });
    const j = await callbacks.mediaJobForAgent(id, "run-1");
    expect(j).toMatchObject({ enhance: false, prompt: words });
    expect(j.asWritten).toBe(`${words} Avoid: purple, logos, brand marks, mascots.`);
    expect(j.asWritten).not.toContain("Style:"); // not the Featured image's default look (Labelled diagram)
    await db.delete(schema.mediaGenerationJob);
    const own = await callbacks.mediaJobForAgent(await crewJob({ postId, source: "prompt", prompt: words, purpose: "featured", enhance: false, preset: "isometric" }), "run-1");
    expect(own.asWritten).toContain("Style: isometric 3D illustration, 30-degree axonometric view."); // a look the person chose is kept
    await db.delete(schema.mediaGenerationJob);
    expect((await callbacks.mediaJobForAgent(await crewJob({ postId, source: "summary", prompt: "", purpose: "featured" }), "run-1")).asWritten).toBeNull();
  });

  // 2026-12-01: covers are labelled diagrams of what the article describes (the owner's drawn figures), not abstract shapes.
  it("gives a labelled look the article's text, whatever the source, so its labels can be copied from it", async () => {
    const postId = await post();
    const cover = await callbacks.mediaJobForAgent(await crewJob({ postId, source: "summary", prompt: "", purpose: "featured" }), "run-1");
    expect(cover.preset).toMatchObject({ id: "explainer", labels: true });
    expect(cover.article).toMatchObject({ summary: "Scheduling across three nodes.", content: expect.stringContaining("The scheduler places pods.") });
    // Another look keeps the source's rule: no text from a summary request, and no labels.
    await db.delete(schema.mediaGenerationJob);
    const editorial = await callbacks.mediaJobForAgent(await crewJob({ postId, source: "summary", prompt: "", purpose: "featured", preset: "editorial" }), "run-1");
    expect(editorial.preset).toMatchObject({ id: "editorial", labels: false });
    expect(editorial.article?.content).toBeNull();
    // Only code sets labels: an admin's own preset has none.
    expect(mergePresets({ presets: [{ id: "mine", label: "Mine", style: "s" }] }).find((x) => x.id === "mine")?.labels).toBeUndefined();
  });

  it("generates, lets the reviewer look, and keeps only what was accepted, once", async () => {
    const postId = await post();
    const id = await crewJob({ postId, source: "summary" });
    await callbacks.mediaProgress(id, { runId: "run-1", status: "running", step: "prompt", progress: 10 });
    const gen = await callbacks.mediaGenerate(id, { runId: "run-1", prompt: "A prompt the crew wrote, avoid: text", attempt: 1 });
    expect(gen.outputs).toHaveLength(2);
    // The same attempt asked again (a lost answer) is not paid for twice.
    expect(await callbacks.mediaGenerate(id, { runId: "run-1", prompt: "A prompt the crew wrote, avoid: text", attempt: 1 })).toMatchObject({ reused: true });
    expect(proxy.calls.filter((c) => c.path === "/images/generations")).toHaveLength(1);

    const [a, b] = gen.outputs.map((o) => o.id);
    const copy = await callbacks.mediaOutputData(a!, new URLSearchParams({ jobId: id, runId: "run-1" }));
    expect(copy).toMatchObject({ contentType: "image/jpeg", width: 96, height: 64 });

    const complete = {
      runId: "run-1",
      finalPrompt: "A prompt the crew wrote",
      brief: { subject: "Three nodes" },
      outputs: [
        { id: a, keep: true, review: { accept: true, score: 0.9 }, metadata: { filename: "three-nodes-sharing-work", title: "Three nodes", alt: "Three blue blocks joined by arrows", caption: "How work moves.", description: "An illustration of scheduling.", tags: ["Kubernetes", "scheduling", "kubernetes"] } },
        { id: b, keep: false, review: { accept: false, score: 0.2, issues: ["only two nodes"] } },
      ],
    };
    const done = await callbacks.mediaComplete(id, complete);
    expect(done).toMatchObject({ status: "completed", media: [{ alt: "Three blue blocks joined by arrows", width: 96 }] });
    expect(await callbacks.mediaComplete(id, complete)).toMatchObject({ status: "completed" });
    const media = await db.select().from(schema.media);
    expect(media).toHaveLength(1);
    expect(media[0]).toMatchObject({ filename: "three-nodes-sharing-work.png", title: "Three nodes", caption: "How work moves.", tags: ["kubernetes", "scheduling"] });

    const view = await jobs.jobDetail(author, id);
    expect(view).toMatchObject({ status: "completed", message: null, step: null, finalPrompt: "A prompt the crew wrote", brief: { subject: "Three nodes" }, outputCount: 1 });
    expect(view.outputs.map((o) => o.status).sort()).toEqual(["accepted", "rejected"]);

    // Set as the article's featured image.
    const kept = view.outputs.find((o) => o.status === "accepted")!;
    const set = await jobs.setFeatured(author, kept.id);
    expect(set.postId).toBe(postId);
    expect((await db.select().from(schema.post))[0]!.featuredImage).toMatchObject({ src: set.src, alt: "Three blue blocks joined by arrows", width: 96, height: 64 });
    expect(await jobs.generationOfMedia(author, kept.mediaId!)).toMatchObject({ job: { id }, output: { prompt: "A prompt the crew wrote, avoid: text" } });
    expect(await jobs.generationOfMedia(other, kept.mediaId!)).toBeNull();
  });

  it("stops a cancelled run and a run that was replaced", async () => {
    const id = await crewJob();
    await jobs.cancelJob(author, id);
    await expect(callbacks.mediaProgress(id, { runId: "run-1" })).rejects.toMatchObject({ status: 409, code: "cancelled" });
    await expect(callbacks.mediaGenerate(id, { runId: "run-1", prompt: PROMPT, attempt: 1 })).rejects.toMatchObject({ status: 409 });
    expect(proxy.calls.filter((c) => c.path === "/images/generations")).toEqual([]);

    const second = await crewJob({ prompt: `${PROMPT}, again` });
    await expect(callbacks.mediaJobForAgent(second, "someone-else")).rejects.toMatchObject({ status: 409, code: "superseded" });
  });

  it("drops images that arrive after the job was cancelled", async () => {
    const id = await crewJob();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    proxy = litellm({ images: async () => { await held; return Response.json({ data: [{ b64_json: PNG.toString("base64") }, { b64_json: PNG.toString("base64") }] }); } });
    vi.stubGlobal("fetch", proxy.fetchImpl);
    const generating = callbacks.mediaGenerate(id, { runId: "run-1", prompt: PROMPT, attempt: 1 });
    await vi.waitFor(() => expect(proxy.calls.some((c) => c.path === "/images/generations")).toBe(true));
    await jobs.cancelJob(author, id);
    release();
    await expect(generating).rejects.toMatchObject({ status: 409, code: "cancelled" });
    expect(r2.objects.size).toBe(0);
    expect((await db.select().from(schema.imageGeneration)).map((o) => o.status)).toEqual(["discarded", "discarded"]);
  });

  it("drops the candidates of a failed job and records why", async () => {
    const id = await crewJob();
    await callbacks.mediaGenerate(id, { runId: "run-1", prompt: PROMPT, attempt: 1 });
    expect(r2.objects.size).toBe(2);
    await callbacks.mediaFail(id, { runId: "run-1", code: "budget", message: "LiteLLM refused the call: a budget is used up" });
    expect(await jobRow(id)).toMatchObject({ status: "failed", errorCode: "budget" });
    expect(r2.objects.size).toBe(0);
    expect((await db.select().from(schema.imageGeneration)).every((o) => o.status === "discarded")).toBe(true);
  });

  it("passes LiteLLM's budget refusal to the flow", async () => {
    const id = await crewJob();
    proxy = litellm({ images: () => Response.json({ error: { type: "budget_exceeded", message: "Budget has been exceeded!" } }, { status: 422 }) });
    vi.stubGlobal("fetch", proxy.fetchImpl);
    await expect(callbacks.mediaGenerate(id, { runId: "run-1", prompt: PROMPT, attempt: 1 })).rejects.toMatchObject({ status: 402, code: "budget" });
  });

  it("records the job of a run started from the console or a schedule", async () => {
    const body = { runId: "run-9", flow: "image_generation_flow", triggeredBy: "cron", inputs: { prompt: PROMPT, purpose: "thumbnail", count: 1 } };
    const { jobId } = await callbacks.mediaCreateJob(body);
    expect(await callbacks.mediaCreateJob(body)).toEqual({ jobId });
    expect(await jobRow(jobId)).toMatchObject({ status: "running", runId: "run-9", triggeredBy: "cron", userId: null, purpose: "thumbnail" });
  });

  it("restarts a job whose runner went away, keeps the old run out, and gives up in the end", async () => {
    const id = await crewJob();
    const old = new Date(Date.now() - 3_600_000);
    await db.update(schema.mediaGenerationJob).set({ status: "running", heartbeatAt: old, dispatches: 1 }).where(eq(schema.mediaGenerationJob.id, id));
    const seen: number[] = [];
    expect(await jobs.mediaJobsWatchdog(Date.now(), { dispatch: async (j) => void seen.push(j.dispatches) })).toMatchObject({ restarted: 1 });
    expect(await jobRow(id)).toMatchObject({ status: "pending", runId: "superseded:run-1" });
    await expect(callbacks.mediaProgress(id, { runId: "run-1" })).rejects.toMatchObject({ status: 409 });
    await callbacks.mediaProgress(id, { runId: "run-2" });
    expect(await jobRow(id)).toMatchObject({ status: "running", runId: "run-2" });

    await db.update(schema.mediaGenerationJob).set({ heartbeatAt: old, dispatches: 3 }).where(eq(schema.mediaGenerationJob.id, id));
    expect(await jobs.mediaJobsWatchdog(Date.now(), { dispatch: async () => undefined })).toMatchObject({ failed: 1 });
    expect(await jobRow(id)).toMatchObject({ status: "failed", errorCode: "stalled" });
  });

  it("does not restart a run that is still waiting for its own pod", async () => {
    const id = await crewJob();
    const runId = "0f8fad5b-d9cb-469f-a165-70867728950f";
    const old = new Date(Date.now() - 3_600_000);
    await db.update(schema.mediaGenerationJob).set({ status: "queued", runId, heartbeatAt: old, dispatches: 1 }).where(eq(schema.mediaGenerationJob.id, id));
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, executor, triggered_by) values (${runId}, 'image_generation_flow', ${id}, 'queued', 'kubernetes', 'manual')`);
    expect(await jobs.mediaJobsWatchdog(Date.now(), { dispatch: async () => undefined })).toMatchObject({ restarted: 0, failed: 0 });
    expect(await jobRow(id)).toMatchObject({ status: "queued", runId });
    // Once the run is no longer waiting, silence counts again.
    await db.execute(sql`update seo_flow_runs set status = 'failed' where run_id = ${runId}`);
    await db.update(schema.mediaGenerationJob).set({ heartbeatAt: old }).where(eq(schema.mediaGenerationJob.id, id));
    expect(await jobs.mediaJobsWatchdog(Date.now(), { dispatch: async () => undefined })).toMatchObject({ restarted: 1 });
  });

  it("gives up on a job no agent takes", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT }, await deps({ dispatch: async () => undefined }));
    await db.update(schema.mediaGenerationJob).set({ dispatches: 1, createdAt: new Date(Date.now() - 3_600_000), updatedAt: new Date(Date.now() - 3_600_000) }).where(eq(schema.mediaGenerationJob.id, job.id));
    expect(await jobs.mediaJobsWatchdog(Date.now(), { dispatch: async () => undefined })).toMatchObject({ failed: 1 });
    expect(await jobRow(job.id)).toMatchObject({ errorCode: "agent_unavailable" });
  });
});

describe("images used as a reference", () => {
  it("sends the chosen library image to the edits endpoint", async () => {
    await db.insert(schema.media).values({ id: "0f8fad5b-d9cb-469f-a165-70867728950e", filename: "ref.png", contentType: "image/png", storageKey: "jithendar/www/media/images/2026/11/ref.png", storageBackend: "r2", kind: "images", sizeBytes: PNG.length, width: 96, height: 64, alt: "x" });
    r2.objects.set("jithendar/www/media/images/2026/11/ref.png", { body: PNG, contentType: "image/png" });
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct", referenceMediaId: "0f8fad5b-d9cb-469f-a165-70867728950e" }, { caps: await caps() });
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })({ jobId: job.id });
    const call = proxy.calls.find((c) => c.path === "/images/edits")!;
    expect(call.body).toBeInstanceOf(FormData);
    expect((call.body as FormData).get("model")).toBe("moks-cms-image");
    expect(((call.body as FormData).get("image") as File).size).toBe(PNG.length);
  });
});

describe("housekeeping", () => {
  it("deletes leftovers and counts the day's jobs", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT }, await deps());
    await db.update(schema.mediaGenerationJob).set({ status: "running", runId: "r" }).where(eq(schema.mediaGenerationJob.id, job.id));
    await service.generateImageCandidates(await jobRow(job.id), { prompt: PROMPT, attempt: 1 }, { fetchImpl: proxy.fetchImpl });
    expect(await usage.expireGenerations(Date.now() + 2 * 3_600_000)).toBe(0); // its job is still running
    await db.update(schema.mediaGenerationJob).set({ status: "failed" }).where(and(eq(schema.mediaGenerationJob.id, job.id)));
    expect(await usage.expireGenerations(Date.now() + 2 * 3_600_000)).toBe(1);
    expect(r2.objects.size).toBe(0);
    expect(await usage.generationUsage()).toEqual({ failed: 1 });
  });

  it("errors carry a code the admin can act on", () => {
    expect(new MediaGenError("not_configured", 503).message).toContain("LITELLM_BASE_URL");
  });
});
