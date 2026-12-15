import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));
// The site's infographic renderer is tested on its own (tests/infographics.test.ts); here it stores a media row.
vi.mock("@/lib/infographics/service", () => ({
  saveInfographic: async (_actor: unknown, body: { spec: { title: string } }) => {
    const db = await getDb();
    const [m] = await db.insert(schema.media).values({ filename: "infographic.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 900, width: 1200, height: 800, alt: `Infographic: ${body.spec.title}` }).returning();
    return { mediaId: m!.id, src: `/media/${m!.id}/infographic.png`, width: 1200, height: 800, alt: `Infographic: ${body.spec.title}` };
  },
}));

const images = await import("@/lib/editorial/images");
const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");

const BODY = [
  "Opening paragraph that sets the scene for the whole article and the reader.",
  "",
  "## Why storage changes",
  "",
  "The in-tree volume plugins were removed in 1.36 after five releases of deprecation. Clusters on 1.31 to 1.35 that still use them must migrate 3 drivers, and 40% of surveyed clusters had at least one.",
  "",
  "## How the migration works",
  "",
  ...Array(6).fill("The CSI migration translates each in-tree volume to its CSI driver at the kubelet, so existing PersistentVolumes keep working while you install and test the drivers one node pool at a time."),
  "",
  "## Already illustrated",
  "",
  "![A diagram](/media/00000000-0000-4000-8000-000000000000/diagram.png)",
  "",
  "Short.",
].join("\n");

describe("which sections get images (pure)", () => {
  it("picks nothing without settings, the data-richest section for an infographic and the longest other for an article image", () => {
    expect(images.chooseSections(BODY, { articleImages: null, infographics: null })).toMatchObject({ article: [], infographic: [] });
    const c = images.chooseSections(BODY, { articleImages: 2, infographics: 1 });
    expect(c.infographic.map((t) => t.heading)).toEqual(["Why storage changes"]);
    expect(c.article.map((t) => t.heading)).toEqual(["How the migration works"]); // never a section with a visual, never twice
  });
});

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
let db: Db;
const env = { ...process.env };
const NOW = new Date("2027-06-15T04:30:00Z");
let kickoffs: string[] = [];

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  process.env.LITELLM_BASE_URL = "http://litellm.test:4000/v1";
  process.env.LITELLM_API_KEY = "sk-test-virtual-key-0123456789";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(String(url));
    if (u.hostname === "litellm.test" && u.pathname.endsWith("/model/info")) {
      return Response.json({ data: [{ model_name: "moks-cms-image", model_info: { mode: "image_generation", supported_endpoints: ["/v1/images/generations"], media_controls: { sizes: ["1024x1024", "1536x1024"], max_n: 1 } }, litellm_params: { model: "gemini/gemini-3.1-flash-image" } }] });
    }
    if (u.hostname === "litellm.test") return Response.json({ data: [] });
    kickoffs.push(u.pathname);
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

async function cover() {
  const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Cover" }).returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of storage migration", width: 1376, height: 768 };
}

async function drafted() {
  const id = (await cal.createItemWithMeta({ title: "Kubernetes 1.36 removes in-tree volume plugins", category: "kubernetes" }, { source: "manual" }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const [d] = await db.insert(schema.media).values({ filename: "diagram.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 500, width: 800, height: 600, alt: "A diagram" }).returning();
  const text = BODY.replace("/media/00000000-0000-4000-8000-000000000000/diagram.png", `/media/${d!.id}/diagram.png`);
  await db.execute(sql`update post set body = ${text}, description = ${"What the removal of the in-tree volume plugins in Kubernetes 1.36 means, and how to migrate to CSI drivers safely."}, featured_image = ${JSON.stringify(await cover())}::jsonb where id = ${postId}`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  return { id, postId };
}

const state = async (id: string) => rowsOf<{ pipeline_state: string; pipeline_note: string | null; brief: { images?: import("@/lib/editorial/images").PipelineImage[] } }>(await db.execute(sql`select pipeline_state, pipeline_note, brief from seo_editorial_calendar where id = ${id}`))[0]!;
const body = async (postId: string) => rowsOf<{ body: string }>(await db.execute(sql`select body from post where id = ${postId}`))[0]!.body;

describe("images in the pipeline (D-153)", () => {
  it("adds nothing but the cover when the owner set no numbers", async () => {
    const { id } = await drafted();
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).toBe("content_validated");
    expect((await state(id)).brief.images).toBeUndefined();
  });

  it("requests the owner's article images and infographics, waits, inserts each finished one in its section, then validates", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: 1 }, "admin");
    const { id, postId } = await drafted();
    await pipeline.editorialTick(NOW);
    let s = await state(id);
    expect(s.pipeline_state).toBe("article_drafted");
    expect(s.pipeline_note).toBe("Waiting for 2 image jobs.");
    const req = s.brief.images!;
    expect(req.map((i) => [i.kind, i.target.heading, i.status])).toEqual([
      ["infographic", "Why storage changes", "requested"],
      ["article", "How the migration works", "requested"],
    ]);
    expect(kickoffs.filter((k) => k.endsWith("/image_generation_flow/kickoff"))).toHaveLength(2);

    // The article image finishes with a kept, described image; the infographic draft comes back from the Visual crew.
    const article = req.find((i) => i.kind === "article")!;
    const [m] = await db.insert(schema.media).values({ filename: "csi.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 800, width: 1536, height: 1024, alt: "Volumes moving from in-tree plugins to CSI drivers", aiGenerated: true }).returning();
    await db.execute(sql`insert into image_generation (user_id, model, aspect_ratio, image_size, prompt_sha256, prompt_chars, status, media_id, job_id, attempt, variant) values ('admin', 'gemini', '3:2', '1K', 'x', 100, 'kept', ${m!.id}, ${article.jobId}, 1, 0)`);
    await db.execute(sql`update media_generation_job set status = 'completed' where id = ${article.jobId}`);
    const info = req.find((i) => i.kind === "infographic")!;
    await db.execute(sql`update media_generation_job set status = 'completed', brief = ${JSON.stringify({ spec: { title: "Storage migration", layout: "stats", items: [] } })}::jsonb where id = ${info.jobId}`);

    await pipeline.editorialTick(NOW);
    s = await state(id);
    expect(s.brief.images!.map((i) => i.status)).toEqual(["inserted", "inserted"]);
    const text = await body(postId);
    const why = text.indexOf("## Why storage changes");
    const how = text.indexOf("## How the migration works");
    expect(text.indexOf("![Infographic: Storage migration]")).toBeGreaterThan(why);
    expect(text.indexOf("![Infographic: Storage migration]")).toBeLessThan(how);
    expect(text.indexOf(`![Volumes moving from in-tree plugins to CSI drivers](/media/${m!.id}/csi.png)`)).toBeGreaterThan(how);
    expect(s.pipeline_state).toBe("content_validated");
    const events = await pipeline.listEvents(id);
    expect(events.find((e) => e.state === "images_generated")!.note).toBe("2 images added to the draft");
  });

  it("notes a failed article image and goes on: only the cover is required", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const { id } = await drafted();
    await pipeline.editorialTick(NOW);
    const job = (await state(id)).brief.images![0]!;
    await db.execute(sql`update media_generation_job set status = 'failed', error_message = 'The image model refused the prompt.' where id = ${job.jobId}`);
    await pipeline.editorialTick(NOW);
    const s = await state(id);
    expect(s.brief.images![0]).toMatchObject({ status: "failed", note: "The image model refused the prompt." });
    expect(s.pipeline_state).toBe("content_validated");
    expect((await pipeline.listEvents(id)).find((e) => e.state === "images_generated")!.note).toMatch(/1 not made \(article for "How the migration works": The image model refused the prompt\.\)/);
  });
});
