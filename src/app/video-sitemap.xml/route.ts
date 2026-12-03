import { buildVideoSitemap } from "@/lib/seo/video";
import { videoSitemapPages } from "@/lib/seo/video-data";

// ISR (lib/page-cache.ts): rendered once, served from the page cache, re-rendered after 300 s (PAGE_REVALIDATE_SECONDS)
// and cleared on every replica when content or settings change. Video search, D-133: the articles the sitemaps list,
// each with the videos its page marks up as VideoObject (lib/seo/video.ts).
export const revalidate = 300;

export async function GET() {
  return new Response(buildVideoSitemap(await videoSitemapPages()), {
    headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=300, s-maxage=300" },
  });
}
