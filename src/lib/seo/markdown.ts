import type { Root } from "mdast";
import { toString } from "mdast-util-to-string";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { FAQ_DEFAULT_TITLE, faqParts } from "@/lib/mdx/faq";
import { isSafeUrl } from "@/lib/mdx/safe-urls";
import { CALLOUT_TYPES, embedUrl, MEDIA_SRC, safeHref } from "@/lib/mdx/shortcodes";

/**
 * Clean Markdown of an article for AI agents (D-125): the `.md` version, `Accept: text/markdown` and /llms-full.txt.
 *
 * The stored body is Markdown with the site's shortcodes (remark directives, lib/mdx/shortcodes.ts). It is parsed the
 * way the page compiles it (remark-parse + GFM + directives) and written back as plain Markdown:
 * - shortcodes become what a reader sees, in Markdown: a callout a block quote led by its kind and title, a button a
 *   link, a figure or gallery its images and caption, an FAQ block its title and questions as headings with their
 *   answers, details its summary and text, a pull quote a block quote with its
 *   source, skills and roles their titles and items, a video, audio clip or embed a link to it; `::toc` is dropped, and
 *   an unknown shortcode is its text, as on the page;
 * - raw HTML is dropped (the page never renders it either), an H1 in the body becomes H2 (the title is the only H1),
 *   fence meta (`title=`, line ranges) is dropped and the language kept;
 * - links and images are made absolute; a URL the page would not render (javascript:, data:, …) is dropped, a link
 *   keeping its text.
 * Pure: the caller decides what may be served (lib/seo/agent-access.ts) and passes only that body.
 */

type Node = { type: string; children?: Node[]; value?: string; url?: string; depth?: number; meta?: string | null; name?: string; attributes?: Record<string, string | null | undefined>; position?: { start: { offset?: number }; end: { offset?: number } } };

const text = (value: string): Node => ({ type: "text", value });
const paragraph = (children: Node[]): Node => ({ type: "paragraph", children });
const strong = (value: string): Node => ({ type: "strong", children: [text(value)] });
const link = (url: string, children: Node[]): Node => ({ type: "link", url, children });

const CALLOUT_LABELS: Record<string, string> = { info: "Note", tip: "Tip", warning: "Warning", danger: "Danger" };

/** An absolute URL for a safe link or media address on the page at `base`; null for one the page would not render. */
export function absoluteLink(url: string, base: string): string | null {
  const u = url.trim();
  if (!u) return null;
  if (!isSafeUrl(u)) return null;
  if (/^(https?:|mailto:)/i.test(u)) return u;
  try {
    return new URL(u, base).href;
  } catch {
    return null;
  }
}

type Ctx = { base: string; source: string };

function children(nodes: Node[] | undefined, ctx: Ctx): Node[] {
  return (nodes ?? []).flatMap((n) => convert(n, ctx));
}

function convert(node: Node, ctx: Ctx): Node[] {
  switch (node.type) {
    case "html":
      return [];
    case "heading":
      return [{ ...node, depth: node.depth === 1 ? 2 : node.depth, children: children(node.children, ctx) }];
    case "link": {
      const url = absoluteLink(node.url ?? "", ctx.base);
      const kids = children(node.children, ctx);
      return url ? [{ ...node, url, children: kids }] : kids;
    }
    case "image":
    case "definition": {
      const url = absoluteLink(node.url ?? "", ctx.base);
      return url ? [{ ...node, url }] : [];
    }
    case "code":
      return [{ ...node, meta: null }];
    case "containerDirective":
    case "leafDirective":
    case "textDirective":
      return directive(node, ctx);
    default:
      return node.children ? [{ ...node, children: children(node.children, ctx) }] : [node];
  }
}

function directive(n: Node, ctx: Ctx): Node[] {
  const attrs = n.attributes ?? {};
  const kids = () => children(n.children, ctx);
  const container = n.type === "containerDirective";
  const leaf = n.type === "leafDirective";
  switch (n.name) {
    case "callout":
      if (!container) break;
      {
        const label = CALLOUT_LABELS[CALLOUT_TYPES.has(attrs.type ?? "") ? attrs.type! : "info"]!;
        return [{ type: "blockquote", children: [paragraph([strong(attrs.title ? `${label}: ${attrs.title}` : label)]), ...kids()] }];
      }
    case "button": {
      if (container) break;
      const href = safeHref(attrs.href);
      const url = href ? absoluteLink(href, ctx.base) : null;
      if (!url) break;
      const a = link(url, kids());
      return leaf ? [paragraph([a])] : [a];
    }
    case "figure":
    case "gallery":
      if (!container) break;
      return [...kids(), ...(attrs.caption ? [paragraph([{ type: "emphasis", children: [text(attrs.caption)] }])] : [])];
    case "faq":
      if (!container) break;
      {
        // As the page shows it (lib/mdx/faq.ts faqParts, D-130): the title as H2, the introduction, each question as
        // H3 with its answer under it.
        const all = n.children ?? [];
        const label = (all[0] as { data?: { directiveLabel?: boolean } } | undefined)?.data?.directiveLabel ? all[0] : undefined;
        const { intro, items } = faqParts((label ? all.slice(1) : all) as never);
        const title = attrs.title?.trim() || (label ? toString(label as never).trim() : "") || FAQ_DEFAULT_TITLE;
        return [
          { type: "heading", depth: 2, children: [text(title)] },
          ...children(intro as unknown as Node[], ctx),
          ...items.flatMap((item) => [{ type: "heading", depth: 3, children: children(item.heading.children as unknown as Node[], ctx) }, ...children(item.answer as unknown as Node[], ctx)]),
        ];
      }
    case "details":
      if (!container) break;
      return [paragraph([strong(attrs.summary || "Details")]), ...kids()];
    case "toc":
      if (!leaf) break;
      return [];
    case "quote":
      if (!container) break;
      return [{ type: "blockquote", children: [...kids(), ...(attrs.cite ? [paragraph([text(`— ${attrs.cite}`)])] : [])] }];
    case "skills":
    case "timeline":
      if (!container) break;
      return kids();
    case "skill":
      if (!container) break;
      return [...(attrs.title ? [paragraph([strong(attrs.title)])] : []), ...kids()];
    case "role":
      if (!container) break;
      {
        const head = [...(attrs.title ? [strong(attrs.title)] : []), ...(attrs.org ? [text(`${attrs.title ? ", " : ""}${attrs.org}`)] : []), ...(attrs.period ? [text(`${attrs.title || attrs.org ? " " : ""}(${attrs.period})`)] : [])];
        return [...(head.length ? [paragraph(head)] : []), ...kids()];
      }
    case "video":
    case "audio": {
      if (!leaf || !MEDIA_SRC.test(attrs.src ?? "")) break;
      const url = absoluteLink(attrs.src!, ctx.base);
      if (!url) break;
      return [paragraph([text(`${n.name === "video" ? "Video" : "Audio"}: `), link(url, [text(attrs.caption || `Download the ${n.name}`)])])];
    }
    case "embed": {
      if (!leaf || !embedUrl(attrs.src)) break;
      return [paragraph([text("Video: "), link(attrs.src!.trim(), [text(attrs.title || attrs.caption || "Embedded video")])])];
    }
  }
  // Unknown or misplaced: its text, as the page shows it. An inline one keeps what the author typed (`key:value`
  // parses as a directive named "value"; the source is the faithful text).
  if (n.type === "textDirective") {
    const start = n.position?.start.offset;
    const end = n.position?.end.offset;
    return [text(typeof start === "number" && typeof end === "number" ? ctx.source.slice(start, end) : toString(n as never))];
  }
  const value = toString(n as never);
  return value ? [paragraph([text(value)])] : [];
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
// No directive extension here: nothing is left to write as one, and it would escape every colon.
const writer = unified().use(remarkGfm).use(remarkStringify, { bullet: "-", emphasis: "_", strong: "*", rule: "-", fence: "`", fences: true, listItemIndent: "one" });

/** The body as clean Markdown nodes (see the module comment). `base`: the article's absolute URL. */
export function agentBodyNodes(body: string, base: string): Node[] {
  const tree = parser.parse(body) as unknown as Node;
  return children(tree.children, { base, source: body });
}

/** Write Markdown nodes out. */
export function writeMarkdown(nodes: Node[]): string {
  return writer.stringify({ type: "root", children: nodes } as unknown as Root);
}

/** The body alone as clean Markdown. */
export function toAgentMarkdown(body: string, base: string): string {
  return writeMarkdown(agentBodyNodes(body, base));
}

// --- The documents ----------------------------------------------------------------------------------------------

/** One article as agents get it: everything the page states about it, and the body they may read. */
export type AgentDoc = {
  title: string;
  description: string;
  /** Absolute canonical URL of the HTML page. */
  url: string;
  author: { name: string; url: string } | null;
  publishedAt: string;
  updatedAt?: string;
  category: string;
  tags: string[];
  /** Only what may be served: the whole body, or a members-only article's public preview. */
  body: string;
  /** True when `body` is a members-only article's preview: a note says where the rest is. */
  membersPreview: boolean;
  sources: { title: string; url: string; publisher: string }[];
  corrections: { date: string; note: string }[];
};

/** YAML front matter; every value is a JSON string or list (valid YAML), so nothing needs escaping by hand. */
function frontMatter(doc: AgentDoc): string {
  const rows: [string, unknown][] = [
    ["title", doc.title],
    ["description", doc.description],
    ["url", doc.url],
    ...(doc.author ? ([["author", doc.author.name], ["author_url", doc.author.url]] as [string, unknown][]) : []),
    ["published", doc.publishedAt],
    ...(doc.updatedAt ? ([["updated", doc.updatedAt]] as [string, unknown][]) : []),
    ["category", doc.category],
    ...(doc.tags.length ? ([["tags", doc.tags]] as [string, unknown][]) : []),
    ...(doc.membersPreview ? ([["access", "members-only preview"]] as [string, unknown][]) : []),
  ];
  return `---\n${rows.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n`;
}

function tail(doc: AgentDoc): Node[] {
  const out: Node[] = [];
  if (doc.membersPreview) {
    out.push(paragraph([{ type: "emphasis", children: [text("Members only: this is the free preview. The rest of the article is for signed-in readers at "), link(doc.url, [text(doc.url)]), text(".")] }]));
  }
  if (doc.sources.length) {
    out.push({ type: "heading", depth: 2, children: [text("Sources")] });
    out.push({ type: "list", ordered: true, start: 1, spread: false, children: doc.sources.map((s) => ({ type: "listItem", spread: false, children: [paragraph([...(absoluteLink(s.url, doc.url) ? [link(absoluteLink(s.url, doc.url)!, [text(s.title)])] : [text(s.title)]), text(` — ${s.publisher}`)])] })) } as Node);
  }
  if (doc.corrections.length) {
    out.push({ type: "heading", depth: 2, children: [text("Corrections")] });
    out.push({ type: "list", ordered: false, spread: false, children: doc.corrections.map((c) => ({ type: "listItem", spread: false, children: [paragraph([text(`${c.date}: ${c.note}`)])] })) } as Node);
  }
  return out;
}

/** The `.md` version: front matter (title, description, canonical URL, author, dates, category, tags), then the article. */
export function articleMarkdownDocument(doc: AgentDoc): string {
  const body = writeMarkdown([{ type: "heading", depth: 1, children: [text(doc.title)] }, ...agentBodyNodes(doc.body, doc.url), ...tail(doc)]);
  return `${frontMatter(doc)}\n${body}`;
}

/**
 * One article in /llms-full.txt: its title as `#`, then one line each for where it is, who wrote it, when and its
 * category (written as they are: the writer would escape the colon of every URL), then the description and the article.
 */
export function llmsFullEntry(doc: AgentDoc): string {
  const facts = [`URL: ${doc.url}`, ...(doc.author ? [`Author: ${doc.author.name}`] : []), `Published: ${doc.publishedAt}`, ...(doc.updatedAt ? [`Updated: ${doc.updatedAt}`] : []), `Category: ${doc.category}`];
  const title = writeMarkdown([{ type: "heading", depth: 1, children: [text(doc.title)] }]);
  const rest = writeMarkdown([{ type: "blockquote", children: [paragraph([text(doc.description)])] }, ...agentBodyNodes(doc.body, doc.url), ...tail(doc)]);
  return `${title}\n${facts.map((f) => f.replace(/\s+/g, " ")).join("\n")}\n\n${rest}`;
}
