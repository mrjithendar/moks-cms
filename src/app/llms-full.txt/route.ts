import { absoluteUrl } from "@/config/site";
import { contentSignalHeader, llmsFullText } from "@/lib/seo/agent-content";
import { effectiveAgentContent } from "@/lib/seo/agent-settings";

/**
 * /llms-full.txt (D-125, lib/seo/llms-full.ts): the full text of every article AI agents may read, while Settings →
 * Search & SEO → Content for AI agents → llms-full.txt is on (a 404 otherwise). With a page size set, `?page=N` serves
 * page N and the response links the next and previous pages. noindex: search engines index the articles themselves.
 * Read per request (the page number is in the query); rendered articles are kept in memory (lib/seo/agent-content.ts).
 */
export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });

export async function GET(request: Request) {
  const settings = await effectiveAgentContent();
  if (!settings.llmsFull) return notFound();
  const raw = new URL(request.url).searchParams.get("page");
  if (raw !== null && !/^[1-9]\d{0,5}$/.test(raw)) return notFound();
  const page = raw === null ? 1 : Number(raw);
  const pages = await llmsFullText(settings.llmsFullMaxBytes);
  const body = pages[page - 1];
  if (body === undefined) return notFound();
  const pageUrl = (n: number) => absoluteUrl(n === 1 ? "/llms-full.txt" : `/llms-full.txt?page=${n}`);
  const links = [...(page > 1 ? [`<${pageUrl(page - 1)}>; rel="prev"`] : []), ...(page < pages.length ? [`<${pageUrl(page + 1)}>; rel="next"`] : [])];
  const headers = new Headers({ "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Robots-Tag": "noindex" });
  if (links.length) headers.set("Link", links.join(", "));
  const signal = await contentSignalHeader();
  if (signal) headers.set("Content-Signal", signal);
  return new Response(body, { headers });
}
