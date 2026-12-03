import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests } from "@/db";
import { invalidateContent } from "@/lib/content";
import { groupSitemap, htmlSitemap, htmlSitemapPaths } from "@/lib/seo/html-sitemap";
import { buildSitemap, type SitemapEntry } from "@/lib/seo/sitemap";
import { defaultConfig } from "@/lib/site-config/schema";
import { defaultCategories } from "@/config/taxonomy";
import { freshDb } from "./db-helpers";
import { NOW } from "./helpers";

vi.mock("server-only", () => ({}));

const ORIGIN = "https://jithendar.com";

/** Both sitemaps as sets of site paths. */
async function both(build = buildSitemap, html = htmlSitemap) {
  const xml = (await build(NOW)).map((e) => e.url.slice(ORIGIN.length) || "/");
  const page = htmlSitemapPaths(await html(NOW));
  return { xml: new Set(xml), html: new Set(page), xmlList: xml, htmlList: page };
}

/** Fresh copies of the sitemap modules that read `config` as the published Appearance configuration. */
async function withConfig(mutate: (c: ReturnType<typeof defaultConfig>) => void) {
  vi.resetModules();
  const config = defaultConfig();
  mutate(config);
  vi.doMock("@/lib/site-config/store", async (orig) => ({ ...(await orig<object>()), getPublishedConfig: async () => ({ config }) }));
  const { buildSitemap: build } = await import("@/lib/seo/sitemap");
  const { htmlSitemap: html } = await import("@/lib/seo/html-sitemap");
  return { build, html };
}

// Every test has its own database (default configuration), so nothing falls back to a local PGlite in .data/.
beforeEach(async () => {
  await freshDb();
});

afterEach(() => {
  setDbForTests(undefined);
  invalidateContent();
  vi.doUnmock("@/lib/site-config/store");
  vi.doUnmock("@/lib/site-config");
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the readers' sitemap and sitemap.xml list the same URLs", () => {
  it("file content (fixtures): the same set, nothing duplicated", async () => {
    const { xml, html, xmlList, htmlList } = await both();
    expect(html).toEqual(xml);
    expect(htmlList).toHaveLength(html.size);
    expect(xmlList).toHaveLength(xml.size);
    // Drafts, review, future, archived and externally canonical items are in neither.
    for (const slug of ["draft-post", "review-news", "future-post", "archived-post", "syndicated-post"]) {
      expect([...html].some((p) => p.endsWith(`/${slug}`)), slug).toBe(false);
    }
    expect(html).toContain("/blog/published-tutorial");
  });

  it("with the footer link and the public manual on: sitemap.xml also lists /sitemap, the page never links to itself", async () => {
    const { build, html: page } = await withConfig((c) => {
      c.footer.showSitemap = true;
      c.general.features.publicGuide = true;
      c.hireMe.enabled = true;
    });
    const { xml, html } = await both(build, page);
    expect(xml).toContain("/sitemap");
    expect(html).not.toContain("/sitemap");
    expect(new Set([...html, "/sitemap"])).toEqual(xml);
    expect(html).toContain("/hire-me");
    expect(html).toContain("/user-manual");
    expect(html).toContain("/user-manual/posts");
  });

  it("with the footer link off (the default): neither lists /sitemap", async () => {
    expect(defaultConfig().footer.showSitemap).toBe(false);
    const { xml, html } = await both();
    expect(xml).not.toContain("/sitemap");
    expect(html).toEqual(xml);
  });
});

describe("Postgres content: noindex, trashed and other hidden items are left out of both", () => {
  async function seed() {
    vi.stubEnv("CONTENT_DIR", "");
    delete process.env.CONTENT_DIR;
    const db = await freshDb();
    await db.insert(schema.user).values({ id: "u1", name: "Writer", email: "w@example.com", role: "author" });
    await db.insert(schema.authorProfile).values({ userId: "u1", slug: "writer", displayName: "Writer", sameAs: [] });
    const base = {
      collection: "blog",
      description: "A description that is comfortably longer than fifty characters for the schema.",
      category: "kubernetes",
      contentType: "tutorial",
      authorId: "u1",
      body: "## Hello\n\nBody",
      status: "published",
    };
    const day = (d: number) => new Date(`2026-10-${String(d).padStart(2, "0")}T03:30:00Z`);
    await db.insert(schema.post).values([
      { ...base, slug: "listed-one", title: "Listed one", publishedAt: day(10) },
      { ...base, slug: "listed-two", title: "Listed two", publishedAt: day(11) },
      { ...base, slug: "members-post", title: "Members only post", publishedAt: day(12), membersOnly: true },
      { ...base, slug: "noindex-post", title: "Noindex post", publishedAt: day(13), noindex: true },
      { ...base, slug: "trashed-post", title: "Trashed post", publishedAt: day(14), deletedAt: day(20) },
      { ...base, slug: "syndicated-post", title: "Syndicated post", publishedAt: day(15), canonicalUrl: "https://dev.to/writer/syndicated-post" },
      { ...base, slug: "draft-post", title: "Draft post", status: "draft" },
      { ...base, collection: "news", category: "aws-cloud", contentType: "news", slug: "one-story", title: "One news story", publishedAt: day(16), sources: [{ title: "Source", url: "https://example.com/source", publisher: "Example" }] },
    ]);
    const page = { description: "A description that is comfortably longer than fifty characters for pages.", body: "Hi" };
    await db.insert(schema.page).values([
      { ...page, slug: "about", title: "About" },
      { ...page, slug: "hidden-page", title: "Hidden page", noindex: true },
      { ...page, slug: "old-page", title: "Old page", deletedAt: day(20) },
    ]);
    invalidateContent();
  }

  it("lists the same URLs, members-only included, noindex / trashed / external canonical / drafts excluded", async () => {
    await seed();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { xml, html } = await both();
    expect(html).toEqual(xml);
    for (const path of ["/", "/blog", "/news", "/category/kubernetes", "/authors/writer", "/about", "/blog/listed-one", "/blog/listed-two", "/blog/members-post", "/news/one-story"]) {
      expect(xml, path).toContain(path);
    }
    for (const path of ["/blog/noindex-post", "/blog/trashed-post", "/blog/syndicated-post", "/blog/draft-post", "/hidden-page", "/old-page", "/category/aws-cloud"]) {
      expect(xml, path).not.toContain(path);
      expect(html, path).not.toContain(path);
    }
  });

  it("groups articles by section and topic; a thin topic is a plain heading", async () => {
    await seed();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const map = await htmlSitemap(NOW);
    expect(map.sections.map((s) => [s.collection, s.path])).toEqual([["blog", "/blog"], ["news", "/news"]]);
    const [blog, news] = map.sections;
    expect(blog!.groups).toEqual([
      {
        category: "kubernetes",
        label: "Kubernetes & Cloud Native",
        path: "/category/kubernetes",
        articles: [
          { path: "/blog/members-post", title: "Members only post", date: expect.any(String) },
          { path: "/blog/listed-two", title: "Listed two", date: expect.any(String) },
          { path: "/blog/listed-one", title: "Listed one", date: expect.any(String) },
        ],
      },
    ]);
    expect(news!.groups).toEqual([{ category: "aws-cloud", label: "AWS & Cloud", path: null, articles: [{ path: "/news/one-story", title: "One news story", date: expect.any(String) }] }]);
    // Home, the pages by title, then Hire me (on by default).
    expect(map.pages.map((p) => p.path)).toEqual(["/", "/about", "/hire-me"]);
    expect(map.topics.map((p) => p.path)).toEqual(["/category/kubernetes"]);
    expect(map.authors).toEqual([{ path: "/authors/writer", title: "Writer" }]);
  });
});

describe("groupSitemap", () => {
  const e = (kind: SitemapEntry["kind"], path: string, extra: Partial<SitemapEntry> = {}): SitemapEntry => ({ kind, path, title: path, ...extra });

  it("orders topics as the categories are ordered, unknown categories last, and pages by title", () => {
    const map = groupSitemap(
      [
        e("home", "/", { title: "Home" }),
        e("page", "/terms", { title: "Terms" }),
        e("page", "/about", { title: "About" }),
        e("html-sitemap", "/sitemap"),
        e("article", "/blog/a", { collection: "blog", category: "zz-removed", publishedAt: "2026-10-01T00:00:00+05:30" }),
        e("article", "/blog/b", { collection: "blog", category: "cybersecurity" }),
        e("article", "/blog/c", { collection: "blog", category: "ai-engineering" }),
      ],
      defaultCategories,
    );
    expect(map.pages.map((p) => p.path)).toEqual(["/", "/about", "/terms"]);
    expect(map.sections).toHaveLength(1);
    // No listing entry for the section: its heading is not a link.
    expect(map.sections[0]!.path).toBeNull();
    expect(map.sections[0]!.label).toBe("Articles");
    expect(map.sections[0]!.groups.map((g) => g.category)).toEqual(["ai-engineering", "cybersecurity", "zz-removed"]);
    expect(map.sections[0]!.groups[2]!.label).toBe("zz-removed");
    expect(map.sections[0]!.groups[2]!.articles).toEqual([{ path: "/blog/a", title: "/blog/a", date: "2026-10-01T00:00:00+05:30" }]);
    expect(htmlSitemapPaths(map)).not.toContain("/sitemap");
  });
});

describe("/sitemap page", () => {
  it("has a canonical URL, BreadcrumbList JSON-LD, is indexable and links every entry", async () => {
    const mod = await import("@/app/sitemap/page");
    const meta = await mod.generateMetadata();
    expect(meta.alternates?.canonical).toBe(`${ORIGIN}/sitemap`);
    expect(meta.robots).toBeUndefined();
    expect(String(meta.description).length).toBeGreaterThanOrEqual(70);
    expect(String(meta.description).length).toBeLessThanOrEqual(160);
    const html = renderToStaticMarkup(await mod.default());
    expect(html).toContain('"@type":"BreadcrumbList"');
    expect(html).toContain(`"item":"${ORIGIN}/sitemap"`);
    expect(html).toContain("<h1");
    for (const path of htmlSitemapPaths(await htmlSitemap())) expect(html, path).toContain(`href="${path}"`);
    expect(html).not.toContain('href="/sitemap"');
  });
});

describe("footer link (Appearance → Footer → Sitemap link)", () => {
  async function footer(showSitemap: boolean) {
    vi.resetModules();
    const config = defaultConfig();
    config.footer.showSitemap = showSitemap;
    vi.doMock("@/lib/site-config", () => ({ getSiteConfig: async () => ({ config, preview: false }) }));
    const { SiteFooter } = await import("@/components/SiteFooter");
    return renderToStaticMarkup(await SiteFooter());
  }

  it("links to /sitemap only while switched on", async () => {
    expect(await footer(false)).not.toContain('href="/sitemap"');
    const on = await footer(true);
    expect(on).toContain('href="/sitemap"');
    expect(on).toContain('href="/privacy-policy"'); // the policy links stay
  });
});

describe("/sitemap is an app route", () => {
  it("cannot be taken by a page, is not a page for the admin bar, and is purged with the post lists", async () => {
    const { RESERVED_PAGE_SLUGS } = await import("@/lib/site-pages");
    expect(RESERVED_PAGE_SLUGS.has("sitemap")).toBe(true);
    const { barTarget } = await import("@/lib/admin-bar");
    expect(barTarget("/sitemap")).toEqual({ kind: "other" });
    const { relatedPostPaths } = await import("@/lib/cdn-purge");
    const counts = { collection: new Map(), category: new Map(), tag: new Map(), author: new Map() };
    expect(relatedPostPaths({ collection: "blog", slug: "a", category: "kubernetes", tags: [], authorId: "u1" }, counts, null)).toEqual(expect.arrayContaining(["/sitemap.xml", "/sitemap"]));
  });
});
