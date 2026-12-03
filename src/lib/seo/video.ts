import type { Root } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { visit } from "unist-util-visit";
import { absoluteUrl } from "@/config/site";
import { embedUrl, isMediaSrc } from "@/lib/mdx/shortcodes";
import { isoDuration, MAX_VIDEO_SECONDS, parseVideoDuration } from "./video-duration";
import { escapeXml } from "./xml";

export { DURATION_HINT, isoDuration, MAX_VIDEO_SECONDS, parseVideoDuration } from "./video-duration";

/**
 * Video search (owner plan P13, D-133). Videos enter an article through two shortcodes (lib/mdx/shortcodes.ts):
 * `::video{src="/media/…"}` (an upload played by the site) and `::embed{src="…"}` (a YouTube, Vimeo, Cloudflare Stream,
 * Mux or Bunny Stream player). One extractor, articleVideos(), reads them from the Markdown with the renderer's own
 * parser and rules, so it finds exactly the videos the page shows. seoVideos() turns that list into the values the
 * page's VideoObject JSON-LD (lib/seo/jsonld.ts) and /video-sitemap.xml both print: the two can never disagree.
 *
 * - name: the directive's title, else its caption, else the article title with the section heading the video sits
 *   under. description: the directive's, else the article's. uploadDate: the article's publish date (with offset).
 * - thumbnail (required by Google): the directive's poster (an image upload), else the provider's own still image
 *   where its address is documented and needs no API call (YouTube, Cloudflare Stream, Mux). A video with neither
 *   (an upload without a poster, Vimeo, Bunny Stream) is left out and the content audit lists it.
 * - duration: the directive's `duration` (ISO 8601, PT1M30S, whole seconds, up to 8 hours), else what media
 *   generation stored for a generated clip in the media library. Never asked from a provider at render time.
 * - contentUrl: the file of an upload; embedUrl: the player the page embeds (without its autoplay/loop/muted switches).
 */

/** Google's limit for a video sitemap description. */
const MAX_DESCRIPTION = 2048;
const MAX_NAME = 200;
/** Titles the editor's embed dialog writes when the author leaves the field empty: not a name. */
const GENERIC_TITLES = new Set(["video", "embedded video"]);

export type VideoProvider = "upload" | "youtube" | "vimeo" | "cloudflare-stream" | "mux" | "bunny-stream";

/** One video as the article's Markdown places it. */
export type ArticleVideo = {
  directive: "video" | "embed";
  provider: VideoProvider;
  /** ::video: the /media/… file; ::embed: the player address the page embeds, without playback switches. */
  src: string;
  /** ::video: the media library id of the file. */
  mediaId: string | null;
  /** poster="/media/…", when it is in that form (whether it is a public image is checked against the library). */
  poster: string | null;
  /** The provider's own still image (YouTube, Cloudflare Stream, Mux), at its documented address. */
  providerThumbnail: string | null;
  title: string | null;
  description: string | null;
  caption: string | null;
  /** duration= as written (null when absent) and the seconds it stands for (null when absent or not valid). */
  durationText: string | null;
  durationSeconds: number | null;
  /** The text of the heading above the video, if any. */
  heading: string | null;
  /** 1-based line of the directive in the body. */
  line: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The media library id in a /media/<id>/<file> address (null for anything else). */
export function mediaIdOf(src: string | null | undefined): string | null {
  const id = isMediaSrc(src) ? src.split("/")[2]! : null;
  return id && UUID.test(id) ? id : null;
}

/** The player the page embeds, which provider it is, and that provider's still image when its address is known. */
function player(raw: string | null | undefined): { src: string; provider: VideoProvider; thumbnail: string | null } | null {
  const embedded = embedUrl(raw);
  if (!embedded) return null;
  const u = new URL(embedded);
  for (const k of ["autoplay", "loop", "muted"]) u.searchParams.delete(k);
  const src = u.href;
  const part = (i: number) => u.pathname.split("/")[i] ?? "";
  if (u.hostname === "www.youtube-nocookie.com") return { src, provider: "youtube", thumbnail: `https://i.ytimg.com/vi/${part(2)}/hqdefault.jpg` };
  if (u.hostname === "player.vimeo.com") return { src, provider: "vimeo", thumbnail: null };
  if (u.hostname.endsWith(".cloudflarestream.com")) return { src, provider: "cloudflare-stream", thumbnail: `https://${u.hostname}/${part(1)}/thumbnails/thumbnail.jpg` };
  if (u.hostname === "player.mux.com") return { src, provider: "mux", thumbnail: `https://image.mux.com/${part(1)}/thumbnail.jpg` };
  return { src, provider: "bunny-stream", thumbnail: null };
}

type Directive = { type: string; name: string; attributes?: Record<string, string | null | undefined>; position?: { start: { line: number } } };

const clean = (v: string | null | undefined) => {
  const t = (v ?? "").replace(/\s+/g, " ").trim();
  return t || null;
};

/**
 * Every video the Markdown shows, in order: ::video leaf directives with an upload src and ::embed leaf directives
 * with a player address the renderer accepts (anything else renders as text, so it is not a video). Parsed like the
 * renderer parses it (GFM + directives), so code blocks and inline text are never mistaken for a video.
 */
export function articleVideos(markdown: string): ArticleVideo[] {
  const tree = unified().use(remarkParse).use(remarkGfm).use(remarkDirective).parse(markdown) as Root;
  const out: ArticleVideo[] = [];
  let heading: string | null = null;
  visit(tree, (node) => {
    if (node.type === "heading") {
      heading = clean(toString(node));
      return;
    }
    const d = node as unknown as Directive;
    if (d.type !== "leafDirective" || (d.name !== "video" && d.name !== "embed")) return;
    const a = d.attributes ?? {};
    const base = {
      poster: isMediaSrc(a.poster) ? a.poster : null,
      title: clean(a.title),
      description: clean(a.description),
      caption: clean(a.caption),
      durationText: clean(a.duration),
      durationSeconds: parseVideoDuration(a.duration),
      heading,
      line: d.position?.start.line ?? 0,
    };
    if (d.name === "video") {
      if (!isMediaSrc(a.src)) return;
      out.push({ ...base, directive: "video", provider: "upload", src: a.src, mediaId: mediaIdOf(a.src), providerThumbnail: null });
      return;
    }
    const p = player(a.src);
    if (p) out.push({ ...base, directive: "embed", provider: p.provider, src: p.src, mediaId: null, providerThumbnail: p.thumbnail });
  });
  return out;
}

/** Facts from the media library the values depend on (lib/seo/video-data.ts reads them). */
export type VideoFacts = {
  /** Public, ready uploads by id: their kind ("videos", "images", …). The page plays and shows only these. */
  media: Map<string, string>;
  /** Seconds media generation stored for a generated clip, by the media id it was kept as. */
  durations: Map<string, number>;
};

export const NO_VIDEO_FACTS: VideoFacts = { media: new Map(), durations: new Map() };

/** What the VideoObject markup and the video sitemap print for one video. URLs are absolute. */
export type SeoVideo = {
  name: string;
  description: string;
  thumbnailUrl: string;
  uploadDate: string;
  contentUrl: string | null;
  embedUrl: string | null;
  /** ISO 8601 (JSON-LD) and seconds (sitemap); null when not known. */
  duration: string | null;
  durationSeconds: number | null;
  /** Where the duration came from. */
  durationSource: "directive" | "stored" | null;
  line: number;
};

/** A video left out: no thumbnail (the content audit lists these), or a file the page does not play (not public, gone). */
export type SkippedVideo = { video: ArticleVideo; reason: "no_thumbnail" | "unavailable" };

export type VideoArticle = { title: string; description: string; publishedAt: string };

/** The values for each video of one article (see the module comment for the rules). */
export function seoVideos(article: VideoArticle, videos: ArticleVideo[], facts: VideoFacts = NO_VIDEO_FACTS): { videos: SeoVideo[]; skipped: SkippedVideo[] } {
  const kept: { v: ArticleVideo; thumbnail: string }[] = [];
  const skipped: SkippedVideo[] = [];
  for (const v of videos) {
    if (v.directive === "video" && (!v.mediaId || facts.media.get(v.mediaId) !== "videos")) {
      skipped.push({ video: v, reason: "unavailable" });
      continue;
    }
    const posterId = mediaIdOf(v.poster);
    const thumbnail = posterId && facts.media.get(posterId) === "images" ? absoluteUrl(v.poster!) : v.providerThumbnail;
    if (!thumbnail) skipped.push({ video: v, reason: "no_thumbnail" });
    else kept.push({ v, thumbnail });
  }
  const names = kept.map(({ v }) => {
    const title = v.title && !GENERIC_TITLES.has(v.title.toLowerCase()) ? v.title : null;
    return (title ?? v.caption ?? (v.heading ? `${article.title}: ${v.heading}` : article.title)).slice(0, MAX_NAME);
  });
  const seen = new Map<string, number>();
  return {
    videos: kept.map(({ v, thumbnail }, i) => {
      const base = names[i]!;
      const repeated = names.filter((n) => n === base).length > 1;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const stored = v.mediaId ? facts.durations.get(v.mediaId) : undefined;
      const seconds = v.durationSeconds ?? (stored && stored >= 1 && stored <= MAX_VIDEO_SECONDS ? stored : null);
      return {
        name: repeated ? `${base} (video ${n})` : base,
        description: (v.description ?? article.description).slice(0, MAX_DESCRIPTION),
        thumbnailUrl: thumbnail,
        uploadDate: article.publishedAt,
        contentUrl: v.directive === "video" ? absoluteUrl(v.src) : null,
        embedUrl: v.directive === "embed" ? v.src : null,
        duration: seconds ? isoDuration(seconds) : null,
        durationSeconds: seconds,
        durationSource: v.durationSeconds ? "directive" : seconds ? "stored" : null,
        line: v.line,
      };
    }),
    skipped,
  };
}

/**
 * What the content audit and the editor's save report about the videos of a body (no I/O): videos without any
 * thumbnail, and duration= values that are not valid. A poster is checked for its form only here; one that is not a
 * public image in the library is also left out of the markup, which the audit cannot see.
 */
export function videoProblems(markdown: string): { noThumbnail: ArticleVideo[]; badDuration: ArticleVideo[] } {
  const videos = articleVideos(markdown);
  return {
    noThumbnail: videos.filter((v) => !v.poster && !v.providerThumbnail),
    badDuration: videos.filter((v) => v.durationText !== null && v.durationSeconds === null),
  };
}

/** One page of /video-sitemap.xml: the article's canonical URL and its videos. */
export type VideoSitemapPage = { loc: string; videos: SeoVideo[] };

/** Google's video sitemap (xmlns:video, sitemaps.org urlset): one <url> per article, one <video:video> per video. */
export function buildVideoSitemap(pages: VideoSitemapPage[]): string {
  const tag = (name: string, value: string | null) => (value === null ? [] : [`      <video:${name}>${escapeXml(value)}</video:${name}>`]);
  const urls = pages
    .filter((p) => p.videos.length > 0)
    .map((p) =>
      [
        "  <url>",
        `    <loc>${escapeXml(p.loc)}</loc>`,
        ...p.videos.flatMap((v) => [
          "    <video:video>",
          ...tag("thumbnail_loc", v.thumbnailUrl),
          ...tag("title", v.name),
          ...tag("description", v.description),
          ...tag("content_loc", v.contentUrl),
          ...tag("player_loc", v.embedUrl),
          ...tag("duration", v.durationSeconds ? String(v.durationSeconds) : null),
          ...tag("publication_date", v.uploadDate),
          "    </video:video>",
        ]),
        "  </url>",
      ].join("\n"),
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">
${urls}${urls ? "\n" : ""}</urlset>
`;
}
