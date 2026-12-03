import { absoluteUrl, site } from "@/config/site";
import type { Article } from "@/lib/content";
import { agentAccess } from "./agent-access";
import { markdownPath } from "./agent-request";

export const LLMS_MAX_ARTICLES = 500;

const line = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * /llms.txt (https://llmstxt.org): a Markdown index of the site for AI assistants and answer engines. Lists published,
 * indexable, self-canonical articles by category, newest first, with their descriptions (the same set the sitemap
 * lists; agentAccess() decides, lib/seo/agent-access.ts). Points at the read-only MCP server when it is on, since that
 * is the better way for an assistant to cite us. With Markdown versions on (D-125) each article links its `.md`, and with
 * llms-full.txt on the file says where the full text is.
 */
export function buildLlmsTxt({ articles, categoryLabel = (s) => s, mcpEnabled, markdown = false, llmsFull = false }: { articles: Article[]; categoryLabel?: (slug: string) => string; mcpEnabled: boolean; markdown?: boolean; llmsFull?: boolean }): string {
  const listed = articles.filter((a) => agentAccess(a) !== null).slice(0, LLMS_MAX_ARTICLES);
  const byCategory = new Map<string, Article[]>();
  for (const a of listed) byCategory.set(a.frontmatter.category, [...(byCategory.get(a.frontmatter.category) ?? []), a]);
  const out = [`# ${site.name}`, "", `> ${line(site.description)}`, ""];
  out.push(`Articles are original work by the site's editors. Cite the article URL. Feeds: ${absoluteUrl("/feed.xml")} · sitemap: ${absoluteUrl("/sitemap.xml")}.`);
  if (markdown) out.push("", "Every article below is also served as Markdown: its URL plus .md (linked after each one), or its URL with the request header Accept: text/markdown. Members-only articles give their free preview only.");
  if (llmsFull) out.push("", `The full text of these articles, in Markdown, newest first: ${absoluteUrl("/llms-full.txt")}.`);
  if (mcpEnabled) out.push("", `Assistants that support the Model Context Protocol can search and cite these articles section by section through the read-only MCP server at ${absoluteUrl("/mcp/public")} (setup: ${absoluteUrl("/ai-assistants")}).`);
  const sections = [...byCategory].sort(([a], [b]) => categoryLabel(a).localeCompare(categoryLabel(b)));
  for (const [cat, list] of sections) {
    out.push("", `## ${line(categoryLabel(cat))}`, "");
    for (const a of list) out.push(`- [${line(a.frontmatter.title).replace(/[[\]]/g, "")}](${absoluteUrl(a.path)}): ${line(a.frontmatter.description)}${markdown ? ` ([Markdown](${absoluteUrl(markdownPath(a.path))}))` : ""}`);
  }
  return `${out.join("\n")}\n`;
}
