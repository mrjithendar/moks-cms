import { asc, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { broadcastInvalidate } from "@/lib/cache-bus";
import { paginate, invalidateContent, type Article } from "@/lib/content";
import { pinActive, pinnedFirst } from "@/lib/content/pins";
import { rowToForm } from "@/lib/post-form";
import { ConflictError, createPost, duplicatePost, PostError, updatePost, type Actor } from "@/lib/posts";
import { listRevisions } from "@/lib/revisions";
import { defaultConfig, normalizeConfig, validateConfig } from "@/lib/site-config/schema";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

// --- Pure listing order -------------------------------------------------------------------------------------------

const NOW = new Date("2026-12-03T12:00:00Z");

/** n articles, newest first (a-01 is the newest), one hour apart. */
function articles(n: number): Article[] {
  return Array.from({ length: n }, (_, i) => {
    const slug = `a-${String(i + 1).padStart(2, "0")}`;
    const publishedAt = new Date(NOW.getTime() - (i + 1) * 3_600_000).toISOString();
    return { collection: "blog", slug, path: `/blog/${slug}`, frontmatter: { publishedAt } as Article["frontmatter"], body: "", file: "test" };
  });
}

function pin(list: Article[], slug: string, at: string, until?: string) {
  const a = list.find((x) => x.slug === slug)!;
  a.pin = { at, ...(until ? { until } : {}) };
}

const slugs = (list: { slug: string }[]) => list.map((a) => a.slug);

describe("pinActive (D-128)", () => {
  it("is in force while pinned and before its end, compared as UTC instants", () => {
    expect(pinActive(null, null, NOW)).toBe(false);
    expect(pinActive("2026-12-01T00:00:00Z", null, NOW)).toBe(true);
    expect(pinActive("2026-12-01T00:00:00Z", "2026-12-04T00:00:00Z", NOW)).toBe(true);
    // 17:30 in India is 12:00 UTC: the end has been reached, so the pin no longer counts.
    expect(pinActive("2026-12-01T00:00:00Z", "2026-12-03T17:30:00+05:30", NOW)).toBe(false);
    expect(pinActive("2026-12-01T00:00:00Z", "2026-12-03T17:31:00+05:30", NOW)).toBe(true);
    expect(pinActive(new Date("2026-12-01T00:00:00Z"), new Date("2026-12-02T00:00:00Z"), NOW)).toBe(false);
  });
});

describe("pinnedFirst (D-128)", () => {
  it("puts pinned posts first, most recently pinned first, then the rest in date order", () => {
    const list = articles(6);
    pin(list, "a-05", "2026-11-01T00:00:00Z");
    pin(list, "a-03", "2026-11-20T00:00:00Z");
    const out = pinnedFirst(list, null, NOW);
    expect(slugs(out)).toEqual(["a-03", "a-05", "a-01", "a-02", "a-04", "a-06"]);
    expect(out.filter((a) => a.pinned).map((a) => a.slug)).toEqual(["a-03", "a-05"]);
    // Copies: the cached articles are never changed.
    expect(list.some((a) => a.pinned)).toBe(false);
  });

  it("treats an expired pin as not pinned, without anything clearing it", () => {
    const list = articles(4);
    pin(list, "a-04", "2026-11-01T00:00:00Z", "2026-12-03T11:59:59Z");
    expect(slugs(pinnedFirst(list, null, NOW))).toEqual(["a-01", "a-02", "a-03", "a-04"]);
    expect(slugs(pinnedFirst(list, null, new Date("2026-12-03T11:00:00Z")))).toEqual(["a-04", "a-01", "a-02", "a-03"]);
  });

  it("caps the pinned slots: empty = all, 0 = none, the rest stay in their date position", () => {
    const list = articles(6);
    pin(list, "a-06", "2026-11-03T00:00:00Z");
    pin(list, "a-04", "2026-11-02T00:00:00Z");
    pin(list, "a-02", "2026-11-01T00:00:00Z");
    expect(slugs(pinnedFirst(list, null, NOW))).toEqual(["a-06", "a-04", "a-02", "a-01", "a-03", "a-05"]);
    expect(slugs(pinnedFirst(list, 1, NOW))).toEqual(["a-06", "a-01", "a-02", "a-03", "a-04", "a-05"]);
    expect(pinnedFirst(list, 1, NOW).filter((a) => a.pinned).map((a) => a.slug)).toEqual(["a-06"]);
    expect(slugs(pinnedFirst(list, 0, NOW))).toEqual(slugs(list));
  });

  it("keeps pagination stable: pinned posts from page 3 lead page 1 and no post appears twice", () => {
    const list = articles(30); // 12 per page: three pages
    pin(list, "a-27", "2026-11-02T00:00:00Z");
    pin(list, "a-29", "2026-11-01T00:00:00Z");
    expect(paginate(list, 3, 12)!.items.map((a) => a.slug)).toContain("a-27");
    const ordered = pinnedFirst(list, null, NOW);
    const pages = [1, 2, 3].map((n) => paginate(ordered, n, 12)!);
    expect(pages.map((p) => p.totalPages)).toEqual([3, 3, 3]);
    expect(pages.map((p) => p.items.length)).toEqual([12, 12, 6]);
    expect(slugs(pages[0]!.items).slice(0, 3)).toEqual(["a-27", "a-29", "a-01"]);
    // Page 1 ends one post earlier than it did; page 2 starts exactly there.
    expect(pages[0]!.items.at(-1)!.slug).toBe("a-10");
    expect(pages[1]!.items[0]!.slug).toBe("a-11");
    const all = pages.flatMap((p) => slugs(p.items));
    expect(new Set(all).size).toBe(30);
    expect([...all].sort()).toEqual([...slugs(list)].sort());
    expect(slugs(pages[2]!.items)).not.toContain("a-27");
    expect(slugs(pages[2]!.items)).toEqual(["a-23", "a-24", "a-25", "a-26", "a-28", "a-30"]);
  });
});

// --- Appearance setting -------------------------------------------------------------------------------------------

describe("Appearance → Blog & articles → Pinned posts", () => {
  it("starts with no limit and no label, and older stored configs get the same", () => {
    expect(defaultConfig().blog.listing.maxPinned).toBeNull();
    expect(defaultConfig().blog.listing.showPinnedLabel).toBe(false);
    const stored = normalizeConfig({ blog: { listing: { layout: "list", pageSize: 9 } } }).config.blog.listing;
    expect(stored).toMatchObject({ layout: "list", pageSize: 9, maxPinned: null, showPinnedLabel: false });
  });

  it("accepts empty or a whole number from 0, nothing else", () => {
    const withMax = (maxPinned: unknown) => {
      const c = structuredClone(defaultConfig()) as unknown as { blog: { listing: Record<string, unknown> } };
      c.blog.listing.maxPinned = maxPinned;
      return validateConfig(c).ok;
    };
    expect([null, 0, 3, 40].map(withMax)).toEqual([true, true, true, true]);
    expect([-1, 1.5, "3"].map(withMax)).toEqual([false, false, false]);
  });

  it("labels only the cards a listing moved to the top, and only when the label is on", async () => {
    const { ArticleCard } = await import("@/components/ArticleList");
    const [a] = articles(1);
    const article = { ...a!, frontmatter: { ...a!.frontmatter, title: "A pinned article title", description: "d", category: "kubernetes", contentType: "tutorial", tags: [] } } as unknown as Article;
    const display = { ...defaultConfig().blog.listing, coverAspect: "none" as const };
    const html = (art: Article, showPinnedLabel: boolean) => renderToStaticMarkup(<ArticleCard article={art} cats={new Map()} display={{ ...display, showPinnedLabel }} />);
    expect(html({ ...article, pinned: true }, true)).toContain(">Pinned<");
    expect(html({ ...article, pinned: true }, false)).not.toContain(">Pinned<");
    // A pinned post past the cap is listed by date: pinnedFirst did not mark it, so it has no label.
    expect(html({ ...article, pin: { at: NOW.toISOString() } }, true)).not.toContain(">Pinned<");
  });
});

// --- Database: save path, listings, feeds and sitemaps ------------------------------------------------------------

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };

const base = {
  collection: "blog",
  description: "A description that is comfortably longer than fifty characters for the schema.",
  body: "## Hello\n\nBody text.",
  category: "kubernetes",
  tags: ["GitOps"],
  contentType: "tutorial",
};

let db: Db;
beforeEach(async () => {
  vi.stubEnv("CONTENT_DIR", "");
  delete process.env.CONTENT_DIR;
  db = await freshDb();
  for (const [id, role] of [["admin", "admin"], ["author", "author"]] as const) {
    await db.insert(schema.user).values({ id, name: id, email: `${id}@example.com`, role });
  }
  await db.insert(schema.authorProfile).values([
    { userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" },
    { userId: "author", slug: "writer", displayName: "Writer" },
  ]);
  invalidateContent();
});
afterEach(() => {
  vi.unstubAllEnvs();
  setDbForTests(undefined);
  invalidateContent();
  broadcastInvalidate("settings");
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

describe("pinning through the normal save path", () => {
  async function published(actor: Actor, slug: string, extra: Record<string, unknown> = {}) {
    return createPost(actor, { ...base, slug, title: `Published post ${slug}`, status: "published", publishedAt: hoursAgo(5).toISOString(), ...extra });
  }

  it("lets an admin pin and unpin; keeping a pin keeps its time; each save is a revision", async () => {
    const post = await published(admin, "pin-me");
    const pinned = await updatePost(admin, post.id, { pinned: true }, { baseVersion: post.version });
    expect(pinned.pinnedAt).toBeInstanceOf(Date);
    expect(pinned.pinnedUntil).toBeNull();
    // A later save of the editor's value (pin unchanged) never moves the post up.
    const again = await updatePost(admin, post.id, { ...rowToForm(pinned), title: "Published post pin-me, edited" }, { baseVersion: pinned.version });
    expect(again.pinnedAt!.getTime()).toBe(pinned.pinnedAt!.getTime());
    const unpinned = await updatePost(admin, post.id, { pinned: false }, { baseVersion: again.version });
    expect(unpinned.pinnedAt).toBeNull();
    const revisions = await listRevisions("post", post.id);
    expect(revisions.length).toBeGreaterThanOrEqual(4);
    // The version check applies to pins as to every other field.
    await expect(updatePost(admin, post.id, { pinned: true }, { baseVersion: pinned.version })).rejects.toBeInstanceOf(ConflictError);
    const audit = await db.select().from(schema.auditLog).where(eq(schema.auditLog.target, post.id)).orderBy(asc(schema.auditLog.createdAt));
    expect(audit.map((a) => (a.detail as { pin?: string } | null)?.pin).filter(Boolean)).toEqual(["pinned", "unpinned"]);
  });

  it("sets and checks the end of a pin, and never lets an ended pin block a save", async () => {
    const post = await published(admin, "pin-until");
    const until = new Date(Date.now() + 86_400_000);
    const pinned = await updatePost(admin, post.id, { pinned: true, pinnedUntil: until.toISOString() });
    expect(Math.floor(pinned.pinnedUntil!.getTime() / 1000)).toBe(Math.floor(until.getTime() / 1000));
    await expect(updatePost(admin, post.id, { pinnedUntil: hoursAgo(1).toISOString() })).rejects.toMatchObject({ status: 400, issues: [expect.stringMatching(/^pinnedUntil:/)] });
    // The pin ends (simulated in the database): ordinary saves still work, by an admin or the author's editor.
    await db.update(schema.post).set({ pinnedUntil: hoursAgo(1) }).where(eq(schema.post.id, post.id));
    const [ended] = await db.select().from(schema.post).where(eq(schema.post.id, post.id));
    const saved = await updatePost(admin, post.id, { ...rowToForm(ended!), title: "Published post pin-until, edited" });
    expect(saved.pinnedUntil!.getTime()).toBe(ended!.pinnedUntil!.getTime());
    // Renewing an ended pin pins it again from now (pinned order: most recently pinned first).
    const renewed = await updatePost(admin, post.id, { pinnedUntil: null });
    expect(renewed.pinnedUntil).toBeNull();
    expect(renewed.pinnedAt!.getTime()).toBeGreaterThan(ended!.pinnedAt!.getTime());
    expect(pinActive(renewed.pinnedAt, renewed.pinnedUntil)).toBe(true);
  });

  it("lets only admins change a pin; authors save their pinned posts with the pin untouched", async () => {
    const mine = await published(author, "authors-post");
    await expect(updatePost(author, mine.id, { pinned: true })).rejects.toMatchObject({ status: 403 });
    await expect(createPost(author, { ...base, slug: "authors-new", title: "An author's pinned new post", pinned: true })).rejects.toBeInstanceOf(PostError);
    const pinned = await updatePost(admin, mine.id, { pinned: true, pinnedUntil: new Date(Date.now() + 3_600_000).toISOString() });
    // The author's editor sends the pin back unchanged (to the second): allowed, and nothing about the pin moves.
    const saved = await updatePost(author, mine.id, { ...rowToForm(pinned), title: "The author edited the pinned post" }, { baseVersion: pinned.version });
    expect(saved.pinnedAt!.getTime()).toBe(pinned.pinnedAt!.getTime());
    expect(saved.pinnedUntil!.getTime()).toBe(pinned.pinnedUntil!.getTime());
    await expect(updatePost(author, mine.id, { pinned: false })).rejects.toMatchObject({ status: 403 });
    await expect(updatePost(author, mine.id, { pinnedUntil: null })).rejects.toMatchObject({ status: 403 });
    // Saves that do not mention the pin (bulk actions, AI drafts, the API) keep it.
    expect((await updatePost(author, mine.id, { title: "Another title the author chose" })).pinnedAt).not.toBeNull();
  });

  it("does not copy a pin to a duplicate, and maps the pin into and out of the editor's value", async () => {
    const post = await published(admin, "pinned-original", { pinned: true });
    expect(post.pinnedAt).not.toBeNull();
    const copy = await duplicatePost(admin, post.id);
    expect(copy.pinnedAt).toBeNull();
    expect(copy.pinnedUntil).toBeNull();
    const form = rowToForm(post);
    expect(form.pinned).toBe(true);
    expect(form.pinnedUntil).toBeNull();
    // Revisions store the row as JSON (dates as strings, snake case from older payloads).
    expect(rowToForm({ pinned_at: "2026-12-01T00:00:00Z", pinned_until: "2026-12-10T00:00:00Z" })).toMatchObject({ pinned: true, pinnedUntil: "2026-12-10T05:30:00+05:30" });
    expect(rowToForm({}).pinned).toBe(false);
  });

  it("queues a Cloudflare purge of the listings when the pin of a live post changes", async () => {
    const post = await published(admin, "purge-on-pin");
    const g = globalThis as unknown as { __cdnPurge?: { posts: { slug: string }[] } };
    g.__cdnPurge?.posts.splice(0);
    await updatePost(admin, post.id, { pinned: true });
    expect(g.__cdnPurge?.posts.map((p) => p.slug)).toContain("purge-on-pin");
    g.__cdnPurge?.posts.splice(0);
  });
});

describe("listings, feeds and sitemaps with pinned posts", () => {
  /** 30 blog posts (b-01 newest) and 3 news stories from the last hours, all in one category. */
  async function seed() {
    await db.insert(schema.post).values([
      ...Array.from({ length: 30 }, (_, i) => {
        const slug = `b-${String(i + 1).padStart(2, "0")}`;
        return { ...base, slug, title: `Blog post number ${slug}`, status: "published", publishedAt: hoursAgo(10 + i), authorId: "admin" };
      }),
      ...[1, 2, 3].map((i) => ({
        ...base,
        collection: "news",
        contentType: "news",
        slug: `n-${i}`,
        title: `News story number ${i} for the test`,
        sources: [{ title: "Source", url: "https://example.com/source", publisher: "Example" }],
        status: "published",
        publishedAt: hoursAgo(i),
        authorId: "admin",
      })),
    ]);
    invalidateContent();
  }

  async function pinRows(pins: { slug: string; at: Date; until?: Date }[]) {
    for (const p of pins) await db.update(schema.post).set({ pinnedAt: p.at, pinnedUntil: p.until ?? null }).where(eq(schema.post.slug, p.slug));
    invalidateContent();
  }

  async function outputs() {
    const [{ GET: feed }, { GET: newsFeed }, { GET: categoryFeed }, { GET: newsSitemap }, { GET: llms }, { buildSitemap }, { getPublishedContent }] = await Promise.all([
      import("@/app/feed.xml/route"),
      import("@/app/news/feed.xml/route"),
      import("@/app/category/[category]/feed.xml/route"),
      import("@/app/news-sitemap.xml/route"),
      import("@/app/llms.txt/route"),
      import("@/lib/seo/sitemap"),
      import("@/lib/content"),
    ]);
    return {
      feed: await (await feed()).text(),
      newsFeed: await (await newsFeed()).text(),
      categoryFeed: await (await categoryFeed(new Request("https://jithendar.com/category/kubernetes/feed.xml"), { params: Promise.resolve({ category: "kubernetes" }) })).text(),
      newsSitemap: await (await newsSitemap()).text(),
      llms: await (await llms()).text(),
      sitemap: (await buildSitemap()).map((e) => e.url),
      published: slugs(await getPublishedContent({ preview: false })),
    };
  }

  it("leads the collection and category listings, page 1, with posts that were on page 3", async () => {
    await seed();
    await pinRows([
      { slug: "b-29", at: hoursAgo(2) },
      { slug: "b-27", at: hoursAgo(1) },
      { slug: "b-05", at: hoursAgo(3), until: hoursAgo(0.5) }, // ended: listed by date
    ]);
    const { collectionListing, categoryListing } = await import("@/lib/pages/listings");
    for (const listing of [await collectionListing("blog"), await categoryListing("kubernetes")]) {
      const blogOnly = listing.articles.filter((a) => a.collection === "blog");
      const pages = [1, 2, 3].map((n) => paginate(blogOnly, n, listing.pageSize)!);
      expect(listing.pageSize).toBe(12);
      expect(slugs(pages[0]!.items).slice(0, 3)).toEqual(["b-27", "b-29", "b-01"]);
      const all = pages.flatMap((p) => slugs(p.items));
      expect(all).toHaveLength(30);
      expect(new Set(all).size).toBe(30);
      expect(slugs(pages[2]!.items)).not.toContain("b-27");
      expect(slugs(pages[2]!.items)).not.toContain("b-29");
      expect(all.indexOf("b-05")).toBe(6); // its date position, after the two pinned posts
    }
    // The category's "Start here" row is computed from date order, not from the pinned order.
    const category = await categoryListing("kubernetes");
    expect(category.articles.slice(0, 2).every((a) => a.pinned)).toBe(true);
    expect((category.featured ?? []).some((a) => a.pinned)).toBe(false);
  });

  it("leads the homepage lists, per section, within the configured cap", async () => {
    await seed();
    await pinRows([
      { slug: "b-29", at: hoursAgo(2) },
      { slug: "b-27", at: hoursAgo(1) },
    ]);
    const { homeListing, collectionListing } = await import("@/lib/pages/listings");
    expect(slugs(await homeListing(["blog", "news"], null)).slice(0, 4)).toEqual(["b-27", "b-29", "n-1", "n-2"]);
    expect(slugs(await homeListing(["news"], null)).slice(0, 2)).toEqual(["n-1", "n-2"]);
    expect(slugs(await homeListing(["blog", "news"], 1)).slice(0, 3)).toEqual(["b-27", "n-1", "n-2"]);
    expect(slugs(await homeListing(["blog", "news"], 0)).slice(0, 2)).toEqual(["n-1", "n-2"]);

    // The published Appearance setting caps the collection and category listings.
    await db.insert(schema.siteConfig).values({ key: "published", config: { blog: { listing: { maxPinned: 1, showPinnedLabel: true } } }, schemaVersion: 1, version: 1 });
    broadcastInvalidate("settings");
    const capped = await collectionListing("blog");
    expect(slugs(capped.articles).slice(0, 3)).toEqual(["b-27", "b-01", "b-02"]);
    expect(slugs(capped.articles).indexOf("b-29")).toBe(28);
    expect(new Set(slugs(capped.articles)).size).toBe(30);
  });

  it("keeps feeds, the sitemaps and llms.txt in date order", async () => {
    await seed();
    const before = await outputs();
    expect(before.newsSitemap).toContain("/news/n-3");
    await pinRows([
      { slug: "b-30", at: hoursAgo(2) },
      { slug: "b-18", at: hoursAgo(1) },
      { slug: "n-3", at: hoursAgo(1) },
    ]);
    const { collectionListing } = await import("@/lib/pages/listings");
    expect(slugs((await collectionListing("blog")).articles)[0]).toBe("b-18"); // the pins are in force
    const after = await outputs();
    expect(after).toEqual(before);
    // And that order is the date order: newest first, the pinned posts in their own place.
    const links = (xml: string) => [...xml.matchAll(/<item>[\s\S]*?<link>([^<]+)<\/link>/g)].map((m) => m[1]!.replace(/^.*\//, ""));
    expect(after.published.slice(0, 5)).toEqual(["n-1", "n-2", "n-3", "b-01", "b-02"]);
    expect(links(after.feed)).toEqual(after.published.slice(0, links(after.feed).length));
    expect(links(after.categoryFeed)).toEqual(after.published.slice(0, links(after.categoryFeed).length));
    expect(links(after.newsFeed)).toEqual(["n-1", "n-2", "n-3"]);
    expect(after.llms.indexOf("/blog/b-18")).toBeGreaterThan(after.llms.indexOf("/blog/b-17"));
  });
});
