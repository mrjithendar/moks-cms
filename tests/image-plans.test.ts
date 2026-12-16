import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrationsDir } from "@/db/migrate";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { fakeR2 } from "./fake-r2";

/**
 * D-143: image plans (which images a text would gain from, and where), drawn architecture diagrams with the article's
 * own names, jobs for static pages, news illustrations that never pass for photographs, "AI-generated" labels for
 * readers, and the generation queue's metrics.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const plan = await import("@/lib/media-gen/plan");
const spec = await import("@/lib/infographics/spec");
const { renderInfographic } = await import("@/lib/infographics/render");
const { checkDraft, INFOGRAPHIC_RULES } = await import("@/lib/infographics/draft");
const { clearCapabilitiesCache, mediaCapabilities } = await import("@/lib/media-gen/capabilities");
const { endpointOf } = await import("@/lib/media-gen/litellm");
const jobs = await import("@/lib/media-gen/jobs");
const callbacks = await import("@/lib/media-gen/callbacks");
const { mediaJobHandler } = await import("@/lib/media-gen/direct");
const { aiLabelsOn, mediaIdOf } = await import("@/lib/media-gen/labels");
const { resolveImage, storeUpload } = await import("@/lib/media");
const { requestBody, initialValues } = await import("@/components/admin/media-gen/GenerationForm");
const { defaultPrompt, inlinePrompt, simpleRequest } = await import("@/lib/media-gen/simple");
const jobTypes = await import("@/lib/media-gen/job-types");
const { imageControls } = await import("@/lib/media-gen/capabilities");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };
const KEY = "sk-site-virtual-key-0123456789";
const ENV = { LITELLM_BASE_URL: "http://litellm.test:4000/v1", LITELLM_API_KEY: KEY };
const PROMPT = "A calm illustration of three services passing requests to each other";
let PNG: Buffer;


// --- the plan ---------------------------------------------------------------------------------------------------------

describe("reading a text's sections", () => {
  it("splits at the top heading level and ignores headings, images and figures inside code", () => {
    const md = ["Intro words here.", "## One", "Text with ![a diagram](/media/0f8fad5b-d9cb-469f-a165-70867728950e/a.png).", "```", "## not a heading", "![in code](/x.png)", "```", "### Sub", "1. first", "2. second", "## Two", "| a | b |", "|---|---|", "| 1 | 2 |"].join("\n");
    const s = plan.sectionsOf(md);
    expect(s.map((x) => [x.heading, x.level])).toEqual([
      ["", 0],
      ["One", 2],
      ["Two", 2],
    ]);
    expect(s[1]).toMatchObject({ visuals: 1, orderedItems: 2 }); // ### Sub belongs to One; the image in code does not count
    expect(s[2]!.tableRows).toBe(2); // the separator row is not a row
    // Without ## the top level is ###.
    expect(plan.sectionsOf("### A\nx\n### B\ny").map((x) => x.heading)).toEqual(["", "A", "B"]);
  });

  it("counts figures, dates and versions apart, and system terms as whole words", () => {
    const [, s] = plan.sectionsOf("## Upgrade\nKubernetes v1.31 replaced 1.29.3 in 2024 and 2025; k8s on EC2 kept 99.9% uptime at 1,200 rps behind the ingress and the gateway.");
    expect(s).toMatchObject({ dates: 4, figures: 2 }); // 99.9 and 1200; not the 8 of k8s or the 2 of EC2
    expect(s!.terms).toEqual(expect.arrayContaining(["kubernetes", "k8s", "ingress", "gateway", "ec2"]));
    expect(plan.sectionsOf("## X\nnodes and a modelling class").at(1)!.terms).toEqual([]); // "node" is not "nodes", "model" not "modelling"
  });
});

// D-147: an article image or infographic goes where the author asked for it, however the text changed meanwhile.
describe("remembering where the author asked for an image", () => {
  const blocks = [
    { text: "Intro" },
    { text: "Setup", heading: { level: 2, text: "Setup" } },
    { text: "Install the chart with Helm." },
    { text: "" },
    { text: "Ingress", heading: { level: 2, text: "Ingress" } },
    { text: "Kong routes the requests to the pods." },
  ];

  it("keeps the block at the cursor and its section; an empty line counts as the block before it", () => {
    expect(plan.anchorAt(blocks, 2)).toEqual({ blockIndex: 2, blockText: "Install the chart with Helm.", section: { heading: "Setup", level: 2, ordinal: 1, index: 1 } });
    expect(plan.anchorAt(blocks, 3).blockIndex).toBe(2);
    expect(plan.anchorAt(blocks, 0).section).toEqual({ heading: "", level: 0, ordinal: 1, index: 0 });
    expect(plan.anchorAt(blocks, 99).section.heading).toBe("Ingress");
  });

  it("finds the block again after edits, else the end of its section, else the end of the text", () => {
    const a = plan.anchorAt(blocks, 2);
    expect(plan.anchorIndex(blocks, a)).toBe(3); // right after it
    // Two paragraphs written above it meanwhile: still right after it.
    const moved = [blocks[0]!, { text: "New paragraph" }, { text: "Another" }, ...blocks.slice(1)];
    expect(plan.anchorIndex(moved, a)).toBe(5);
    // The paragraph was rewritten: the end of its section (before "Ingress").
    const rewritten = blocks.map((b, i) => (i === 2 ? { text: "Use the operator instead." } : b));
    expect(plan.anchorIndex(rewritten, a)).toBe(4);
    // The whole section is gone: the end of the text.
    expect(plan.anchorIndex([blocks[0]!, ...blocks.slice(4)], a)).toBe(3);
  });

  it("says when the section at the cursor already has an image", () => {
    const md = "## Setup\n![Helm](/media/0f8fad5b-d9cb-469f-a165-70867728950e/a.png)\n\n## Ingress\nText.";
    expect(plan.sectionHasVisual(md, { heading: "Setup", level: 2, ordinal: 1, index: 1 })).toBe(true);
    expect(plan.sectionHasVisual(md, { heading: "Ingress", level: 2, ordinal: 1, index: 2 })).toBe(false);
  });
});

describe("one-click generation (D-147)", () => {
  it("names three job types and shows real stages, not a percentage", () => {
    expect(jobTypes.jobTypeOf({ kind: "image", purpose: "featured" })).toBe("featured_image_generation");
    expect(jobTypes.jobTypeOf({ kind: "image", purpose: "illustration" })).toBe("article_image_generation");
    expect(jobTypes.jobTypeOf({ kind: "infographic", purpose: "custom" })).toBe("infographic_generation");
    const stage = (status: string, step?: string) => jobTypes.jobStage({ kind: "image", status, step });
    expect([stage("pending"), stage("queued"), stage("running", "prompt"), stage("running", "generate"), stage("reviewing", "review"), stage("running", "metadata"), stage("running", "store"), stage("completed"), stage("failed")]).toEqual([
      "queued", "queued", "preparing", "generating", "validating", "validating", "storing", "completed", "failed",
    ]);
    expect(jobTypes.stagesFor("infographic_generation")).toEqual(["queued", "preparing", "validating", "completed"]);
    expect(["budget", "invalid_image", "llm_unavailable", "weird", null].map(jobTypes.errorCategory)).toEqual(["budget", "invalid_output", "llm", "other", "unknown"]);
  });

  it("writes the featured prompt from the title, summary and topics, and the article prompt from the section", () => {
    expect(defaultPrompt("Ingress on k3s", "How Kong routes traffic.", ["Kubernetes", "kong", "Kong", ""])).toBe(
      'Editorial cover illustration for a technology article titled "Ingress on k3s". How Kong routes traffic. Topic: Kubernetes, kong. Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.',
    );
    const long = inlinePrompt("Ingress on k3s", `Ingress. ${"Kong routes the requests to the pods. ".repeat(30)}`);
    expect(long).toContain("The section is about: Ingress. Kong routes");
    expect(long).toContain("Show this one idea as a single clear visual.");
    expect(long.length).toBeLessThan(800);
  });

  it("makes a featured image at 16:9 and an article image at 3:2, each a job of its own type", async () => {
    const featured = await jobs.createJob(person(author), simpleRequest(defaultPrompt("Ingress on k3s", "How Kong routes traffic."), null, { purpose: "featured" }), { ...(await deps()), sitePrompt: true });
    expect(featured.job).toMatchObject({ jobType: "featured_image_generation", stage: "queued", request: expect.objectContaining({ size: "1376x768", enhance: false, review: false }) });
    await jobs.finish(featured.job.id, "cancelled");
    const article = await jobs.createJob(person(author), simpleRequest(inlinePrompt("Ingress on k3s", "Kong routes the requests."), null, { purpose: "illustration" }), { ...(await deps()), sitePrompt: true });
    expect(article.job).toMatchObject({ jobType: "article_image_generation", requestedCount: 1, request: expect.objectContaining({ size: "1264x848" }) });
  });

  it("does not let an infographic draft hold an image generation's place", async () => {
    await db.insert(schema.mediaGenerationJob).values({ kind: "infographic", userId: "author", status: "running", prompt: "draft", dedupeKey: "draft-1" });
    const { job } = await jobs.createJob(person(author), simpleRequest(defaultPrompt("A title", "A summary."), null, { purpose: "featured" }), { ...(await deps()), sitePrompt: true });
    expect(job.status).toBe("pending");
  });

  it("records who approved which image, only for the job's author or an admin", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: (await deps()).caps });
    const [queued] = await db.select().from(schema.job).where(eq(schema.job.kind, "media_generation"));
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })(queued!.payload as Record<string, unknown>);
    const output = (await jobs.jobDetail(author, job.id)).outputs[0]!;
    await expect(jobs.markUsed({ id: "other", role: "author", label: "o@example.com" }, output.id, "inline")).rejects.toMatchObject({ status: 404 });
    expect(await jobs.markUsed(author, output.id, "inline")).toEqual({ ok: true });
    expect(await db.select().from(schema.auditLog)).toEqual(expect.arrayContaining([expect.objectContaining({ action: "media.generate.used", target: output.mediaId })]));
  });
});

describe("putting a result at the end of its section", () => {
  const md = "Intro\n\n## One\nA\n\n```\n## fake\n```\n\n### Sub\nB\n\n## Two\nC\n";
  const target = (heading: string, index: number, level = 2, ordinal = 1) => ({ heading, level, ordinal, index });

  it("inserts before the next heading of the same level, subsections included, code ignored", () => {
    expect(plan.insertAtSectionEnd(md, target("One", 1), "![x](/m.png)")).toBe("Intro\n\n## One\nA\n\n```\n## fake\n```\n\n### Sub\nB\n\n![x](/m.png)\n\n## Two\nC\n");
    expect(plan.insertAtSectionEnd(md, target("Two", 2), "![x](/m.png)")).toBe("Intro\n\n## One\nA\n\n```\n## fake\n```\n\n### Sub\nB\n\n## Two\nC\n\n![x](/m.png)\n");
    expect(plan.insertAtSectionEnd(md, target("", 0, 0), "![x](/m.png)")).toBe("Intro\n\n![x](/m.png)\n\n## One\nA\n\n```\n## fake\n```\n\n### Sub\nB\n\n## Two\nC\n");
  });

  it("finds a renamed section by its position, and gives up when it is gone", () => {
    expect(plan.insertAtSectionEnd(md, target("Old name", 2), "X")).toContain("## Two\nC\n\nX\n");
    expect(plan.insertAtSectionEnd(md, target("Gone", 5), "X")).toBeNull();
  });

  it("does the same over the visual editor's top-level blocks", () => {
    const blocks = [{ heading: { level: 2, text: "One" } }, {}, { heading: { level: 3, text: "Sub" } }, {}, { heading: { level: 2, text: "Two" } }, {}];
    expect(plan.sectionEndIndex(blocks, target("One", 1))).toBe(4);
    expect(plan.sectionEndIndex(blocks, target("Two", 2))).toBe(6);
    expect(plan.sectionEndIndex([{}, ...blocks], target("", 0, 0))).toBe(1);
    // The second of two sections with the same heading.
    expect(plan.sectionEndIndex([{ heading: { level: 2, text: "Setup" } }, {}, { heading: { level: 2, text: "Setup" } }, {}], target("Setup", 2, 2, 2))).toBe(4);
  });
});

// --- drawn architecture diagrams ---------------------------------------------------------------------------------------

const SOURCE = "Requests pass Kong and the Istio gateway into the k3s cluster; data lives in Postgres.";
const archSpec = (): import("@/lib/infographics/spec").InfographicSpec => ({
  ...spec.blankSpec("architecture", "How a request is served"),
  items: [
    { label: "Edge", value: "Kong, Istio gateway", detail: "TLS ends here" },
    { label: "Cluster", value: "k3s, Postgres, Kafka", detail: "" },
    { label: "Imaginary", value: "Foo", detail: "" },
  ],
});

describe("architecture diagrams (drawn, exact names)", () => {
  it("keeps only components the article names", () => {
    const r = spec.checkNames(archSpec(), SOURCE);
    expect(r.spec.items.map((i) => [i.label, i.value])).toEqual([
      ["Edge", "Kong, Istio gateway"],
      ["Cluster", "k3s, Postgres"],
    ]);
    expect(r.warnings).toEqual(["Left out “Kafka” from “Cluster”: not named in the article.", "Left out “Foo” from “Imaginary”: not named in the article."]);
    // Other layouts are not name-checked.
    expect(spec.checkNames({ ...archSpec(), layout: "checklist" }, SOURCE).warnings).toEqual([]);
    // A drafted diagram goes through the same check, after the figures.
    const drafted = checkDraft({ layout: "architecture", title: "Request path", items: archSpec().items }, SOURCE, { title: "x" });
    expect(drafted.spec.items).toHaveLength(2);
    expect(drafted.warnings).toHaveLength(2);
  });

  it("writes its alt text and text equivalent as a flow, and tells the model how to fill it", () => {
    const s = spec.checkNames(archSpec(), SOURCE).spec;
    expect(spec.altFor(s)).toBe("Architecture diagram: How a request is served. Edge (Kong, Istio gateway) → Cluster (k3s, Postgres).");
    expect(spec.textEquivalent(s)).toContain("1. Edge — Kong, Istio gateway — TLS ends here →\n2. Cluster — k3s, Postgres");
    expect(spec.componentsOf("a, b; c,, d, e")).toEqual(["a", "b", "c", "d"]);
    expect(INFOGRAPHIC_RULES.join("\n")).toContain("architecture: one item per stage or group");
    expect(spec.specProblems(s).problems).toEqual([]);
  });

  it("draws side by side on a wide shape and stacked on a tall one", async () => {
    const s = spec.checkNames(archSpec(), SOURCE).spec;
    for (const shape of spec.SHAPE_IDS) {
      const png = await renderInfographic({ ...s, shape }, "Jithendar.com");
      const meta = await sharp(png).metadata();
      expect([meta.width, meta.height]).toEqual([spec.SHAPES[shape].width, spec.SHAPES[shape].height]);
      // MOKS_RENDER_DIR=/some/dir keeps the drawings to look at.
      if (process.env.MOKS_RENDER_DIR) fs.writeFileSync(path.join(process.env.MOKS_RENDER_DIR, `architecture-${shape}.png`), png);
    }
  });
});

// --- jobs, flags and labels (database) -----------------------------------------------------------------------------------

function litellm() {
  const calls: { path: string; body: unknown }[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const p = new URL(String(input)).pathname.replace(/^\/v1/, "");
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    calls.push({ path: p, body });
    if (p === "/model/info") return Response.json({ data: [{ model_name: "moks-cms-image", model_info: { mode: "image_generation" }, litellm_params: { model: "gemini/gemini-3.1-flash-image" } }] });
    if (p === "/images/generations") return Response.json({ data: [{ b64_json: PNG.toString("base64") }] }, { headers: { "x-litellm-response-cost": "0.03" } });
    return new Response("not found", { status: 404 });
  });
  return { calls, fetchImpl };
}

let db: Db;
let proxy: ReturnType<typeof litellm>;
beforeEach(async () => {
  PNG ??= await sharp({ create: { width: 96, height: 64, channels: 3, background: "#2266aa" } }).png().toBuffer();
  r2.objects.clear();
  clearCapabilitiesCache();
  proxy = litellm();
  db = await freshDb();
  for (const a of [admin, author]) await db.insert(schema.user).values({ id: a.id, name: a.id, email: a.label, role: a.role });
  vi.stubEnv("LITELLM_BASE_URL", ENV.LITELLM_BASE_URL);
  vi.stubEnv("LITELLM_API_KEY", KEY);
  vi.stubGlobal("fetch", proxy.fetchImpl);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  setDbForTests(undefined);
});

const deps = async () => ({ caps: await mediaCapabilities({ env: ENV, fetchImpl: proxy.fetchImpl, storage: true }), dispatch: async () => undefined });
const person = (actor: Actor) => ({ kind: "person" as const, actor });

describe("jobs for static pages", () => {
  beforeEach(async () => {
    await db.insert(schema.page).values({ slug: "platform", title: "Our platform", description: "How the platform is built.", body: "## Layers\nThe gateway sends requests to the cluster." });
  });

  it("links the job to the page and gives the crew the page's text", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: "", source: "summary", pageSlug: "platform", purpose: "featured" }, await deps());
    expect(job).toMatchObject({ pageSlug: "platform", postId: null, source: "summary" });
    await db.update(schema.mediaGenerationJob).set({ status: "queued", runId: "run-1" }).where(eq(schema.mediaGenerationJob.id, job.id));
    const forAgent = await callbacks.mediaJobForAgent(job.id, "run-1");
    // Featured's look has labels, so the crew gets the text to copy them from, as for a post.
    expect(forAgent.article).toMatchObject({ title: "Our platform", summary: "How the platform is built.", content: expect.stringContaining("The gateway sends requests to the cluster."), category: null, tags: [] });
    expect((await jobs.listJobs(admin, { pageSlug: "platform" })).map((j) => j.id)).toEqual([job.id]);
    expect(await jobs.listJobs(admin, { pageSlug: "other" })).toEqual([]);
  });

  it("refuses a page that does not exist, and a job for a post and a page at once", async () => {
    const d = await deps();
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, pageSlug: "missing" }, d)).rejects.toMatchObject({ status: 404 });
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, pageSlug: "platform", postId: "0f8fad5b-d9cb-469f-a165-70867728950e" }, d)).rejects.toMatchObject({ status: 400 });
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, pageSlug: "Not A Slug" }, d)).rejects.toMatchObject({ status: 400 });
  });

  it("is sent by the dialog only when the job is not for a post", async () => {
    const caps = (await deps()).caps;
    const v = initialValues({ prompt: PROMPT });
    expect(requestBody(v, caps, { pageSlug: "platform" })).toMatchObject({ pageSlug: "platform", source: "prompt" });
    expect(requestBody(v, caps, { pageSlug: "platform", postId: "0f8fad5b-d9cb-469f-a165-70867728950e" }).pageSlug).toBeUndefined();
  });
});

// Owner 2026-12-04: "not satisfied", "10 days back images were good", "I don't want a bunch of options". The November
// covers were the same model (Gemini 3.1 Flash Image, 1K) with one plain prompt at 16:9; the dialog is back to that.
describe("the editor's simple Generate", () => {
  it("offers Gemini's own sizes, 16:9 first, when LiteLLM says the alias is a Gemini model", () => {
    const info = { alias: "moks-cms-image", mode: "image_generation", model: "gemini/gemini-3.1-flash-image", supportedEndpoints: [], supportedModalities: [], supportsVision: false, controls: null, outputCostPerImage: null };
    expect(imageControls(info).sizes).toEqual(["1376x768", "1024x1024", "768x1376", "1264x848", "848x1264"]);
    expect(imageControls(info).aspects[0]).toEqual({ size: "1376x768", label: "16:9" });
    expect(imageControls({ ...info, model: "openai/gpt-image-1" }).sizes).toEqual(["1024x1024", "1536x1024", "1024x1536"]);
    expect(imageControls({ ...info, controls: { sizes: ["1024x1024"] } }).sizes).toEqual(["1024x1024"]); // an admin's list wins
  });

  it("sends the prompt as written: one 16:9 image, no preset, no rewriting, no review", async () => {
    await db.insert(schema.authorProfile).values({ userId: "author", slug: "writer", displayName: "A" });
    const [p] = await db.insert(schema.post).values({ collection: "news", slug: "x9g", title: "Graviton5 X9g and X9gd Instances", description: "Up to 3 TiB of DDR5 on Arm.", body: "## Sizes\nText.", category: "kubernetes", contentType: "news", authorId: "author", status: "draft" }).returning();
    const { caps } = await deps();
    const prompt = defaultPrompt(p!.title, p!.description);
    const body = simpleRequest(prompt, caps, { purpose: "featured", postId: p!.id, pageSlug: "ignored", context: "posts/news/x9g" });
    expect(body).toMatchObject({ purpose: "featured", source: "prompt", size: "1376x768", count: 1, mode: "crew", enhance: false, review: false, pageSlug: undefined });
    const { job } = await jobs.createJob(person(author), body, await deps());
    expect(job).toMatchObject({ preset: null, postId: p!.id, requestedCount: 1, request: expect.objectContaining({ size: "1376x768", enhance: false, review: false }) });
    await db.update(schema.mediaGenerationJob).set({ status: "queued", runId: "run-1" }).where(eq(schema.mediaGenerationJob.id, job.id));
    const forAgent = await callbacks.mediaJobForAgent(job.id, "run-1");
    // What the image model gets: the words, then only the logo rule. No look, no section headings, no labels.
    expect(forAgent.asWritten).toBe(`${prompt} Avoid: logos, brand marks, mascots.`);
    expect(forAgent).toMatchObject({ enhance: false, review: false, count: 1, size: "1376x768" });
  });
});

describe("news illustrations", () => {
  it("are editorial by default and never take a photographic look", async () => {
    const d = await deps();
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, purpose: "news", preset: "photorealistic" }, d)).rejects.toMatchObject({ status: 400, message: expect.stringContaining("must not look like a photograph") });
    await expect(jobs.createJob(person(author), { kind: "image", prompt: PROMPT, purpose: "news", preset: "cinematic" }, d)).rejects.toMatchObject({ status: 400 });
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, purpose: "news" }, d);
    await db.update(schema.mediaGenerationJob).set({ status: "queued", runId: "run-1" }).where(eq(schema.mediaGenerationJob.id, job.id));
    const forAgent = await callbacks.mediaJobForAgent(job.id, "run-1");
    expect(forAgent.preset).toMatchObject({ id: "editorial" });
    expect(forAgent.purpose.guidance).toContain("never as a photograph of a real event");
  });
});

describe("AI-generated images", () => {
  it("are flagged when kept, and site images and uploads are not", async () => {
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: (await deps()).caps });
    const [queued] = await db.select().from(schema.job).where(eq(schema.job.kind, "media_generation"));
    expect(queued!.payload).toEqual({ jobId: job.id });
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })(queued!.payload as Record<string, unknown>);
    const [kept] = await db.select().from(schema.media);
    expect(kept).toMatchObject({ aiGenerated: true });
    const src = `/media/${kept!.id}/${kept!.filename}`;
    expect(mediaIdOf(src)).toBe(kept!.id);
    expect(await resolveImage(src)).toMatchObject({ aiGenerated: true, width: 96 });

    const up = await storeUpload({ name: "photo.png", bytes: PNG }, "A photo", "author", "library");
    expect(up.ok && (await resolveImage(up.src))).toEqual({ src: up.ok ? up.src : "", width: 96, height: 64, svg: false });
  });

  it("are found again by migration 0067 from what was kept and the news desk's description line", async () => {
    const insert = (id: string, description: string) => db.insert(schema.media).values({ id, filename: "a.png", contentType: "image/png", storageKey: `k/${id}`, storageBackend: "r2", sizeBytes: 10, width: 10, height: 10, description });
    const [kept, news, template, upload] = ["0f8fad5b-d9cb-469f-a165-70867728950a", "0f8fad5b-d9cb-469f-a165-70867728950b", "0f8fad5b-d9cb-469f-a165-70867728950c", "0f8fad5b-d9cb-469f-a165-70867728950d"];
    await insert(kept!, "A cover.\n\nAI-generated image (moks-cms-image → gemini/gemini-3.1-flash-image).");
    await insert(news!, "AI-generated image (litellm). News desk article 1.");
    await insert(template!, "Generated template cover (not AI). News desk article 2.");
    await insert(upload!, "");
    await db.insert(schema.imageGeneration).values({ model: "m", aspectRatio: "16:9", imageSize: "1536x1024", promptSha256: "x", promptChars: 1, status: "accepted", mediaId: upload! });
    const stmts = (file: string, dir = migrationsDir()) => fs.readFileSync(path.resolve(dir, file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const s of stmts("0067_media_ai_generated.sql")) await db.execute(sql.raw(s)); // replayed: idempotent
    const flags = async () => Object.fromEntries(rowsOf<{ id: string; ai_generated: boolean }>(await db.execute(sql`select id, ai_generated from media`)).map((r) => [r.id, r.ai_generated]));
    expect(await flags()).toEqual({ [kept!]: true, [news!]: true, [template!]: false, [upload!]: true });
    for (const s of stmts("0067_media_ai_generated.down.sql", path.resolve(migrationsDir(), "../rollback"))) await db.execute(sql.raw(s));
    const cols = rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name in ('media', 'media_generation_job') and column_name in ('ai_generated', 'page_slug')`));
    expect(cols).toEqual([]);
  });

  it("carry a label on listing cards unless an admin switched it off", async () => {
    const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: "k/cover", storageBackend: "r2", sizeBytes: 10, width: 1600, height: 900, alt: "A cover", aiGenerated: true }).returning();
    await db.insert(schema.authorProfile).values({ userId: "author", slug: "writer", displayName: "A Writer" });
    const base = { collection: "blog", title: "Scaling queue workers with KEDA", description: "How we moved fourteen queue consumers from the HPA to KEDA, and what changed.", body: "Text.", category: "kubernetes", contentType: "tutorial", authorId: "author", status: "published", publishedAt: new Date("2026-12-01T10:00:00Z") };
    await db.insert(schema.post).values([
      { ...base, slug: "ai-cover", featuredImage: { src: `/media/${m!.id}/cover.png`, alt: "A cover", width: 1600, height: 900 } },
      { ...base, slug: "no-cover" },
    ]);
    const { loadContentFromDb } = await import("@/lib/content/db-source");
    const labelled = async () => Object.fromEntries((await loadContentFromDb()).articles.map((a) => [a.slug, a.coverAiLabel === true]));
    expect(await labelled()).toEqual({ "ai-cover": true, "no-cover": false });
    vi.stubEnv("MEDIA_AI_LABEL_OFF", "true");
    expect(await labelled()).toEqual({ "ai-cover": false, "no-cover": false });
    expect(aiLabelsOn({})).toBe(true);
    expect(aiLabelsOn({ MEDIA_AI_LABEL_OFF: "false" })).toBe(true);
  });
});

describe("metrics", () => {
  it("counts LiteLLM media requests by endpoint and outcome, and reads the queue from the database", async () => {
    expect(["/images/generations", "/images/edits", "/videos", "/videos/abc", "/videos/abc/content", "/model/info", "/x"].map(endpointOf)).toEqual(["images", "edits", "videos", "video_status", "video_content", "model_info", "other"]);
    const { job } = await jobs.createJob(person(author), { kind: "image", prompt: PROMPT, mode: "direct" }, { caps: (await deps()).caps });
    const [queued] = await db.select().from(schema.job).where(eq(schema.job.kind, "media_generation"));
    await mediaJobHandler({ fetchImpl: proxy.fetchImpl })(queued!.payload as Record<string, unknown>);
    expect((await jobs.jobDetail(author, job.id)).status).toBe("completed");
    const [failing] = await db.insert(schema.mediaGenerationJob).values({ kind: "image", userId: "author", status: "running", prompt: "p", dedupeKey: "x" }).returning();
    await jobs.finish(failing!.id, "failed", { code: "budget", message: "LiteLLM refused: budget" });

    const { renderMetrics } = await import("@/lib/metrics");
    const text = await renderMetrics();
    expect(text).toMatch(/moks_media_litellm_requests_total\{model_alias="moks-cms-image",endpoint="images",status="ok"\} \d+/);
    expect(text).toContain('moks_media_generation_duration_seconds_count{model_alias="moks-cms-image",endpoint="images"}');
    expect(text).toMatch(/moks_media_jobs_total\{job_type="article_image_generation"\} \d+/);
    expect(text).toMatch(/moks_media_jobs_completed_total\{job_type="article_image_generation"\} \d+/);
    expect(text).toMatch(/moks_media_jobs_failed_total\{job_type="article_image_generation",error_category="budget"\} \d+/);
    expect(text).toContain('moks_media_job_duration_seconds_count{job_type="article_image_generation",status="completed"}');
    expect(text).toContain('moks_media_queue_wait_seconds_count{job_type="article_image_generation"}');
    expect(text).toMatch(/moks_media_assets_stored_total\{job_type="article_image_generation"\} \d+/);
    expect(text).toContain('moks_media_jobs_active{job_type="featured_image_generation"} 0');
    expect(text).toContain('moks_media_oldest_active_job_seconds{job_type="featured_image_generation"} 0');
    expect(text).toContain('moks_media_worker_pods_active{flow="image_generation_flow",status="running"} 0');
    expect(text).toContain("moks_media_ai_generated_files 1");
    expect(text).not.toContain("jithendar_media_");
    expect(text).not.toContain(KEY);
    expect(text).not.toContain(PROMPT);
  });
});
