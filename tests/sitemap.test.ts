import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { siteConfigDir } from "@/config/site-files";
import { buildSitemap } from "@/lib/seo/sitemap";
import { NOW } from "./helpers";

vi.mock("server-only", () => ({}));

// CONTENT_DIR points at the fixtures (vitest.config.ts).
const urls = async () => (await buildSitemap(NOW)).map((e) => e.url);

describe("sitemap.xml", () => {
  it("lists canonical, published URLs as absolute https URLs on the production origin", async () => {
    expect(await urls()).toEqual(
      expect.arrayContaining([
        "https://jithendar.com",
        "https://jithendar.com/blog",
        "https://jithendar.com/news",
        "https://jithendar.com/projects",
        "https://jithendar.com/authors/test-author",
        "https://jithendar.com/news/fresh-news",
        "https://jithendar.com/news/stale-news",
        "https://jithendar.com/blog/published-tutorial",
        "https://jithendar.com/projects/sample-project",
      ]),
    );
    for (const url of await urls()) expect(url).toMatch(/^https:\/\/jithendar\.com(\/[a-z0-9/-]+)?$/);
  });

  it("omits drafts, review, future, archived and externally canonical items", async () => {
    for (const slug of ["draft-post", "review-news", "future-post", "archived-post", "syndicated-post"]) {
      expect((await urls()).some((u) => u.endsWith(`/${slug}`))).toBe(false);
    }
  });

  it("uses updatedAt for lastmod when present", async () => {
    const entry = (await buildSitemap(NOW)).find((e) => e.url.endsWith("/published-tutorial"));
    expect(entry?.lastModified).toBe("2026-10-22T10:00:00+05:30");
  });
});

describe("sitemap.xml: the public user manual", () => {
  it("is listed only while Public user manual is on", async () => {
    const { vi } = await import("vitest");
    const { defaultConfig } = await import("@/lib/site-config/schema");
    expect((await urls()).some((u) => u.endsWith("/user-manual"))).toBe(false); // default: off
    vi.resetModules();
    const config = defaultConfig();
    config.general.features.publicGuide = true;
    vi.doMock("@/lib/site-config/store", async (orig) => ({ ...(await orig<object>()), getPublishedConfig: async () => ({ config }) }));
    const { buildSitemap: build } = await import("@/lib/seo/sitemap");
    const listed = (await build(NOW)).map((e) => e.url);
    expect(listed).toContain("https://jithendar.com/user-manual");
    // One page per guide; a question's own page is noindex (the home page answers it in full) and is not listed.
    expect(listed).toContain("https://jithendar.com/user-manual/posts");
    expect(listed.some((u) => u.includes("/user-manual/faq-"))).toBe(false);
    expect(listed).not.toContain("https://jithendar.com/user-manual/print");
    vi.doUnmock("@/lib/site-config/store");
    vi.resetModules();
  });
});

describe("sitemap.xml: the home page", () => {
  it("lists the home page exactly as its canonical link names it", async () => {
    const { generateMetadata } = await import("@/app/page");
    const canonical = (await generateMetadata()).alternates?.canonical;
    expect(canonical).toBe("https://jithendar.com");
    expect((await urls())[0]).toBe(canonical);
  });
});

describe("sitemaps, feeds and llms.txt: URLs the site folder redirects or answers 410", () => {
  let dir: string | undefined;
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  /** A copy of the current site folder with these config/redirects.json and config/gone.json, read through SITE_CONFIG_DIR. */
  async function withSiteRules(redirects: { source: string; destination: string }[], gone: string[]) {
    const site = siteConfigDir();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sitemap-redirects-"));
    fs.cpSync(path.join(site, "config"), path.join(dir, "config"), { recursive: true });
    fs.copyFileSync(path.join(site, "site.json"), path.join(dir, "site.json"));
    fs.writeFileSync(path.join(dir, "config/redirects.json"), JSON.stringify(redirects));
    const fileGone = JSON.parse(fs.readFileSync(path.join(site, "config/gone.json"), "utf8")) as string[];
    fs.writeFileSync(path.join(dir, "config/gone.json"), JSON.stringify([...fileGone, ...gone]));
    vi.stubEnv("SITE_CONFIG_DIR", dir);
    vi.resetModules();
    return {
      ...(await import("@/lib/seo/sitemap")),
      ...(await import("@/lib/seo/news-sitemap")),
      ...(await import("@/lib/seo/feed")),
      ...(await import("@/lib/seo/llms")),
      ...(await import("@/lib/content")),
    };
  }

  const RULES = {
    // An exact source, and one written with a trailing slash (the proxy ignores trailing slashes).
    redirects: [
      { source: "/news/fresh-news", destination: "/news/stale-news" },
      { source: "/projects/sample-project/", destination: "/projects" },
    ],
    gone: ["/blog/published-tutorial"],
  };
  const LEFT_OUT = ["/news/fresh-news", "/projects/sample-project", "/blog/published-tutorial"];

  it("leaves them out of sitemap.xml (and its image entries) and the readers' sitemap; destinations stay listed", async () => {
    const m = await withSiteRules(RULES.redirects, RULES.gone);
    const xml = await m.buildSitemap(NOW);
    const listed = xml.map((e) => e.url);
    for (const p of LEFT_OUT) expect(listed).not.toContain(`https://jithendar.com${p}`);
    expect(listed).toEqual(expect.arrayContaining(["https://jithendar.com", "https://jithendar.com/news/stale-news", "https://jithendar.com/projects", "https://jithendar.com/blog"]));
    // published-tutorial carried the fixture's only cover image.
    expect(xml.some((e) => (e.images ?? []).length > 0)).toBe(false);
    const paths = (await m.sitemapEntries(NOW)).map((e) => e.path);
    for (const p of LEFT_OUT) expect(paths).not.toContain(p);
  });

  it("leaves them out of the news sitemap, the RSS feeds and llms.txt", async () => {
    const m = await withSiteRules(RULES.redirects, RULES.gone);
    const published = await m.getPublishedContent({ now: NOW });
    expect(published.map((a) => a.path)).toEqual(expect.arrayContaining(LEFT_OUT)); // still published: only the URL is answered elsewhere
    expect(m.newsSitemapEntries(published, NOW).map((a) => a.path)).not.toContain("/news/fresh-news");
    const rss = m.buildRss({ title: "T", description: "D", path: "/", selfPath: "/feed.xml", articles: published });
    const txt = m.buildLlmsTxt({ articles: published, mcpEnabled: false });
    for (const p of LEFT_OUT) {
      expect(rss).not.toContain(`https://jithendar.com${p}<`);
      expect(txt).not.toContain(`(https://jithendar.com${p})`);
    }
    expect(rss).toContain("<link>https://jithendar.com/news/stale-news</link>");
    expect(txt).toContain("(https://jithendar.com/news/stale-news)");
  });

  it("lists everything again once the rules are gone (the check reads the site folder, nothing else)", async () => {
    const m = await withSiteRules([], []);
    const listed = (await m.buildSitemap(NOW)).map((e) => e.url);
    for (const p of LEFT_OUT) expect(listed).toContain(`https://jithendar.com${p}`);
  });
});
