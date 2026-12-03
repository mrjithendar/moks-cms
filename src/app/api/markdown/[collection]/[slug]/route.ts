import { absoluteUrl } from "@/config/site";
import { collections, type Collection } from "@/config/taxonomy";
import { findRedirect } from "@/lib/redirects";
import { articleAddress, MARKDOWN_VARIANT_HEADER, markdownPath } from "@/lib/seo/agent-request";
import { articleMarkdown, contentSignalHeader } from "@/lib/seo/agent-content";
import { effectiveAgentContent } from "@/lib/seo/agent-settings";

/**
 * An article's Markdown version (D-125). Not an address of its own: the proxy (src/proxy.ts) rewrites
 * `/<collection>/<slug>.md` ("file") and an article URL asked for with `Accept: text/markdown` ("negotiated") here and
 * says which in a request header it removes from every other request, so this address opened directly is a 404.
 *
 * - Content-Type text/markdown; `Link: <article URL>; rel="canonical"`, so the HTML page is the one to index and cite.
 * - The `.md` URL: `X-Robots-Tag: noindex` (search engines index the HTML only), cacheable like a page.
 * - The negotiated answer shares the article's URL: `Vary: Accept` and `private`, so no shared cache (the site's page
 *   cache never sees it; Cloudflare does not store private responses) hands Markdown to a browser. No noindex there:
 *   it is the article's own URL.
 * - `Content-Signal` (the robots.txt `*` signal) while Content-Signal lines are on.
 */
export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function GET(request: Request, { params }: { params: Promise<{ collection: string; slug: string }> }) {
  const variant = request.headers.get(MARKDOWN_VARIANT_HEADER);
  if (variant !== "file" && variant !== "negotiated") return notFound();
  if (!(await effectiveAgentContent()).markdown) return notFound();
  const { collection, slug } = await params;
  if (!(collections as readonly string[]).includes(collection)) return notFound();
  const found = await articleMarkdown(collection as Collection, slug);
  if (!found) {
    // A renamed post's old .md address follows it, as its page does (308 to the new one's .md).
    const moved = variant === "file" ? await findRedirect(`/${collection}/${slug}`) : undefined;
    if (moved && articleAddress(moved)?.md === false) return new Response(null, { status: 308, headers: { Location: absoluteUrl(markdownPath(moved)) } });
    return notFound();
  }
  const headers = new Headers({ "Content-Type": "text/markdown; charset=utf-8", Link: `<${found.url}>; rel="canonical"` });
  if (variant === "file") {
    headers.set("Cache-Control", "public, max-age=300");
    headers.set("X-Robots-Tag", "noindex");
  } else {
    headers.set("Cache-Control", "private, max-age=300");
    headers.set("Vary", "Accept");
  }
  const signal = await contentSignalHeader();
  if (signal) headers.set("Content-Signal", signal);
  return new Response(found.markdown, { headers });
}
