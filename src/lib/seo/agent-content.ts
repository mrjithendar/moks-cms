import "server-only";
import { createHash } from "node:crypto";
import { absoluteUrl, site } from "@/config/site";
import type { Collection } from "@/config/taxonomy";
import { getCategoryMap, labelOf } from "@/lib/categories";
import { getAuthor, getPublishedArticle, getPublishedContent, type Article } from "@/lib/content";
import { previewPercentFor, sitePreviewPercent, splitForMembers } from "@/lib/members";
import { agentAccess } from "./agent-access";
import { markdownPath } from "./agent-request";
import { effectiveAgentContent } from "./agent-settings";
import { canonicalFor } from "./canonical";
import { contentSignalFor, contentSignalValue } from "./content-signals";
import { llmsFullPages } from "./llms-full";
import { articleMarkdownDocument, llmsFullEntry, type AgentDoc } from "./markdown";

/**
 * Content for AI agents (D-125), on the server: an article's Markdown version and /llms-full.txt, built from what
 * agentAccess() (lib/seo/agent-access.ts) allows and nothing else. A members-only article gives its public preview,
 * cut exactly as on the page (lib/members.ts, the site's preview percentage or the post's own).
 */

async function sitePercent(): Promise<number> {
  const { effectiveEnv } = await import("@/lib/runtime-settings");
  return sitePreviewPercent(await effectiveEnv());
}

/** The article as agents get it, or null when nothing of it may be served (or its page would 404: no author). */
export async function agentDoc(article: Article, ctx: { percent: number; categories: Awaited<ReturnType<typeof getCategoryMap>> }): Promise<AgentDoc | null> {
  const access = agentAccess(article);
  if (!access) return null;
  const author = await getAuthor(article.frontmatter.author);
  if (!author) return null;
  const fm = article.frontmatter;
  let body = article.body;
  let membersPreview = false;
  if (access === "preview") {
    const split = splitForMembers(article.body, previewPercentFor(fm.previewPercent, ctx.percent));
    body = split.preview;
    membersPreview = Boolean(split.rest); // too short to split: the page shows all of it to everyone, and so do we
  }
  return {
    title: fm.title,
    description: fm.description,
    url: canonicalFor(article),
    author: { name: author.frontmatter.name, url: absoluteUrl(author.path) },
    publishedAt: fm.publishedAt!,
    ...(fm.updatedAt ? { updatedAt: fm.updatedAt } : {}),
    category: labelOf(ctx.categories, fm.category),
    tags: fm.tags,
    body,
    membersPreview,
    sources: fm.sources.map((s) => ({ title: s.title, url: s.url, publisher: s.publisher })),
    corrections: fm.corrections.map((c) => ({ date: c.date, note: c.note })),
  };
}

// Rendering parses and writes the whole body: keep the result for an unchanged document (bounded, oldest out first).
const rendered = new Map<string, string>();
const MAX_RENDERED = 1000;
function memo(kind: string, doc: AgentDoc, render: (d: AgentDoc) => string): string {
  const key = createHash("sha256").update(kind).update("\0").update(JSON.stringify(doc)).digest("base64url");
  const hit = rendered.get(key);
  if (hit !== undefined) return hit;
  const out = render(doc);
  if (rendered.size >= MAX_RENDERED) rendered.delete(rendered.keys().next().value!);
  rendered.set(key, out);
  return out;
}

/** The `.md` version of a published article, or null when it has none (unknown, not published, or not for agents). */
export async function articleMarkdown(collection: Collection, slug: string): Promise<{ markdown: string; url: string } | null> {
  const article = await getPublishedArticle(collection, slug, { preview: false });
  if (!article) return null;
  const doc = await agentDoc(article, { percent: await sitePercent(), categories: await getCategoryMap() });
  return doc ? { markdown: memo("md", doc, articleMarkdownDocument), url: doc.url } : null;
}

/** Every page of /llms-full.txt for this page size (null: one page). */
export async function llmsFullText(maxBytes: number | null): Promise<string[]> {
  const ctx = { percent: await sitePercent(), categories: await getCategoryMap() };
  const entries: { url: string; text: string }[] = [];
  for (const article of await getPublishedContent({ preview: false })) {
    const doc = await agentDoc(article, ctx);
    if (doc) entries.push({ url: doc.url, text: memo("llms-full", doc, llmsFullEntry) });
  }
  return llmsFullPages({ siteName: site.name, description: site.description, fileUrl: absoluteUrl("/llms-full.txt"), indexUrl: absoluteUrl("/llms.txt"), entries, maxBytes });
}

/** The Markdown version's absolute URL for the article's head and llms.txt; null while Markdown versions are off or the article has none. */
export async function markdownAlternate(article: Article): Promise<string | null> {
  if (!agentAccess(article)) return null;
  return (await effectiveAgentContent()).markdown ? absoluteUrl(markdownPath(article.path)) : null;
}

/**
 * The Content-Signal response header for Markdown and /llms-full.txt while Content-Signal lines are on: the `*` group's
 * signal, the same one robots.txt states. Cloudflare's Markdown for Agents treats an origin's header as authoritative.
 */
export async function contentSignalHeader(): Promise<string | null> {
  if (!(await effectiveAgentContent()).contentSignals) return null;
  const [{ effectiveRobots }, { robotsPlan }] = await Promise.all([import("./robots-settings"), import("./robots")]);
  const { policy, extraRules } = await effectiveRobots();
  return contentSignalValue(contentSignalFor(policy, robotsPlan({ policy, extraRules }).star.rules));
}
