import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const research = await import("@/lib/editorial/research");
const callbacks = await import("@/lib/seo-agent/callbacks");
const cal = await import("@/lib/seo-intel/calendar");
const { slugFromTitle, handOffToCms } = await import("@/lib/seo-intel/handoff");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** A calendar item with its outline post and an agent-owned new_article draft. */
async function itemWithDraft(brief: Record<string, unknown> = {}) {
  const id = (await cal.createItemWithMeta({ title: "Kubernetes 1.36 drops in-tree volume plugins", category: "kubernetes" }, { source: "discovery", brief }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const [p] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${postId}`));
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot)
      values (${postId}, 'blog', 'new_article', 'calendar', 'generating', ${p!.version}, ${id}, ${JSON.stringify({ body: p!.body })}::jsonb) returning id`),
  );
  await db.execute(sql`update seo_drafts set thread_id = id where id = ${d!.id}`);
  return { id, postId, draftId: d!.id };
}

describe("research checks (D-152)", () => {
  it("start empty, refuse invalid minimums, and travel to the agent in the calendar brief", async () => {
    expect(await research.getResearchSettings()).toEqual({ minSources: null, minSourcesNews: null, researcherMaxTokens: 8192, webSearch: false, webSearchMaxPerRun: null, minCredibility: 60, credibilityWeights: null });
    await expect(research.saveResearchSettings({ minSources: 0, minSourcesNews: null }, "admin")).rejects.toMatchObject({ status: 400 });
    await research.saveResearchSettings({ minSources: 2, minSourcesNews: 3 }, "admin");
    const { id } = await itemWithDraft();
    const brief = await callbacks.calendarBrief(id);
    expect(brief.researchRules).toEqual({ minSources: 2, minSourcesNews: 3, researcherMaxTokens: 8192, webSearch: false, minCredibility: 60, credibilityWeights: null });
  });

  it("keep the researcher's output limit (D-189) at 8,192 until changed, within the range an agent may have", async () => {
    // An install saved before D-189 (no limit stored) keeps its minimums and gets the limit it always had.
    await research.saveResearchSettings({ minSources: 1, minSourcesNews: 2 }, "admin");
    expect(await research.getResearchSettings()).toEqual({ minSources: 1, minSourcesNews: 2, researcherMaxTokens: 8192, webSearch: false, webSearchMaxPerRun: null, minCredibility: 60, credibilityWeights: null });
    for (const bad of [255, 64_001, 1.5, "16000", null]) await expect(research.saveResearchSettings({ researcherMaxTokens: bad }, "admin")).rejects.toMatchObject({ status: 400 });
    await research.saveResearchSettings({ researcherMaxTokens: 16_000 }, "admin");
    expect(await research.getResearchSettings()).toEqual({ minSources: 1, minSourcesNews: 2, researcherMaxTokens: 16_000, webSearch: false, webSearchMaxPerRun: null, minCredibility: 60, credibilityWeights: null });
    const { id } = await itemWithDraft();
    expect((await callbacks.calendarBrief(id)).researchRules).toEqual({ minSources: 1, minSourcesNews: 2, researcherMaxTokens: 16_000, webSearch: false, minCredibility: 60, credibilityWeights: null });
  });

  it("keep the source credibility minimum (KAN-172) at 60 and weights that add up to 100, and send both to the agent", async () => {
    for (const bad of [-1, 101, 59.5, "70"]) await expect(research.saveResearchSettings({ minCredibility: bad }, "admin")).rejects.toMatchObject({ status: 400 });
    await expect(research.saveResearchSettings({ credibilityWeights: { tier: 50, domain: 10, version: 10, freshness: 10, retrieval: 30, corroboration: 10 } }, "admin")).rejects.toMatchObject({ status: 400 });
    await expect(research.saveResearchSettings({ credibilityWeights: { tier: 100 } }, "admin")).rejects.toMatchObject({ status: 400 });
    const weights = { tier: 40, domain: 10, version: 10, freshness: 10, retrieval: 30, corroboration: 0 };
    await research.saveResearchSettings({ minCredibility: 70, credibilityWeights: weights }, "admin");
    expect(await research.getResearchSettings()).toMatchObject({ minCredibility: 70, credibilityWeights: weights });
    const { id } = await itemWithDraft();
    expect((await callbacks.calendarBrief(id)).researchRules).toMatchObject({ minCredibility: 70, credibilityWeights: weights });
  });

  it("shows a research failure as Research failed on the calendar, with what was missing", async () => {
    const { id, draftId } = await itemWithDraft();
    await callbacks.setDraftStatus(draftId, { status: "generation_failed", reason: "Research insufficient: 0 independent source(s) read (none); at least 1 are needed for time-sensitive news before writing." });
    const item = await cal.getItem(id);
    expect(item).toMatchObject({ pipelineState: "research_failed", draft: "failed" });
    expect(item!.pipelineNote).toMatch(/^Research insufficient: 0 independent source/);
    const other = await itemWithDraft();
    await callbacks.setDraftStatus(other.draftId, { status: "generation_failed", reason: "Validation failed: body: empty" });
    expect((await cal.getItem(other.id))!.pipelineState).toBe("generation_failed");
  });

  it("warns when a planned primary keyword is missing from the title, meta description or text", async () => {
    const { postId } = await itemWithDraft({ primaryKeyword: "csi migration" });
    const doc = { title: "Kubernetes 1.36 removes in-tree volume plugins", meta_description: "What changes for storage in Kubernetes 1.36 and which clusters need to act before upgrading to it this year.", body_mdx: "## What changed\n\nThe in-tree plugins are gone." };
    const r = await callbacks.validateNewArticle(db, postId, doc);
    expect(r.flags.map((f) => f.code)).toEqual(expect.arrayContaining(["primary_keyword", "primary_keyword_body"]));
    const ok = await callbacks.validateNewArticle(db, postId, { ...doc, title: "CSI migration for Kubernetes 1.36", body_mdx: "## CSI migration\n\nMove volumes." });
    expect(ok.flags.map((f) => f.code)).not.toContain("primary_keyword");
  });

  it("shows a fact-check claim whole, or cut at a word, with the reason its kind gives (D-203)", async () => {
    const { postId } = await itemWithDraft();
    const claim = "Not in the facts list, carried over from the previous draft and unchecked against official docs: the three jobs of state (mapping, metadata, performance); one-time setup";
    const long = `${"word ".repeat(80)}tail`;
    const doc = { title: "Terraform state, modules and plans", meta_description: "How Terraform state, modules and saved plans work, and what to check before sharing a Terraform layout with a team.", body_mdx: "## State\n\nState maps resources.", fact_check_flags: [{ claim, kind: "unsupported", reason: "Not among the research brief's verified facts.", severity: "warning" }, { claim: long, reason: "r", severity: "warning" }] };
    const messages = (await callbacks.validateNewArticle(db, postId, doc)).flags.filter((f) => f.code === "needs_fact_check").map((f) => f.message);
    expect(messages[0]).toBe(`${claim}: Not among the research brief's verified facts.`); // 166 characters: no longer cut at 160
    expect(messages[1]).toMatch(/^(word ){50,}word…: r$/);
    expect(messages[1]!.split(":")[0]!.length).toBeLessThanOrEqual(callbacks.FACT_CHECK_CLAIM_MAX);
    // KAN-59: the agent sends up to 1,000 characters, so the cut at 300 is always here, at a word ("sensitive v" was the agent's).
    const sent = `The previous draft's HashiCorp-documentation claims were removed: ${"plan modes and sensitive values ".repeat(40)}`.trim().slice(0, 1000);
    expect(callbacks.clipAtWord(sent, callbacks.FACT_CHECK_CLAIM_MAX)).toMatch(/(plan|modes|and|sensitive|values)…$/);
    expect(callbacks.clipAtWord("abc ".repeat(10), 12)).toBe("abc abc…");
    expect(callbacks.clipAtWord("x".repeat(20), 10)).toBe(`${"x".repeat(9)}…`); // one long word: cut inside it
  });

  it("checks the crew's SEO title instead of a long title, and warns when another article already shows it", async () => {
    const { postId } = await itemWithDraft();
    const doc = { title: "Kubernetes 1.36 removes the in-tree volume plugins: what storage teams must migrate", meta_description: "What changes for storage in Kubernetes 1.36 and which clusters need to act before upgrading to it this year.", body_mdx: "## What changed\n\nThe in-tree plugins are gone." };
    const codes = (r: { flags: { code: string }[] }) => r.flags.map((f) => f.code);
    expect(codes(await callbacks.validateNewArticle(db, postId, doc))).toContain("title_length");

    const seoTitle = "Kubernetes 1.36 in-tree volume plugin removal";
    const ok = await callbacks.validateNewArticle(db, postId, { ...doc, seo_title: seoTitle });
    expect(ok.errors).toEqual([]);
    expect(codes(ok)).not.toContain("title_length");
    expect(codes(ok)).not.toContain("duplicate_seo_title");

    const long = await callbacks.validateNewArticle(db, postId, { ...doc, seo_title: `${seoTitle}: a migration guide for storage teams` });
    expect(long.flags.find((f) => f.code === "title_length")?.message).toMatch(/^SEO title is \d+ characters/);

    const other = await itemWithDraft();
    await db.execute(sql`update post set status = 'published', published_at = now(), seo_title = ${seoTitle} where id = ${other.postId}`);
    expect(codes(await callbacks.validateNewArticle(db, postId, { ...doc, seo_title: seoTitle }))).toContain("duplicate_seo_title");
  });

  it("fills an empty SEO title from the crew's draft, and never replaces one an editor set", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    const seoTitleAfterHandoff = async (seoTitle: string, existing: string | null) => {
      const { postId, draftId } = await itemWithDraft();
      if (existing) await db.execute(sql`update post set seo_title = ${existing} where id = ${postId}`);
      const doc = { title: "Kubernetes 1.36 removes the in-tree volume plugins: what storage teams must migrate", seo_title: seoTitle, meta_description: "m".repeat(130), body_mdx: "## Section\n\nReal written content for the article body." };
      await db.execute(sql`update seo_drafts set status = 'ready_for_review', document = ${JSON.stringify(doc)}::jsonb where id = ${draftId}`);
      expect((await handOffToCms(draftId, db)).handedOff).toBe(true);
      return rowsOf<{ seo_title: string | null }>(await db.execute(sql`select seo_title from post where id = ${postId}`))[0]!.seo_title;
    };
    expect(await seoTitleAfterHandoff("Kubernetes 1.36 in-tree volume plugin removal", null)).toBe("Kubernetes 1.36 in-tree volume plugin removal");
    expect(await seoTitleAfterHandoff("Kubernetes 1.36 in-tree volume plugin removal", "Typed by an editor before the draft")).toBe("Typed by an editor before the draft");
    expect(await seoTitleAfterHandoff("", null)).toBeNull(); // a draft without one leaves the field empty
    expect(await seoTitleAfterHandoff("Too short", null)).toBeNull(); // the post would refuse it (10–110 characters)
  });

  it("gives a never-published draft a clean address from its final title, and keeps the old one when it is taken", async () => {
    expect(slugFromTitle("Kubernetes 1.36: what to migrate — CSI & in-tree plugins")).toBe("kubernetes-1-36-what-to-migrate-csi-in-tree-plugins");
    expect(slugFromTitle("a ".repeat(60)).length).toBeLessThanOrEqual(80);
    const handoff = async (title: string) => {
      const { postId, draftId } = await itemWithDraft();
      await db.execute(sql`update seo_drafts set status = 'ready_for_review', document = ${JSON.stringify({ title, meta_description: "m".repeat(130), body_mdx: "## Section\n\nReal written content for the article body." })}::jsonb where id = ${draftId}`);
      vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
      expect((await handOffToCms(draftId, db)).handedOff).toBe(true);
      return rowsOf<{ slug: string }>(await db.execute(sql`select slug from post where id = ${postId}`))[0]!.slug;
    };
    expect(await handoff("Migrating to CSI in Kubernetes 1.36")).toBe("migrating-to-csi-in-kubernetes-1-36");
    expect(await handoff("Migrating to CSI in Kubernetes 1.36")).toMatch(/^kubernetes-1-36-drops-in-tree-volume-plugins-[a-z0-9]{4}$/); // taken: kept
  });
});
