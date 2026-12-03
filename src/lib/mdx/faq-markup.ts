import type { ElementContent, Root as HastRoot, RootContent as HastContent } from "hast";
import type { Root, RootContent } from "mdast";
import rehypeStringify from "rehype-stringify";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { siteUrl } from "@/config/site";
import { isAnswered, type FaqFound } from "./faq";
import { remarkShortcodes } from "./shortcodes";

/**
 * FAQ blocks → what the FAQPage JSON-LD says (D-130). Built from the parts the page renders (faq.ts `faqParts`, via
 * remarkShortcodes' `onFaq`), never from a second reading of the Markdown: compileMdx collects them while it renders
 * the page, and `extractFaq()` runs the same remark stage for places that do not render (insights, the live check).
 */
export type FaqItem = { question: string; answerHtml: string };
/** One block: its questions with answers (in the markup), and the questions shown without an answer (not in it). */
export type FaqBlock = { title: string; items: FaqItem[]; unanswered: string[] };

/** Tags Google shows in an FAQ answer. Other elements are unwrapped (their text kept); block ones become a <div>. */
const SHOWN = new Set(["h1", "h2", "h3", "h4", "h5", "h6", "br", "ol", "ul", "li", "a", "p", "div", "b", "strong", "i", "em"]);
const BLOCK = new Set(["pre", "blockquote", "table", "thead", "tbody", "tfoot", "tr", "figure", "figcaption", "aside", "section", "details", "summary", "nav", "dl", "dt", "dd"]);

function href(value: unknown, site: string): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (v.startsWith("/") && !v.startsWith("//")) return `${site}${v}`;
  return /^(https?:\/\/|mailto:)/i.test(v) ? v : null;
}

function clean(nodes: readonly HastContent[], site: string): ElementContent[] {
  const out: ElementContent[] = [];
  for (const n of nodes) {
    if (n.type === "text") out.push(n);
    else if (n.type === "element") {
      const children = clean(n.children, site);
      if (SHOWN.has(n.tagName)) {
        const link = n.tagName === "a" ? href(n.properties?.href, site) : null;
        out.push({ type: "element", tagName: n.tagName, properties: link ? { href: link } : {}, children });
      } else if (BLOCK.has(n.tagName)) out.push({ type: "element", tagName: "div", properties: {}, children });
      else out.push(...children);
    }
  }
  return out;
}

const toHast = unified().use(remarkRehype);
const toHtml = unified().use(rehypeStringify);

/** An answer's Markdown nodes (as rendered, nested shortcodes included) → HTML with the tags Google shows; site links absolute. */
function answerHtml(nodes: RootContent[], site: string): string {
  const hast = toHast.runSync({ type: "root", children: structuredClone(nodes) } as Root) as HastRoot;
  return toHtml.stringify({ type: "root", children: clean(hast.children, site) }).trim();
}

export function faqBlocks(found: FaqFound[], site: string = siteUrl()): FaqBlock[] {
  return found.map((f) => ({
    title: f.title,
    items: f.items.filter(isAnswered).map((p) => ({ question: p.question, answerHtml: answerHtml(p.answer, site) })),
    unanswered: f.items.filter((p) => !isAnswered(p)).map((p) => p.question || "(a heading without text)"),
  }));
}

/** The FAQ blocks of a Markdown body, through the same remark stage the page renders with (lib/mdx/compile.ts). */
export function extractFaq(markdown: string): FaqBlock[] {
  let found: FaqFound[] = [];
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkDirective).use(remarkShortcodes, { onFaq: (f) => void (found = f) });
  processor.runSync(processor.parse(markdown));
  return faqBlocks(found);
}

/** Every answered question of the blocks: what FAQPage lists. */
export const faqItems = (blocks: FaqBlock[]): FaqItem[] => blocks.flatMap((b) => b.items);
