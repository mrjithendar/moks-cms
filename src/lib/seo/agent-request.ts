import { collections, type Collection } from "@/config/taxonomy";

/**
 * Requests for the Markdown versions of articles (D-125): which addresses are articles, and whether a request asks for
 * Markdown. Light on purpose: the proxy (src/proxy.ts) loads it for every request. What may be served is
 * agentAccess() in lib/seo/agent-access.ts.
 */

/** The Markdown version's path: the article's path + `.md`. */
export const markdownPath = (articlePath: string) => `${articlePath}.md`;

const SLUG = "[a-z0-9]+(?:-[a-z0-9]+)*";
const ARTICLE_PATH = new RegExp(`^/(${collections.join("|")})/(${SLUG})(\\.md)?$`);

/** An address that may be an article (`/blog/my-post`) or its Markdown version (`/blog/my-post.md`). */
export function articleAddress(pathname: string): { collection: Collection; slug: string; md: boolean } | null {
  const m = ARTICLE_PATH.exec(pathname);
  if (!m || m[2] === "page") return null; // /blog/page is the listing's pagination, never a post
  return { collection: m[1] as Collection, slug: m[2]!, md: Boolean(m[3]) };
}

/**
 * Whether a request's Accept header asks for Markdown before HTML: text/markdown is named (not only matched by a
 * wildcard) with a weight above zero and at least that of text/html. Browsers never name text/markdown, so they get
 * HTML; agents that send `text/markdown, text/html;q=0.9` or `text/markdown, text/html, *\/*` get Markdown.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept || !/text\/markdown/i.test(accept)) return false;
  // The weight of a type is that of the most specific range that matches it (RFC 9110 12.5.1).
  const weights = new Map<string, number>();
  for (const part of accept.split(",")) {
    const [type = "", ...params] = part.trim().toLowerCase().split(";");
    const qParam = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const q = qParam ? Number(qParam.slice(2)) : 1;
    const weight = Number.isFinite(q) ? Math.min(Math.max(q, 0), 1) : 0;
    const t = type.trim();
    weights.set(t, Math.max(weights.get(t) ?? 0, weight));
  }
  const markdown = weights.get("text/markdown") ?? 0;
  const html = weights.get("text/html") ?? weights.get("text/*") ?? weights.get("*/*") ?? 0;
  return markdown > 0 && markdown >= html;
}

/** Set by the proxy on its rewrite to the Markdown route (and removed from every other request): "file" or "negotiated". */
export const MARKDOWN_VARIANT_HEADER = "x-markdown-variant";
