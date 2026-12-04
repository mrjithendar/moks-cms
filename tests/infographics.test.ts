import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { fakeR2 } from "./fake-r2";

/**
 * Infographics (D-141, lib/infographics). Before: the only "infographic" was an image-model purpose whose guidance had
 * to say "image models cannot write reliable text: leave places for text" (lib/media-gen/catalog.ts), so a technology
 * article could not get an infographic with its own numbers. Now the site draws one from a spec: a text model may
 * draft it from the article, every figure must be the article's, and the author edits every word before it is kept.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const spec = await import("@/lib/infographics/spec");
const { renderInfographic } = await import("@/lib/infographics/render");
const { draftInfographic, sourceText, INFOGRAPHIC_PURPOSE } = await import("@/lib/infographics/draft");
const { previewInfographic, saveInfographic } = await import("@/lib/infographics/service");
const { createInfographicJob, requestInfographicDraft } = await import("@/lib/infographics/jobs");
const callbacks = await import("@/lib/media-gen/callbacks");
const { jobDetail, listJobs } = await import("@/lib/media-gen/jobs");
const { withPurpose, initialValues } = await import("@/components/admin/media-gen/GenerationForm");
const { defaultPrompt } = await import("@/components/admin/GenerateImageDialog");
const { BLOCKS } = await import("@/components/admin/editor/BlockEditor");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "r@example.com" };
const ENV = { LITELLM_BASE_URL: "http://litellm.test/v1", LITELLM_API_KEY: "sk-site-key-123456" };

const ARTICLE = {
  title: "KEDA vs HPA: scaling queue workers on Kubernetes",
  summary: "We moved 14 queue consumers from the Horizontal Pod Autoscaler to KEDA.",
  body: [
    "## Results",
    "Scale-up latency fell from 90 seconds to 12 seconds, and idle cost dropped by 38% because KEDA scales to zero.",
    "The cluster handled 1,200 messages per second at peak.",
    "## How we migrated",
    "First we installed KEDA with Helm, then wrote a ScaledObject per consumer, then removed the HPA objects.",
  ].join("\n\n"),
};

const good = (over: Partial<import("@/lib/infographics/spec").InfographicSpec> = {}) => ({
  ...spec.blankSpec("stats", "Moving queue workers to KEDA"),
  items: [
    { label: "Scale-up latency", value: "12 s", detail: "Down from 90 seconds" },
    { label: "Idle cost saved", value: "38%", detail: "KEDA scales to zero" },
    { label: "Peak throughput", value: "1,200 msg/s", detail: "" },
  ],
  source: ARTICLE.title,
  ...over,
});

/** A LiteLLM stand-in answering chat completions with `content`, in order. */
function fakeLiteLLM(contents: (string | { status: number; error: Record<string, unknown> })[]) {
  const seen: Record<string, unknown>[] = [];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    if (!String(url).endsWith("/chat/completions")) return new Response("not found", { status: 404 });
    seen.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const a = contents.shift() ?? "{}";
    if (typeof a !== "string") return Response.json({ error: a.error }, { status: a.status });
    return Response.json({ id: "c1", choices: [{ message: { role: "assistant", content: a }, finish_reason: "stop" }], usage: { prompt_tokens: 1500, completion_tokens: 200 } }, { headers: { "x-litellm-model-name": "anthropic/claude-sonnet", "x-litellm-response-cost": "0.004" } });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
});
afterEach(() => setDbForTests(undefined));

describe("the infographic spec", () => {
  it("keeps only items whose figures are in the article, ignoring thousands separators", () => {
    const drafted = good({ items: [...good().items, { label: "Pods per node", value: "110", detail: "" }, { label: "Engineers", value: "1.2k", detail: "" }] });
    const r = spec.checkFigures(drafted, sourceText(ARTICLE));
    expect(r.spec.items.map((i) => i.label)).toEqual(["Scale-up latency", "Idle cost saved", "Peak throughput"]);
    expect(r.dropped.map((d) => [d.item.label, d.figures])).toEqual([
      ["Pods per node", ["110"]],
      ["Engineers", ["1.2"]],
    ]);
    // A number inside a longer one is not found: 2 is not in 2026, 1.2 is not in 1.25.
    expect(spec.checkFigures(good({ items: [{ label: "x", value: "2", detail: "" }] }), "in 2026").dropped).toHaveLength(1);
    expect(spec.checkFigures(good({ items: [{ label: "x", value: "1.2", detail: "" }] }), "about 1.25").dropped).toHaveLength(1);
    expect(spec.checkFigures(good({ title: "Saving 50% with KEDA" }), sourceText(ARTICLE)).warnings[0]).toContain("50");
  });

  it("normalises whatever a model returns and validates what a person saves", () => {
    const n = spec.normaliseSpec({ layout: "bogus", title: "  A   title  ", items: [{ label: "x".repeat(99) }, {}, { detail: "d" }], headers: ["A"] }, { shape: "portrait" });
    expect(n.layout).toBe("checklist");
    expect(n.title).toBe("A title");
    expect(n.items).toHaveLength(2);
    expect(n.items[0]!.label).toHaveLength(spec.LIMITS.label);
    expect([n.shape, n.theme, n.headers]).toEqual(["portrait", "light", ["A", ""]]);

    expect(spec.specProblems(good()).problems).toEqual([]);
    expect(spec.specProblems(good({ items: good().items.slice(0, 1) })).problems).toContain("Key numbers needs at least 2 items.");
    expect(spec.specProblems(good({ items: [...good().items, { label: "No figure", value: "", detail: "" }] })).problems).toContain("Every key number needs its figure.");
    expect(spec.specProblems({ ...good(), layout: "comparison" }).problems).toContain("Name the two options being compared.");
    expect(spec.specProblems({ ...good(), title: "x".repeat(200) }).spec).toBeNull();
  });

  it("writes the alt text and the text equivalent from the content", () => {
    expect(spec.altFor(good())).toBe("Infographic of key numbers: Moving queue workers to KEDA. 12 s Scale-up latency; 38% Idle cost saved; 1,200 msg/s Peak throughput.");
    const cmp = { ...good(), layout: "comparison" as const, headers: ["HPA", "KEDA"] as [string, string], items: [{ label: "Scale to zero", value: "No", detail: "Yes" }, { label: "Scale-up", value: "90 s", detail: "12 s" }] };
    expect(spec.altFor(cmp)).toContain("Scale to zero: HPA No, KEDA Yes");
    expect(spec.textEquivalent(cmp)).toContain("- Scale-up: HPA: 90 s; KEDA: 12 s");
    const long = { ...good(), layout: "checklist" as const, items: Array.from({ length: 8 }, (_, k) => ({ label: `A fairly long takeaway number ${k} about autoscaling`, value: "", detail: "" })) };
    expect(spec.altFor(long).length).toBeLessThanOrEqual(300);
  });
});

describe("drawing", () => {
  it("draws every layout in every shape as a PNG of the shape's size", async () => {
    for (const layout of spec.LAYOUT_IDS) {
      for (const shape of spec.SHAPE_IDS) {
        const s = { ...good(), layout, shape, theme: shape === "square" ? ("dark" as const) : ("light" as const), headers: ["HPA", "KEDA"] as [string, string] };
        const meta = await sharp(await renderInfographic(s, "Jithendar.com")).metadata();
        expect([layout, shape, meta.format, meta.width, meta.height]).toEqual([layout, shape, "png", spec.SHAPES[shape].width, spec.SHAPES[shape].height]);
      }
    }
  });
});

describe("drafting from the article", () => {
  const usage = async () => rowsOf<{ purpose: string; outcome: string }>(await db.execute(sql`select purpose, outcome from seo_llm_usage`));

  it("sends the article as data, keeps the article's figures and drops an invented one", async () => {
    const api = fakeLiteLLM([JSON.stringify({ layout: "stats", title: "Moving queue workers to KEDA", subtitle: "", headers: ["", ""], items: [...good().items, { label: "Fewer nodes", value: "25%", detail: "" }], source: ARTICLE.title })]);
    const r = await draftInfographic(admin, { ...ARTICLE, focus: "the results", layout: "auto", shape: "portrait" }, { env: ENV, fetchImpl: api.fetchImpl, rateLimit: async () => true });
    expect(r.spec.items.map((i) => i.value)).toEqual(["12 s", "38%", "1,200 msg/s"]);
    expect(r.dropped.map((d) => d.item.label)).toEqual(["Fewer nodes"]);
    expect(r.spec.shape).toBe("portrait");
    const sent = JSON.stringify(api.seen[0]);
    expect(sent).toContain("<article>");
    expect(sent).toContain("1,200 messages per second");
    expect(sent).toContain("<focus>");
    expect(sent).toContain("Never invent");
    expect(await usage()).toEqual([{ purpose: INFOGRAPHIC_PURPOSE, outcome: "ok" }]);
  });

  it("refuses readers, too little text and a missing LiteLLM, and says when the budget is used up", async () => {
    const ok = { env: ENV, rateLimit: async () => true };
    await expect(draftInfographic(reader, ARTICLE, ok)).rejects.toThrow("Not allowed.");
    await expect(draftInfographic(admin, { title: "Short" }, ok)).rejects.toThrow("too little text");
    await expect(draftInfographic(admin, ARTICLE, { env: {}, rateLimit: async () => true })).rejects.toThrow("start from a blank infographic");
    await expect(draftInfographic(admin, ARTICLE, { env: ENV, rateLimit: async () => false })).rejects.toThrow("Too many infographic drafts");
    const api = fakeLiteLLM([{ status: 400, error: { message: "Budget has been exceeded! Current cost: 1.02, Max budget: 1.0", type: "budget_exceeded" } }]);
    await expect(draftInfographic(admin, ARTICLE, { ...ok, fetchImpl: api.fetchImpl })).rejects.toThrow("No infographic was drafted.");
    expect((await usage()).map((u) => u.outcome)).toEqual(["error"]);
  });
});

describe("drafting on the Visual crew (D-142)", () => {
  // 2026-12-03: the web app's own call stopped at 1,200 output tokens mid-JSON and the author got "Request failed (502)".
  // With the SEO agent the draft is now a run of image_generation_flow: the crew drafts, this app checks the figures.
  const crew = { rateLimit: async () => true, agentReady: async () => true, dispatch: async () => undefined };
  const crewDraft = (over: Record<string, unknown> = {}) => ({ layout: "checklist", title: "Moving queue workers to KEDA", subtitle: "", headers: ["", ""], items: [...good().items, { label: "Fewer nodes", value: "25%", detail: "" }], source: ARTICLE.title, ...over });

  it("records a job for image_generation_flow and hands it to the agent; a double click gets the same job", async () => {
    const dispatched: string[] = [];
    const input = { ...ARTICLE, focus: "the results", layout: "auto" as const, shape: "portrait" as const, theme: "dark" as const };
    const r = await requestInfographicDraft(admin, input, { ...crew, dispatch: async (j) => void dispatched.push(j.id) });
    if (r.mode !== "crew") throw new Error("expected a crew job");
    expect(r.job).toMatchObject({ kind: "infographic", status: "pending", flow: "image_generation_flow", mode: "crew", purpose: "infographic", prompt: "the results" });
    expect(dispatched).toEqual([r.job.id]);
    expect(await createInfographicJob(admin, input, crew)).toMatchObject({ existing: true, job: { id: r.job.id } });
    // The editor's draft, not Media → Generate's history.
    expect((await listJobs(admin)).map((j) => j.id)).not.toContain(r.job.id);
    expect((await listJobs(admin, { kind: "infographic" })).map((j) => j.id)).toEqual([r.job.id]);
    const audits = (await db.select({ action: schema.auditLog.action }).from(schema.auditLog)).map((a) => a.action);
    expect(audits).toContain("media.infographic.draft");
  });

  it("gives the crew the article and the drawing's rules, checks its figures and keeps the draft for the dialog", async () => {
    const { job } = await createInfographicJob(admin, { ...ARTICLE, focus: "the results", layout: "stats", shape: "portrait" }, crew);
    const forAgent = (await callbacks.agentJob(job.id, "run-1")) as { kind: string; infographic: { article: { content: string }; layout: string; focus: string; rules: string[] } };
    expect(forAgent.kind).toBe("infographic");
    expect(forAgent.infographic).toMatchObject({ layout: "stats", focus: "the results" });
    expect(forAgent.infographic.article.content).toContain("1,200 messages per second");
    expect(forAgent.infographic.rules.join("\n")).toContain("- Layouts: stats");
    // Nothing is generated for an infographic: the site draws it.
    await expect(callbacks.mediaGenerate(job.id, { runId: "run-1", prompt: "Draw a chart of the results", attempt: 1 })).rejects.toMatchObject({ status: 400 });

    const done = await callbacks.mediaComplete(job.id, { runId: "run-1", infographic: crewDraft() });
    expect(done).toEqual({ status: "completed", layout: "stats", items: 3, dropped: 1 });
    const seen = await jobDetail(admin, job.id);
    expect(seen).toMatchObject({ status: "completed", progress: 100 });
    expect(seen.message).toContain("1 item(s) left out");
    const brief = seen.brief as { spec: import("@/lib/infographics/spec").InfographicSpec; dropped: import("@/lib/infographics/spec").Dropped[] };
    expect(brief.spec.items.map((i) => i.value)).toEqual(["12 s", "38%", "1,200 msg/s"]);
    expect(brief.spec).toMatchObject({ layout: "stats", shape: "portrait" });
    expect(brief.dropped.map((d) => d.item.label)).toEqual(["Fewer nodes"]);
    // A completion sent again after its answer was lost gets the same summary.
    expect(await callbacks.mediaComplete(job.id, { runId: "run-1", infographic: {} })).toEqual(done);
  });

  it("fails a draft without words, refuses readers and too little text, and drafts directly without the agent", async () => {
    const { job } = await createInfographicJob(admin, ARTICLE, crew);
    expect(await callbacks.mediaComplete(job.id, { runId: "run-1", infographic: { title: "", items: [] } })).toMatchObject({ status: "failed" });
    expect((await jobDetail(admin, job.id)).errorMessage).toContain("no usable words");
    await expect(createInfographicJob(reader, ARTICLE, crew)).rejects.toThrow("Not allowed.");
    await expect(createInfographicJob(admin, { title: "Short" }, crew)).rejects.toThrow("too little text");
    const api = fakeLiteLLM([JSON.stringify(crewDraft({ layout: "stats" }))]);
    const direct = await requestInfographicDraft(admin, ARTICLE, { env: ENV, fetchImpl: api.fetchImpl, rateLimit: async () => true, agentReady: async () => false });
    expect(direct).toMatchObject({ mode: "direct", spec: { layout: "stats" } });
    expect(api.seen[0]!.max_tokens).toBe(4000);
  });

  it("a direct draft cut off mid-answer says so with a status the browser shows, not a 502", async () => {
    const fetchImpl = (async () =>
      Response.json({ id: "c1", choices: [{ message: { role: "assistant", content: '{"layout": "checklist", "title": "Moving queue work' }, finish_reason: "length" }], usage: { prompt_tokens: 3361, completion_tokens: 4000 } })) as unknown as typeof fetch;
    await expect(draftInfographic(admin, ARTICLE, { env: ENV, fetchImpl, rateLimit: async () => true })).rejects.toMatchObject({ status: 422, message: expect.stringContaining("cut off") });
  });
});

describe("keeping an infographic", () => {
  it("previews without storing, then stores it with its alt text, text equivalent and tags", async () => {
    const before = r2.objects.size;
    const png = await previewInfographic(admin, good(), { rateLimit: async () => true });
    expect((await sharp(png).metadata()).width).toBe(1600);
    expect(r2.objects.size).toBe(before);

    const saved = await saveInfographic(admin, { spec: good(), context: "posts/blog/keda" });
    expect(saved.src).toMatch(/^\/media\/[0-9a-f-]{36}\/moving-queue-workers-to-keda-infographic\.png$/);
    expect([saved.width, saved.height]).toEqual([1600, 900]);
    const [m] = await db.select().from(schema.media).where(eq(schema.media.id, saved.mediaId));
    expect(m!.alt).toBe(spec.altFor(good()));
    expect(m!.title).toBe("Infographic: Moving queue workers to KEDA");
    expect(m!.description).toContain("12 s — Scale-up latency — Down from 90 seconds");
    expect(m!.description).toContain("not AI-drawn");
    expect(m!.tags).toEqual(["infographic", "stats"]);
    expect(m!.context).toBe("posts/blog/keda");
    const audits = (await db.select({ action: schema.auditLog.action }).from(schema.auditLog)).map((a) => a.action);
    expect(audits).toContain("media.infographic");
  });

  it("refuses an invalid spec with the problems, and readers", async () => {
    await expect(saveInfographic(admin, { spec: { ...good(), items: [] } })).rejects.toMatchObject({ status: 400, issues: ["Key numbers needs at least 2 items."] });
    await expect(saveInfographic(reader, { spec: good() })).rejects.toThrow("Not allowed.");
  });
});

describe("image generation fixes", () => {
  it("a new purpose brings its own look unless the person chose another", () => {
    const cover = initialValues({ purpose: "featured", preset: "explainer" });
    expect(withPurpose(cover, "architecture")).toMatchObject({ purpose: "architecture", preset: "isometric", size: "" });
    expect(withPurpose({ ...cover, preset: "watercolor" }, "architecture").preset).toBe("watercolor");
    expect(withPurpose({ ...cover, preset: "" }, "thumbnail").preset).toBe("");
  });

  // 2026-12-04: back to the prompt the November covers came from; section headings made the model draw posters.
  it("a cover's prompt is the title, the summary and a plain style line, without section headings", () => {
    expect(defaultPrompt("Research", "What we study.")).toBe('Editorial cover illustration for a technology article titled "Research". What we study. Clean, modern, professional style suitable for a blog header. No text, letters, logos or watermarks.');
    expect(defaultPrompt("Research", "")).not.toContain("sections");
  });

  it("the editor's inserter offers an infographic", () => {
    expect(BLOCKS.find((b) => b.id === "infographic")?.label).toContain("Infographic");
  });
});
