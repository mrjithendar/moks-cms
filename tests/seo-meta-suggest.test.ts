import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { PostError, type Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

/**
 * AI suggestions for the SEO title and meta description in the post and page editors (D-131, lib/seo/meta-suggest.ts).
 *
 * First check, before it was built (2026-12-03): the post editor (admin/posts/PostEditor.tsx), the page editor
 * (admin/pages/PageEditor.tsx), the editor chrome (components/admin/editor/EditorChrome.tsx) and their server actions
 * had no way to generate an SEO title or meta description. The nearest thing was the post's Search insights page
 * (/admin/posts/<id>/insights, admins only), whose "Generate proposals" can add up to three LLM search titles and one
 * meta description as proposals (seo-intel/optimize.ts) that are accepted into the working copy; pages had nothing.
 *
 * LiteLLM is a stand-in that answers as lib/llm/client.ts expects: GET /key/info (and /team/info) at the root, POST
 * /v1/chat/completions with x-litellm-response-cost.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
const session = vi.hoisted(() => ({ actor: null as Actor | null, error: null as Error | null }));
vi.mock("@/lib/admin", () => ({
  editorActor: async () => {
    if (session.error) throw session.error;
    return session.actor;
  },
}));

const rules = await import("@/lib/seo/meta-suggest-rules");
const meta = await import("@/lib/seo/meta-suggest");
const actions = await import("@/app/admin/_actions/seo-suggest");
const { llmConfig } = await import("@/lib/llm/client");
const { STYLE_GUIDE } = await import("@/lib/seo-intel/style-guide");
const { cleanOption, screenOptions, unsupportedNumbers } = rules;

const CONFIG = llmConfig({ LITELLM_BASE_URL: "http://litellm.test/v1", LITELLM_API_KEY: "sk-site-key-123456" })!;
const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };
const other: Actor = { id: "other", role: "author", label: "other@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "reader@example.com" };

const POST = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";
const ARTICLE = {
  title: "GitOps with Argo CD 2.13 on three clusters",
  summary: "How I run Argo CD 2.13 across 3 Kubernetes clusters with one repository, ApplicationSets and sync waves, step by step.",
  body: "## Why GitOps\n\nI moved 3 clusters to Argo CD in 2026. The repository holds 1,000 manifests.\n\n## ApplicationSets\n\nOne generator per cluster.\n\n```yaml\nreplicas: 2\n```\n",
};

type Answer = { content?: string; status?: number; error?: Record<string, unknown>; cost?: string };
type Seen = { method: string; url: string; body: Record<string, unknown> | null };

const options = (...o: string[]) => JSON.stringify({ options: o });

/** A LiteLLM stand-in: key info (and team info), and one chat answer per call, in order. */
function fakeLiteLLM(opts: { key?: Record<string, unknown>; team?: Record<string, unknown>; answers?: Answer[] } = {}) {
  const seen: Seen[] = [];
  const answers = [...(opts.answers ?? [])];
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const u = String(url);
    seen.push({ method: init.method ?? "GET", url: u, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (u.endsWith("/key/info")) return Response.json({ info: opts.key ?? { key_alias: "moks-cms", spend: 0.5, max_budget: 10 } });
    if (u.includes("/team/info")) return Response.json({ team_info: opts.team ?? { team_alias: "jithendar.com", spend: 1, max_budget: 50 } });
    if (u.endsWith("/v1/chat/completions")) {
      const a = answers.shift() ?? {};
      if (a.status) return Response.json({ error: a.error }, { status: a.status });
      return Response.json(
        { id: "chatcmpl-1", choices: [{ message: { role: "assistant", content: a.content ?? options("GitOps with Argo CD across three clusters", "Argo CD 2.13 on three Kubernetes clusters", "One repository, three clusters: Argo CD") }, finish_reason: "stop" }], usage: { prompt_tokens: 1500, completion_tokens: 80 } },
        { headers: { "x-litellm-model-name": "anthropic/claude-haiku-5", "x-litellm-call-id": "call-1", "x-litellm-response-cost": a.cost ?? "0.0007" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen, chats: () => seen.filter((s) => s.url.endsWith("/chat/completions")) };
}

const deps = (api: ReturnType<typeof fakeLiteLLM>, over: Partial<Parameters<typeof meta.suggestMeta>[2]> = {}) => ({ config: CONFIG, fetchImpl: api.fetchImpl, rateLimit: async () => true, ...over });
const input = (over: Record<string, unknown> = {}) => ({ kind: "post", id: POST, field: "seoTitle", ...ARTICLE, current: null, ...over });

/** The chat request's system text and user text. */
function prompt(body: Record<string, unknown> | null) {
  const messages = (body?.messages ?? []) as { role: string; content: string | { text: string }[] }[];
  const text = (m?: { content: string | { text: string }[] }) => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p) => p.text).join("\n"));
  return { system: text(messages.find((m) => m.role === "system")), user: text(messages.find((m) => m.role === "user")) };
}

let db: Db;
const usage = async () => rowsOf<{ purpose: string; outcome: string; error_code: string | null; cost_usd: number; prompt_version: string }>(await db.execute(sql`select purpose, outcome, error_code, cost_usd, prompt_version from seo_llm_usage order by at`));
const count = async (table: string) => Number(rowsOf<{ n: number }>(await db.execute(sql.raw(`select count(*)::int as n from ${table}`)))[0]!.n);

async function gsc(page: string, query: string, impressions: number) {
  await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position) values ('2026-11-30', ${page}, ${query}, 'web', 'desktop', 'ind', 1, ${impressions}, 0.01, 8)`);
}

beforeEach(async () => {
  db = await freshDb();
  meta.clearMetaSuggestCache();
  session.actor = admin;
  session.error = null;
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
    { id: "other", name: "Other", email: "other@example.com", role: "author" },
  ]);
  await db.insert(schema.post).values({ id: POST, authorId: "author", collection: "blog", slug: "gitops-argo-cd", title: ARTICLE.title, description: ARTICLE.summary, body: ARTICLE.body, category: "kubernetes", contentType: "tutorial", status: "published", publishedAt: new Date("2026-11-01T00:00:00Z"), seoTitle: "Saved SEO title of the post" });
  await db.insert(schema.page).values({ slug: "about", title: "About this site", description: "Who writes this publication, what it covers and how articles are checked before they go out.", body: "I write about Kubernetes and AI engineering." });
  await gsc("https://jithendar.com/blog/gitops-argo-cd", "argo cd gitops", 900);
  await gsc("https://jithendar.com/blog/gitops-argo-cd", "applicationset per cluster", 300);
  await gsc("https://jithendar.com/blog/gitops-argo-cd", "jane.doe@example.org argo", 50);
  await gsc("https://jithendar.com/about", "who runs jithendar", 40);
});
afterEach(() => setDbForTests(undefined));

// --- The checks (pure) ----------------------------------------------------------------------------------------------

describe("the checks an option passes", () => {
  it("drops numbers and years the article does not state", () => {
    const text = [ARTICLE.title, ARTICLE.summary, ARTICLE.body].join("\n");
    expect(unsupportedNumbers("Argo CD 2.13 on 3 clusters", text)).toEqual([]);
    expect(unsupportedNumbers("Manage 1000 manifests with Argo CD", text)).toEqual([]); // "1,000" in the article
    expect(unsupportedNumbers("Argo CD in 2026", text)).toEqual([]);
    expect(unsupportedNumbers("Argo CD 2.14 on 5 clusters in 2025", text)).toEqual(["2.14", "5", "2025"]);
    expect(unsupportedNumbers("GitOps for 10 clusters", text)).toEqual(["10"]); // "1,000" holds "1000", not "10"
    expect(unsupportedNumbers("GitOps without numbers", text)).toEqual([]);
    expect(unsupportedNumbers("Argo CD 2.1 on k8s", text)).toEqual(["2.1", "8"]); // 2.1 is not 2.13; "k8s" is not in the article
  });

  it("cleans quotes and labels, and keeps the field's limits", () => {
    expect(cleanOption('  "Option 2: GitOps with Argo CD"  ')).toBe("GitOps with Argo CD");
    expect(cleanOption("1. Argo CD on three clusters")).toBe("Argo CD on three clusters");
    expect(cleanOption("Title tags explained")).toBe("Title tags explained");
    const article = "plain text";
    const t = screenOptions("seoTitle", ["Short", "x".repeat(111), "A fine title of the article", "A fine title of the article", "Another fine title"], { articleText: article, current: "Another fine title" });
    expect(t.kept).toEqual(["A fine title of the article"]);
    expect(t.dropped.map((d) => d.reason)).toEqual(["5 characters, fewer than the 10 required", "111 characters, more than the 110 allowed", "the same as another option or the current text", "the same as another option or the current text"]);
    const d = screenOptions("seoDescription", ["Too short to be a meta description.", "y".repeat(161), "z".repeat(50), "w".repeat(160)], { articleText: article });
    expect(d.kept).toEqual(["z".repeat(50), "w".repeat(160)]);
  });

  it("shows three at most", () => {
    const s = screenOptions("seoTitle", ["First good title", "Second good title", "Third good title", "Fourth good title"], { articleText: "" });
    expect(s.kept).toEqual(["First good title", "Second good title", "Third good title"]);
    expect(s.dropped).toEqual([]);
  });
});

// --- The call --------------------------------------------------------------------------------------------------------

describe("suggesting an SEO title", () => {
  it("returns three options within the limits, from the editor's text, the style guide and the page's queries", async () => {
    const api = fakeLiteLLM({
      answers: [{ content: options("GitOps with Argo CD 2.13 across three clusters", `Argo CD ${"and more ".repeat(20)}`, "Argo CD 2.14 GitOps in 2025", "One repository, three clusters: GitOps with Argo CD", "Argo CD ApplicationSets for 3 Kubernetes clusters", "A fourth valid title that is not shown") }],
    });
    const before = (await db.select().from(schema.post).where(eq(schema.post.id, POST)))[0]!;
    const [revisions, autosaves, audits] = [await count("revision"), await count("autosave"), await count("audit_log")];

    const r = await meta.suggestMeta(author, input({ current: "Saved SEO title of the post", title: `${ARTICLE.title} (edited)` }), deps(api));

    expect(r.options).toEqual(["GitOps with Argo CD 2.13 across three clusters", "One repository, three clusters: GitOps with Argo CD", "Argo CD ApplicationSets for 3 Kubernetes clusters"]);
    for (const o of r.options) {
      expect(o.length).toBeGreaterThanOrEqual(10);
      expect(o.length).toBeLessThanOrEqual(110);
    }
    expect(r.dropped).toBe(2);
    expect(r.queries).toBe(2);
    expect(r.alias).toBe(CONFIG.modelFast);

    // The call: the fast alias, typed structured output, the style guide and rules, the editor's unsaved text, the
    // page's queries without the one that looks like an e-mail address.
    const [chat] = api.chats();
    expect(api.chats()).toHaveLength(1);
    expect(chat!.body!.model).toBe(CONFIG.modelFast);
    const format = chat!.body!.response_format as { type: string; json_schema: { schema: { properties: { options: { type: string; items: { type: string } } } } } };
    expect(format.type).toBe("json_schema");
    expect(format.json_schema.schema.properties.options).toEqual({ type: "array", items: { type: "string" } });
    expect((chat!.body!.metadata as { tags: string[] }).tags).toContain("purpose:seo_meta_suggest");
    const p = prompt(chat!.body);
    expect(p.system).toContain(meta.META_RULES);
    expect(p.system).toContain(STYLE_GUIDE.trim().slice(0, 200));
    expect(p.system).toMatch(/Never add a number, version, year, date/);
    expect(p.user).toContain(`${ARTICLE.title} (edited)`);
    expect(p.user).toContain('<data name="search_queries">');
    expect(p.user).toContain("argo cd gitops");
    expect(p.user).toContain("applicationset per cluster");
    expect(p.user).not.toContain("jane.doe");
    expect(p.user).toContain("Saved SEO title of the post");
    expect(p.user).toMatch(/Write 5 different SEO titles .* between 10 and 110 characters/);

    // A usage record, and nothing else written: the post, its revisions, autosaves and the audit log are unchanged.
    expect(await usage()).toEqual([{ purpose: "seo_meta_suggest", outcome: "ok", error_code: null, cost_usd: 0.0007, prompt_version: "seo-meta-suggest-1" }]);
    const after = (await db.select().from(schema.post).where(eq(schema.post.id, POST)))[0]!;
    expect(after).toEqual(before);
    expect([await count("revision"), await count("autosave"), await count("audit_log")]).toEqual([revisions, autosaves, audits]);
  });

  it("suggests meta descriptions between 50 and 160 characters", async () => {
    const ok1 = "How I run Argo CD across three Kubernetes clusters from one repository, with ApplicationSets and sync waves.";
    const ok2 = "A step-by-step GitOps setup: one Git repository drives three clusters through Argo CD ApplicationSets.";
    const ok3 = "Run three clusters from one repository with Argo CD 2.13: ApplicationSets, sync waves and what to check.";
    const api = fakeLiteLLM({ answers: [{ content: options("Too short.", ok1, `${ok2} ${"Padding words. ".repeat(6)}`, ok2, ok3) }] });
    const r = await meta.suggestMeta(admin, input({ field: "seoDescription" }), deps(api));
    expect(r.options).toEqual([ok1, ok2, ok3]);
    for (const o of r.options) {
      expect(o.length).toBeGreaterThanOrEqual(50);
      expect(o.length).toBeLessThanOrEqual(160);
    }
    expect(prompt(api.chats()[0]!.body).user).toMatch(/Write 5 different meta descriptions .* between 50 and 160 characters/);
  });

  it("asks once more, with the reasons, when no option passes the checks", async () => {
    const api = fakeLiteLLM({ answers: [{ content: options("Argo CD in 2031", "Argo CD for 40 clusters", "x".repeat(130)) }, { content: options("GitOps with Argo CD across three clusters") }] });
    const r = await meta.suggestMeta(admin, input(), deps(api));
    expect(r.options).toEqual(["GitOps with Argo CD across three clusters"]);
    expect(api.chats()).toHaveLength(2);
    const retry = prompt(api.chats()[1]!.body).user;
    expect(retry).toContain("contains 2031, which the article does not state");
    expect(retry).toContain("contains 40, which the article does not state");
    expect(retry).toContain("130 characters, more than the 110 allowed");
    expect((await usage()).map((u) => u.outcome)).toEqual(["invalid", "ok"]);
  });

  it("says so when even the retry has nothing usable", async () => {
    const api = fakeLiteLLM({ answers: [{ content: options("Argo CD in 2031") }, { content: options("Argo CD in 2032") }] });
    await expect(meta.suggestMeta(admin, input(), deps(api))).rejects.toThrow(/did not fit the SEO title's length or stated things the article does not/);
  });

  it("works for a post never saved and for a page, with that page's own queries", async () => {
    const fresh = fakeLiteLLM();
    const r = await meta.suggestMeta(author, input({ id: null }), deps(fresh));
    expect(r.options).toHaveLength(3);
    expect(r.queries).toBe(0);
    expect(prompt(fresh.chats()[0]!.body).user).not.toContain("search_queries");

    const page = fakeLiteLLM({ answers: [{ content: options("About this publication and its author", "Who writes this site on Kubernetes and AI") }] });
    const p = await meta.suggestMeta(other, input({ kind: "page", id: "about", title: "About this site", summary: "Who writes this publication.", body: "I write about Kubernetes and AI engineering." }), deps(page));
    expect(p.options).toEqual(["About this publication and its author", "Who writes this site on Kubernetes and AI"]);
    expect(p.queries).toBe(1);
    const user = prompt(page.chats()[0]!.body).user;
    expect(user).toContain('<data name="page">');
    expect(user).toContain("who runs jithendar");
    expect(user).not.toContain("argo cd gitops");
  });
});

describe("who may ask", () => {
  it("is whoever may edit it, as in the editors", async () => {
    const api = fakeLiteLLM();
    await expect(meta.suggestMeta(author, input(), deps(api))).resolves.toMatchObject({ field: "seoTitle" });
    await expect(meta.suggestMeta(other, input(), deps(api))).rejects.toMatchObject({ status: 404 }); // another author's post
    await expect(meta.suggestMeta(reader, input(), deps(api))).rejects.toMatchObject({ status: 403 });
    await db.update(schema.page).set({ deletedAt: new Date() }).where(eq(schema.page.slug, "about"));
    await expect(meta.suggestMeta(admin, input({ kind: "page", id: "about" }), deps(api))).rejects.toMatchObject({ status: 404 });
    await expect(meta.suggestMeta(admin, input({ field: "body" }), deps(api))).rejects.toMatchObject({ status: 400 });
    await expect(meta.suggestMeta(admin, input({ title: " ", summary: "", body: "" }), deps(api))).rejects.toThrow(/Write the title or some of the text first/);
    expect(api.chats()).toHaveLength(1);
  });

  it("is limited per person in a short window", async () => {
    const api = fakeLiteLLM();
    await expect(meta.suggestMeta(admin, input(), deps(api, { rateLimit: async () => false }))).rejects.toMatchObject({ status: 429 });
    expect(api.seen).toHaveLength(0);
  });
});

// --- Off ---------------------------------------------------------------------------------------------------------------

describe("off, with the reason", () => {
  it("when no model is configured", async () => {
    expect(await meta.metaSuggestAvailability({ config: null })).toEqual({ ok: false, code: "not_configured", reason: meta.NO_MODEL });
    expect(meta.NO_MODEL).toMatch(/LITELLM_BASE_URL and LITELLM_API_KEY/);
    const api = fakeLiteLLM();
    const err = await meta.suggestMeta(admin, input(), { config: null, fetchImpl: api.fetchImpl, rateLimit: async () => true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(meta.SuggestionsOff);
    expect(api.seen).toHaveLength(0);
  });

  it("when this site's key or its team has used up its LiteLLM budget", async () => {
    const key = fakeLiteLLM({ key: { key_alias: "moks-cms", spend: 10, max_budget: 10 } });
    const off = await meta.metaSuggestAvailability({ config: CONFIG, fetchImpl: key.fetchImpl });
    expect(off).toEqual({ ok: false, code: "budget", reason: expect.stringContaining("budget of this site's key is used up ($10.00 of $10.00)") });
    const err = await meta.suggestMeta(admin, input(), deps(key)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(meta.SuggestionsOff);
    expect((err as PostError).status).toBe(402);
    expect(key.chats()).toHaveLength(0);

    const team = fakeLiteLLM({ key: { key_alias: "moks-cms", spend: 1, max_budget: 10, team_id: "t1" }, team: { team_alias: "jithendar.com", spend: 52.5, max_budget: 50 } });
    expect(await meta.metaSuggestAvailability({ config: CONFIG, fetchImpl: team.fetchImpl })).toMatchObject({ ok: false, code: "budget", reason: expect.stringContaining("jithendar.com team is used up ($52.50 of $50.00)") });

    const room = fakeLiteLLM({ key: { key_alias: "moks-cms", spend: 1, max_budget: null } });
    expect(await meta.metaSuggestAvailability({ config: CONFIG, fetchImpl: room.fetchImpl })).toEqual({ ok: true });
  });

  it("when LiteLLM refuses the call for its budget", async () => {
    const api = fakeLiteLLM({ answers: [{ status: 422, error: { message: "Budget has been exceeded! Key=abc Current cost: 10.02, Max budget: 10.0", type: "budget_exceeded" } }] });
    const err = await meta.suggestMeta(admin, input(), deps(api)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(meta.SuggestionsOff);
    expect((err as Error).message).toMatch(/budget of this key is used up.*No suggestions were made/);
    expect(await usage()).toEqual([expect.objectContaining({ purpose: "seo_meta_suggest", outcome: "error", error_code: "budget" })]);
  });
});

describe("the editors' server actions", () => {
  it("say the buttons are off, and why, with no model configured", async () => {
    vi.stubEnv("LITELLM_BASE_URL", "");
    vi.stubEnv("LITELLM_API_KEY", "");
    try {
      expect(await actions.seoSuggestStatusAction()).toEqual({ ok: false, code: "not_configured", reason: meta.NO_MODEL });
      expect(await actions.suggestSeoMetaAction(input() as never)).toEqual({ ok: false, error: meta.NO_MODEL, off: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuse a session that cannot edit, without a model call", async () => {
    session.error = new PostError("Your session has expired.", 401);
    expect(await actions.seoSuggestStatusAction()).toEqual({ ok: false, code: "not_allowed", reason: "Your session has expired." });
    expect(await actions.suggestSeoMetaAction(input() as never)).toEqual({ ok: false, error: "Your session has expired." });
  });
});
