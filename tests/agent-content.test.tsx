import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import type { Actor } from "@/lib/posts";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Content for AI agents (D-125, owner plan P5): Markdown versions of articles (`.md` and `Accept: text/markdown`),
 * /llms-full.txt and Content-Signal lines in robots.txt; one switch each, all off by default. What may be served is one
 * rule (agentAccess): published, indexable, self-canonical articles; a members-only article only up to its preview.
 */

vi.mock("server-only", () => ({}));
let host = "jithendar.com";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/site-config/maintenance", async (orig) => ({
  ...(await orig<typeof import("@/lib/site-config/maintenance")>()),
  maintenanceState: async () => ({ enabled: false, message: "", retryAfterMinutes: 30 }),
}));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

const { agentAccess } = await import("@/lib/seo/agent-access");
const { articleAddress, prefersMarkdown } = await import("@/lib/seo/agent-request");
const { toAgentMarkdown } = await import("@/lib/seo/markdown");
const { byteLength, llmsFullPages, truncateEntry } = await import("@/lib/seo/llms-full");
const { agentContentSettings, effectiveAgentContent, saveAgentContentSettings, LLMS_FULL_MIN_BYTES } = await import("@/lib/seo/agent-settings");
const { AI_CRAWLERS, aiCrawlerPolicy, mergeAiCrawlerPolicy } = await import("@/lib/seo/ai-crawlers");
const { buildRobotsTxt, ROBOTS_SITEMAPS } = await import("@/lib/seo/robots");
const { CONTENT_SIGNALS_POLICY } = await import("@/lib/seo/content-signals");
const { parseRobots, robotsAllows } = await import("@/lib/seo-intel/crawler");
const { invalidateContent } = await import("@/lib/content");
const { recordRedirect, resetRedirectRules } = await import("@/lib/redirects");
const { broadcastInvalidate } = await import("@/lib/cache-bus");
const { proxy } = await import("@/proxy");
const { GET: markdownRoute } = await import("@/app/api/markdown/[collection]/[slug]/route");
const { GET: llmsFullRoute } = await import("@/app/llms-full.txt/route");
const { GET: llmsRoute } = await import("@/app/llms.txt/route");
const { GET: robotsRoute } = await import("@/app/robots.txt/route");

const ORIGIN = "https://jithendar.com";
const actor: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const ALL_ON = { markdown: true, llmsFull: true, llmsFullMaxBytes: "", contentSignals: true };
const ALL_OFF = { markdown: false, llmsFull: false, llmsFullMaxBytes: "", contentSignals: false };

/** Text only a signed-in member may read: it must never reach an agent. */
const SECRET = "MEMBERS-ONLY-SENTINEL";

const RICH_BODY = [
  "# Intro heading",
  "",
  "Read the [other post](/blog/other), jump to [the part](#part), or [this](javascript:alert(1)). Ratio 16:9 and key:value stay.",
  "",
  ':::callout{type="warning" title="Careful"}',
  "Do not run this in production.",
  ":::",
  "",
  '::button[Read the docs]{href="/docs"}',
  "",
  ':::figure{caption="A diagram"}',
  "![Alt text](/images/x.png)",
  ":::",
  "",
  ':::details{summary="More"}',
  "Hidden detail text.",
  ":::",
  "",
  "::toc",
  "",
  '<div class="raw">raw html block</div>',
  "",
  '```ts title="lib/x.ts" {2}',
  "const x = 1;",
  "```",
  "",
  "| a | b |",
  "|---|---|",
  "| 1 | 2 |",
  "",
  '::video{src="/media/00000000-0000-0000-0000-000000000000/clip.mp4" caption="Demo clip"}',
  "",
  '::embed{src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Conference talk"}',
  "",
  ':::quote{cite="Someone famous"}',
  "Quoted words.",
  ":::",
  "",
  ':::faq{title="Upgrade questions"}',
  "An introduction.",
  "",
  "### How long does it take?",
  "",
  "About **ten minutes**.",
  "",
  "### Can I skip a version?",
  "",
  "No.",
  ":::",
  "",
  ":::mystery",
  "Plain text of an unknown shortcode.",
  ":::",
].join("\n");

const MEMBERS_BODY = [
  "Opening paragraph everyone may read, long enough to be the preview on its own for this article.",
  "",
  "## Second part",
  "",
  `The members' part starts here: ${SECRET} one.`,
  "",
  `More members-only text ${SECRET} two, with a closing paragraph that is long enough to weigh more than the start.`,
  "",
  `And the last members-only paragraph ${SECRET} three, also long enough to carry most of the article's weight.`,
].join("\n");

let db: Db;

async function seed() {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "u1", name: "Writer", email: "w@example.com", role: "author" },
  ]);
  await db.insert(schema.authorProfile).values({ userId: "u1", slug: "writer", displayName: "Writer Person" });
  const base = { collection: "blog", description: "A description that is comfortably longer than fifty characters for the schema.", category: "kubernetes", contentType: "tutorial", authorId: "u1", status: "published", tags: ["GitOps"] };
  const day = (d: number) => new Date(Date.UTC(2026, 9, d, 3, 30));
  await db.insert(schema.post).values([
    { ...base, slug: "public-post", title: "A public article for agents", body: RICH_BODY, publishedAt: day(20), updatedAt: day(22), sources: [{ title: "The spec", url: "https://example.com/spec", publisher: "Example" }] },
    { ...base, slug: "members-post", title: "A members-only article here", body: MEMBERS_BODY, publishedAt: day(19), membersOnly: true, previewPercent: 10 },
    { ...base, slug: "long-post", title: "A very long article in pieces", body: Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ${"lorem ipsum dolor sit amet ".repeat(8)}`).join("\n\n"), publishedAt: day(18) },
    { ...base, slug: "hidden-post", title: "A noindex article not served", body: "NOINDEX-BODY", publishedAt: day(17), noindex: true },
    { ...base, slug: "syndicated-post", title: "Canonical points elsewhere", body: "SYNDICATED-BODY", publishedAt: day(16), canonicalUrl: "https://elsewhere.example/x" },
    { ...base, slug: "draft-post", title: "A draft that is not served", body: "DRAFT-BODY", status: "draft", publishedAt: null },
    { ...base, slug: "trashed-post", title: "A trashed post not served", body: "TRASHED-BODY", publishedAt: day(15), deletedAt: day(21) },
    { ...base, slug: "future-post", title: "Scheduled for the far future", body: "FUTURE-BODY", publishedAt: new Date("2099-01-01T00:00:00Z") },
  ]);
  invalidateContent();
  resetRedirectRules();
}

const request = (path: string, headers: Record<string, string> = {}) => new NextRequest(`${ORIGIN}${path}`, { headers: { host, ...headers } });
const params = (collection: string, slug: string) => ({ params: Promise.resolve({ collection, slug }) });
const md = (slug: string, variant = "file", collection = "blog") => markdownRoute(new Request(`${ORIGIN}/api/markdown/${collection}/${slug}`, { headers: { "x-markdown-variant": variant } }), params(collection, slug));
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";
const AGENT = "text/markdown, text/html;q=0.9, */*;q=0.8";

beforeEach(async () => {
  vi.stubEnv("CONTENT_DIR", "");
  delete process.env.CONTENT_DIR;
  host = "jithendar.com";
  await seed();
  broadcastInvalidate("integrations"); // settings cached from the previous test's database
});
afterEach(() => {
  vi.unstubAllEnvs();
  setDbForTests(undefined);
  invalidateContent();
  resetRedirectRules();
});

describe("requests", () => {
  it("knows article addresses and their .md versions, nothing else", () => {
    expect(articleAddress("/blog/my-post")).toEqual({ collection: "blog", slug: "my-post", md: false });
    expect(articleAddress("/news/a-b.md")).toEqual({ collection: "news", slug: "a-b", md: true });
    for (const p of ["/blog", "/blog/page", "/blog/page/2", "/category/x", "/blog/x/y", "/blog/X", "/blog/x.md/", "/about.md"]) expect(articleAddress(p), p).toBeNull();
  });

  it("gives Markdown only to requests that name text/markdown at least as high as HTML", () => {
    expect(prefersMarkdown(BROWSER)).toBe(false);
    expect(prefersMarkdown("*/*")).toBe(false);
    expect(prefersMarkdown(null)).toBe(false);
    expect(prefersMarkdown(AGENT)).toBe(true);
    expect(prefersMarkdown("text/markdown")).toBe(true);
    expect(prefersMarkdown("text/markdown, text/html, */*")).toBe(true);
    expect(prefersMarkdown("text/html, text/markdown;q=0.5")).toBe(false);
    expect(prefersMarkdown("text/markdown;q=0")).toBe(false);
    expect(prefersMarkdown("text/markdown;q=0.5, text/html;q=0.1, */*")).toBe(true); // text/html's own weight wins over */*
  });
});

describe("clean Markdown from the stored body", () => {
  const out = toAgentMarkdown(RICH_BODY, `${ORIGIN}/blog/public-post`);

  it("turns shortcodes into readable Markdown and strips what the page does not render", () => {
    expect(out).toContain("## Intro heading");
    expect(out).not.toMatch(/^# /m);
    expect(out).toContain("> **Warning: Careful**");
    expect(out).toContain("> Do not run this in production.");
    expect(out).toContain(`[Read the docs](${ORIGIN}/docs)`);
    expect(out).toContain(`![Alt text](${ORIGIN}/images/x.png)`);
    expect(out).toContain("_A diagram_");
    expect(out).toContain("**More**\n\nHidden detail text.");
    expect(out).toContain("```ts\nconst x = 1;\n```");
    expect(out).toContain("| a | b |");
    expect(out).toContain(`Video: [Demo clip](${ORIGIN}/media/00000000-0000-0000-0000-000000000000/clip.mp4)`);
    expect(out).toContain("Video: [Conference talk](https://www.youtube.com/watch?v=dQw4w9WgXcQ)");
    expect(out).toContain("> Quoted words.\n>\n> — Someone famous");
    expect(out).toContain("Plain text of an unknown shortcode.");
    expect(out).toContain("## Upgrade questions\n\nAn introduction.\n\n### How long does it take?\n\nAbout **ten minutes**.\n\n### Can I skip a version?\n\nNo.");
    expect(out).toContain("Ratio 16:9 and key:value stay.");
    for (const gone of [":::", "::toc", "<div", "raw html block", 'title="lib/x.ts"', "javascript:", "{2}"]) expect(out, gone).not.toContain(gone);
  });

  it("makes links absolute and keeps the text of a link it drops", () => {
    expect(out).toContain(`[other post](${ORIGIN}/blog/other)`);
    expect(out).toContain(`[the part](${ORIGIN}/blog/public-post#part)`);
    expect(out).toContain(", or this.");
  });
});

describe("what agents may read (agentAccess)", () => {
  it("serves published, indexable, self-canonical articles; a members-only one as a preview; nothing else", async () => {
    const { getPublishedContent } = await import("@/lib/content");
    const access = Object.fromEntries((await getPublishedContent({ preview: false })).map((a) => [a.slug, agentAccess(a)]));
    expect(access).toEqual({ "public-post": "full", "members-post": "preview", "long-post": "full", "hidden-post": null, "syndicated-post": null });
    const review = (await getPublishedContent({ preview: false }))[0]!;
    expect(agentAccess({ ...review, preview: true })).toBeNull();
  });
});

describe("with everything off (the default)", () => {
  it("is the site as before: no .md, no negotiation, no llms-full.txt, no Content-Signal, no links", async () => {
    expect(await effectiveAgentContent()).toEqual({ markdown: false, llmsFull: false, llmsFullMaxBytes: null, contentSignals: false });
    const file = await proxy(request("/blog/public-post.md"));
    expect(file.headers.get("x-middleware-rewrite")).toBeNull();
    const page = await proxy(request("/blog/public-post", { accept: AGENT }));
    expect(page.headers.get("x-middleware-rewrite")).toBeNull();
    expect(page.headers.get("vary")).toBeNull();
    expect((await md("public-post")).status).toBe(404);
    expect((await llmsFullRoute(new Request(`${ORIGIN}/llms-full.txt`))).status).toBe(404);
    const llms = await (await llmsRoute()).text();
    expect(llms).not.toContain(".md");
    expect(llms).not.toContain("llms-full.txt");
    vi.stubEnv("APP_ENV", "production");
    expect(await (await robotsRoute()).text()).not.toContain("Content-Signal");
    const { articleMetadata } = await import("@/lib/pages/article");
    expect((await articleMetadata("blog", { params: Promise.resolve({ slug: "public-post" }) })).alternates).toEqual({ canonical: `${ORIGIN}/blog/public-post` });
  });
});

describe("Markdown versions", () => {
  beforeEach(async () => {
    await saveAgentContentSettings(actor, { ...ALL_OFF, markdown: true });
  });

  it("rewrites .md and Markdown-preferring requests to the Markdown route, and marks the article URL Vary: Accept", async () => {
    const file = await proxy(request("/blog/public-post.md"));
    expect(file.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/api/markdown/blog/public-post`);
    expect(file.headers.get("x-middleware-request-x-markdown-variant")).toBe("file");

    const agent = await proxy(request("/blog/public-post", { accept: AGENT }));
    expect(agent.headers.get("x-middleware-rewrite")).toBe(`${ORIGIN}/api/markdown/blog/public-post`);
    expect(agent.headers.get("x-middleware-request-x-markdown-variant")).toBe("negotiated");

    const browser = await proxy(request("/blog/public-post", { accept: BROWSER }));
    expect(browser.headers.get("x-middleware-next")).toBe("1");
    expect(browser.headers.get("vary")).toBe("Accept");

    // An article agents may not read gets its HTML page, whatever the request asks for.
    for (const slug of ["hidden-post", "syndicated-post", "draft-post", "does-not-exist"]) {
      const res = await proxy(request(`/blog/${slug}`, { accept: AGENT }));
      expect(res.headers.get("x-middleware-rewrite"), slug).toBeNull();
      expect(res.headers.get("vary"), slug).toBe("Accept");
    }
    // Only the proxy may say a request is for the Markdown route: a client's header is removed.
    const direct = await proxy(request("/api/markdown/blog/public-post", { "x-markdown-variant": "file" }));
    // (Next deletes every request header the override list does not name.)
    expect(direct.headers.get("x-middleware-override-headers")!.split(",")).not.toContain("x-markdown-variant");
    expect(direct.headers.get("x-middleware-request-x-markdown-variant")).toBeNull();
    // Other addresses and methods are not looked at.
    expect((await proxy(request("/blog", { accept: AGENT }))).headers.get("vary")).toBeNull();
    expect((await proxy(new NextRequest(`${ORIGIN}/blog/public-post`, { method: "POST", headers: { host, accept: AGENT } }))).headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("serves the .md version with front matter, the clean body, a canonical link and noindex", async () => {
    const res = await md("public-post");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("link")).toBe(`<${ORIGIN}/blog/public-post>; rel="canonical"`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300");
    expect(res.headers.get("vary")).toBeNull();
    expect(res.headers.get("content-signal")).toBeNull(); // Content-Signal lines are off
    const body = await res.text();
    expect(body.startsWith('---\ntitle: "A public article for agents"\n')).toBe(true);
    for (const line of [`url: "${ORIGIN}/blog/public-post"`, 'author: "Writer Person"', `author_url: "${ORIGIN}/authors/writer"`, 'published: "2026-10-20', 'updated: "2026-10-22', 'category: "Kubernetes & Cloud Native"', 'tags: ["gitops"]']) {
      expect(body, line).toContain(line);
    }
    expect(body).toContain("---\n\n# A public article for agents\n\n## Intro heading");
    expect(body).toContain(`## Sources\n\n1. [The spec](https://example.com/spec) — Example`);
    expect(body).not.toContain("access:");
  });

  it("answers the negotiated request at the article's URL privately, with Vary: Accept and no noindex", async () => {
    const res = await md("public-post", "negotiated");
    expect(res.status).toBe(200);
    expect(res.headers.get("vary")).toBe("Accept");
    expect(res.headers.get("cache-control")).toBe("private, max-age=300");
    expect(res.headers.get("x-robots-tag")).toBeNull();
    expect(await res.text()).toContain("# A public article for agents");
  });

  it("gives a members-only article's preview only, never the members' part", async () => {
    const res = await md("members-post");
    const body = await res.text();
    expect(res.status).toBe(200);
    expect(body).toContain("Opening paragraph everyone may read");
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("Second part");
    expect(body).toContain('access: "members-only preview"');
    expect(body).toContain(`_Members only: this is the free preview. The rest of the article is for signed-in readers at <${ORIGIN}/blog/members-post>._`);
    expect(await (await md("members-post", "negotiated")).text()).not.toContain(SECRET);
  });

  it("never serves noindex, externally canonical, draft, trashed, future or unknown posts, nor the route opened directly", async () => {
    for (const slug of ["hidden-post", "syndicated-post", "draft-post", "trashed-post", "future-post", "nope"]) {
      const res = await md(slug);
      expect(res.status, slug).toBe(404);
      const text = await res.text();
      for (const leak of ["NOINDEX-BODY", "SYNDICATED-BODY", "DRAFT-BODY", "TRASHED-BODY", "FUTURE-BODY"]) expect(text).not.toContain(leak);
    }
    const direct = await markdownRoute(new Request(`${ORIGIN}/api/markdown/blog/public-post`), params("blog", "public-post"));
    expect(direct.status).toBe(404);
    expect((await md("public-post", "file", "pages")).status).toBe(404);
  });

  it("sends a renamed post's old .md address to the new one", async () => {
    await recordRedirect("/blog/old-name", "/blog/public-post", db);
    const res = await md("old-name");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${ORIGIN}/blog/public-post.md`);
  });

  it("links the .md from the article's head and from llms.txt", async () => {
    const { articleMetadata } = await import("@/lib/pages/article");
    const meta = await articleMetadata("blog", { params: Promise.resolve({ slug: "public-post" }) });
    expect(meta.alternates).toEqual({ canonical: `${ORIGIN}/blog/public-post`, types: { "text/markdown": `${ORIGIN}/blog/public-post.md` } });
    const hidden = await articleMetadata("blog", { params: Promise.resolve({ slug: "hidden-post" }) });
    expect(hidden.alternates).toEqual({ canonical: `${ORIGIN}/blog/hidden-post` });
    const llms = await (await llmsRoute()).text();
    expect(llms).toContain(`- [A public article for agents](${ORIGIN}/blog/public-post): A description that is comfortably longer than fifty characters for the schema. ([Markdown](${ORIGIN}/blog/public-post.md))`);
    expect(llms).toContain("Accept: text/markdown");
    expect(llms).not.toContain("hidden-post");
    expect(llms).not.toContain("llms-full.txt");
  });
});

describe("/llms-full.txt", () => {
  const page = async (q = "") => llmsFullRoute(new Request(`${ORIGIN}/llms-full.txt${q}`));

  it("holds the full text of every article agents may read, members-only ones as their preview, in one file without a cap", async () => {
    await saveAgentContentSettings(actor, { ...ALL_OFF, llmsFull: true });
    const res = await page();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("link")).toBeNull();
    const body = await res.text();
    expect(body).toMatch(/^# .+\n\n> .+\n\nThe full text of the 3 articles on this site that AI agents may read/);
    expect(body).toContain(`Index: ${ORIGIN}/llms.txt`);
    // Newest first.
    const order = ["A public article for agents", "A members-only article here", "A very long article in pieces"].map((t) => body.indexOf(`\n# ${t}\n`));
    expect(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]!))).toBe(true);
    expect(body).toContain(`\n# A public article for agents\n\nURL: ${ORIGIN}/blog/public-post\nAuthor: Writer Person\nPublished: 2026-10-20T09:00:00+05:30\nUpdated: 2026-10-22T09:00:00+05:30\nCategory: Kubernetes & Cloud Native\n\n> A description`);
    expect(body).toContain("> Do not run this in production.");
    expect(body).toContain("Paragraph 39 lorem");
    expect(body).not.toContain(SECRET);
    for (const leak of ["NOINDEX-BODY", "SYNDICATED-BODY", "DRAFT-BODY", "TRASHED-BODY", "FUTURE-BODY"]) expect(body).not.toContain(leak);
    expect((await page("?page=2")).status).toBe(404);
    expect((await page("?page=abc")).status).toBe(404);
    expect(await (await llmsRoute()).text()).toContain(`The full text of these articles, in Markdown, newest first: ${ORIGIN}/llms-full.txt.`);
  });

  it("pages by bytes with ?page=N when a page size is set: no page over it, every article once, next and previous linked", async () => {
    const cap = 1500;
    await saveAgentContentSettings(actor, { ...ALL_OFF, llmsFull: true, llmsFullMaxBytes: String(cap) });
    const pages: string[] = [];
    const links: (string | null)[] = [];
    for (let n = 1; ; n++) {
      const res = await page(n === 1 ? "" : `?page=${n}`);
      if (res.status === 404) break;
      const body = await res.text();
      expect(byteLength(body), `page ${n}`).toBeLessThanOrEqual(cap);
      pages.push(body);
      links.push(res.headers.get("link"));
    }
    expect(pages.length).toBeGreaterThan(2);
    expect(links[0]).toBe(`<${ORIGIN}/llms-full.txt?page=2>; rel="next"`);
    expect(links[1]).toBe(`<${ORIGIN}/llms-full.txt>; rel="prev", <${ORIGIN}/llms-full.txt?page=3>; rel="next"`);
    expect(links.at(-1)).toBe(`<${ORIGIN}/llms-full.txt?page=${pages.length - 1}>; rel="prev"`);
    expect(pages[0]).toContain(`Page 1 of ${pages.length}. Next page: ${ORIGIN}/llms-full.txt?page=2`);
    expect(pages.at(-1)).toContain(`Page ${pages.length} of ${pages.length}.\n`);
    const all = pages.join("\n");
    for (const t of ["A public article for agents", "A members-only article here", "A very long article in pieces"]) expect(all.split(`\n# ${t}\n`).length - 1, t).toBe(1);
    // The long article alone is over a page: cut at a paragraph, with a link to all of it.
    expect(all).toContain(`_Cut to fit this page. The whole article: ${ORIGIN}/blog/long-post_`);
    expect(all).not.toContain("Paragraph 39 lorem");
    expect(all).not.toContain(SECRET);
  });

  it("cuts an entry at a paragraph and closes an open code fence", () => {
    const entry = `# T\n\nFirst paragraph.\n\n\`\`\`ts\n${"const a = 1;\n\n".repeat(50)}\`\`\`\n\nLast.\n`;
    const cut = truncateEntry(entry, 300, "https://x/y");
    expect(byteLength(cut)).toBeLessThanOrEqual(300);
    expect(cut).toContain("First paragraph.");
    expect(cut.match(/```/g)!.length % 2).toBe(0);
    expect(cut.endsWith("_Cut to fit this page. The whole article: https://x/y_\n")).toBe(true);
    // Multi-byte text never splits a character.
    const pagesOf = llmsFullPages({ siteName: "S", description: "D", fileUrl: "https://x/llms-full.txt", indexUrl: "https://x/llms.txt", entries: [{ url: "https://x/a", text: `# A\n\n${"é😀 ".repeat(800)}\n` }], maxBytes: 1024 });
    expect(pagesOf).toHaveLength(1);
    expect(byteLength(pagesOf[0]!)).toBeLessThanOrEqual(1024);
    expect(pagesOf[0]).not.toContain("�");
  });
});

describe("Content-Signal lines (contentsignals.org)", () => {
  const build = (o: { policy?: ReturnType<typeof aiCrawlerPolicy>; extraRules?: string; contentSignals?: boolean } = {}) =>
    buildRobotsTxt({ indexable: true, origin: ORIGIN, policy: o.policy ?? { search: "allow", training: "allow" }, extraRules: o.extraRules ?? "", contentSignals: o.contentSignals });

  it("off: robots.txt is byte for byte the file without them", () => {
    const before = ["User-agent: *", "Allow: /", "Disallow: /api/", "", "# AI crawlers: answer engines allowed, model training allowed.", ...AI_CRAWLERS.flatMap((c) => [`User-agent: ${c.token}`, "Allow: /", "Disallow: /api/", ""]), ...ROBOTS_SITEMAPS.map((p) => `Sitemap: ${ORIGIN}${p}`), ""].join("\n");
    expect(build()).toBe(before);
    expect(build({ contentSignals: false })).toBe(before);
  });

  it("on: the policy text first, then one line per group that may crawl, mapped from the AI crawler policy", () => {
    const policy = mergeAiCrawlerPolicy(aiCrawlerPolicy({}), { training: "block", overrides: { GPTBot: "allow", "Claude-User": "block" } });
    const txt = build({ policy, extraRules: "User-agent: AhrefsBot\nCrawl-delay: 10", contentSignals: true });
    expect(txt.startsWith(`${CONTENT_SIGNALS_POLICY.join("\n")}\nUser-agent: *\nContent-Signal: ai-train=no, search=yes, ai-input=yes\nAllow: /\n`)).toBe(true);
    const group = (token: string) => new RegExp(`User-agent: ${token}\\n((?:.+\\n)*)`).exec(txt)![1]!;
    expect(group("OAI-SearchBot")).toMatch(/^Content-Signal: ai-train=no, search=yes, ai-input=yes\nAllow: \//);
    expect(group("GPTBot")).toMatch(/^Content-Signal: ai-train=yes, search=yes, ai-input=yes\nAllow: \//); // the exception
    expect(group("ClaudeBot")).toBe("Disallow: /\n"); // blocked: no line
    expect(group("Claude-User")).toBe("Disallow: /\n");
    expect(group("AhrefsBot")).toMatch(/^Content-Signal: ai-train=no, search=yes, ai-input=yes\nAllow: \//);
    // Crawlers read the same rules as without the lines.
    const [a, b] = [parseRobots(txt), parseRobots(build({ policy, extraRules: "User-agent: AhrefsBot\nCrawl-delay: 10" }))];
    for (const agent of ["googlebot", "gptbot", "claudebot", "claude-user", "oai-searchbot", "ahrefsbot"]) for (const p of ["/", "/blog/x", "/api/x"]) expect(robotsAllows(a, p, agent)).toBe(robotsAllows(b, p, agent));
    // search follows whether the group may crawl at all.
    expect(build({ extraRules: "User-agent: *\nDisallow: /", contentSignals: true })).toContain("User-agent: *\nContent-Signal: ai-train=yes, search=no, ai-input=yes\nDisallow: /");
    expect(build({ policy: { search: "block", training: "block" }, contentSignals: true })).toContain("User-agent: *\nContent-Signal: ai-train=no, search=yes, ai-input=no\n");
  });

  it("is served, shown in the robots.txt preview and sent as a header on Markdown, once switched on", async () => {
    vi.stubEnv("APP_ENV", "production");
    await saveAgentContentSettings(actor, ALL_ON);
    const served = await (await robotsRoute()).text();
    expect(served).toContain("Content-Signal: ai-train=yes, search=yes, ai-input=yes");
    expect(served.startsWith("# As a condition of accessing this website")).toBe(true);
    const { default: RobotsSection } = await import("@/app/admin/settings/sections/robots");
    const html = renderToStaticMarkup(await RobotsSection());
    const pre = /<pre data-testid="robots-preview"[^>]*>([\s\S]*?)<\/pre>/.exec(html)![1]!;
    const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
    expect(unescape(pre)).toBe(served);
    expect((await md("public-post")).headers.get("content-signal")).toBe("ai-train=yes, search=yes, ai-input=yes");
    expect((await llmsFullRoute(new Request(`${ORIGIN}/llms-full.txt`))).headers.get("content-signal")).toBe("ai-train=yes, search=yes, ai-input=yes");
  });
});

describe("the settings", () => {
  it("are admin-only, validate the page size, and apply at once", async () => {
    await expect(saveAgentContentSettings({ ...actor, role: "author" }, ALL_ON)).rejects.toMatchObject({ status: 403 });
    for (const bad of ["12", "abc", "1.5", "-2048", String(LLMS_FULL_MIN_BYTES - 1)]) {
      await expect(saveAgentContentSettings(actor, { ...ALL_ON, llmsFullMaxBytes: bad }), bad).rejects.toMatchObject({ status: 400, issues: [expect.stringMatching(/^llms-full.txt page size/)] });
    }
    expect(await saveAgentContentSettings(actor, { ...ALL_ON, llmsFullMaxBytes: " 500,000 " })).toEqual({ markdown: true, llmsFull: true, llmsFullMaxBytes: 500000, contentSignals: true });
    expect(await effectiveAgentContent()).toMatchObject({ markdown: true, llmsFullMaxBytes: 500000 });
    expect(await saveAgentContentSettings(actor, { ...ALL_OFF, llmsFullMaxBytes: "" })).toEqual({ markdown: false, llmsFull: false, llmsFullMaxBytes: null, contentSignals: false });
    expect(await agentContentSettings()).toEqual({ markdown: false, llmsFull: false, llmsFullMaxBytes: null, contentSignals: false });
    const audits = await db.select().from(schema.auditLog);
    expect(audits.filter((a) => a.action === "seo.agent_content")).toHaveLength(2);
  });

  it("purges Cloudflare's copies of what changed", async () => {
    const { flushCdnPurge } = await import("@/lib/cdn-purge");
    await flushCdnPurge();
    vi.stubEnv("CLOUDFLARE_ZONE_ID", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-token-secret-value-0123456789");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ success: true, errors: [], result: { id: "x" } }), { status: 200 }));
    try {
      await saveAgentContentSettings(actor, { ...ALL_OFF, contentSignals: true, llmsFull: true });
      await flushCdnPurge();
      expect(fetchSpy.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)))).toEqual([{ files: [`${ORIGIN}/robots.txt`, `${ORIGIN}/llms-full.txt`, `${ORIGIN}/llms.txt`] }]);
      fetchSpy.mockClear();
      await saveAgentContentSettings(actor, { ...ALL_OFF, contentSignals: true, llmsFull: true, markdown: true });
      await flushCdnPurge();
      expect(fetchSpy.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)))).toEqual([{ purge_everything: true }]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("are drawn in Settings → Search & SEO, after Robots.txt & AI crawlers, through the form's action", async () => {
    const { SETTINGS_SECTIONS, settingsHref } = await import("@/lib/settings-areas");
    const seo = SETTINGS_SECTIONS.filter((s) => s.category === "seo").map((s) => s.id);
    expect(seo.indexOf("ai-content")).toBe(seo.indexOf("robots") + 1);
    expect(settingsHref("ai-content")).toBe("/admin/settings/seo?section=ai-content");
    const { default: Section } = await import("@/app/admin/settings/sections/ai-content");
    const html = renderToStaticMarkup(await Section());
    for (const text of ["Markdown versions of articles", "llms-full.txt page size (bytes)", "Content-Signal lines in robots.txt", `${ORIGIN.replace("https://", "")}`]) expect(html).toContain(text);
    expect(html).toContain('href="https://jithendar.com/blog/public-post.md"');
    const { saveAiContentAction } = await import("@/app/admin/settings/sections/ai-content-actions");
    const form = new FormData();
    form.set("markdown", "true");
    form.set("llmsFullMaxBytes", "4096");
    expect(await saveAiContentAction({}, form)).toMatchObject({ ok: expect.stringMatching(/^Saved/) });
    expect(await agentContentSettings()).toEqual({ markdown: true, llmsFull: false, llmsFullMaxBytes: 4096, contentSignals: false });
    form.set("llmsFullMaxBytes", "10");
    expect(await saveAiContentAction({}, form)).toMatchObject({ error: "Some values are not valid." });
  });
});
