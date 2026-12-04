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
    expect(await research.getResearchSettings()).toEqual({ minSources: null, minSourcesNews: null });
    await expect(research.saveResearchSettings({ minSources: 0, minSourcesNews: null }, "admin")).rejects.toMatchObject({ status: 400 });
    await research.saveResearchSettings({ minSources: 2, minSourcesNews: 3 }, "admin");
    const { id } = await itemWithDraft();
    const brief = await callbacks.calendarBrief(id);
    expect(brief.researchRules).toEqual({ minSources: 2, minSourcesNews: 3 });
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
