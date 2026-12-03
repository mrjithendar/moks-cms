import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { getPublishedContent, invalidateContent } from "@/lib/content";
import { auditArticle, type AuditInput } from "@/lib/seo-intel/audit-article";
import { issuesFor } from "@/lib/seo-intel/issue-details";
import { checkVideoSitemap, crawl } from "@/lib/seo-intel/technical";
import type { FetchResult } from "@/lib/seo-intel/crawler";
import { serializeJsonLd, videoObjectLd } from "@/lib/seo/jsonld";
import { buildRobotsTxt, ROBOTS_SITEMAPS } from "@/lib/seo/robots";
import { aiCrawlerPolicy } from "@/lib/seo/ai-crawlers";
import { articleVideos, buildVideoSitemap, isoDuration, parseVideoDuration, seoVideos, videoProblems, type VideoFacts } from "@/lib/seo/video";
import { freshDb } from "./db-helpers";
import { NOW } from "./helpers";

vi.mock("server-only", () => ({}));

const ORIGIN = "https://jithendar.com";
const VIDEO_ID = "11111111-1111-4111-8111-111111111111";
const POSTER_ID = "22222222-2222-4222-8222-222222222222";
const PRIVATE_ID = "33333333-3333-4333-8333-333333333333";
const VIDEO = `/media/${VIDEO_ID}/clip.mp4`;
const POSTER = `/media/${POSTER_ID}/still.jpg`;
const ARTICLE = { title: "Running Argo CD on k3s", description: "How the cluster deploys itself from Git, step by step.", publishedAt: "2026-10-20T09:00:00+05:30" };
const FACTS: VideoFacts = { media: new Map([[VIDEO_ID, "videos"], [POSTER_ID, "images"]]), durations: new Map() };

describe("durations", () => {
  it("reads ISO 8601 time durations of whole seconds, 1 s to 8 hours, and writes them back normalised", () => {
    expect(parseVideoDuration("PT1M30S")).toBe(90);
    expect(parseVideoDuration("PT90S")).toBe(90);
    expect(parseVideoDuration(" pt2h ")).toBe(7200);
    expect(parseVideoDuration("PT8H")).toBe(28_800);
    for (const bad of ["1:30", "90", "PT", "PT1.5S", "P1D", "PT8H1S", "PT0S", "", null, undefined]) expect(parseVideoDuration(bad), String(bad)).toBeNull();
    expect([90, 7200, 3661, 45, 600].map(isoDuration)).toEqual(["PT1M30S", "PT2H", "PT1H1M1S", "PT45S", "PT10M"]);
  });
});

describe("one extractor for every video an article shows", () => {
  const body = [
    "Intro paragraph.",
    "## Setting up",
    `::video{src="${VIDEO}" poster="${POSTER}" title="Install walkthrough" description="Installing Argo CD in two minutes." duration="PT2M"}`,
    "```md\n::video{src=\"/media/44444444-4444-4444-8444-444444444444/fake.mp4\"}\n```",
    "Inline :video{src=\"x\"} is text.",
    '::embed{src="https://www.youtube.com/watch?v=dQw4w9WgXcQ" title="Video" duration="1:30"}',
    "## Streaming",
    ':::details{summary="More"}\n::embed{src="https://customer-abc123def.cloudflarestream.com/0123456789abcdef0123456789abcdef/iframe?autoplay=true&loop=true&muted=true" caption="The loop"}\n:::',
    '::embed{src="https://player.mux.com/AbCdEfGhIjKl"}',
    '::embed{src="https://vimeo.com/123456789"}',
    '::embed{src="https://iframe.mediadelivery.net/embed/12345/0b3c2f4e-1111-4222-8333-444455556666"}',
    '::embed{src="https://example.com/not-a-player"}',
    '::video{src="https://evil.example/x.mp4"}',
  ].join("\n\n");

  it("finds ::video uploads and ::embed players as the renderer accepts them, in order, with their context", () => {
    const videos = articleVideos(body);
    expect(videos.map((v) => [v.directive, v.provider])).toEqual([
      ["video", "upload"],
      ["embed", "youtube"],
      ["embed", "cloudflare-stream"],
      ["embed", "mux"],
      ["embed", "vimeo"],
      ["embed", "bunny-stream"],
    ]);
    const [upload, youtube, stream, mux] = videos;
    expect(upload).toMatchObject({ src: VIDEO, mediaId: VIDEO_ID, poster: POSTER, title: "Install walkthrough", description: "Installing Argo CD in two minutes.", durationText: "PT2M", durationSeconds: 120, heading: "Setting up", line: 5 });
    expect(youtube).toMatchObject({ src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", providerThumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", durationText: "1:30", durationSeconds: null });
    // Playback switches are not part of the player's address.
    expect(stream).toMatchObject({ src: "https://customer-abc123def.cloudflarestream.com/0123456789abcdef0123456789abcdef/iframe", providerThumbnail: "https://customer-abc123def.cloudflarestream.com/0123456789abcdef0123456789abcdef/thumbnails/thumbnail.jpg", caption: "The loop", heading: "Streaming" });
    expect(mux!.providerThumbnail).toBe("https://image.mux.com/AbCdEfGhIjKl/thumbnail.jpg");
    expect(videos.slice(4).map((v) => v.providerThumbnail)).toEqual([null, null]);
  });

  it("reports videos with no thumbnail and durations it cannot read (what the content audit and the save use)", () => {
    const { noThumbnail, badDuration } = videoProblems(body);
    expect(noThumbnail.map((v) => v.provider)).toEqual(["vimeo", "bunny-stream"]);
    expect(badDuration.map((v) => [v.provider, v.durationText])).toEqual([["youtube", "1:30"]]);
  });

  it("names, describes and dates each video; skips those without a thumbnail or a playable file", () => {
    const { videos, skipped } = seoVideos(ARTICLE, articleVideos(body), FACTS);
    expect(videos.map((v) => v.name)).toEqual(["Install walkthrough", "Running Argo CD on k3s: Setting up", "The loop", "Running Argo CD on k3s: Streaming"]);
    expect(videos[0]).toEqual({
      name: "Install walkthrough",
      description: "Installing Argo CD in two minutes.",
      thumbnailUrl: `${ORIGIN}${POSTER}`,
      uploadDate: "2026-10-20T09:00:00+05:30",
      contentUrl: `${ORIGIN}${VIDEO}`,
      embedUrl: null,
      duration: "PT2M",
      durationSeconds: 120,
      durationSource: "directive",
      line: 5,
    });
    // The embed's generic "Video" title is not a name; the article's description stands in; an unreadable duration is left out.
    expect(videos[1]).toMatchObject({ description: ARTICLE.description, embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", contentUrl: null, duration: null, durationSeconds: null });
    expect(skipped.map((s) => [s.video.provider, s.reason])).toEqual([["vimeo", "no_thumbnail"], ["bunny-stream", "no_thumbnail"]]);
  });

  it("leaves out an upload the page cannot play, and a poster that is not a public image", () => {
    const md = `::video{src="/media/${PRIVATE_ID}/clip.mp4" poster="${POSTER}"}\n\n::video{src="${VIDEO}" poster="/media/${PRIVATE_ID}/still.jpg"}`;
    const { videos, skipped } = seoVideos(ARTICLE, articleVideos(md), FACTS);
    expect(videos).toEqual([]);
    expect(skipped.map((s) => s.reason)).toEqual(["unavailable", "no_thumbnail"]);
  });

  it("uses the length media generation stored for a generated clip; the directive's own duration wins", () => {
    const facts: VideoFacts = { ...FACTS, durations: new Map([[VIDEO_ID, 8]]) };
    const stored = seoVideos(ARTICLE, articleVideos(`::video{src="${VIDEO}" poster="${POSTER}"}`), facts).videos[0]!;
    expect(stored).toMatchObject({ duration: "PT8S", durationSeconds: 8, durationSource: "stored" });
    const own = seoVideos(ARTICLE, articleVideos(`::video{src="${VIDEO}" poster="${POSTER}" duration="PT12S"}`), facts).videos[0]!;
    expect(own).toMatchObject({ duration: "PT12S", durationSource: "directive" });
  });

  it("numbers videos that would share a name", () => {
    const md = `::video{src="${VIDEO}" poster="${POSTER}"}\n\n::embed{src="https://youtu.be/dQw4w9WgXcQ"}`;
    expect(seoVideos(ARTICLE, articleVideos(md), FACTS).videos.map((v) => v.name)).toEqual(["Running Argo CD on k3s (video 1)", "Running Argo CD on k3s (video 2)"]);
  });
});

describe("VideoObject JSON-LD and /video-sitemap.xml print the same values", () => {
  const md = `## Demo\n\n::video{src="${VIDEO}" poster="${POSTER}" title="A & B <demo>" duration="PT1M30S"}\n\n::embed{src="https://youtu.be/dQw4w9WgXcQ" title="Talk"}`;
  const { videos } = seoVideos(ARTICLE, articleVideos(md), FACTS);

  it("JSON-LD has Google's required properties, and duration only when it is known", () => {
    const [upload, embed] = videos.map((v) => JSON.parse(serializeJsonLd(videoObjectLd(v))));
    expect(upload).toEqual({
      "@context": "https://schema.org",
      "@type": "VideoObject",
      name: "A & B <demo>",
      description: ARTICLE.description,
      thumbnailUrl: [`${ORIGIN}${POSTER}`],
      uploadDate: ARTICLE.publishedAt,
      contentUrl: `${ORIGIN}${VIDEO}`,
      duration: "PT1M30S",
    });
    expect(embed).toMatchObject({ name: "Talk", embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ", thumbnailUrl: ["https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"] });
    expect(embed.duration).toBeUndefined();
    expect(embed.contentUrl).toBeUndefined();
  });

  it("the sitemap uses Google's video namespace, escapes text and gives the duration in seconds", () => {
    const xml = buildVideoSitemap([{ loc: `${ORIGIN}/blog/argo`, videos }, { loc: `${ORIGIN}/blog/none`, videos: [] }]);
    expect(xml).toContain('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"');
    expect(xml).not.toContain("/blog/none");
    expect(xml.match(/<video:video>/g)).toHaveLength(2);
    expect(xml).toContain("<video:title>A &amp; B &lt;demo&gt;</video:title>");
    expect(xml).toContain(`<video:content_loc>${ORIGIN}${VIDEO}</video:content_loc>`);
    expect(xml).toContain("<video:player_loc>https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ</video:player_loc>");
    expect(xml).toContain("<video:duration>90</video:duration>");
    expect(xml).toContain(`<video:publication_date>${ARTICLE.publishedAt}</video:publication_date>`);
    // The technical audit's video sitemap check finds nothing wrong with it.
    expect(checkVideoSitemap(xml, `${ORIGIN}/video-sitemap.xml`)).toEqual([]);
    expect(buildVideoSitemap([])).toContain("<urlset");
  });
});

describe("Postgres content: the sitemap lists what the pages mark up, from indexable articles only", () => {
  let db: Db;
  const paragraph = (n: number) => `Paragraph ${n}: ${"words that make this block long enough to count for the preview split. ".repeat(4)}`;
  const membersBody = ["## Free part", `::video{src="${VIDEO}" poster="${POSTER}" title="Free clip"}`, ...Array.from({ length: 12 }, (_, i) => paragraph(i)), "## Members part", '::embed{src="https://youtu.be/dQw4w9WgXcQ" title="Members talk"}'].join("\n\n");

  beforeEach(async () => {
    vi.stubEnv("CONTENT_DIR", "");
    delete process.env.CONTENT_DIR;
    db = await freshDb();
    await db.insert(schema.user).values({ id: "u1", name: "Writer", email: "w@example.com", role: "author" });
    await db.insert(schema.authorProfile).values({ userId: "u1", slug: "writer", displayName: "Writer", sameAs: [] });
    const file = { contentType: "video/mp4", storageBackend: "r2", sizeBytes: 1000, status: "ready" };
    await db.insert(schema.media).values([
      { ...file, id: VIDEO_ID, filename: "clip.mp4", storageKey: "k/clip.mp4", kind: "videos", visibility: "public" },
      { ...file, id: POSTER_ID, filename: "still.jpg", storageKey: "k/still.jpg", contentType: "image/jpeg", kind: "images", visibility: "public" },
      { ...file, id: PRIVATE_ID, filename: "clip.mp4", storageKey: "k/private.mp4", kind: "videos", visibility: "private" },
    ]);
    // A generated clip kept as VIDEO_ID, requested at 8 seconds.
    await db.insert(schema.imageGeneration).values({ kind: "video", model: "m", aspectRatio: "16:9", imageSize: "1280x720", promptSha256: "x", promptChars: 1, status: "accepted", mediaId: VIDEO_ID, durationSeconds: 8 });
    const base = { collection: "blog", description: "A description that is comfortably longer than fifty characters for the schema.", category: "kubernetes", contentType: "tutorial", authorId: "u1", status: "published" };
    const at = new Date("2026-10-10T03:30:00Z");
    const withVideo = `## Demo\n\n::video{src="${VIDEO}" poster="${POSTER}"}`;
    await db.insert(schema.post).values([
      { ...base, slug: "with-video", title: "Post with a video", publishedAt: at, body: withVideo },
      { ...base, slug: "no-poster", title: "Post with a video but no poster", publishedAt: at, body: `::video{src="${VIDEO}"}` },
      { ...base, slug: "private-file", title: "Post with a private video file", publishedAt: at, body: `::video{src="/media/${PRIVATE_ID}/clip.mp4" poster="${POSTER}"}` },
      { ...base, slug: "members-post", title: "Members only post with videos", publishedAt: at, membersOnly: true, body: membersBody },
      { ...base, slug: "noindex-post", title: "Noindex post with a video", publishedAt: at, noindex: true, body: withVideo },
      { ...base, slug: "syndicated-post", title: "Syndicated post with a video", publishedAt: at, canonicalUrl: "https://dev.to/writer/syndicated-post", body: withVideo },
      { ...base, slug: "draft-post", title: "Draft post with a video", status: "draft", body: withVideo },
      { ...base, slug: "trashed-post", title: "Trashed post with a video", publishedAt: at, deletedAt: new Date("2026-10-20T00:00:00Z"), body: withVideo },
    ]);
    invalidateContent();
  });
  afterEach(() => {
    setDbForTests(undefined);
    invalidateContent();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("lists only listed articles with a playable, thumbnailed video; a members-only article only its free preview", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { videoSitemapPages } = await import("@/lib/seo/video-data");
    const pages = await videoSitemapPages(NOW);
    // Newest first, as the content store orders them (same date here: by slug).
    expect(pages.map((p) => [p.loc.slice(ORIGIN.length), p.videos.map((v) => v.name)])).toEqual([
      ["/blog/members-post", ["Free clip"]],
      ["/blog/with-video", ["Post with a video: Demo"]],
    ]);
    // The stored length of the generated clip.
    expect(pages[1]!.videos[0]).toMatchObject({ duration: "PT8S", durationSeconds: 8, durationSource: "stored" });
    const xml = buildVideoSitemap(pages);
    expect(xml).not.toContain("Members talk");
    expect(xml).not.toContain("youtube");
  });

  it("each article page marks up exactly the videos the sitemap lists for it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { articleSeoVideos, publicBody, videoSitemapPages } = await import("@/lib/seo/video-data");
    const { sitePreviewPercent } = await import("@/lib/members");
    const pages = new Map((await videoSitemapPages(NOW)).map((p) => [p.loc, p.videos]));
    for (const article of await getPublishedContent({ now: NOW, preview: false })) {
      const { videos } = await articleSeoVideos(article, publicBody(article, sitePreviewPercent({})));
      const listed = pages.get(`${ORIGIN}${article.path}`) ?? [];
      if (["noindex-post", "syndicated-post"].includes(article.slug)) expect(listed).toEqual([]);
      else expect(videos, article.slug).toEqual(listed);
    }
  });

  it("the article page renders that VideoObject markup with its article and breadcrumb markup", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { getAuthor, getPublishedArticle } = await import("@/lib/content");
    const { ArticleView } = await import("@/lib/pages/article");
    const { JsonLd } = await import("@/components/JsonLd");
    const { videoSitemapPages } = await import("@/lib/seo/video-data");
    const pages = await videoSitemapPages(NOW);
    const find = (node: unknown): { data: { "@type": string }[] } | undefined => {
      if (Array.isArray(node)) return node.map(find).find(Boolean);
      if (!node || typeof node !== "object" || !("props" in node)) return undefined;
      const el = node as { type: unknown; props: { children?: unknown } & Record<string, unknown> };
      return el.type === JsonLd ? (el.props as never) : find(el.props.children);
    };
    for (const slug of ["with-video", "members-post", "no-poster"]) {
      const article = (await getPublishedArticle("blog", slug, { now: NOW }))!;
      const author = (await getAuthor(article.frontmatter.author))!;
      const ld = find(await ArticleView({ article, author, collection: "blog" }))!.data;
      expect(ld.slice(0, 2).map((d) => d["@type"])).toEqual(["BlogPosting", "BreadcrumbList"]);
      const listed = pages.find((p) => p.loc === `${ORIGIN}/blog/${slug}`)?.videos ?? [];
      expect(ld.slice(2), slug).toEqual(listed.map(videoObjectLd));
    }
  });

  it("the route serves it as XML, and robots.txt advertises it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    try {
      const { GET } = await import("@/app/video-sitemap.xml/route");
      const res = await GET();
      expect(res.headers.get("content-type")).toBe("application/xml; charset=utf-8");
      const xml = await res.text();
      expect(xml).toContain(`<loc>${ORIGIN}/blog/with-video</loc>`);
      expect(xml).toContain(`<video:thumbnail_loc>${ORIGIN}${POSTER}</video:thumbnail_loc>`);
    } finally {
      vi.useRealTimers();
    }
    expect(ROBOTS_SITEMAPS).toContain("/video-sitemap.xml");
    expect(buildRobotsTxt({ indexable: true, origin: ORIGIN, policy: aiCrawlerPolicy() })).toContain(`Sitemap: ${ORIGIN}/video-sitemap.xml`);
  });
});

describe("content audit", () => {
  const input = (body: string): AuditInput => ({
    id: "a1", collection: "blog", slug: "s", title: "A title that is long enough", description: "d".repeat(100), body, category: "kubernetes", tags: [], contentType: "tutorial",
    seoTitle: null, seoDescription: null, featuredImage: null, publishedAt: new Date("2026-10-01T00:00:00Z"), updatedAt: null, noindex: false, canonicalUrl: null,
  });

  it("lists each video without a poster and each unreadable duration, on its line", () => {
    const body = ["## One", `::video{src="${VIDEO}"}`, '::embed{src="https://vimeo.com/123456789" duration="90s"}', '::embed{src="https://youtu.be/dQw4w9WgXcQ"}', `::video{src="${VIDEO}" poster="${POSTER}"}`].join("\n\n");
    const audit = auditArticle(input(body));
    expect(audit.findings.filter((f) => f.check.startsWith("video_")).map((f) => [f.check, f.severity])).toEqual([["video_thumbnail", "warning"], ["video_duration", "warning"]]);
    const issues = issuesFor("warnings", audit, body).filter((i) => i.check.startsWith("video_"));
    expect(issues.map((i) => [i.check, i.line])).toEqual([["video_thumbnail", 3], ["video_thumbnail", 5], ["video_duration", 5]]);
    expect(issues[0]!.location).toContain(`video ${VIDEO}`);
    expect(issues[0]!.fix).toMatch(/poster=/);
    expect(auditArticle(input(`::video{src="${VIDEO}" poster="${POSTER}"}`)).findings.some((f) => f.check.startsWith("video_"))).toBe(false);
  });
});

describe("technical audit: sitemap checks", () => {
  it("flags video entries without Google's required fields, non-https addresses and bad durations", () => {
    const xml = `<urlset xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"><url><loc>${ORIGIN}/blog/a</loc>
      <video:video><video:title>No thumbnail</video:title><video:description>d</video:description><video:content_loc>${ORIGIN}/media/x.mp4</video:content_loc></video:video>
      <video:video><video:thumbnail_loc>http://x.example/t.jpg</video:thumbnail_loc><video:title>T</video:title><video:description>d</video:description><video:player_loc>https://p.example/1</video:player_loc><video:duration>0</video:duration></video:video>
      <video:video><video:thumbnail_loc>https://x.example/t.jpg</video:thumbnail_loc><video:title><![CDATA[Fine & dandy]]></video:title><video:description>d</video:description></video:video>
    </url></urlset>`;
    const issues = checkVideoSitemap(xml, `${ORIGIN}/video-sitemap.xml`);
    expect(issues.map((i) => [i.check, i.severity, i.url])).toEqual([
      ["video_sitemap", "error", `${ORIGIN}/blog/a`],
      ["video_sitemap", "warning", `${ORIGIN}/blog/a`],
      ["video_sitemap", "warning", `${ORIGIN}/blog/a`],
      ["video_sitemap", "error", `${ORIGIN}/blog/a`],
    ]);
    expect(issues[0]!.detail).toMatchObject({ missing: ["thumbnail_loc"] });
    expect(issues[3]!.message).toContain("“Fine & dandy”");
    expect(issues[3]!.detail).toMatchObject({ missing: ["content_loc or player_loc"] });
  });

  it("checks the site's own sitemaps, and warns when robots.txt leaves one out", async () => {
    const requested: string[] = [];
    const site: Record<string, string> = {
      "/robots.txt": `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\nSitemap: ${ORIGIN}/news-sitemap.xml\n`,
      "/sitemap.xml": `<urlset><url><loc>${ORIGIN}/</loc></url></urlset>`,
      "/news-sitemap.xml": "<urlset></urlset>",
      "/video-sitemap.xml": `<urlset><url><loc>${ORIGIN}/</loc><video:video><video:title>x</video:title></video:video></url></urlset>`,
      "/": "<html><head><title>Home page of the fixture site</title></head><body><h1>x</h1></body></html>",
    };
    const fetcher = async (url: string): Promise<FetchResult> => {
      const path = new URL(url).pathname;
      requested.push(path);
      const body = site[path] ?? "";
      return { url, finalUrl: url, status: body ? 200 : 404, headers: { "content-type": path.endsWith(".txt") ? "text/plain" : path.endsWith(".xml") ? "application/xml" : "text/html" }, body, redirects: [], truncated: false };
    };
    const r = await crawl(fetcher, new URL(ORIGIN), { maxPages: 5, requestsPerSecond: 100, sleep: async () => {} });
    expect(requested).toContain("/video-sitemap.xml");
    expect(r.issues.filter((i) => i.check === "sitemap").map((i) => [i.severity, i.message])).toEqual([["warning", expect.stringContaining("does not list the sitemap /video-sitemap.xml")]]);
    expect(r.issues.some((i) => i.check === "video_sitemap" && i.severity === "error")).toBe(true);
  });
});
