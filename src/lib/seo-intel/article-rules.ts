import { proseOf, readabilityOf, READABILITY, type Prose, type Readability } from "./prose";
import { boilerplateOf } from "../editorial/quality/originality";
import { proseParagraphs } from "../editorial/quality/shingles";

/**
 * The article checks, one pure function per rule over an "article input" (title, SEO fields, slug, body Markdown,
 * cover…). No I/O and no server-only imports, so the same rules run in two places (D-134):
 *
 * - on the server, after publishing: the content audit (audit-article.ts → Content, Recommendations, the article
 *   panel). It runs the `audit` rules only, so its findings and score are exactly what they were before the rules
 *   moved here (tests/live-seo-analysis.test.ts compares it with a frozen copy of the old code);
 * - in the browser, while writing: the editor's live SEO analysis (live-analysis.ts) runs every rule, the `audit`
 *   ones plus the `editor` ones (focus keyphrase, readability, external links).
 *
 * Word count and keyword density are deliberately NOT scored: they are not ranking factors. Every finding says what
 * was checked and why; "possibly outdated" findings ask the editor to verify unless a source is cited.
 * To add a check: write a rule below and add it to ARTICLE_RULES in the place its findings should be listed.
 */
export type AuditInput = {
  id: string;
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
  publishedAt: Date | null;
  updatedAt: Date | null;
  noindex: boolean;
  canonicalUrl: string | null;
  /** The post's optional focus keyphrase (editor rules only; the server audit does not read it). */
  focusKeyphrase?: string | null;
};

export type Finding = {
  check: string;
  severity: "error" | "warning" | "info";
  message: string;
  /** Field the finding relates to (for the editor panel). */
  field?: string;
  detail?: Record<string, unknown>;
  /** For "outdated" findings: a source that confirms it. Without one the finding only says "verify". */
  source?: string;
};

export type Heading = { level: number; text: string; line: number };

/** Markdown headings outside fenced code. */
export function headingsOf(body: string): Heading[] {
  const out: Heading[] = [];
  let fence = false;
  body.split("\n").forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) out.push({ level: m[1]!.length, text: m[2]!.trim(), line: i + 1 });
  });
  return out;
}

const stripCode = (body: string) => body.replace(/(```|~~~)[\s\S]*?\1/g, "");

export function linksOf(body: string): { internal: string[]; external: string[] } {
  const internal: string[] = [];
  const external: string[] = [];
  for (const m of stripCode(body).matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<a\s[^>]*href="([^"]+)"/g)) {
    const href = (m[1] ?? m[2] ?? "").trim();
    if (!href || href.startsWith("#") || href.startsWith("mailto:")) continue;
    if (href.startsWith("/") || /^https?:\/\/(www\.)?jithendar\.com(\/|$)/i.test(href)) internal.push(href.replace(/^https?:\/\/(www\.)?jithendar\.com/i, "").split(/[?#]/)[0] || "/");
    else if (/^https?:\/\//i.test(href)) external.push(href);
  }
  return { internal, external };
}

export function imagesOf(body: string): { src: string; alt: string }[] {
  const out: { src: string; alt: string }[] = [];
  for (const m of stripCode(body).matchAll(/!\[([^\]]*)\]\(([^)\s]+)/g)) out.push({ alt: m[1]!.trim(), src: m[2]! });
  for (const m of stripCode(body).matchAll(/<img\s[^>]*>/g)) {
    const src = /src="([^"]+)"/.exec(m[0])?.[1] ?? "";
    const alt = /alt="([^"]*)"/.exec(m[0])?.[1] ?? "";
    out.push({ src, alt: alt.trim() });
  }
  return out;
}

/**
 * Version strings and APIs worth a second look. Entries with `source` were removed/deprecated upstream (cited); the
 * rest only say "possibly outdated: verify" — a version number alone does not make an article wrong.
 */
export const OUTDATED_PATTERNS: { re: RegExp; label: string; source?: string }[] = [
  { re: /apiVersion:\s*extensions\/v1beta1/, label: "Kubernetes extensions/v1beta1 API (removed in 1.16/1.22)", source: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/" },
  { re: /apiVersion:\s*networking\.k8s\.io\/v1beta1/, label: "Ingress networking.k8s.io/v1beta1 (removed in Kubernetes 1.22)", source: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/#v1-22" },
  { re: /apiVersion:\s*policy\/v1beta1/, label: "policy/v1beta1 (PodSecurityPolicy / PodDisruptionBudget, removed in 1.25)", source: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/#v1-25" },
  { re: /apiVersion:\s*batch\/v1beta1/, label: "CronJob batch/v1beta1 (removed in Kubernetes 1.25)", source: "https://kubernetes.io/docs/reference/using-api/deprecation-guide/#v1-25" },
  { re: /::set-output\s+name=/, label: "GitHub Actions ::set-output (deprecated; use $GITHUB_OUTPUT)", source: "https://github.blog/changelog/2022-10-11-github-actions-deprecating-save-state-and-set-output-commands/" },
  { re: /\bactions\/(checkout|setup-node|setup-python)@v[12]\b/, label: "Old major version of a GitHub action (runs on a deprecated Node runtime)" },
  { re: /\bdocker-compose\s+(up|down|build|run)\b/, label: "docker-compose v1 command (Compose v2 is `docker compose`)" },
  { re: /\bpython2(\.\d)?\b|\bPython 2\.\d\b/, label: "Python 2 (end of life)" },
  { re: /\bterraform\s+0\.1[0-2]\b|required_version\s*=\s*"[~>=\s]*0\.1[0-2]/, label: "Terraform 0.10–0.12 syntax or version" },
  { re: /\bKubernetes\s+1\.(1\d|2[0-7])\b/i, label: "Kubernetes version reference (1.10–1.27); check against the current supported releases" },
  { re: /\bnode(js)?\s*(v)?1[0-6]\b/i, label: "Node.js version 10–16 (end of life)" },
];

/** Search title length: Google usually truncates around 60 characters; under 20 rarely describes the page. */
export const SERP_TITLE_MAX = 60;
export const SERP_TITLE_MIN = 20;
/** Meta description: 70–160 characters is a practical range (the same as the site crawl, technical.ts). */
export const META_DESCRIPTION_CHARS = { min: 70, max: 160 } as const;
/** A body this long (characters) with no H2 section is flagged. */
export const LONG_BODY_CHARS = 4000;
/** Tutorials and analyses not substantively updated for this many days get a freshness note (about 18 months). */
export const FRESHNESS_DAYS = 548;

export type RuleContext = {
  /** Every path on the site (server only): internal links elsewhere are reported as broken. */
  knownPaths?: Set<string>;
  now?: Date;
  /** Top Search Console queries for the article (server only): the intent checks. */
  topQueries?: string[];
};

/**
 * What the rules read, worked out once per run. `prose` and `readability` (remark parse of the body) are computed on
 * first use only, so the server audit, whose rules never read them, does not pay for the parse.
 */
export type ArticleFacts = {
  input: AuditInput;
  /** The title search engines get: the SEO title, else the post title. */
  title: string;
  /** The description search engines get: the meta description, else the summary. */
  description: string;
  headings: Heading[];
  internalLinks: string[];
  externalLinks: string[];
  images: { src: string; alt: string }[];
  codeBlocks: number;
  readonly prose: Prose;
  readonly readability: Readability;
};

export function articleFacts(a: AuditInput): ArticleFacts {
  const { internal, external } = linksOf(a.body);
  let prose: Prose | undefined;
  let readability: Readability | undefined;
  return {
    input: a,
    title: (a.seoTitle?.trim() || a.title).trim(),
    description: (a.seoDescription?.trim() || a.description).trim(),
    headings: headingsOf(a.body),
    internalLinks: internal,
    externalLinks: external,
    images: imagesOf(a.body),
    codeBlocks: (a.body.match(/^\s*(```|~~~)/gm)?.length ?? 0) / 2,
    get prose() {
      return (prose ??= proseOf(a.body));
    },
    get readability() {
      return (readability ??= readabilityOf(this.prose));
    },
  };
}

/**
 * One check. `audit` rules run after publishing (server) and in the editor; `editor` rules only in the editor
 * (D-134: they would change every stored audit score, and the readability ones are English-only heuristics).
 */
export type ArticleRule = { id: string; scope: "audit" | "editor"; run: (f: ArticleFacts, ctx: RuleContext) => Finding[] };

// --- The post-publish audit's rules, in the order their findings have always been listed --------------------------

const titleLength: ArticleRule = {
  id: "title_length",
  scope: "audit",
  run: ({ title }) => {
    const out: Finding[] = [];
    if (title.length > SERP_TITLE_MAX) out.push({ check: "title_length", severity: "warning", field: "seoTitle", message: `Search title is ${title.length} characters; Google usually truncates around ${SERP_TITLE_MAX}.` });
    if (title.length < SERP_TITLE_MIN) out.push({ check: "title_length", severity: "warning", field: "seoTitle", message: `Search title is only ${title.length} characters; it may not describe the page.` });
    return out;
  },
};

const metaDescription: ArticleRule = {
  id: "meta_description",
  scope: "audit",
  run: ({ description: desc }) =>
    desc.length < META_DESCRIPTION_CHARS.min || desc.length > META_DESCRIPTION_CHARS.max
      ? [{ check: "meta_description", severity: "info", field: "seoDescription", message: `Meta description is ${desc.length} characters (${META_DESCRIPTION_CHARS.min}–${META_DESCRIPTION_CHARS.max} is a practical range; Google may rewrite it either way).` }]
      : [],
};

const h1InBody: ArticleRule = {
  id: "h1_in_body",
  scope: "audit",
  run: ({ headings }) => (headings.some((h) => h.level === 1) ? [{ check: "h1_in_body", severity: "warning", field: "body", message: "The body contains an H1; the article title is already the page's H1." }] : []),
};

const headingOrder: ArticleRule = {
  id: "heading_skip",
  scope: "audit",
  run: ({ headings }) => {
    for (let i = 1; i < headings.length; i++) {
      if (headings[i]!.level > headings[i - 1]!.level + 1) {
        return [{ check: "heading_skip", severity: "info", field: "body", message: `Heading level jumps from H${headings[i - 1]!.level} to H${headings[i]!.level} at "${headings[i]!.text}".`, detail: { line: headings[i]!.line } }];
      }
    }
    return [];
  },
};

const structure: ArticleRule = {
  id: "structure",
  scope: "audit",
  run: ({ headings, input }) =>
    headings.filter((h) => h.level === 2).length === 0 && input.body.length > LONG_BODY_CHARS
      ? [{ check: "structure", severity: "warning", field: "body", message: "No H2 sections in a long article: readers and search snippets rely on clear sections." }]
      : [],
};

const codeExamples: ArticleRule = {
  id: "code_examples",
  scope: "audit",
  run: ({ input, codeBlocks }) => (input.contentType === "tutorial" && codeBlocks === 0 ? [{ check: "code_examples", severity: "warning", field: "body", message: "A tutorial with no code blocks: add runnable examples or commands." }] : []),
};

const altText: ArticleRule = {
  id: "alt_text",
  scope: "audit",
  run: ({ images, input }) => {
    const out: Finding[] = [];
    const missingAlt = images.filter((i) => !i.alt);
    if (missingAlt.length) out.push({ check: "alt_text", severity: "error", field: "body", message: `${missingAlt.length} image(s) without alt text.`, detail: { images: missingAlt.map((i) => i.src).slice(0, 10) } });
    if (input.featuredImage && !input.featuredImage.alt.trim()) out.push({ check: "alt_text", severity: "error", field: "featuredImage", message: "The cover image has no alt text." });
    return out;
  },
};

const coverImage: ArticleRule = {
  id: "structured_data",
  scope: "audit",
  run: ({ input }) => (!input.featuredImage ? [{ check: "structured_data", severity: "info", field: "featuredImage", message: "No cover image: the article's JSON-LD and social cards have no image." }] : []),
};

const internalLinks: ArticleRule = {
  id: "internal_links",
  scope: "audit",
  run: ({ internalLinks: internal }) => (internal.length === 0 ? [{ check: "internal_links", severity: "warning", field: "body", message: "No internal links to other articles." }] : []),
};

const brokenLinks: ArticleRule = {
  id: "broken_links",
  scope: "audit",
  run: ({ internalLinks: internal }, ctx) => {
    if (!ctx.knownPaths) return [];
    const broken = [...new Set(internal)].filter((p) => !ctx.knownPaths!.has(p.toLowerCase().replace(/\/+$/, "") || "/") && !p.startsWith("/media/") && !p.startsWith("/images/"));
    return broken.length ? [{ check: "broken_links", severity: "error", field: "body", message: `${broken.length} internal link(s) to pages that do not exist.`, detail: { links: broken.slice(0, 20) } }] : [];
  },
};

const freshness: ArticleRule = {
  id: "freshness",
  scope: "audit",
  run: ({ input: a }, ctx) => {
    const now = ctx.now ?? new Date();
    const last = a.updatedAt ?? a.publishedAt;
    if (last && now.getTime() - last.getTime() > FRESHNESS_DAYS * 86_400_000 && ["tutorial", "analysis"].includes(a.contentType)) {
      return [{ check: "freshness", severity: "info", field: "updatedAt", message: `Last substantive update ${last.toISOString().slice(0, 10)} (over 18 months ago): review for accuracy.` }];
    }
    return [];
  },
};

const outdatedTech: ArticleRule = {
  id: "outdated_tech",
  scope: "audit",
  run: ({ input }) => {
    const out: Finding[] = [];
    for (const p of OUTDATED_PATTERNS) {
      const m = p.re.exec(input.body);
      if (m) out.push({ check: "outdated_tech", severity: p.source ? "warning" : "info", field: "body", message: p.source ? `Outdated: ${p.label}.` : `Possibly outdated, verify: ${p.label}.`, ...(p.source ? { source: p.source } : {}), detail: { match: m[0].slice(0, 80) } });
    }
    return out;
  },
};

const indexability: ArticleRule = {
  id: "indexability",
  scope: "audit",
  run: ({ input: a }) => {
    const out: Finding[] = [];
    if (a.noindex) out.push({ check: "indexability", severity: "info", field: "noindex", message: "The article is set to noindex; it will not appear in search results." });
    if (a.canonicalUrl) out.push({ check: "indexability", severity: "info", field: "canonicalUrl", message: `Canonical points elsewhere (${a.canonicalUrl}); this URL is not meant to rank.` });
    return out;
  },
};

/** Intent: how-to / comparison queries landing on content that does not answer that shape. */
const intentMatch: ArticleRule = {
  id: "intent_match",
  scope: "audit",
  run: ({ input: a, codeBlocks }, ctx) => {
    const out: Finding[] = [];
    const q = ctx.topQueries ?? [];
    if (q.some((x) => /^(how to|how do)/.test(x)) && a.contentType !== "tutorial" && codeBlocks === 0) out.push({ check: "intent_match", severity: "info", message: "How-to searches land here, but the article has no steps or code: consider a worked example." });
    if (q.some((x) => /\bvs\.?\b|\bversus\b|\bcompar/.test(x)) && !/\|.+\|/.test(a.body)) out.push({ check: "intent_match", severity: "info", message: "Comparison searches land here; a comparison table may answer them better." });
    return out;
  },
};

// --- Editor rules (D-134): focus keyphrase, links out, readability -------------------------------------------------

/** Lower case, accents and punctuation (hyphens, slashes, dots…) to spaces: "Server-side" ≈ "server side". */
export function normalizeForMatch(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim();
}

/** The editor's permalink form: "Next.js on Kubernetes" → "nextjs-on-kubernetes" (admin/posts/PostEditor.tsx). */
export function slugForm(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-");
}

/**
 * Whether `text` contains the keyphrase as whole words: case-insensitive, tolerant of hyphens and the slug form
 * ("kubernetes ingress" matches "Kubernetes Ingress", "kubernetes-ingress" and "Kubernetes-ingress:"). No stemming,
 * no density: it is there or it is not.
 */
export function containsKeyphrase(text: string, keyphrase: string): boolean {
  const forms = [...new Set([normalizeForMatch(keyphrase), normalizeForMatch(slugForm(keyphrase))])].filter(Boolean);
  if (forms.length === 0) return false;
  const hay = ` ${normalizeForMatch(text)} `;
  return forms.some((p) => hay.includes(` ${p} `));
}

/** Where the focus keyphrase should appear, in the order the editor lists them, with what each check says. */
export const KEYPHRASE_PLACES = [
  { check: "keyphrase_title", field: "title", label: "Title", found: "The title contains the focus keyphrase.", missing: "The title does not contain the focus keyphrase." },
  { check: "keyphrase_seo_title", field: "seoTitle", label: "SEO title", found: "The SEO title contains the focus keyphrase.", missing: "The SEO title (or the post title it defaults to) does not contain the focus keyphrase." },
  { check: "keyphrase_description", field: "seoDescription", label: "Meta description", found: "The meta description contains the focus keyphrase.", missing: "The meta description (or the summary it defaults to) does not contain the focus keyphrase." },
  { check: "keyphrase_slug", field: "slug", label: "URL slug", found: "The URL slug contains the focus keyphrase.", missing: "The URL slug does not contain the focus keyphrase. Changing a published post's slug adds a redirect from the old URL." },
  { check: "keyphrase_intro", field: "body", label: "First paragraph", found: "The first paragraph contains the focus keyphrase.", missing: "The first paragraph does not contain the focus keyphrase." },
  { check: "keyphrase_subheading", field: "body", label: "Subheading", found: "A subheading contains the focus keyphrase.", missing: "No subheading (H2–H6) contains the focus keyphrase." },
] as const;
export type KeyphrasePlace = (typeof KEYPHRASE_PLACES)[number]["check"];

/** For each place, whether the keyphrase is there (null when there is no keyphrase). */
export function keyphrasePlaces(f: ArticleFacts): Record<KeyphrasePlace, boolean> | null {
  const kp = f.input.focusKeyphrase?.trim();
  if (!kp) return null;
  const has = (t: string) => containsKeyphrase(t, kp);
  return {
    keyphrase_title: has(f.input.title),
    keyphrase_seo_title: has(f.title),
    keyphrase_description: has(f.description),
    keyphrase_slug: has(f.input.slug),
    keyphrase_intro: has(f.prose.paragraphs[0] ?? ""),
    keyphrase_subheading: f.prose.headings.some((h) => h.level >= 2 && has(h.text)),
  };
}

const keyphrase: ArticleRule = {
  id: "keyphrase",
  scope: "editor",
  run: (f) => {
    const places = keyphrasePlaces(f);
    if (!places) return [];
    return KEYPHRASE_PLACES.filter((p) => !places[p.check]).map((p) => ({
      check: p.check,
      // The slug is a suggestion only: a published URL is better left alone than renamed for a keyphrase.
      severity: p.check === "keyphrase_slug" ? ("info" as const) : ("warning" as const),
      field: p.field,
      message: p.missing,
    }));
  },
};

const externalLinks: ArticleRule = {
  id: "external_links",
  scope: "editor",
  run: ({ externalLinks: external }) => (external.length === 0 ? [{ check: "external_links", severity: "info", field: "body", message: "No links to external sources (documentation, specifications, the original announcement)." }] : []),
};

const sentenceLength: ArticleRule = {
  id: "sentence_length",
  scope: "editor",
  run: ({ readability: r }) =>
    r.sentences > 0 && r.longSentenceShare > READABILITY.longSentenceShare
      ? [{ check: "sentence_length", severity: "warning", field: "body", message: `${Math.round(r.longSentenceShare * 100)}% of sentences are longer than ${READABILITY.sentenceWords} words (aim for at most ${READABILITY.longSentenceShare * 100}%).`, detail: { examples: r.longSentences.slice(0, 3) } }]
      : [],
};

const paragraphLength: ArticleRule = {
  id: "paragraph_length",
  scope: "editor",
  run: ({ readability: r }) =>
    r.longParagraphs.length > 0
      ? [{ check: "paragraph_length", severity: "warning", field: "body", message: `${r.longParagraphs.length} paragraph(s) longer than ${READABILITY.paragraphWords} words: split them.`, detail: { words: r.longParagraphs.map((p) => p.words), starts: r.longParagraphs.map((p) => p.start).slice(0, 3) } }]
      : [],
};

const subheadingSpacing: ArticleRule = {
  id: "subheading_spacing",
  scope: "editor",
  run: ({ readability: r }) =>
    r.longSections.length > 0
      ? [{ check: "subheading_spacing", severity: "warning", field: "body", message: `${r.longSections.length} stretch(es) of more than ${READABILITY.sectionWords} words without a subheading${r.longSections[0]!.after ? ` (first after "${r.longSections[0]!.after}")` : " (at the start)"}.`, detail: { sections: r.longSections.slice(0, 5) } }]
      : [],
};

const passiveVoice: ArticleRule = {
  id: "passive_voice",
  scope: "editor",
  run: ({ readability: r }) =>
    r.sentences > 0 && r.passiveShare > READABILITY.passiveShare
      ? [{ check: "passive_voice", severity: "warning", field: "body", message: `${Math.round(r.passiveShare * 100)}% of sentences look passive (aim for at most ${READABILITY.passiveShare * 100}%).`, detail: { examples: r.passiveSentences.slice(0, 3) } }]
      : [],
};

const readingEase: ArticleRule = {
  id: "reading_ease",
  scope: "editor",
  run: ({ readability: r }) =>
    r.readingEase !== null && r.readingEase < READABILITY.minReadingEase
      ? [{ check: "reading_ease", severity: "warning", field: "body", message: `Flesch reading ease ${r.readingEase} (${r.band}): shorter sentences and simpler words help (aim for ${READABILITY.minReadingEase} or more).` }]
      : [],
};

/**
 * Generic content (KAN-171, D-389): a stock introduction ("In today's fast-paced world…") or two or more of the
 * writer's filler and marketing phrases ("game-changer", "let's dive in") at one or more per 100 words. The same lists
 * the writer is checked against (writing.py) and the quality run's originality score read. Editor only: it would
 * change every stored audit score.
 */
export const GENERIC_PHRASES_MIN = 2;
export const GENERIC_PER_100_MIN = 1;
const genericContent: ArticleRule = {
  id: "generic_content",
  scope: "editor",
  run: ({ input }) => {
    const words = proseParagraphs(input.body).reduce((n, p) => n + p.length, 0);
    if (!words) return [];
    const b = boilerplateOf(input.body, words);
    const phrases = Object.entries(b.phrases).sort((x, y) => y[1] - x[1]).map(([p]) => p);
    const count = Object.values(b.phrases).reduce((n, x) => n + x, 0);
    if (!b.intro && !(count >= GENERIC_PHRASES_MIN && b.per100 >= GENERIC_PER_100_MIN)) return [];
    const parts = [b.intro ? `a stock introduction ("${b.intro.slice(0, 60)}")` : null, count ? `${count} filler phrase(s): ${phrases.slice(0, 5).map((p) => `"${p}"`).join(", ")}` : null].filter(Boolean);
    return [{ check: "generic_content", severity: "warning", field: "body", message: `Generic wording: ${parts.join(" and ")}. Say what this article shows that others do not.`, detail: { intro: b.intro, phrases: b.phrases, per100: Math.round(b.per100 * 10) / 10 } }];
  },
};

/** Every rule, in the order findings are listed. The server audit runs the `audit` ones; the editor runs all. */
export const ARTICLE_RULES: readonly ArticleRule[] = [
  titleLength,
  metaDescription,
  h1InBody,
  headingOrder,
  structure,
  codeExamples,
  altText,
  coverImage,
  internalLinks,
  brokenLinks,
  freshness,
  outdatedTech,
  indexability,
  intentMatch,
  keyphrase,
  externalLinks,
  sentenceLength,
  paragraphLength,
  subheadingSpacing,
  passiveVoice,
  readingEase,
  genericContent,
];

/** Run the rules of one scope ("audit": the post-publish audit's; "editor": all of them) over facts. */
export function runArticleRules(f: ArticleFacts, ctx: RuleContext = {}, scope: "audit" | "editor" = "audit"): Finding[] {
  return ARTICLE_RULES.filter((r) => scope === "editor" || r.scope === "audit").flatMap((r) => r.run(f, ctx));
}

/** The audit score: 1 minus 0.15 per error, 0.07 per warning, 0.02 per notice (issue-details.ts explains it). */
export function auditScore(findings: Finding[]): number {
  const penalty = findings.reduce((s, f) => s + (f.severity === "error" ? 0.15 : f.severity === "warning" ? 0.07 : 0.02), 0);
  return Math.max(0, Math.round((1 - penalty) * 100) / 100);
}
