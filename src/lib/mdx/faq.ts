import type { Heading, RootContent } from "mdast";
import { toString } from "mdast-util-to-string";

/**
 * The FAQ block (D-130), a shortcode in the body like the others in lib/mdx/shortcodes.ts:
 *
 *   :::faq{title="Kubernetes upgrades: questions"}     (title optional; default "Frequently asked questions")
 *   An optional introduction.
 *
 *   ### How long does an upgrade take?
 *
 *   About **ten minutes** per node.
 *
 *   ### Can I skip a minor version?
 *
 *   No. Upgrade one minor version at a time.
 *   :::
 *
 * A heading inside the block starts a question; everything up to the next heading is its answer (any Markdown, but
 * no headings). `faqParts()` is the one rule for that: the page renders these parts (shortcodes.ts) and the FAQPage
 * JSON-LD is built from the same parts of the same parse (faq-markup.ts), so the markup can only say what the page
 * shows. Answers that need a nested shortcode use a longer outer fence (`::::faq`), as every container does.
 *
 * Pure (no server imports): the editor's FAQ form uses the source helpers below in the browser.
 */
export const FAQ_DEFAULT_TITLE = "Frequently asked questions";

export type FaqPart = { heading: Heading; question: string; answer: RootContent[] };
export type FaqParts = { intro: RootContent[]; items: FaqPart[] };
/** One FAQ block as the page renders it: its title and its question/answer parts. */
export type FaqFound = { title: string; items: FaqPart[] };

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Split the children of a `:::faq` block into the introduction and the questions with their answers. */
export function faqParts(children: RootContent[]): FaqParts {
  const intro: RootContent[] = [];
  const items: FaqPart[] = [];
  for (const node of children) {
    if (node.type === "heading") items.push({ heading: node, question: clean(toString(node)), answer: [] });
    else if (items.length > 0) items.at(-1)!.answer.push(node);
    else intro.push(node);
  }
  return { intro, items };
}

/** A question is in the FAQPage markup only with question text and an answer that has text; otherwise it is only shown. */
export const isAnswered = (p: FaqPart) => p.question.length > 0 && clean(toString({ type: "root", children: p.answer })).length > 0;

// --- Source helpers for the editor's FAQ form ------------------------------------------------------------------------

export type FaqDraft = { title: string; intro: string; items: { question: string; answer: string }[] };

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const FENCE = /^(`{3,}|~{3,})/;
const HEADING = /^#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;

/** The longest run of colons that starts a line in `text` (an inner container directive's fence). */
function innerFence(text: string): number {
  let n = 0;
  for (const m of text.matchAll(/^(:{3,})/gm)) n = Math.max(n, m[1]!.length);
  return n;
}

/** What the form cannot write into a block: a reason, or null when the draft is fine. */
export function faqDraftProblem(d: FaqDraft): string | null {
  if (d.items.length === 0) return "Add at least one question.";
  for (const [i, item] of d.items.entries()) {
    if (!oneLine(item.question)) return `Question ${i + 1} is empty.`;
    if (!item.answer.trim()) return `Question ${i + 1} has no answer.`;
    let fence: string | null = null;
    for (const line of item.answer.split("\n")) {
      const f = FENCE.exec(line)?.[1];
      if (fence) {
        if (line.startsWith(fence)) fence = null;
      } else if (f) fence = f;
      else if (HEADING.test(line)) return `The answer to question ${i + 1} has a heading (a line starting with #): in the FAQ block a heading starts a new question. Use bold text instead.`;
    }
  }
  return null;
}

/** The block's Markdown for a draft (questions as H3, a blank line between parts). */
export function buildFaqSource(d: FaqDraft): string {
  const title = oneLine(d.title).replace(/"/g, "'");
  const attrs = title && title !== FAQ_DEFAULT_TITLE ? `{title="${title}"}` : "";
  const inner = [d.intro.trim(), ...d.items.map((i) => `### ${oneLine(i.question)}\n\n${i.answer.trim()}`)].filter(Boolean).join("\n\n");
  const fence = ":".repeat(Math.max(3, innerFence(inner) + 1));
  return `${fence}faq${attrs}\n${inner}\n${fence}`;
}

/**
 * A block's Markdown → the form's fields, or null when the block uses something the form cannot show (other
 * attributes, a label). Applying the form rewrites the block in the form's layout; what the page shows is the same.
 */
export function parseFaqSource(source: string): FaqDraft | null {
  const m = /^(:{3,})faq(?:\{title="([^"\n]*)"\})?[ \t]*\n([\s\S]*?)\n?\1[ \t]*$/.exec(source.trim());
  if (!m) return null;
  const intro: string[] = [];
  const items: { question: string; lines: string[] }[] = [];
  let fence: string | null = null;
  for (const line of (m[3] ?? "").split("\n")) {
    const f = FENCE.exec(line)?.[1];
    const h = fence || f ? null : HEADING.exec(line);
    if (fence) {
      if (line.startsWith(fence)) fence = null;
    } else if (f) fence = f;
    if (h) items.push({ question: h[1]!.trim(), lines: [] });
    else (items.at(-1)?.lines ?? intro).push(line);
  }
  return {
    title: m[2] ?? FAQ_DEFAULT_TITLE,
    intro: intro.join("\n").trim(),
    items: items.map((i) => ({ question: i.question, answer: i.lines.join("\n").trim() })),
  };
}
