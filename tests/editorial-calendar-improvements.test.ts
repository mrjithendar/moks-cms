import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const cal = await import("@/lib/seo-intel/calendar");
const auto = await import("@/lib/seo-intel/calendar-auto");
const editorial = await import("@/lib/seo-intel/editorial");
const { loadArticles } = await import("@/lib/seo-intel/data");
const { DEFAULT_SEO_SETTINGS } = await import("@/lib/seo-intel/settings");
type AnalysisData = import("@/lib/seo-intel/data").AnalysisData;

const NOW = new Date("2026-12-03T08:00:00Z");
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await db.insert(schema.post).values({
    collection: "blog",
    slug: "kubernetes-network-policies-guide",
    title: "Kubernetes NetworkPolicy in practice",
    description: "How to isolate pods with Kubernetes NetworkPolicy.",
    body: "## Overview\n\nBody text.",
    category: "kubernetes",
    tags: ["kubernetes", "networking", "cilium"],
    contentType: "tutorial",
    status: "published",
    publishedAt: new Date("2026-06-01T00:00:00Z"),
    authorId: "admin",
  });
});

afterEach(() => setDbForTests(undefined));

describe("calendar queries, dates, brief suggestion and status polling", () => {
  it("never truncates unscheduled items behind 500+ published items and getItem reads one row directly", async () => {
    // Seed 505 published calendar rows (old LIMIT 500 with NULLS LAST would drop unscheduled items).
    await db.execute(sql`
      insert into seo_editorial_calendar (title, status, kind, target_date, published_at, brief)
      select 'Published article ' || g, 'published', 'editorial_idea', '2026-01-01'::date, now() - (g || ' hours')::interval, '{}'::jsonb
      from generate_series(1, 505) as g`);
    const unscheduledId = await cal.createItem({ title: "Fresh unscheduled Kubernetes idea" });

    const listed = await cal.listCalendar();
    expect(listed.truncated).toBe(true);
    expect(listed.unscheduled.some((i) => i.id === unscheduledId)).toBe(true);

    const single = await cal.getItem(unscheduledId);
    expect(single).toMatchObject({ id: unscheduledId, title: "Fresh unscheduled Kubernetes idea", phase: "unscheduled" });
  });

  it("derives calendarDate/calendarTime in IST for posts scheduled or published directly in the editor", async () => {
    // 2026-12-10 04:00 UTC = 2026-12-10 09:30 IST.
    const [scheduledPost] = await db
      .insert(schema.post)
      .values({
        collection: "blog",
        slug: "editor-scheduled-post",
        title: "Editor scheduled post",
        description: "Desc.",
        body: "## Intro\n\nContent.",
        category: "kubernetes",
        tags: [],
        contentType: "tutorial",
        status: "scheduled",
        publishedAt: new Date("2026-12-10T04:00:00Z"),
        authorId: "admin",
      })
      .returning();
    const schedId = await cal.createItem({ title: "Editor scheduled post" }); // no targetDate
    await cal.updateItem(schedId, { postId: scheduledPost!.id });

    const [publishedPost] = await db
      .insert(schema.post)
      .values({
        collection: "blog",
        slug: "editor-published-post",
        title: "Editor published post",
        description: "Desc.",
        body: "## Intro\n\nContent.",
        category: "kubernetes",
        tags: [],
        contentType: "tutorial",
        status: "published",
        publishedAt: new Date("2026-12-11T20:00:00Z"), // 2026-12-12 01:30 IST
        authorId: "admin",
      })
      .returning();
    const pubId = await cal.createItem({ title: "Editor published post" });
    await cal.updateItem(pubId, { postId: publishedPost!.id });

    const res = await cal.listCalendar({ from: "2026-12-01", to: "2026-12-31" });
    const sItem = res.scheduled.find((i) => i.id === schedId);
    expect(sItem).toMatchObject({ phase: "scheduled", draft: "scheduled", calendarDate: "2026-12-10", calendarTime: "09:30" });
    const pItem = res.scheduled.find((i) => i.id === pubId);
    expect(pItem).toMatchObject({ phase: "published", draft: "published", calendarDate: "2026-12-12", calendarTime: "01:30" });
  });

  it("suggestBriefForItem fills empty starter brief fields while preserving human edits", async () => {
    const id = await cal.createItem({ title: "How to debug Kubernetes DNS failures" });
    await cal.updateItem(id, { brief: { audience: "SREs running EKS" } });

    const r = await cal.suggestBriefForItem(id);
    expect(r.filled).toEqual(expect.arrayContaining(["intent", "outline", "codeExamples", "diagrams", "readingTimeMinutes", "internalLinks"]));
    expect(r.filled).not.toContain("audience");

    const updated = await cal.getItem(id);
    expect(updated).toMatchObject({ category: "kubernetes", cluster: "Kubernetes & EKS" });
    expect(updated!.brief).toMatchObject({
      audience: "SREs running EKS",
      intent: "how-to",
      readingTimeMinutes: 10,
      outline: expect.arrayContaining([expect.stringMatching(/Step-by-step/)]),
      internalLinks: [expect.objectContaining({ path: "/blog/kubernetes-network-policies-guide" })],
    });
  });

  it("getWritingStatuses reports live crew step and listLinkablePosts skips already-linked posts", async () => {
    const [unlinked] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "unlinked-draft", title: "Unlinked hand-written draft", description: "d", body: "b", category: "devops-sre", tags: [], contentType: "tutorial", status: "draft", authorId: "admin" })
      .returning();
    const [linked] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "linked-draft", title: "Linked draft", description: "d", body: "b", category: "devops-sre", tags: [], contentType: "tutorial", status: "draft", authorId: "admin" })
      .returning();
    const id = await cal.createItem({ title: "Writing item" });
    await cal.updateItem(id, { postId: linked!.id });

    const [draftRow] = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, trigger, kind, calendar_id)
        values (${linked!.id}, 'blog', 'generating', 1, '{}'::jsonb, 'calendar', 'new_article', ${id}) returning id`),
    );
    await db.execute(sql`
      insert into seo_flow_runs (run_id, flow_name, target_id, draft_id, status, current_step, triggered_by)
      values (gen_random_uuid(), 'new_article_flow', ${draftRow!.id}, ${draftRow!.id}, 'running', 'draft', 'manual')`);

    const statuses = await cal.getWritingStatuses([id]);
    expect(statuses).toEqual([expect.objectContaining({ id, draft: "writing", postId: linked!.id, runStep: "draft" })]);

    const linkable = await cal.listLinkablePosts();
    expect(linkable.map((p) => p.id)).toContain(unlinked!.id);
    expect(linkable.map((p) => p.id)).not.toContain(linked!.id);
  });
});

describe("cross-source deduplication, custom topics and dynamic fallback", () => {
  it("deduplicates near-identical ideas across sources and stores evidence for Ask and Promotion", async () => {
    const data = { articles: await loadArticles(db) } as unknown as AnalysisData;
    await db.execute(sql`insert into seo_ask_gaps (normalized, sample_question, asked, cluster_id, cluster_label) values ('argo rollouts canary deployment', 'How to do Argo Rollouts canary deployment?', 4, 1, 'argo rollouts canary deployment')`);
    await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, score) values ('promo-1', 'Argo Rollouts Canary Deployment Guide', 'High-demand topic', 88)`);
    await db.execute(sql`insert into seo_content_ideas (fingerprint, title, angle, score) values ('promo-2', 'Karpenter NodePool Consolidation', 'Distinct topic', 82)`);

    const added = await auto.addAutomaticIdeas(db, data, NOW);
    expect(added.ask).toBe(1);
    // promo-1 is skipped as near-duplicate of the Ask item added just before it; promo-2 goes through.
    expect(added.promotion).toBe(1);

    const all = (await cal.listCalendar()).all;
    const askItem = all.find((i) => (i.brief as { source?: string }).source === "ask");
    const promoItem = all.find((i) => (i.brief as { source?: string }).source === "promotion");
    expect(askItem!.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ metric: "reader_questions", value: 4 })]));
    expect(promoItem!.title).toBe("Karpenter NodePool Consolidation");
    expect(promoItem!.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ metric: "promotion_score", value: 82 })]));
  });

  it("finds similar published articles for cannibalization warnings", () => {
    const matches = editorial.findSimilarTitles("Kubernetes NetworkPolicy troubleshooting", [
      { id: "1", title: "Kubernetes NetworkPolicy in practice", path: "/blog/k8s-np" },
      { id: "2", title: "Terraform remote state locking", path: "/blog/tf-state" },
    ]);
    expect(matches.map((m) => m.id)).toEqual(["1"]);
  });

  it("supports custom editorial topics in settings and falls back to tag-based topics when built-in themes are exhausted", async () => {
    const articles = await loadArticles(db);
    const data = { asOf: null, periods: null, pageQuery: [], pages: new Map(), yoyAvailable: false, articles, articleByUrl: new Map(), knownPaths: new Set() } as unknown as AnalysisData;

    // Mark every built-in theme topic as already known on the calendar.
    for (const theme of editorial.THEMES) {
      for (const topic of theme.topics) {
        await db.execute(sql`
          insert into seo_editorial_calendar (fingerprint, title, status, kind, brief)
          values (${(await import("@/lib/seo-intel/rules")).fingerprint("editorial", "idea", theme.cluster, topic.name)}, ${topic.name}, 'dropped', 'editorial_idea', '{}'::jsonb)
          on conflict (fingerprint) do nothing`);
      }
    }

    const withCustom = { ...DEFAULT_SEO_SETTINGS, editorial: { customTopics: ["Kubernetes & EKS | Gateway API traffic splitting"] } };
    const created = await editorial.generateEditorialSuggestions(db, withCustom, data, [], NOW);
    expect(created).toBeGreaterThanOrEqual(2); // custom topic + dynamic tag follow-ups

    const rows = rowsOf<{ title: string }>(await db.execute(sql`select title from seo_editorial_calendar where status = 'suggested'`));
    expect(rows.some((r) => r.title.includes("Gateway API traffic splitting"))).toBe(true);
    expect(rows.some((r) => /Cilium|Networking|Kubernetes/i.test(r.title))).toBe(true);
  });
});
