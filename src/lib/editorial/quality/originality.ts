import { containment, copiedParagraphs, jaccard, proseParagraphs, proseTexts, shingleSet, sourceOverlap, type ShingleSource } from "./shingles";

/**
 * Originality (KAN-171, D-389): a deterministic score of how much an article is its own, next to the Editorial Quality
 * Reviewer's opinion (the "originality" editorial check), which alone let generic or derivative text through.
 *
 * Five parts, each 0 (worst) to 1 (best), weighted into a score of 0–100:
 * - source (30%)       the largest share of the article's wording found in one research source (retrieved excerpts);
 * - corpus (20%)       the largest share found in one of the site's own published posts;
 * - boilerplate (20%)  generic introductions, filler and marketing phrases per 100 words (the writer's own list,
 *                      seo-agent app/flows/writing.py, kept in step by a test);
 * - repetition (15%)   the share of paragraphs that repeat an earlier paragraph of the article;
 * - contribution (15%) what only this article has: Lab output that ran, the author's notes or approved experiences,
 *                      and diagrams the site drew. Two of them give the full 15%.
 * A part that cannot be measured (no research text or no published posts on record) is left out and the rest weighted up.
 * Quotes, block quotes and code are left out of every comparison (shingles.ts).
 *
 * A score under your minimum is a warning, as is a generic introduction. Copying a source is a blocker (the mandatory
 * source_copying check): a paragraph mostly found in one source, or more of the article than your limit found in one.
 */

export type OriginalitySettings = {
  /** A score under it is a warning. Null: the score is reported only. */
  minScore: number | null;
  /** The share of the article's wording found in a single source above which source_copying fails. */
  sourceOverlap: number;
  /** The share of one paragraph's wording found in a single source at which the paragraph is a copy. */
  paragraphCopy: number;
};

/**
 * D-389: unlike the other limits, copying starts on. An article that copies a source paragraph is not the site's
 * writing, whatever else holds; the limits can be raised (to 100%) but a missing setting never turns the check off.
 */
export const DEFAULT_ORIGINALITY: OriginalitySettings = { minScore: 60, sourceOverlap: 0.15, paragraphCopy: 0.6 };

/** A paragraph needs this many words to be judged a copy (a short sentence matching a source is not copying). */
export const COPY_MIN_WORDS = 20;

export const WEIGHTS = { source: 0.3, corpus: 0.2, boilerplate: 0.2, repetition: 0.15, contribution: 0.15 } as const;

/** The writer's generic introductions (writing.py GENERIC_INTRO). */
export const GENERIC_INTRO =
  /^(in (today'?s|the|this) (fast[- ]paced|ever[- ]evolving|ever[- ]changing|rapidly (changing|evolving)|modern|digital) (world|landscape|era|age)|in this (article|post|blog post|guide|tutorial)[, ]+(we|you|i)('ll| will| are going to)|have you ever (wondered|struggled|found yourself)|in recent years,|as (technology|the cloud|ai|software) (continues to|keeps) (evolve|grow|advance)|(imagine|picture this)\b|welcome to\b|in the (world|realm) of\b)/i;

/** The writer's filler and marketing phrases (writing.py PHRASES, same order; a test keeps the two in step). */
export const BOILERPLATE_PHRASES: readonly string[] = [
  "it is worth noting that", "it's worth noting that", "it is important to note", "it's important to note",
  "needless to say", "at the end of the day", "let's dive in", "let's dive deep", "let's dive into", "without further ado",
  "delve into", "delves into", "in conclusion,", "to sum up,", "to summarize,", "in summary,", "game-changer", "game changer",
  "unlock the power", "unlock the full potential", "unleash the power", "harness the power", "seamless",
  "cutting-edge", "revolutionize", "revolutionizes", "revolutionary", "supercharge", "elevate your", "take your .* to the next level",
  "next level", "look no further", "in today's digital", "a testament to", "plays a crucial role", "plays a pivotal role",
  "navigate the complexities", "ever-evolving", "the power of", "best-in-class", "world-class", "state-of-the-art",
];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// As writing.py builds it: phrases starting with a letter are matched at a word start, as regular expressions; the
// others literally.
const PHRASE_RE = new RegExp(BOILERPLATE_PHRASES.map((p) => (/^[a-z0-9]/i.test(p) ? `\\b${p}` : escape(p))).join("|"), "gi");

export type BoilerplateFinding = { intro: string | null; phrases: Record<string, number>; hits: number; per100: number };

/** Generic introduction and filler phrases in the article's prose (quotes and code left out of the phrase count). */
export function boilerplateOf(body: string, words: number): BoilerplateFinding {
  const first = proseTexts(body)[0] ?? "";
  const intro = GENERIC_INTRO.test(first) ? first.slice(0, 200) : null;
  const phrases: Record<string, number> = {};
  for (const para of proseTexts(body)) {
    for (const m of para.matchAll(PHRASE_RE)) phrases[m[0].toLowerCase()] = (phrases[m[0].toLowerCase()] ?? 0) + 1;
  }
  const hits = Object.values(phrases).reduce((a, b) => a + b, 0) + (intro ? 2 : 0);
  return { intro, phrases, hits, per100: words ? (hits * 100) / words : 0 };
}

/**
 * The share of paragraphs (of 8 words or more) that repeat an earlier paragraph exactly or nearly (Jaccard ≥ 0.8). The
 * first occurrence is the original, so two identical paragraphs out of three give 1/3.
 */
export function repeatedParagraphRatio(paragraphs: string[][]): number {
  const paras = paragraphs.filter((p) => p.length >= 8).slice(0, 300);
  if (paras.length < 2) return 0;
  const sets = paras.map((p) => shingleSet([p]));
  const repeated = new Set<number>();
  for (let i = 0; i < paras.length; i++) {
    for (let j = i + 1; j < paras.length; j++) {
      if (paras[i]!.join(" ") === paras[j]!.join(" ") || (sets[i]!.size && sets[j]!.size && jaccard(sets[i]!, sets[j]!) >= 0.8)) {
        repeated.add(j);
      }
    }
  }
  return repeated.size / paras.length;
}

export type Contributions = { lab: number; author: number; diagrams: number };

export type OriginalityInput = {
  body: string;
  sources: ShingleSource[];
  /** The closest published post by shingles, computed by facts.ts (null: none, or no corpus). */
  corpus: { path: string; title: string; jaccard: number; containment: number } | null;
  contributions: Contributions;
  settings: OriginalitySettings;
  /** Parts the caller has no record for (the published-post baseline has no contributions on record). */
  measure?: { contribution?: boolean };
};

export type Copy = { paragraph: number; share: number; words: number; excerpt: string; source: string; url: string | null };

export type OriginalityResult = {
  score: number;
  /** Each part from 0 to 1; null when it could not be measured (no research text, no published posts). */
  parts: Record<keyof typeof WEIGHTS, number | null>;
  words: number;
  shingles: number;
  source: { compared: number; top: { ref: string; url: string | null; share: number } | null; copies: Copy[]; blocked: boolean };
  corpus: OriginalityInput["corpus"];
  boilerplate: BoilerplateFinding;
  repeatedRatio: number;
  contributions: Contributions;
};

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** The article's originality. Pure; bounded by MAX_SHINGLES per text and 300 paragraphs. */
export function originalityOf(input: OriginalityInput): OriginalityResult {
  const paragraphs = proseParagraphs(input.body);
  const words = paragraphs.reduce((n, p) => n + p.length, 0);
  const article = shingleSet(paragraphs);
  const sources = input.sources.map((s) => ({ ...s, set: shingleSet(proseParagraphs(s.text)) })).filter((s) => s.set.size > 0);
  const sets = sources.map((s) => s.set);
  const overlap = sourceOverlap(article, sets).sort((a, b) => b.share - a.share)[0] ?? null;
  const copies: Copy[] = copiedParagraphs(paragraphs, sets, { minWords: COPY_MIN_WORDS, share: input.settings.paragraphCopy }).map((c) => ({
    paragraph: c.paragraph,
    share: round3(c.share),
    words: c.words,
    excerpt: c.excerpt,
    source: sources[c.source]!.ref,
    url: sources[c.source]!.url,
  }));
  const topShare = overlap?.share ?? 0;
  const boilerplate = boilerplateOf(input.body, words);
  const repeatedRatio = repeatedParagraphRatio(paragraphs);
  const c = input.contributions;
  const signals = (c.lab > 0 ? 1 : 0) + (c.author > 0 ? 1 : 0) + (c.diagrams > 0 ? 1 : 0);
  const parts: OriginalityResult["parts"] = {
    source: sources.length ? clamp(1 - topShare / 0.3) : null,
    corpus: input.corpus ? clamp(1 - Math.max(input.corpus.containment, input.corpus.jaccard) / 0.5) : null,
    boilerplate: clamp(1 - boilerplate.per100 / 2),
    repetition: clamp(1 - repeatedRatio / 0.25),
    contribution: input.measure?.contribution === false ? null : clamp(signals / 2),
  };
  // A part that could not be measured is left out and the others are weighted up, so a missing comparison neither
  // rewards nor punishes the article.
  const measured = (Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]).filter((k) => parts[k] !== null);
  const weight = measured.reduce((n, k) => n + WEIGHTS[k], 0);
  const score = words && weight ? Math.round((100 * measured.reduce((n, k) => n + WEIGHTS[k] * parts[k]!, 0)) / weight) : 0;
  return {
    score,
    parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v === null ? null : round3(v)])) as OriginalityResult["parts"],
    words,
    shingles: article.size,
    source: {
      compared: sources.length,
      top: overlap && sources[overlap.source] ? { ref: sources[overlap.source]!.ref, url: sources[overlap.source]!.url, share: round3(overlap.share) } : null,
      copies,
      blocked: copies.length > 0 || topShare > input.settings.sourceOverlap,
    },
    corpus: input.corpus,
    boilerplate,
    repeatedRatio: round3(repeatedRatio),
    contributions: c,
  };
}

/** The closest published post by shingles (containment of the article in it, then Jaccard). Pure. */
export function closestPost(body: string, corpus: { path: string; title: string; body: string }[]): OriginalityInput["corpus"] {
  const article = shingleSet(proseParagraphs(body));
  if (!article.size) return null;
  let best: OriginalityInput["corpus"] = null;
  for (const d of corpus) {
    const set = shingleSet(proseParagraphs(d.body));
    if (!set.size) continue;
    const c = containment(article, set);
    if (!best || c > best.containment) best = { path: d.path, title: d.title, containment: round3(c), jaccard: round3(jaccard(article, set)) };
  }
  return best;
}
