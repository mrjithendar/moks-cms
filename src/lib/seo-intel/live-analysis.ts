import {
  articleFacts,
  KEYPHRASE_PLACES,
  keyphrasePlaces,
  runArticleRules,
  SERP_TITLE_MAX,
  SERP_TITLE_MIN,
  type AuditInput,
  type Finding,
  type RuleContext,
} from "./article-rules";
import { READABILITY, type Readability } from "./prose";

/**
 * The post editor's live SEO and readability analysis (D-134): every rule of article-rules.ts (the post-publish
 * audit's own rules plus the focus keyphrase, external link and readability rules) over what is in the editor now,
 * turned into a labelled checklist. Pure and browser-safe; the editor runs it off the keystroke path
 * (components/admin/editor/useLiveAnalysis.ts). Problems are advice only: nothing here blocks saving or publishing.
 */
export type CheckStatus = "good" | "problem" | "suggestion" | "none";
export type CheckGroup = "keyphrase" | "seo" | "readability";
export type LiveCheck = { id: string; group: CheckGroup; label: string; status: CheckStatus; message: string };

export type LiveAnalysis = {
  checks: LiveCheck[];
  /** Other audit findings (outdated versions, a tutorial without code, noindex…), listed as the audit words them. */
  other: Finding[];
  /** Every finding, as the rules returned them. */
  findings: Finding[];
  readability: Readability;
  keyphrase: string | null;
  counts: { internalLinks: number; externalLinks: number; images: number; problems: number; suggestions: number };
};

/** What the editor holds → the rules' article input. Dates may be ISO strings or empty. */
export function editorArticleInput(v: {
  id?: string | null;
  collection: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  category: string;
  tags: string[];
  contentType: string;
  seoTitle: string | null;
  seoDescription: string | null;
  featuredImage: { src: string; alt: string } | null;
  publishedAt: string | null;
  updatedAt: string | null;
  noindex: boolean;
  canonicalUrl: string | null;
  focusKeyphrase?: string | null;
}): AuditInput {
  const date = (s: string | null) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : null);
  return {
    id: v.id ?? "new",
    collection: v.collection,
    slug: v.slug,
    title: v.title,
    description: v.description,
    body: v.body,
    category: v.category,
    tags: v.tags,
    contentType: v.contentType,
    seoTitle: v.seoTitle,
    seoDescription: v.seoDescription,
    featuredImage: v.featuredImage ? { src: v.featuredImage.src, alt: v.featuredImage.alt } : null,
    publishedAt: date(v.publishedAt),
    updatedAt: date(v.updatedAt),
    noindex: v.noindex,
    canonicalUrl: v.canonicalUrl || null,
    focusKeyphrase: v.focusKeyphrase?.trim() || null,
  };
}

const statusOf = (found: Finding[]): CheckStatus => (found.length === 0 ? "good" : found.some((f) => f.severity !== "info") ? "problem" : "suggestion");
const pct = (share: number) => `${Math.round(share * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Checks the checklist covers by name; any other finding is listed under "other". */
const CHECKLIST_IDS = new Set<string>([
  ...KEYPHRASE_PLACES.map((p) => p.check),
  "title_length",
  "meta_description",
  "h1_in_body",
  "heading_skip",
  "alt_text",
  "internal_links",
  "external_links",
  "structured_data",
  "reading_ease",
  "sentence_length",
  "paragraph_length",
  "subheading_spacing",
  "passive_voice",
]);

export function analyseArticle(a: AuditInput, ctx: Pick<RuleContext, "now"> = {}): LiveAnalysis {
  const f = articleFacts(a);
  const findings = runArticleRules(f, ctx, "editor");
  const of = (check: string) => findings.filter((x) => x.check === check);
  const r = f.readability;
  const checks: LiveCheck[] = [];
  const add = (id: string, group: CheckGroup, label: string, good: string, status?: CheckStatus) => {
    const found = of(id);
    const s = status ?? statusOf(found);
    checks.push({ id, group, label, status: s, message: s === "good" || s === "none" ? good : found.map((x) => x.message).join(" ") });
  };

  const places = keyphrasePlaces(f);
  if (places) {
    for (const p of KEYPHRASE_PLACES) add(p.check, "keyphrase", p.label, p.found);
  }

  add("title_length", "seo", "Search title length", `Search title is ${f.title.length} characters (${SERP_TITLE_MIN}–${SERP_TITLE_MAX} fits most results).`);
  add("meta_description", "seo", "Meta description length", `Meta description is ${f.description.length} characters.`);
  add("h1_in_body", "seo", "One H1", "The title is the page's only H1.");
  add("heading_skip", "seo", "Heading order", f.headings.length ? "Headings go down one level at a time." : "No subheadings yet.");
  add("alt_text", "seo", "Image alt text", f.images.length || a.featuredImage ? "Every image has alt text." : "No images yet.");
  add("internal_links", "seo", "Internal links", `${plural(f.internalLinks.length, "link")} to other pages of the site.`);
  add("external_links", "seo", "External links", `${plural(f.externalLinks.length, "link")} to other sites.`);
  add("structured_data", "seo", "Cover image", "The post has a cover image.");

  const empty = r.sentences === 0;
  add("reading_ease", "readability", "Reading ease", empty ? "No text to score yet." : `Flesch reading ease ${r.readingEase} (${r.band}).`, empty ? "none" : undefined);
  add("sentence_length", "readability", "Sentence length", empty ? "No text yet." : `${pct(r.longSentenceShare)} of sentences are longer than ${READABILITY.sentenceWords} words.`, empty ? "none" : undefined);
  add("paragraph_length", "readability", "Paragraph length", empty ? "No text yet." : `No paragraph is longer than ${READABILITY.paragraphWords} words.`, empty ? "none" : undefined);
  add("subheading_spacing", "readability", "Subheading spacing", empty ? "No text yet." : `No stretch of more than ${READABILITY.sectionWords} words without a subheading.`, empty ? "none" : undefined);
  add("passive_voice", "readability", "Passive voice", empty ? "No text yet." : `${pct(r.passiveShare)} of sentences look passive.`, empty ? "none" : undefined);

  const other = findings.filter((x) => !CHECKLIST_IDS.has(x.check));
  return {
    checks,
    other,
    findings,
    readability: r,
    keyphrase: a.focusKeyphrase?.trim() || null,
    counts: {
      internalLinks: f.internalLinks.length,
      externalLinks: f.externalLinks.length,
      images: f.images.length,
      problems: checks.filter((c) => c.status === "problem").length + other.filter((x) => x.severity !== "info").length,
      suggestions: checks.filter((c) => c.status === "suggestion").length + other.filter((x) => x.severity === "info").length,
    },
  };
}
