import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { getPublishedContent, type Article } from "@/lib/content";
import { log } from "@/lib/log";
import { previewPercentFor, sitePreviewPercent, splitForMembers } from "@/lib/members";
import { canonicalFor } from "./canonical";
import { isListedArticle } from "./sitemap";
import { articleVideos, mediaIdOf, NO_VIDEO_FACTS, seoVideos, type ArticleVideo, type SeoVideo, type SkippedVideo, type VideoFacts, type VideoSitemapPage } from "./video";

/**
 * The database side of video search (lib/seo/video.ts, D-133): which uploads the page can play and show, the durations
 * media generation stored, and the two places that print the result, the article page's VideoObject markup and
 * /video-sitemap.xml. Both go through articleSeoVideos() with the body a signed-out reader gets, so a members-only
 * article exposes only the videos of its public preview.
 */

/**
 * Media rows the videos point at (files and posters): public, ready ones only, as the page shows them; and the
 * seconds media generation stored for generated clips (`image_generation.duration_seconds`, the length the clip was
 * requested at). Never throws: without a database nothing is known, and uploads are left out (the page cannot play them
 * either).
 */
export async function videoFacts(videos: ArticleVideo[]): Promise<VideoFacts> {
  const files = [...new Set(videos.flatMap((v) => (v.mediaId ? [v.mediaId] : [])))];
  const ids = [...new Set([...files, ...videos.flatMap((v) => mediaIdOf(v.poster) ?? [])])];
  if (!ids.length) return NO_VIDEO_FACTS;
  try {
    const db = await getDb();
    const m = schema.media;
    const rows = await db.select({ id: m.id, kind: m.kind }).from(m).where(and(inArray(m.id, ids), eq(m.status, "ready"), eq(m.visibility, "public")));
    const g = schema.imageGeneration;
    const generated = files.length
      ? await db.select({ mediaId: g.mediaId, seconds: g.durationSeconds }).from(g).where(and(inArray(g.mediaId, files), eq(g.kind, "video"), isNotNull(g.durationSeconds)))
      : [];
    return {
      media: new Map(rows.map((r) => [r.id, r.kind])),
      durations: new Map(generated.flatMap((r) => (r.mediaId && r.seconds ? [[r.mediaId, r.seconds] as const] : []))),
    };
  } catch (err) {
    log.warn("video facts unreadable; uploaded videos are left out of the video markup", { event: "video_facts_unreadable", err });
    return NO_VIDEO_FACTS;
  }
}

/** The part of an article a signed-out reader gets: the whole body, or a members-only article's public preview. */
export function publicBody(article: Article, sitePercent: number): string {
  const fm = article.frontmatter;
  return fm.membersOnly ? splitForMembers(article.body, previewPercentFor(fm.previewPercent, sitePercent)).preview : article.body;
}

const videoArticle = (a: Article) => ({ title: a.frontmatter.title, description: a.frontmatter.description, publishedAt: a.frontmatter.publishedAt ?? "" });

/** The videos one article's page marks up, from the body it renders for signed-out readers. */
export async function articleSeoVideos(article: Article, body: string): Promise<{ videos: SeoVideo[]; skipped: SkippedVideo[] }> {
  const videos = articleVideos(body);
  if (!videos.length) return { videos: [], skipped: [] };
  return seoVideos(videoArticle(article), videos, await videoFacts(videos));
}

/**
 * /video-sitemap.xml: every article the sitemaps list (isListedArticle: published, self-canonical, not noindex) that
 * shows at least one video with a thumbnail, with the same values as its page's VideoObject markup.
 */
export async function videoSitemapPages(now: Date = new Date()): Promise<VideoSitemapPage[]> {
  const listed = (await getPublishedContent({ now, preview: false })).filter(isListedArticle);
  const sitePercent = sitePreviewPercent(await (await import("@/lib/runtime-settings")).effectiveEnv());
  const found = listed.map((a) => ({ a, videos: articleVideos(publicBody(a, sitePercent)) })).filter((x) => x.videos.length > 0);
  const facts = await videoFacts(found.flatMap((x) => x.videos));
  return found
    .map(({ a, videos }) => ({ loc: canonicalFor(a), videos: seoVideos(videoArticle(a), videos, facts).videos }))
    .filter((p) => p.videos.length > 0);
}
