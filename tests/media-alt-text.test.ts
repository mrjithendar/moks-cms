import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

/**
 * AI alt text for the media library (D-132, lib/media-gen/alt-text.ts). First check, before it was built: nothing in the
 * media library (app/admin/media: MediaLibrary.tsx, actions.ts, page.tsx; lib/media.ts) wrote alt text with a model.
 * Model-written alt text existed only for images the Visual crew generates (seo-agent/app/flows/media.py) and for the
 * news desk's covers (seo-agent/app/news/desk.py), never for an image already in the library.
 *
 * LiteLLM is a stand-in that answers as lib/llm/client.ts and media-gen/litellm.ts expect: GET /v1/model/info,
 * GET /key/info at the root, POST /v1/chat/completions with x-litellm-response-cost.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));

const rules = await import("@/lib/media-gen/alt-text-rules");
const alt = await import("@/lib/media-gen/alt-text");
const { ALT_TEXT_MAX, cleanAltText, mayNamePerson, stripLeadingPhrase, trimAtWord } = rules;

const ROOT = path.resolve(import.meta.dirname, "..");
const ENV = { LITELLM_BASE_URL: "http://litellm.test/v1", LITELLM_API_KEY: "sk-site-key-123456" };
const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "reader@example.com" };

type ModelInfo = { model_name: string; model_info: Record<string, unknown>; litellm_params?: Record<string, unknown> };
type Answer = { content?: string; status?: number; error?: Record<string, unknown>; cost?: string };
type Seen = { method: string; url: string; body: Record<string, unknown> | null };

const VISION: ModelInfo = { model_name: "cms-claude-sonnet-latest", model_info: { mode: "chat", supports_vision: true }, litellm_params: { model: "anthropic/claude-sonnet-5-5" } };
const BLIND: ModelInfo = { model_name: "cms-text-only", model_info: { mode: "chat", supports_vision: false }, litellm_params: { model: "openai/text-model" } };
const keyOver = { status: 422, error: { message: "Budget has been exceeded! Key=abc Current cost: 1.02, Max budget: 1.0", type: "budget_exceeded" } };

/** A LiteLLM stand-in: model info, key info, and one chat answer per call (in order). */
function fakeLiteLLM(opts: { models?: ModelInfo[]; key?: Record<string, unknown>; answers?: Answer[] } = {}) {
  const seen: Seen[] = [];
  const answers = [...(opts.answers ?? [])];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    seen.push({ method: init.method ?? "GET", url: u, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (u.endsWith("/v1/model/info")) return Response.json({ data: opts.models ?? [VISION] });
    if (u.endsWith("/key/info")) return Response.json({ info: opts.key ?? { key_alias: "moks-cms", spend: 0.5, max_budget: 10 } });
    if (u.endsWith("/v1/chat/completions")) {
      const a = answers.shift() ?? {};
      if (a.status) return Response.json({ error: a.error }, { status: a.status });
      return Response.json(
        { id: "chatcmpl-1", choices: [{ message: { role: "assistant", content: a.content ?? JSON.stringify({ alt: "A terminal window running kubectl get pods", people_visible: false }) }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 30 } },
        { headers: { "x-litellm-model-name": "anthropic/claude-sonnet-5-5", "x-litellm-call-id": "call-1", "x-litellm-response-cost": a.cost ?? "0.0021" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen, chats: () => seen.filter((s) => s.url.endsWith("/chat/completions")) };
}

let png: Buffer;
beforeAll(async () => {
  png = await sharp({ create: { width: 40, height: 30, channels: 3, background: { r: 20, g: 120, b: 200 } } }).png().toBuffer();
});

const deps = (api: ReturnType<typeof fakeLiteLLM>, env: Record<string, string> = ENV) => ({
  env,
  fetchImpl: api.fetchImpl,
  sleep: async () => undefined,
  readImage: async () => png,
  storageReady: async () => true,
  rateLimit: async () => true,
});

const IMG = "0b9f3c1e-2a4d-4c6b-8e0f-1a2b3c4d5e6f";
let db: Db;
let n = 0;

async function image(over: Partial<typeof schema.media.$inferInsert> = {}) {
  const id = over.id ?? `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
  await db.insert(schema.media).values({ id, filename: `img-${id.slice(-4)}.png`, contentType: "image/png", storageKey: `k/${id}.png`, storageBackend: "r2", kind: "images", sizeBytes: 100, width: 40, height: 30, alt: "", createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), ...over });
  return id;
}

const suggestions = () => db.select().from(schema.mediaAltSuggestion);
const media = async (id: string) => (await db.select().from(schema.media).where(eq(schema.media.id, id)))[0]!;
const usage = async () => rowsOf<{ purpose: string; outcome: string; error_code: string | null; cost_usd: number; model: string }>(await db.execute(sql`select purpose, outcome, error_code, cost_usd, model from seo_llm_usage order by at`));
const auditActions = async () => (await db.select({ action: schema.auditLog.action }).from(schema.auditLog)).map((r) => r.action);

beforeEach(async () => {
  db = await freshDb();
  alt.clearVisionCache();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  await image({ id: IMG, title: "Pods", caption: "Our cluster", description: "Own screenshot", tags: ["kubernetes"] });
});
afterEach(() => setDbForTests(undefined));

// --- Post-processing ------------------------------------------------------------------------------------------------

describe("the rules a suggestion meets", () => {
  it("strips a leading 'image of' and its kin, and keeps what says the kind of image", () => {
    expect(cleanAltText("Image of a cat on a keyboard", { peopleVisible: false }).text).toBe("A cat on a keyboard");
    expect(cleanAltText("A photo showing two servers in a rack.", { peopleVisible: false }).text).toBe("Two servers in a rack.");
    expect(cleanAltText("This picture depicts a sunset over hills", { peopleVisible: false }).text).toBe("A sunset over hills");
    expect(cleanAltText('"Image: a photograph of a red bicycle"', { peopleVisible: false }).text).toBe("A red bicycle");
    expect(cleanAltText("Alt text: Close-up photo of a circuit board", { peopleVisible: false }).text).toBe("A circuit board");
    expect(stripLeadingPhrase("Picture of a dog")).toBe("a dog");
    // Not a leading phrase: the kind of image, or a word that only starts like one.
    expect(cleanAltText("Screenshot of a Grafana dashboard with CPU graphs", { peopleVisible: false }).text).toBe("Screenshot of a Grafana dashboard with CPU graphs");
    expect(cleanAltText("Photographer kneeling in a field", { peopleVisible: true }).text).toBe("Photographer kneeling in a field");
    expect(cleanAltText("  a diagram of three services  \n connected by arrows ", { peopleVisible: false }).text).toBe("A diagram of three services connected by arrows");
  });

  it("cuts at most 125 characters at a word, never mid-word or on 'and'", () => {
    const long = "A long row of server racks in a data centre with blue status lights and yellow cables running along the ceiling and down the walls to the floor";
    expect(long.length).toBeGreaterThan(ALT_TEXT_MAX);
    const out = cleanAltText(long, { peopleVisible: false });
    expect(out.text.length).toBeLessThanOrEqual(ALT_TEXT_MAX);
    expect(long.startsWith(out.text)).toBe(true);
    expect(long[out.text.length]).toBe(" "); // ended on a whole word
    expect(out.text).not.toMatch(/\s(and|the|of|with)$/);
    expect(out.flags).toContain("trimmed");
    const exact = "x".repeat(ALT_TEXT_MAX);
    expect(trimAtWord(exact)).toEqual({ text: exact, trimmed: false });
    expect(trimAtWord("y".repeat(200)).text).toHaveLength(ALT_TEXT_MAX); // one endless word is cut
    expect(trimAtWord(`${"word ".repeat(24)}and more words`).text).toMatch(/word$/);
  });

  it("flags people and likely names for the reviewer; the review step is the guard", () => {
    expect(cleanAltText("A person typing at a desk", { peopleVisible: true }).flags).toEqual(["people_visible"]);
    expect(cleanAltText("Jane Doe presenting at a conference", { peopleVisible: true }).flags).toEqual(["people_visible", "may_name_person"]);
    expect(mayNamePerson("Dr. Smith at a whiteboard", false)).toBe(true); // a title names someone whatever the model said
    expect(mayNamePerson("Google Cloud Console with a list of buckets", false)).toBe(false); // no people: a product name
    expect(mayNamePerson("Jane Doe at a desk", null)).toBe(true); // the model did not say: treated as people visible
    expect(cleanAltText("A Kubernetes cluster diagram", { peopleVisible: false }).flags).toEqual([]);
  });

  it("reads the model's JSON, or its plain text when it ignored the format", () => {
    expect(alt.parseAltAnswer('{"alt":"A cat","people_visible":false}')).toEqual({ alt: "A cat", peopleVisible: false });
    expect(alt.parseAltAnswer("```json\n{\"alt\":\"A dog\",\"people_visible\":true}\n```")).toEqual({ alt: "A dog", peopleVisible: true });
    expect(alt.parseAltAnswer("A bird on a wire")).toEqual({ alt: "A bird on a wire", peopleVisible: null });
  });
});

// --- Which model -------------------------------------------------------------------------------------------------------

describe("the vision model", () => {
  it("is used only when LiteLLM's model info says supports_vision", async () => {
    const ok = await alt.visionModel(deps(fakeLiteLLM()));
    expect(ok).toMatchObject({ ok: true, alias: "cms-claude-sonnet-latest", model: "anthropic/claude-sonnet-5-5" });

    const blind = await alt.visionModel(deps(fakeLiteLLM({ models: [BLIND] }), { ...ENV, MEDIA_ALT_TEXT_MODEL: "cms-text-only" }));
    expect(blind).toMatchObject({ ok: false, code: "no_vision", alias: "cms-text-only" });
    expect(!blind.ok && blind.reason).toMatch(/cannot read images.*supports_vision/);

    // No supports_vision at all is not a yes.
    const unknown = await alt.visionModel(deps(fakeLiteLLM({ models: [{ model_name: "cms-claude-sonnet-latest", model_info: { mode: "chat" } }] })));
    expect(unknown).toMatchObject({ ok: false, code: "no_vision" });

    expect(await alt.visionModel(deps(fakeLiteLLM({ models: [BLIND] })))).toMatchObject({ ok: false, code: "no_model", alias: "cms-claude-sonnet-latest" });
    expect(await alt.visionModel(deps(fakeLiteLLM({ models: [{ model_name: "cms-claude-sonnet-latest", model_info: { mode: "embedding", supports_vision: true } }] })))).toMatchObject({ ok: false, code: "not_chat" });
    expect(await alt.visionModel(deps(fakeLiteLLM(), {} as Record<string, string>))).toMatchObject({ ok: false, code: "not_configured" });
  });

  it("is the alias chosen in Settings → AI alt text when one is set", async () => {
    const vm = await alt.visionModel(deps(fakeLiteLLM({ models: [VISION, { ...VISION, model_name: "moks-cms-vision" }] }), { ...ENV, MEDIA_ALT_TEXT_MODEL: "moks-cms-vision" }));
    expect(vm).toMatchObject({ ok: true, alias: "moks-cms-vision" });
  });
});

// --- One image ----------------------------------------------------------------------------------------------------------

describe("Suggest alt text for one image", () => {
  it("shows a suggestion for review and saves nothing to the image", async () => {
    const api = fakeLiteLLM({ answers: [{ content: JSON.stringify({ alt: "Image of a terminal window running kubectl get pods", people_visible: false }), cost: "0.0021" }] });
    const s = await alt.suggestAltText(author, IMG, deps(api));
    expect(s).toMatchObject({ mediaId: IMG, suggestion: "A terminal window running kubectl get pods", status: "pending", source: "single", model: "claude-sonnet-5-5", flags: [] });
    expect(s.costUsd).toBeCloseTo(0.0021);
    // Nothing saved without confirmation.
    expect((await media(IMG)).alt).toBe("");
    expect(await suggestions()).toHaveLength(1);

    // Only the image went to the model: a downscaled JPEG, no file name, title or caption.
    const [call] = api.chats();
    const text = JSON.stringify(call!.body);
    expect(text).toContain("data:image/jpeg;base64,");
    expect(text).not.toMatch(/img-|Pods|Our cluster|Own screenshot/);
    expect(call!.body!.model).toBe("cms-claude-sonnet-latest");
    expect(call!.body!.metadata).toEqual({ tags: ["moks-cms", "purpose:media_alt_text"] });
    expect(String(JSON.stringify(call!.body!.messages))).toMatch(/Never name or identify a person/);

    // Every call is logged with what LiteLLM charged.
    expect(await usage()).toEqual([expect.objectContaining({ purpose: "media_alt_text", outcome: "ok", model: "claude-sonnet-5-5", cost_usd: 0.0021 })]);
    expect(await auditActions()).toContain("media.alt_suggest");
  });

  it("asked again, replaces the suggestion that was waiting (recorded as rejected)", async () => {
    const api = fakeLiteLLM({ answers: [{ content: JSON.stringify({ alt: "First", people_visible: false }) }, { content: JSON.stringify({ alt: "Second", people_visible: false }) }] });
    const first = await alt.suggestAltText(admin, IMG, deps(api));
    const second = await alt.suggestAltText(admin, IMG, deps(api));
    const rows = await suggestions();
    expect(rows.find((r) => r.id === first.id)).toMatchObject({ status: "rejected", decidedBy: "admin" });
    expect(rows.find((r) => r.id === second.id)).toMatchObject({ status: "pending", suggestion: "Second" });
    expect((await alt.pendingSuggestion(IMG))?.id).toBe(second.id);
  });

  it("refuses when the model cannot read images, and sends nothing", async () => {
    const api = fakeLiteLLM({ models: [BLIND] });
    await expect(alt.suggestAltText(admin, IMG, deps(api, { ...ENV, MEDIA_ALT_TEXT_MODEL: "cms-text-only" }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot read images/) });
    expect(api.chats()).toHaveLength(0);
    expect(await suggestions()).toHaveLength(0);
  });

  it("refuses when the LiteLLM budget is used up, before any call", async () => {
    const api = fakeLiteLLM({ key: { key_alias: "moks-cms", spend: 10.2, max_budget: 10 } });
    await expect(alt.suggestAltText(admin, IMG, deps(api))).rejects.toMatchObject({ status: 402, message: expect.stringMatching(/budget of this site's key is used up \(\$10\.20 of \$10\.00\)/) });
    expect(api.chats()).toHaveLength(0);
    expect(await suggestions()).toHaveLength(0);
  });

  it("refuses when LiteLLM turns the call down for its budget, and logs the call", async () => {
    const api = fakeLiteLLM({ answers: [keyOver] });
    await expect(alt.suggestAltText(admin, IMG, deps(api))).rejects.toMatchObject({ status: 402, message: expect.stringMatching(/budget .* is used up.*No alt text was suggested/) });
    expect(await suggestions()).toHaveLength(0);
    expect(await usage()).toEqual([expect.objectContaining({ purpose: "media_alt_text", outcome: "error", error_code: "budget" })]);
  });

  it("is for staff, and for images only", async () => {
    await expect(alt.suggestAltText(reader, IMG, deps(fakeLiteLLM()))).rejects.toMatchObject({ status: 403 });
    const pdf = await image({ kind: "documents", contentType: "application/pdf", filename: "a.pdf" });
    await expect(alt.suggestAltText(admin, pdf, deps(fakeLiteLLM()))).rejects.toMatchObject({ status: 400 });
    await expect(alt.suggestAltText(admin, "00000000-0000-4000-8000-999999999999", deps(fakeLiteLLM()))).rejects.toMatchObject({ status: 404 });
  });
});

// --- The review queue ----------------------------------------------------------------------------------------------------

describe("the review queue", () => {
  async function pending(text = "A terminal window running kubectl get pods") {
    const [r] = await db.insert(schema.mediaAltSuggestion).values({ mediaId: IMG, suggestion: text, model: "claude-sonnet-5-5", source: "bulk", flags: ["people_visible"] }).returning();
    return r!;
  }

  it("Accept writes the (edited) alt text through the media update, keeping title, caption, description and tags", async () => {
    const s = await pending();
    const r = await alt.acceptAltSuggestion(author, s.id, "  A terminal listing three running pods ");
    expect(r).toEqual({ mediaId: IMG, alt: "A terminal listing three running pods" });
    expect(await media(IMG)).toMatchObject({ alt: "A terminal listing three running pods", title: "Pods", caption: "Our cluster", description: "Own screenshot", tags: ["kubernetes"] });
    const [row] = await suggestions();
    expect(row).toMatchObject({ status: "accepted", finalAlt: "A terminal listing three running pods", decidedBy: "author" });
    expect(row!.decidedAt).toBeInstanceOf(Date);
    expect(await auditActions()).toEqual(expect.arrayContaining(["media.details", "media.alt_suggestion.accept"]));
    await expect(alt.acceptAltSuggestion(admin, s.id)).rejects.toMatchObject({ status: 409 });
  });

  it("Reject leaves the image as it was", async () => {
    const s = await pending();
    await alt.rejectAltSuggestion(admin, s.id);
    expect((await media(IMG)).alt).toBe("");
    expect((await suggestions())[0]).toMatchObject({ status: "rejected", decidedBy: "admin" });
    expect(await auditActions()).toContain("media.alt_suggestion.reject");
    await expect(alt.rejectAltSuggestion(admin, s.id)).rejects.toMatchObject({ status: 409 });
    await expect(alt.acceptAltSuggestion(admin, s.id)).rejects.toMatchObject({ status: 409 });
  });

  it("refuses empty alt text, and people who are not staff", async () => {
    const s = await pending();
    await expect(alt.acceptAltSuggestion(admin, s.id, "   ")).rejects.toMatchObject({ status: 400 });
    await expect(alt.acceptAltSuggestion(reader, s.id)).rejects.toMatchObject({ status: 403 });
    await expect(alt.rejectAltSuggestion(reader, s.id)).rejects.toMatchObject({ status: 403 });
    expect((await suggestions())[0]!.status).toBe("pending");
    expect((await media(IMG)).alt).toBe("");
  });

  it("holds one waiting suggestion per image, and lists them with the image", async () => {
    await pending();
    await expect(pending("Another")).rejects.toThrow();
    const q = await alt.altQueue();
    expect(q.counts).toEqual({ pending: 1, accepted: 0, rejected: 0 });
    expect(q.items[0]).toMatchObject({ mediaId: IMG, currentAlt: "", src: expect.stringMatching(new RegExp(`^/media/${IMG}/`)), flags: ["people_visible"] });
  });
});

// --- The bulk action ---------------------------------------------------------------------------------------------------------

describe("Suggest alt text for every image missing it", () => {
  it("is for admins, and covers public images with no alt text and no suggestion waiting", async () => {
    await image({ alt: "Already described" });
    await image({ visibility: "private" });
    await image({ kind: "videos", contentType: "video/mp4" });
    const second = await image();
    await expect(alt.startAltRun(author, deps(fakeLiteLLM()))).rejects.toMatchObject({ status: 403 });
    const run = await alt.startAltRun(admin, deps(fakeLiteLLM()));
    expect(run).toMatchObject({ status: "queued", total: 2, processed: 0 });
    const jobs = rowsOf<{ kind: string; payload: { runId: string } }>(await db.execute(sql`select kind, payload from job`));
    expect(jobs).toEqual([{ kind: "media_alt_text", payload: { runId: run.id } }]);
    // One run at a time.
    await expect(alt.startAltRun(admin, deps(fakeLiteLLM()))).rejects.toMatchObject({ status: 409 });

    const api = fakeLiteLLM({ answers: [{ content: JSON.stringify({ alt: "Photo of a blue square", people_visible: false }), cost: "0.001" }, { content: JSON.stringify({ alt: "A blue rectangle", people_visible: false }), cost: "0.002" }] });
    expect(await alt.runAltBatch(run.id, deps(api))).toBe("finished");
    // Images go in id order: `second` (00000000-…) before IMG (0b9f…).
    const rows = await suggestions();
    expect(rows.map((r) => [r.mediaId, r.suggestion, r.status, r.source, r.runId])).toEqual([
      [second, "A blue square", "pending", "bulk", run.id],
      [IMG, "A blue rectangle", "pending", "bulk", run.id],
    ]);
    // The review queue, not the images.
    expect((await media(IMG)).alt).toBe("");
    expect((await media(second)).alt).toBe("");
    const status = await alt.altRunStatus();
    expect(status).toMatchObject({ pending: 2, missing: 0, run: { status: "done", total: 2, processed: 2, suggested: 2, failed: 0 } });
    expect(status.run!.costUsd).toBeCloseTo(0.003);
    expect(await usage()).toHaveLength(2);
  });

  it("works in batches, so a large library never runs in one go", async () => {
    for (let i = 0; i < 11; i++) await image(); // 12 with the one from beforeEach
    const run = await alt.startAltRun(admin, deps(fakeLiteLLM()));
    const api = fakeLiteLLM();
    expect(await alt.runAltBatch(run.id, deps(api))).toBe("more");
    expect(api.chats()).toHaveLength(10);
    expect((await alt.altRunStatus()).run).toMatchObject({ status: "running", processed: 10, total: 12 });
    const jobs = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from job where kind = 'media_alt_text'`));
    expect(Number(jobs[0]!.n)).toBe(2); // the next batch is queued
    expect(await alt.runAltBatch(run.id, deps(api))).toBe("finished");
    expect((await alt.altRunStatus()).run).toMatchObject({ status: "done", processed: 12, suggested: 12 });
  });

  it("stops when the LiteLLM budget is used up, with the reason", async () => {
    await image();
    const run = await alt.startAltRun(admin, deps(fakeLiteLLM()));
    const api = fakeLiteLLM({ answers: [keyOver] });
    expect(await alt.runAltBatch(run.id, deps(api))).toBe("finished");
    expect(await suggestions()).toHaveLength(0);
    const r = (await alt.altRunStatus()).run!;
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/budget/);
    expect(api.chats()).toHaveLength(1);

    // And refuses to start while the key's budget is used up.
    await expect(alt.startAltRun(admin, deps(fakeLiteLLM({ key: { spend: 5, max_budget: 5 } })))).rejects.toMatchObject({ status: 402 });
  });

  it("refuses to start without a vision model", async () => {
    await expect(alt.startAltRun(admin, deps(fakeLiteLLM({ models: [BLIND] }), { ...ENV, MEDIA_ALT_TEXT_MODEL: "cms-text-only" }))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/cannot read images/) });
    expect(rowsOf(await db.execute(sql`select 1 from media_alt_run`))).toHaveLength(0);
  });

  it("passes an image it cannot read, once, and finishes", async () => {
    const bad = await image();
    const run = await alt.startAltRun(admin, deps(fakeLiteLLM()));
    const api = fakeLiteLLM();
    const d = { ...deps(api), readImage: async (row: { id: string }) => (row.id === bad ? null : png) };
    expect(await alt.runAltBatch(run.id, d)).toBe("finished");
    expect((await alt.altRunStatus()).run).toMatchObject({ status: "done", total: 2, processed: 2, suggested: 1, failed: 1 });
    expect(api.chats()).toHaveLength(1);
    // A later run can try it again: it has no suggestion waiting.
    expect(await alt.missingAltCount()).toBe(1);
  });

  it("allows one queued or running run in the database too", async () => {
    await db.insert(schema.mediaAltRun).values({ status: "running" });
    await expect(db.insert(schema.mediaAltRun).values({ status: "queued" })).rejects.toThrow();
    await db.insert(schema.mediaAltRun).values([{ status: "done" }, { status: "failed" }]);
    expect(rowsOf(await db.execute(sql`select 1 from media_alt_run`))).toHaveLength(3);
  });

  it("stops after the image it is on when cancelled", async () => {
    const run = await alt.startAltRun(admin, deps(fakeLiteLLM()));
    await alt.cancelAltRun(admin);
    const api = fakeLiteLLM();
    expect(await alt.runAltBatch(run.id, deps(api))).toBe("finished");
    expect(api.chats()).toHaveLength(0);
    expect((await alt.altRunStatus()).run?.status).toBe("cancelled");
    await expect(alt.cancelAltRun(author)).rejects.toMatchObject({ status: 403 });
  });
});

// --- Wiring ----------------------------------------------------------------------------------------------------------------

describe("wiring", () => {
  const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

  it("runs bulk batches on the job queue and checks staff in every action", () => {
    // The queue's handlers: the worker's, and in crewai mode alt_text_flow's through the queue callback (D-171).
    expect(read("src/lib/queue-flows.ts")).toContain("[ALT_JOB_KIND]: altTextJobHandler()");
    const actions = read("src/app/admin/media/alt-text-actions.ts");
    // Each exported action's signature is one line; its first statement checks the session.
    const exported = actions.split("\nexport async function ").slice(1).map((chunk) => chunk.split("\n"));
    expect(exported.length).toBe(7);
    for (const [signature, first] of exported) expect(first, signature).toMatch(/await staffActor\(\)/);
  });

  it("puts the Suggest button in the image details and the bulk action on the library page", () => {
    expect(read("src/app/admin/media/MediaLibrary.tsx")).toContain("<AltTextSuggest");
    expect(read("src/app/admin/media/page.tsx")).toContain("<AltTextBulk");
  });

  it("has a rollback for migration 0051", () => {
    expect(read("src/db/rollback/0051_media_alt_text.down.sql")).toContain("DROP TABLE IF EXISTS \"media_alt_suggestion\"");
  });
});
