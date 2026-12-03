import { checkCustomJsonLdValue, pageNodeIds } from "./custom-jsonld";

/**
 * Checks of the structured data a served page carries beyond "valid JSON with an @type" (D-130), shared by the
 * technical audit (seo-intel/technical.ts, every crawled page) and the post-publish live check (seo-intel/publish.ts):
 *
 * - FAQPage: questions with a name and an Answer with text, and every question and answer visible on the page (the
 *   markup must say what readers see; the site builds it from the same parse, so a failure means a stale page or a
 *   block the site did not write). One FAQPage per page.
 * - Custom JSON-LD (`<script … data-jsonld="custom">`): the same rules as when it was saved (allowed types, keywords,
 *   never one of the page's own node ids).
 *
 * Pure: HTML in, findings out.
 */
export type LdProblem = { check: "faq_schema" | "custom_schema"; severity: "error" | "warning"; message: string };
export type LdSummary = { faqQuestions: number; customBlocks: number; customTypes: string[]; problems: LdProblem[] };

type Node = Record<string, unknown>;
const isObject = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const hasType = (n: Node, t: string) => n["@type"] === t || (Array.isArray(n["@type"]) && n["@type"].includes(t));

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Text without tags, entities decoded and all whitespace removed: where words break differs between the two outputs. */
const compact = (html: string) => decode(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, "");

/** The text pieces of some HTML (one per text node), compacted: the page may add text between them, never inside. */
const segments = (html: string) => html.replace(/<!--[\s\S]*?-->/g, "").split(/<[^>]+>/).map((t) => decode(t).replace(/\s+/g, "")).filter(Boolean);

/**
 * What a reader sees: the body without scripts, styles, templates and screen-reader-only notes (a link's "opens in a
 * new tab", a code block's button label), which the page adds around the text the markup quotes.
 */
function visibleText(html: string): string {
  const body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  return compact(
    body
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<span\b[^>]*\bclass\s*=\s*["'][^"']*\bsr-only\b[^"']*["'][^>]*>[^<]*<\/span>/gi, " "),
  );
}

/** Does the page show the question, and its answer's text after it, in order? */
function shown(visible: string, question: string, answerHtml: string): "ok" | "question" | "answer" {
  const q = compact(question);
  let at = visible.indexOf(q);
  if (at < 0) return "question";
  at += q.length;
  for (const piece of segments(answerHtml)) {
    const i = visible.indexOf(piece, at);
    if (i < 0) return "answer";
    at = i + piece.length;
  }
  return "ok";
}

const short = (s: string) => (s.length > 80 ? `${s.slice(0, 77)}…` : s);

function nodesOf(value: unknown): Node[] {
  const list = Array.isArray(value) ? value : isObject(value) && Array.isArray(value["@graph"]) ? value["@graph"] : [value];
  return list.filter(isObject);
}

export function structuredDataSummary(html: string, pageUrl: string, opts: { canonical?: string | null } = {}): LdSummary {
  const problems: LdProblem[] = [];
  const out: LdSummary = { faqQuestions: 0, customBlocks: 0, customTypes: [], problems };
  let visible: string | null = null;
  let faqPages = 0;
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? "";
    if (!/\btype\s*=\s*["']application\/ld\+json["']/i.test(attrs)) continue;
    let value: unknown;
    try {
      value = JSON.parse(m[2]!);
    } catch {
      continue; // invalid JSON is the json_ld check's finding
    }
    if (/\bdata-jsonld\s*=\s*["']custom["']/i.test(attrs)) {
      out.customBlocks++;
      let origin = "";
      try {
        origin = new URL(pageUrl).origin;
      } catch {
        /* no site-wide ids without an origin */
      }
      const r = checkCustomJsonLdValue(value, pageNodeIds({ pageUrl, canonical: opts.canonical, siteUrl: origin || undefined }));
      if (r.ok) out.customTypes.push(...r.types);
      else problems.push({ check: "custom_schema", severity: "error", message: `Custom JSON-LD breaks the site's rules: ${r.error}` });
      continue;
    }
    for (const node of nodesOf(value).filter((n) => hasType(n, "FAQPage"))) {
      faqPages++;
      const questions = Array.isArray(node.mainEntity) ? node.mainEntity : isObject(node.mainEntity) ? [node.mainEntity] : [];
      if (questions.length === 0) problems.push({ check: "faq_schema", severity: "error", message: "FAQPage has no questions (mainEntity)." });
      for (const [i, q] of questions.entries()) {
        const name = isObject(q) && hasType(q, "Question") && typeof q.name === "string" ? q.name.trim() : "";
        const answer = isObject(q) && isObject(q.acceptedAnswer) && hasType(q.acceptedAnswer, "Answer") && typeof q.acceptedAnswer.text === "string" ? q.acceptedAnswer.text : "";
        if (!name || !compact(answer)) {
          problems.push({ check: "faq_schema", severity: "error", message: `FAQPage question ${i + 1} needs a Question with a name and an acceptedAnswer (Answer) with text.` });
          continue;
        }
        out.faqQuestions++;
        visible ??= visibleText(html);
        const seen = shown(visible, name, answer);
        if (seen === "question") problems.push({ check: "faq_schema", severity: "error", message: `FAQPage question "${short(name)}" is not shown on the page: structured data must match what readers see.` });
        else if (seen === "answer") problems.push({ check: "faq_schema", severity: "error", message: `The FAQPage answer to "${short(name)}" is not the answer shown on the page.` });
      }
    }
  }
  if (faqPages > 1) problems.push({ check: "faq_schema", severity: "warning", message: `${faqPages} FAQPage nodes on one page; search engines expect one.` });
  out.customTypes = [...new Set(out.customTypes)];
  return out;
}
