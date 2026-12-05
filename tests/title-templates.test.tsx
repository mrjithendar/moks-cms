import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import {
  displayTitle,
  renderTemplate,
  renderTitleTemplate,
  resolveDescription,
  resolveTitle,
  TEMPLATE_TYPES,
  validateTemplate,
  variablesFor,
  yearIn,
  type TemplateValues,
} from "@/lib/seo/title-templates";
import { defaultConfig, normalizeConfig, validateConfig, type SiteConfig } from "@/lib/site-config/schema";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

/**
 * Title and meta description templates (Admin → Appearance → SEO & integrations, D-126): the pure renderer and
 * validator, the Appearance validation, and every page type's metadata with and without templates.
 */

const base: TemplateValues = { title: "Deploying Next.js", site: "Jithendar.com", sep: "|", year: 2026 };

describe("rendering a template", () => {
  it("fills in every variable", () => {
    const v = { ...base, category: "Kubernetes", author: "Test Author", page: 3, description: "How it works." };
    expect(renderTemplate("{title} {sep} {category} {sep} {author} {sep} {page} {sep} {year} {sep} {site}", v)).toBe(
      "Deploying Next.js | Kubernetes | Test Author | Page 3 | 2026 | Jithendar.com",
    );
    expect(renderTemplate("{description} Written by {author}.", v)).toBe("How it works. Written by Test Author.");
    expect(renderTemplate("{title} {sep} {site}", { ...base, sep: "—" })).toBe("Deploying Next.js — Jithendar.com");
  });

  it("leaves out empty parts with one separator, so nothing dangles", () => {
    expect(renderTemplate("{title} {sep} {category} {sep} {site}", base)).toBe("Deploying Next.js | Jithendar.com");
    expect(renderTemplate("{title} {sep} {page} {sep} {site}", { ...base, page: 1 })).toBe("Deploying Next.js | Jithendar.com");
    expect(renderTemplate("{title} {sep} {page} {sep} {site}", { ...base, page: 2 })).toBe("Deploying Next.js | Page 2 | Jithendar.com");
    // Leading and trailing empty parts, literal separators, and the words of a part whose variables are all empty.
    expect(renderTemplate("{category}: {title}", base)).toBe("Deploying Next.js");
    expect(renderTemplate("{title} | {site} | {page}", base)).toBe("Deploying Next.js | Jithendar.com");
    expect(renderTemplate("{title}, by {author} - {site}", base)).toBe("Deploying Next.js - Jithendar.com");
    expect(renderTemplate("{title} {sep} {category} news {sep} {site}", base)).toBe("Deploying Next.js | Jithendar.com");
    expect(renderTemplate("{sep} {title} {sep}{sep} {site} {sep}", base)).toBe("Deploying Next.js | Jithendar.com");
    // Empty brackets go; a part with one filled variable stays; a hyphen inside a word is not a separator.
    expect(renderTemplate("{title} ({page})", base)).toBe("Deploying Next.js");
    expect(renderTemplate("{title} ({page})", { ...base, page: 4 })).toBe("Deploying Next.js (Page 4)");
    expect(renderTemplate("{title} on {site}-hosted pages", base)).toBe("Deploying Next.js on Jithendar.com-hosted pages");
    expect(renderTemplate("Search {sep} {site}", base)).toBe("Search | Jithendar.com");
  });

  it("keeps the site name only while the title fits 60 characters, and tells page 2 onwards apart", () => {
    const long = { ...base, title: "Python vs Go vs TypeScript: one service written three ways" };
    expect(renderTitleTemplate("{title} {sep} {site}", long)).toBe(long.title);
    expect(renderTitleTemplate("{title} {sep} {site}", base)).toBe("Deploying Next.js | Jithendar.com");
    expect(renderTitleTemplate("", base)).toBeNull();
    expect(renderTitleTemplate("{category}", base)).toBeNull();
    // Without {page}, page 2 gets "(page 2)" after the title; with it, {page} does the work.
    expect(renderTitleTemplate("{title} {sep} {site}", { ...base, page: 2 })).toBe("Deploying Next.js (page 2) | Jithendar.com");
    expect(renderTitleTemplate("{title} {sep} {page} {sep} {site}", { ...base, page: 2 })).toBe("Deploying Next.js | Page 2 | Jithendar.com");
  });

  it("lets the page's own SEO title and description win, and keeps today's title without a template", () => {
    const tpl = "{title} {sep} Guides {sep} {site}";
    expect(resolveTitle(tpl, base, "Own SEO title")).toEqual({ text: "Own SEO title", absolute: false });
    expect(resolveTitle(tpl, base)).toEqual({ text: "Deploying Next.js | Guides | Jithendar.com", absolute: true });
    expect(resolveTitle("", base)).toEqual({ text: "Deploying Next.js", absolute: false });
    expect(resolveTitle("", { ...base, page: 2 })).toEqual({ text: "Deploying Next.js (page 2)", absolute: false });
    const long = "Python vs Go vs TypeScript: one service written three ways";
    expect(resolveTitle("", { ...base, title: long })).toEqual({ text: long, absolute: true });
    expect(displayTitle(resolveTitle("", base), base)).toBe("Deploying Next.js | Jithendar.com");
    const v = { ...base, description: "The page's own description, long enough to be a description." };
    expect(resolveDescription("{description} By {site}.", v, "Own meta description")).toBe("Own meta description");
    expect(resolveDescription("{description} By {site}.", v)).toBe("The page's own description, long enough to be a description. By Jithendar.com.");
    expect(resolveDescription("", v)).toBe(v.description);
    expect(resolveDescription("{author}", v)).toBe(v.description); // renders to nothing: the page's own
  });

  it("uses the year of the editorial time zone", () => {
    const eve = new Date("2026-12-31T20:00:00Z");
    expect(yearIn("UTC", eve)).toBe("2026");
    expect(yearIn("Asia/Kolkata", eve)).toBe("2027");
    expect(yearIn("Not/AZone", eve)).toBe("2026");
  });
});

describe("validating a template", () => {
  it("accepts empty templates and the variables of each type", () => {
    for (const type of TEMPLATE_TYPES) {
      expect(validateTemplate("", type, "title")).toEqual([]);
      expect(validateTemplate("{title} {sep} {site} {year}", type, "title"), type).toEqual([]);
      expect(validateTemplate(variablesFor(type, "description").map((v) => `{${v}}`).join(" "), type, "description"), type).toEqual([]);
    }
    expect(validateTemplate("{category} {sep} {page} {sep} {site}", "category", "title")).toEqual([]);
    expect(validateTemplate("{author} {sep} {page}", "author", "title")).toEqual([]);
    expect(validateTemplate("Search {sep} {site}", "search", "title")).toEqual([]);
  });

  it("fails unknown variables, variables the type does not have, stray braces and titles without the page's own", () => {
    expect(validateTemplate("{title} {sep} {sitename}", "blog", "title")).toEqual([expect.stringContaining("Unknown variable {sitename}")]);
    expect(validateTemplate("{Title}", "blog", "title")[0]).toContain("Unknown variable {Title}");
    expect(validateTemplate("{title} {page}", "blog", "title")).toEqual([expect.stringContaining("{page} is not available for articles")]);
    expect(validateTemplate("{title} {category}", "pages", "title")[0]).toContain("{category} is not available for pages");
    expect(validateTemplate("{title} {description}", "blog", "title")[0]).toContain("{description} is not available");
    expect(validateTemplate("{title} {sep {site}", "blog", "title")).toEqual([expect.stringContaining("Use { and } only around a variable")]);
    expect(validateTemplate("{site} {sep} {category}", "blog", "title")).toEqual([expect.stringContaining("Include {title}")]);
    expect(validateTemplate("{site}", "category", "title")).toEqual([expect.stringContaining("Include {title} or {category}")]);
    // The message names what may be used instead.
    expect(validateTemplate("{foo}", "tag", "description")[0]).toBe("Unknown variable {foo}. Use {title}, {site}, {sep}, {year}, {page}, {description}.");
  });

  it("blocks publishing an invalid template in Appearance, at the field's path", () => {
    const c = defaultConfig();
    expect(c.seo.templates.blog).toEqual({ title: "", description: "" });
    c.seo.templates.category.title = "{category} {sep} {pagenumber}";
    c.seo.templates.blog.description = "{description} {page}";
    const r = validateConfig(c);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path).sort()).toEqual(["seo.templates.blog.description", "seo.templates.category.title"]);
    c.seo.templates.category.title = "{category} {sep} {page} {sep} {site}";
    c.seo.templates.blog.description = "{description} By {author}.";
    expect(validateConfig(c).ok).toBe(true);
    c.seo.templates.blog.title = "x".repeat(121);
    expect(validateConfig(c).ok).toBe(false);
  });

  it("fills empty templates into configurations saved before templates existed", () => {
    const old = defaultConfig() as unknown as { seo: Record<string, unknown> };
    old.seo = { titleSeparator: "·", homeTitle: "An older stored homepage title" };
    const { config, fallbacks } = normalizeConfig(old);
    expect(fallbacks).toEqual([]);
    expect(config.seo.titleSeparator).toBe("·");
    expect(Object.values(config.seo.templates).every((t) => t.title === "" && t.description === "")).toBe(true);
  });
});

describe("page metadata", () => {
  const admin = { id: "admin-1", role: "admin" as const, label: "admin@example.com" };
  let db: Db;

  beforeEach(async () => {
    db = await freshDb();
    await db.insert(schema.user).values({ id: admin.id, name: "Admin", email: admin.label, role: "admin" });
    (await import("@/lib/cache-bus")).broadcastInvalidate("settings");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setDbForTests(undefined);
  });

  async function publish(mutate: (c: SiteConfig) => void) {
    const { saveDraft, publishDraft } = await import("@/lib/site-config/store");
    const c = defaultConfig();
    mutate(c);
    const { version, issues } = await saveDraft(admin, c, 0);
    expect(issues).toEqual([]);
    await publishDraft(admin, version);
  }

  const slug = (s: string) => ({ params: Promise.resolve({ slug: s }) });

  async function allMetadata() {
    const { articleMetadata } = await import("@/lib/pages/article");
    const { listingMetadata } = await import("@/lib/pages/listing");
    const { authorListing, categoryListing, collectionListing, tagListing } = await import("@/lib/pages/listings");
    const search = await import("@/app/search/page");
    const pick = (m: { title?: unknown; description?: unknown }) => ({ title: m.title, description: m.description });
    const category = await categoryListing("devops-sre");
    const tag = await tagListing("gitops");
    const author = await authorListing("test-author");
    return {
      article: pick(await articleMetadata("blog", slug("published-tutorial"))),
      news: pick(await articleMetadata("news", slug("fresh-news"))),
      category: pick(await listingMetadata(category)),
      category2: pick(await listingMetadata(category, 2)),
      tag: pick(await listingMetadata(tag)),
      tag2: pick(await listingMetadata(tag, 2)),
      author: pick(await listingMetadata(author)),
      author2: pick(await listingMetadata(author, 2)),
      blog2: pick(await listingMetadata(await collectionListing("blog"), 2)),
      search: pick(await search.generateMetadata()),
    };
  }

  const tutorial = "Fixture tutorial that is published, updated later, and carries a featured image and corrections log.";
  const newsDescription = "Fixture news item published one hour before the fixed test clock, with characters that need XML escaping.";
  const authorDescription = "Articles, news analysis and engineering projects by Test Author, Platform Engineer, on AI engineering, cloud, Kubernetes and platform engineering.";
  const tagDescription = "Every article, news story and project on Jithendar.com tagged “gitops”, newest first — tutorials, analysis and hands-on notes on gitops from real AI, cloud and platform engineering work.";

  it("keeps every title and description as it was when no template is set", async () => {
    const m = await allMetadata();
    const { getCategoryMap } = await import("@/lib/categories");
    const intro = (await getCategoryMap()).get("devops-sre")!.intro;
    expect(m).toEqual({
      article: { title: "Published tutorial fixture for tests", description: tutorial },
      // 62 characters with " | Jithendar.com": the bare title, as before.
      news: { title: { absolute: "Kubernetes & AI: release <notes> for operators" }, description: newsDescription },
      category: { title: "DevOps, SRE & Platform Engineering", description: intro },
      // Page 2 onwards: its own title, as before.
      category2: { title: "DevOps, SRE & Platform Engineering (page 2)", description: intro },
      tag: { title: "#gitops", description: tagDescription },
      tag2: { title: "#gitops (page 2)", description: tagDescription },
      author: { title: "Test Author", description: authorDescription },
      author2: { title: "Test Author (page 2)", description: authorDescription },
      blog2: { title: { absolute: "AI, Cloud and Kubernetes Engineering Guides (page 2)" }, description: expect.stringContaining("Hands-on tutorials") },
      search: { title: "Search", description: "Search published articles, news and projects on Jithendar.com." },
    });
  });

  it("uses each type's templates as the whole title, with {page} on listings, and leaves other types alone", async () => {
    await publish((c) => {
      c.seo.titleSeparator = "·";
      c.seo.templates.blog = { title: "{title} {sep} {site}", description: "{description} By {author}." };
      c.seo.templates.category = { title: "{category} {sep} {page} {sep} {site}", description: "{category} articles on {site}. {page}" };
      c.seo.templates.tag = { title: "{title} {sep} {site}", description: "" };
      c.seo.templates.author = { title: "{author} {sep} {page} {sep} {site}", description: "" };
      c.seo.templates.search = { title: "Search {sep} {site}", description: "" };
    });
    const m = await allMetadata();
    // title.absolute: the root layout's "%s · Site" is not added again.
    expect(m.article).toEqual({ title: { absolute: "Published tutorial fixture for tests · Jithendar.com" }, description: `${tutorial} By Test Author.` });
    expect(m.category).toEqual({ title: { absolute: "DevOps, SRE & Platform Engineering · Jithendar.com" }, description: "DevOps, SRE & Platform Engineering articles on Jithendar.com." });
    expect(m.category2).toEqual({ title: { absolute: "DevOps, SRE & Platform Engineering · Page 2 · Jithendar.com" }, description: "DevOps, SRE & Platform Engineering articles on Jithendar.com. Page 2" });
    expect(m.tag.title).toEqual({ absolute: "#gitops · Jithendar.com" });
    expect(m.tag2.title).toEqual({ absolute: "#gitops (page 2) · Jithendar.com" }); // no {page}: still its own title
    expect(m.tag.description).toBe(tagDescription);
    expect(m.author.title).toEqual({ absolute: "Test Author · Jithendar.com" });
    expect(m.author2.title).toEqual({ absolute: "Test Author · Page 2 · Jithendar.com" });
    expect(m.search.title).toEqual({ absolute: "Search · Jithendar.com" });
    // No News template: News keeps the built-in title.
    expect(m.news).toEqual({ title: { absolute: "Kubernetes & AI: release <notes> for operators" }, description: newsDescription });
    expect(m.blog2.title).toEqual({ absolute: "AI, Cloud and Kubernetes Engineering Guides (page 2)" });
  });

  it("applies the Pages template to site pages", async () => {
    vi.stubEnv("CONTENT_DIR", `${process.cwd()}/tests/fixtures/site/content`);
    const page = await import("@/app/[page]/page");
    const params = { params: Promise.resolve({ page: "about" }) };
    const before = await page.generateMetadata(params);
    expect(before.title).toBe("About Jithendar.com");
    await publish((c) => {
      c.seo.templates.pages = { title: "{title} {sep} {site} {year}", description: "{title}: {description}" };
    });
    const after = await page.generateMetadata(params);
    expect(after.title).toEqual({ absolute: `About Jithendar.com | Jithendar.com ${yearIn("Asia/Kolkata")}` });
    expect(after.description).toBe(`About Jithendar.com: ${before.description}`);
    expect(after.openGraph?.title).toBe("About Jithendar.com"); // social cards keep the page's title
  });
});

describe("a post's own SEO title and meta description", () => {
  const actor = { id: "author", role: "author" as const, label: "a@example.com" };
  const admin = { id: "admin-1", role: "admin" as const, label: "admin@example.com" };

  beforeEach(async () => {
    vi.stubEnv("CONTENT_DIR", "");
    delete process.env.CONTENT_DIR;
    const db = await freshDb();
    await db.insert(schema.user).values([
      { id: actor.id, name: "Writer", email: actor.label, role: "author" },
      { id: admin.id, name: "Admin", email: admin.label, role: "admin" },
    ]);
    await db.insert(schema.authorProfile).values({ userId: actor.id, slug: "writer", displayName: "Writer" });
    (await import("@/lib/cache-bus")).broadcastInvalidate("settings");
    (await import("@/lib/content")).invalidateContent();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    setDbForTests(undefined);
  });

  it("win over the template; a post without them gets the template", async () => {
    const { createPost, publishPost } = await import("@/lib/posts");
    const { invalidateContent } = await import("@/lib/content");
    const { articleMetadata } = await import("@/lib/pages/article");
    const { saveDraft, publishDraft } = await import("@/lib/site-config/store");
    const post = (over: Record<string, unknown>) => ({
      collection: "blog",
      title: "A post about search engine compatibility",
      description: "A description that is comfortably longer than fifty characters for the schema.",
      body: "## Hello\n\nBody.",
      category: "kubernetes",
      contentType: "tutorial",
      status: "draft",
      ...over,
    });
    // Its own title and description: two live posts may not share them (lib/post-duplicates.ts).
    for (const p of [
      post({ slug: "own-seo", title: "The post with its own search title and description", description: "Another description, long enough for the schema, of the post with its own SEO fields.", seoTitle: "Search engine compatibility for Next.js", seoDescription: "How the site helps search engines crawl, render and understand its published articles." }),
      post({ slug: "templated" }),
    ]) {
      const created = await createPost(actor, p);
      await publishPost(actor, created.id, {});
    }
    invalidateContent();
    const c = defaultConfig();
    c.seo.templates.blog = { title: "{title} {sep} {category} {sep} {site}", description: "{description} Filed under {category}." };
    const { version } = await saveDraft(admin, c, 0);
    await publishDraft(admin, version);

    const own = await articleMetadata("blog", { params: Promise.resolve({ slug: "own-seo" }) });
    expect(own.title).toBe("Search engine compatibility for Next.js");
    expect(own.description).toBe("How the site helps search engines crawl, render and understand its published articles.");
    const templated = await articleMetadata("blog", { params: Promise.resolve({ slug: "templated" }) });
    // Past 60 characters with the site name: {site} is left out (as the root layout's suffix is without a template).
    expect(templated.title).toEqual({ absolute: "A post about search engine compatibility | Kubernetes & Cloud Native" });
    expect(templated.description).toBe("A description that is comfortably longer than fifty characters for the schema. Filed under Kubernetes & Cloud Native.");
    expect(templated.openGraph).toMatchObject({ title: "A post about search engine compatibility", description: templated.description });
  });
});

describe("Appearance → SEO & integrations → Title and description templates", () => {
  it("previews every type with its sample, page 2 of listings, and flags a failing template", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { EditorContext } = await import("@/app/admin/appearance/fields");
    const { TitleTemplatesPanel } = await import("@/app/admin/appearance/panels");
    const c = defaultConfig();
    c.seo.templates.category.title = "{category} {sep} {page} {sep} {site}";
    c.seo.templates.blog.title = "{title} {sep} {nope}";
    const sample = (title: string, extra = {}) => ({ url: "jithendar.com/x", title, description: "A sample description of the page.", ...extra });
    const ctx = {
      titleSamples: {
        blog: sample("Deploying Next.js", { category: "Kubernetes", author: "Test Author" }),
        news: sample("A news story"),
        projects: sample("A project"),
        pages: sample("About"),
        category: sample("Kubernetes", { category: "Kubernetes" }),
        tag: sample("#gitops"),
        author: sample("Test Author", { author: "Test Author" }),
        search: sample("Search"),
      },
    } as unknown as Parameters<typeof TitleTemplatesPanel>[0]["ctx"];
    const issues = (validateConfig(c) as { issues: { path: string; message: string }[] }).issues;
    const html = renderToStaticMarkup(
      <EditorContext.Provider value={{ draft: c, set: () => {}, issues }}>
        <TitleTemplatesPanel ctx={ctx} />
      </EditorContext.Provider>,
    );
    expect(html.match(/<details/g)).toHaveLength(TEMPLATE_TYPES.length);
    expect(html).toContain("Kubernetes | Jithendar.com"); // page 1: {page} left out with its separator
    expect(html).toContain("Kubernetes | Page 2 | Jithendar.com");
    expect(html).toContain("Test Author (page 2) | Jithendar.com"); // no template: as the site does today
    expect(html).toContain("Needs attention");
    expect(html).toContain("Unknown variable {nope}");
  });
});
