import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { NOW } from "./helpers";
import { settingsInput } from "./seo-fixtures";

/**
 * D-127: cornerstone articles. The flag is saved through the normal post save path; internal linking gives cornerstone
 * targets the owner's priority bonus only after the relevance cut-off and within every limit; a cornerstone article
 * without a substantive update for `cornerstoneStaleDays` is a reminder in Recommendations and in the briefing; the
 * posts list filters by it and the link graph lists cornerstone articles first.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/posts", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const sessionUser: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => sessionUser, requireRole: async () => sessionUser, requireUser: async () => sessionUser }));

const L = await import("@/lib/seo-intel/internal-links");
const rules = await import("@/lib/seo-intel/rules");
const { DEFAULT_SEO_SETTINGS, getSeoSettings, saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { ConflictError, createPost, PostError, updatePost, visibleChange } = await import("@/lib/posts");
const { listRevisions, getRevision } = await import("@/lib/revisions");
const { rowToForm } = await import("@/lib/post-form");
const { generateRecommendations, listRecommendations, updateRecommendation } = await import("@/lib/seo-intel/recommendations");
const { buildReport, reportCsv, reportText } = await import("@/lib/seo-intel/reports");
type Doc = import("@/lib/seo-intel/internal-links").LinkDoc;
type Article = import("@/lib/seo-intel/data").Article;
type AnalysisData = import("@/lib/seo-intel/data").AnalysisData;
type Actor = import("@/lib/posts").Actor;

// --- Internal linking: the bonus reorders, never admits -----------------------------------------------------------

const filler = (n: number) => Array.from({ length: Math.ceil(n / 5) }, () => "the platform team ships changes").join(" ");
const doc = (path: string, title: string, over: Partial<Doc> = {}): Doc => ({ id: path, path, title, body: `${title}. ${filler(300)}`, category: "kubernetes", tags: ["kubernetes"], publishedAt: "2026-01-01", queries: [], ...over });
/** One paragraph per target phrase, far apart, after a first sentence that never holds a link. */
const source = doc("/blog/source", "Running the platform", {
  body: ["Running the platform starts here.", "", `${filler(120)} We tuned alpha widget pipelines first. ${filler(120)}`, "", `${filler(120)} Then beta widget pipelines followed. ${filler(120)}`, "", `${filler(120)} Last came gamma widget pipelines. ${filler(120)}`].join("\n"),
});
const corpus = (cornerstone: string[] = ["/blog/beta", "/blog/gamma"]): Doc[] =>
  [source, doc("/blog/alpha", "Alpha widget pipelines"), doc("/blog/beta", "Beta widget pipelines"), doc("/blog/gamma", "Gamma widget pipelines")].map((d) => ({ ...d, cornerstone: cornerstone.includes(d.path) }));
// Relevance = 0.55 × similarity + 0.10 (same category) + 0.10 (same tags): alpha 0.64, beta 0.53, gamma 0.42.
const semantic = new Map([["/blog/alpha", 0.8], ["/blog/beta", 0.6], ["/blog/gamma", 0.4]]);
const base = { ...DEFAULT_SEO_SETTINGS.links, minRelevance: 0.5, minWordsBetween: 0, wordsPerLink: 100 };
function plan(over: Partial<typeof base> = {}, docs = corpus(), inbound = new Map<string, number>()) {
  return L.planLinks(docs[0]!, docs, L.linkGraph(docs), L.tfidf(docs), { ...base, ...over }, inbound, { semantic });
}
const targets = (r: ReturnType<typeof plan>) => r.planned.map((p) => p.target);

describe("internal linking: the cornerstone bonus", () => {
  it("is off while the setting is empty: the most relevant target wins", () => {
    expect(DEFAULT_SEO_SETTINGS.links.cornerstoneBonus).toBeNull();
    const r = plan({ maxNewPerDraft: 1 });
    expect(targets(r)).toEqual(["/blog/alpha"]);
    expect(r.planned[0]!.reasons.join(" ")).not.toMatch(/cornerstone/);
  });

  it("moves a qualifying cornerstone target ahead of a more relevant one, and says why", () => {
    const r = plan({ maxNewPerDraft: 1, cornerstoneBonus: 0.2 });
    expect(targets(r)).toEqual(["/blog/beta"]);
    expect(r.planned[0]!.reasons).toContain("cornerstone article (priority +0.2)");
    expect(r.planned[0]!.score).toBeCloseTo(0.53 + 0.1 + 0.2, 3); // relevance + orphan + bonus
    // A bonus too small to overtake changes nothing.
    expect(targets(plan({ maxNewPerDraft: 1, cornerstoneBonus: 0.05 }))).toEqual(["/blog/alpha"]);
  });

  it("never lets a cornerstone target below the relevance cut-off in, whatever the bonus", () => {
    const r = plan({ maxNewPerDraft: 10, cornerstoneBonus: 1 });
    expect(targets(r).sort()).toEqual(["/blog/alpha", "/blog/beta"]);
    expect(targets(r)).not.toContain("/blog/gamma"); // relevance 0.42 < 0.5
    // The same target qualifies once the cut-off allows it: the phrase and the limits were never the obstacle.
    expect(targets(plan({ maxNewPerDraft: 10, cornerstoneBonus: 1, minRelevance: 0.4 }))).toContain("/blog/gamma");
  });

  it("keeps every limit: links per draft, inbound per target per week, the density cap", () => {
    expect(plan({ maxNewPerDraft: 1, cornerstoneBonus: 1 }).planned).toHaveLength(1);
    const full = new Map([["/blog/beta", base.maxInboundPerTargetPerRun]]);
    expect(targets(plan({ maxNewPerDraft: 1, cornerstoneBonus: 1 }, corpus(), full))).toEqual(["/blog/alpha"]);
    const dense = corpus();
    dense[0] = { ...dense[0]!, body: `${dense[0]!.body}\n\n${Array.from({ length: 12 }, (_, i) => `See [x${i}](/blog/n${i}).`).join(" ")}` };
    const capped = plan({ cornerstoneBonus: 1 }, dense);
    expect(capped.planned).toEqual([]);
    expect(capped.skipped).toMatch(/density cap/);
    // Never a target the source already links to.
    const linked = corpus();
    linked[0] = { ...linked[0]!, body: `${linked[0]!.body}\n\n${filler(40)} See [the beta guide](/blog/beta).` };
    expect(targets(plan({ maxNewPerDraft: 10, cornerstoneBonus: 1 }, linked))).not.toContain("/blog/beta");
  });
});

// --- Settings ------------------------------------------------------------------------------------------------------

describe("settings", () => {
  beforeEach(async () => {
    const db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  });
  afterEach(() => setDbForTests(undefined));

  it("the bonus starts empty and may be emptied again; the reminder starts at 180 days, 0 = off", async () => {
    let s = await getSeoSettings();
    expect(s.links.cornerstoneBonus).toBeNull();
    expect(s.thresholds.cornerstoneStaleDays).toBe(180);
    await saveSeoSettings({ ...settingsInput(), links: { ...settingsInput().links, cornerstoneBonus: 0.15 }, thresholds: { ...settingsInput().thresholds, cornerstoneStaleDays: 0 } }, "admin");
    s = await getSeoSettings();
    expect(s.links.cornerstoneBonus).toBe(0.15);
    expect(s.thresholds.cornerstoneStaleDays).toBe(0);
    await saveSeoSettings({ ...settingsInput(), links: { ...settingsInput().links, cornerstoneBonus: "" } }, "admin");
    expect((await getSeoSettings()).links.cornerstoneBonus).toBeNull();
    await expect(saveSeoSettings({ ...settingsInput(), links: { ...settingsInput().links, cornerstoneBonus: 2 } }, "admin")).rejects.toMatchObject({ issues: [expect.stringMatching(/^links\.cornerstoneBonus:/)] });
  });

  it("a document saved before D-127 reads with the new defaults", async () => {
    const db = await freshDb();
    const { cornerstoneBonus: _b, ...oldLinks } = DEFAULT_SEO_SETTINGS.links;
    const { cornerstoneStaleDays: _d, ...oldThresholds } = DEFAULT_SEO_SETTINGS.thresholds;
    void _b;
    void _d;
    await db.insert(schema.setting).values({ key: "seo", value: { links: { ...oldLinks, minRelevance: 0.2 }, thresholds: oldThresholds } });
    const s = await getSeoSettings();
    expect(s.links).toMatchObject({ minRelevance: 0.2, cornerstoneBonus: null });
    expect(s.thresholds.cornerstoneStaleDays).toBe(180);
  });
});

// --- The post save path, the posts list, the link graph -----------------------------------------------------------

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };
const valid = {
  collection: "blog",
  slug: "a-cornerstone-post",
  title: "A cornerstone post written in the admin",
  description: "A description that is comfortably longer than fifty characters for the schema.",
  body: "## Hello\n\nBody text.",
  category: "kubernetes",
  tags: ["kubernetes"],
  contentType: "tutorial",
  status: "draft",
};

async function siteDb(): Promise<Db> {
  vi.stubEnv("CONTENT_DIR", "");
  const db = await freshDb();
  for (const [id, role] of [["admin", "admin"], ["author", "author"]] as const) await db.insert(schema.user).values({ id, name: id, email: `${id}@example.com`, role });
  await db.insert(schema.authorProfile).values([
    { userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" },
    { userId: "author", slug: "writer", displayName: "Writer" },
  ]);
  return db;
}

describe("the cornerstone flag on a post", () => {
  let db: Db;
  beforeEach(async () => {
    db = await siteDb();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setDbForTests(undefined);
  });

  it("is saved through the normal path: version check, revision, kept when a save does not send it", async () => {
    const created = await createPost(admin, valid);
    expect(created.cornerstone).toBe(false);
    expect(rowToForm(created).cornerstone).toBe(false);
    const on = await updatePost(admin, created.id, { ...rowToForm(created), cornerstone: true }, { baseVersion: created.version, incompleteDrafts: true });
    expect(on.cornerstone).toBe(true);
    expect(on.version).toBe(created.version + 1);
    const [latest] = await listRevisions("post", created.id);
    expect((await getRevision("post", created.id, latest!.id)).payload).toMatchObject({ cornerstone: true });
    expect(rowToForm((await getRevision("post", created.id, latest!.id)).payload as Record<string, unknown>).cornerstone).toBe(true);
    // A stale editor cannot overwrite it.
    await expect(updatePost(admin, created.id, { cornerstone: false }, { baseVersion: created.version })).rejects.toBeInstanceOf(ConflictError);
    // A save that does not mention it (an older client, the API, an SEO draft) keeps it.
    expect((await updatePost(admin, created.id, { title: "A cornerstone post with a new title" })).cornerstone).toBe(true);
    // Only someone who may edit the post may change it.
    await expect(updatePost(author, created.id, { cornerstone: false })).rejects.toBeInstanceOf(PostError);
    const mine = await createPost(author, { ...valid, slug: "authors-post", cornerstone: true });
    expect(mine.cornerstone).toBe(true);
  });

  it("is not something readers see: it alone is no visible change (no cache purge, no IndexNow)", async () => {
    const created = await createPost(admin, valid);
    const after = await updatePost(admin, created.id, { cornerstone: true });
    expect(visibleChange(created, after)).toBe(false);
    expect(visibleChange(created, { ...after, title: "Changed title for the test" })).toBe(true);
  });

  it("the posts list filters by it and marks cornerstone posts", async () => {
    await createPost(admin, { ...valid, slug: "key-article", title: "The key article everything links to", cornerstone: true });
    await createPost(admin, { ...valid, slug: "ordinary-article", title: "An ordinary article about something else" });
    const Page = (await import("@/app/admin/posts/page")).default;
    const all = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(all).toContain("The key article everything links to");
    expect(all).toContain("An ordinary article about something else");
    expect(all).toContain("Cornerstone only");
    const only = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ cornerstone: "1", status: "draft" }) }));
    expect(only).toContain("The key article everything links to");
    expect(only).not.toContain("An ordinary article about something else");
    expect(only).toMatch(/<option value="1" selected="">Cornerstone only<\/option>/);
    expect(only).toContain(">Cornerstone</span>");
    // The status tabs are menu entries since D-322; the form keeps the status while the filter changes.
    expect(only).toContain('<input type="hidden" name="status" value="draft"/>');
  });

  it("the link graph lists cornerstone articles first", async () => {
    const published = { status: "published", publishedAt: "2026-06-01T10:00:00+05:30" };
    await createPost(admin, { ...valid, ...published, slug: "aaa-first-by-title", title: "Aaa first by title and inbound count" });
    // Its own description: two live posts may not share one (lib/post-duplicates.ts).
    await createPost(admin, { ...valid, ...published, slug: "zzz-key-article", title: "Zzz key article that is cornerstone", description: "The cornerstone article's own description, comfortably longer than fifty characters.", cornerstone: true });
    const r = await L.linkReport(db, DEFAULT_SEO_SETTINGS);
    expect(r.rows.map((x) => [x.title, x.cornerstone])).toEqual([
      ["Zzz key article that is cornerstone", true],
      ["Aaa first by title and inbound count", false],
    ]);
    const rows = [{ cornerstone: false, n: 1 }, { cornerstone: true, n: 2 }, { cornerstone: false, n: 3 }];
    expect(rows.sort((a, b) => L.cornerstoneFirst(a, b) || b.n - a.n).map((x) => x.n)).toEqual([2, 3, 1]);
  });
});

// --- The stale reminder: Recommendations and the briefing --------------------------------------------------------

function article(slug: string, over: Partial<Article> = {}): Article {
  return {
    id: `00000000-0000-4000-8000-${slug.padStart(12, "0").slice(0, 12)}`,
    collection: "blog",
    slug,
    title: `Article ${slug}`,
    description: "A description that is comfortably longer than seventy characters for the meta description check.",
    body: "## Intro\n\nText.",
    category: "kubernetes",
    tags: ["kubernetes"],
    contentType: "tutorial",
    seoTitle: null,
    seoDescription: null,
    featuredImage: { src: "/x.png", alt: "x" },
    publishedAt: new Date("2026-01-10T00:00:00Z"),
    updatedAt: null,
    noindex: false,
    canonicalUrl: null,
    status: "published",
    path: `/blog/${slug}`,
    url: `https://jithendar.com/blog/${slug}`,
    ...over,
  };
}
const data = (articles: Article[]): AnalysisData => ({ asOf: null, periods: null, pageQuery: [], pages: new Map(), yoyAvailable: false, articles, articleByUrl: new Map(articles.map((a) => [a.url, a])), knownPaths: new Set() });

describe("the stale reminder rule", () => {
  const S = DEFAULT_SEO_SETTINGS;
  it("flags a cornerstone article whose last substantive update is N or more days old, and nothing else", () => {
    const out = rules.cornerstoneStaleRule(
      data([
        article("old", { cornerstone: true }), // published 2026-01-10, never updated: 290 days
        article("refreshed", { cornerstone: true, updatedAt: new Date("2026-09-01T00:00:00Z") }), // 56 days
        article("edge", { cornerstone: true, publishedAt: new Date("2026-04-30T12:00:00Z") }), // exactly 180 days
        article("plain"), // not a cornerstone
      ]),
      S,
      NOW,
    );
    expect(out.map((c) => c.url)).toEqual(["https://jithendar.com/blog/old", "https://jithendar.com/blog/edge"]);
    const old = out[0]!;
    expect(old).toMatchObject({ category: "cornerstone_stale", ruleKey: "cornerstone_stale.days_since_update", confidence: "high" });
    expect(old.problem).toContain("290 days");
    expect(old.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ metric: "last_substantive_update", valueText: "2026-01-10" }), expect.objectContaining({ metric: "days_since_update", value: 290 })]));
  });

  it("uses the update date when there is one, is new after a refresh, and is off at 0", () => {
    const stale = article("a", { cornerstone: true, updatedAt: new Date("2026-02-01T00:00:00Z") });
    const [r1] = rules.cornerstoneStaleRule(data([stale]), DEFAULT_SEO_SETTINGS, NOW);
    expect(r1!.problem).toContain("last on 2026-02-01");
    const [r2] = rules.cornerstoneStaleRule(data([{ ...stale, updatedAt: new Date("2026-03-01T00:00:00Z") }]), DEFAULT_SEO_SETTINGS, NOW);
    expect(r2!.fingerprint).not.toBe(r1!.fingerprint);
    expect(rules.cornerstoneStaleRule(data([stale]), { ...DEFAULT_SEO_SETTINGS, thresholds: { ...DEFAULT_SEO_SETTINGS.thresholds, cornerstoneStaleDays: 0 } }, NOW)).toEqual([]);
    expect(rules.runRules(data([stale]), DEFAULT_SEO_SETTINGS, NOW).candidates.some((c) => c.category === "cornerstone_stale")).toBe(true);
  });
});

describe("the stale reminder end to end", () => {
  let db: Db;
  const post = (slug: string, over: Record<string, unknown> = {}) => ({
    collection: "blog",
    slug,
    title: `Fixture article ${slug.replace(/-/g, " ")}`,
    description: "A fixture description that is comfortably longer than seventy characters for tests.",
    body: "## Section\n\nSome text.",
    category: "kubernetes",
    tags: ["kubernetes"],
    contentType: "tutorial",
    status: "published",
    publishedAt: new Date("2026-01-10T00:00:00Z"),
    authorId: "admin",
    ...over,
  });
  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    await db.insert(schema.post).values([
      post("key-guide", { cornerstone: true }),
      post("fresh-key-guide", { cornerstone: true, updatedAt: new Date("2026-10-01T00:00:00Z") }),
      post("old-ordinary", {}),
      post("draft-key-guide", { cornerstone: true, status: "draft" }),
    ]);
  });
  afterEach(() => setDbForTests(undefined));
  const reminders = async () => (await listRecommendations({ status: "all", category: "cornerstone_stale" })).rows;

  it("appears in Recommendations, is refreshed not duplicated, and leaves once the article is updated", async () => {
    await generateRecommendations({ llm: false, now: NOW });
    let rows = await reminders();
    expect(rows.map((r) => r.articleTitle)).toEqual(["Fixture article key guide"]);
    expect(rows[0]!.reviewStatus).toBe("pending");
    await generateRecommendations({ llm: false, now: NOW });
    expect(await reminders()).toHaveLength(1);
    // A substantive update: the reminder no longer applies and is removed (nobody had reviewed it).
    await db.update(schema.post).set({ updatedAt: new Date("2026-10-20T00:00:00Z") }).where(eq(schema.post.slug, "key-guide"));
    const r = await generateRecommendations({ llm: false, now: NOW });
    expect(r.retired).toBe(1);
    expect(await reminders()).toEqual([]);
    // 180 days later it is due again, as a new reminder.
    await generateRecommendations({ llm: false, now: new Date("2027-04-20T00:00:00Z") });
    rows = await reminders();
    expect(rows.map((x) => x.articleTitle).sort()).toEqual(["Fixture article fresh key guide", "Fixture article key guide"]);
  });

  it("keeps a reminder someone reviewed, and one an SEO draft acts on", async () => {
    await generateRecommendations({ llm: false, now: NOW });
    const [rec] = await reminders();
    await updateRecommendation(rec!.id, { reviewStatus: "approved" }, "admin@example.com");
    await db.update(schema.post).set({ cornerstone: false }).where(eq(schema.post.slug, "key-guide"));
    await generateRecommendations({ llm: false, now: NOW });
    expect((await reminders()).map((r) => r.reviewStatus)).toEqual(["approved"]);

    await db.update(schema.post).set({ cornerstone: true, updatedAt: new Date("2026-03-01T00:00:00Z") }).where(eq(schema.post.slug, "key-guide"));
    await generateRecommendations({ llm: false, now: NOW });
    const pending = (await reminders()).find((r) => r.reviewStatus === "pending")!;
    const [post] = rowsOf<{ id: string }>(await db.execute(sql`select id from post where slug = 'key-guide'`));
    await db.execute(sql`insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, recommendation_ids) values (${post!.id}, 'blog', 'ready_for_review', 1, '{}'::jsonb, ${`{${pending.id}}`}::uuid[])`);
    await db.update(schema.post).set({ updatedAt: new Date("2026-10-20T00:00:00Z") }).where(eq(schema.post.slug, "key-guide"));
    await generateRecommendations({ llm: false, now: NOW });
    expect((await reminders()).map((r) => r.id)).toContain(pending.id);
  });

  it("is listed in the briefing, its email text and its CSV; not when reminders are off", async () => {
    const r = await buildReport("weekly", NOW);
    expect(r.cornerstoneStaleDays).toBe(180);
    expect(r.staleCornerstones).toEqual([{ id: expect.any(String), title: "Fixture article key guide", page: "https://jithendar.com/blog/key-guide", lastUpdated: "2026-01-10", days: 290 }]);
    expect(reportText(r, "https://jithendar.com/admin/reports/x")).toContain("Cornerstone articles to refresh (no substantive update for 180+ days):\n  - Fixture article key guide: last updated 2026-01-10 (290 days)");
    expect(reportCsv(r)).toContain("cornerstone_stale,Fixture article key guide,290,2026-01-10,https://jithendar.com/blog/key-guide");
    await saveSeoSettings({ ...settingsInput(), thresholds: { ...settingsInput().thresholds, cornerstoneStaleDays: 0 } }, "admin");
    const off = await buildReport("weekly", NOW);
    expect(off.staleCornerstones).toEqual([]);
    expect(reportText(off, "x")).not.toContain("Cornerstone");
  });
});
