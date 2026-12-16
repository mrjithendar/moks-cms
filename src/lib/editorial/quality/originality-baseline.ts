import { containment, jaccard, proseParagraphs, shingleSet } from "./shingles";
import { DEFAULT_ORIGINALITY, originalityOf, type OriginalityResult, type OriginalitySettings } from "./originality";

/**
 * Originality baseline over the published articles (KAN-171, D-389): what the score says about what is already live, so
 * the minimum can be chosen from real numbers before it warns anyone. Pure: the caller reads the posts (read only, see
 * scripts/originality-baseline.ts) and nothing here writes anywhere.
 *
 * Each post is compared with every other post (its closest one by containment). Research text and the article's
 * contributions are not on record for most published posts, so those two parts are left out of the score (the same
 * rule as for a draft with nothing to compare: unmeasured parts are weighted out) and reported as such.
 */
export type BaselinePost = { id: string; path: string; title: string; body: string };

export type BaselineRow = {
  id: string;
  path: string;
  title: string;
  score: number;
  words: number;
  closest: { path: string; containment: number; jaccard: number } | null;
  boilerplatePer100: number;
  genericIntro: boolean;
  repeatedRatio: number;
};

export type BaselineReport = {
  posts: number;
  scored: number;
  minScore: number | null;
  belowMinimum: number;
  distribution: { min: number; p10: number; median: number; p90: number; max: number } | null;
  genericIntros: number;
  /** Pairs of published posts where one has 30% or more of its wording in the other. */
  overlappingPairs: { path: string; other: string; containment: number }[];
  lowest: BaselineRow[];
  rows: BaselineRow[];
};

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const quantile = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]!;

export function originalityBaseline(posts: BaselinePost[], settings: OriginalitySettings = DEFAULT_ORIGINALITY, opts: { lowest?: number } = {}): BaselineReport {
  const sets = posts.map((p) => shingleSet(proseParagraphs(p.body)));
  const rows: BaselineRow[] = [];
  const pairs: BaselineReport["overlappingPairs"] = [];
  for (let i = 0; i < posts.length; i++) {
    const p = posts[i]!;
    if (!sets[i]!.size) continue;
    let closest: BaselineRow["closest"] = null;
    for (let j = 0; j < posts.length; j++) {
      if (i === j || !sets[j]!.size) continue;
      const c = containment(sets[i]!, sets[j]!);
      if (!closest || c > closest.containment) closest = { path: posts[j]!.path, containment: round3(c), jaccard: round3(jaccard(sets[i]!, sets[j]!)) };
    }
    if (closest && closest.containment >= 0.3) pairs.push({ path: p.path, other: closest.path, containment: closest.containment });
    const o: OriginalityResult = originalityOf({
      body: p.body,
      sources: [],
      corpus: closest ? { path: closest.path, title: "", containment: closest.containment, jaccard: closest.jaccard } : null,
      contributions: { lab: 0, author: 0, diagrams: 0 },
      settings,
      measure: { contribution: false },
    });
    rows.push({ id: p.id, path: p.path, title: p.title, score: o.score, words: o.words, closest, boilerplatePer100: round3(o.boilerplate.per100), genericIntro: o.boilerplate.intro !== null, repeatedRatio: o.repeatedRatio });
  }
  const scores = rows.map((r) => r.score).sort((a, b) => a - b);
  const min = settings.minScore;
  return {
    posts: posts.length,
    scored: rows.length,
    minScore: min,
    belowMinimum: min === null ? 0 : rows.filter((r) => r.score < min).length,
    distribution: scores.length ? { min: scores[0]!, p10: quantile(scores, 0.1), median: quantile(scores, 0.5), p90: quantile(scores, 0.9), max: scores[scores.length - 1]! } : null,
    genericIntros: rows.filter((r) => r.genericIntro).length,
    overlappingPairs: pairs.sort((a, b) => b.containment - a.containment),
    lowest: [...rows].sort((a, b) => a.score - b.score || a.path.localeCompare(b.path)).slice(0, opts.lowest ?? 20),
    rows,
  };
}

/** The report as Markdown, for a person to read. */
export function renderBaselineMarkdown(r: BaselineReport): string {
  const d = r.distribution;
  const lines = [
    "# Originality baseline (published articles, read only)",
    "",
    `Posts read: ${r.posts}. Scored: ${r.scored} (posts with no prose are left out).`,
    "Research text and contributions are not on record for published posts, so the score here uses wording overlap with the other posts, boilerplate and repetition only.",
    "",
    d ? `Scores: min ${d.min}, 10th percentile ${d.p10}, median ${d.median}, 90th percentile ${d.p90}, max ${d.max}.` : "No scores.",
    r.minScore === null ? "No minimum is set." : `Below the minimum of ${r.minScore}: ${r.belowMinimum} of ${r.scored}.`,
    `Generic introductions: ${r.genericIntros}.`,
    "",
    "## Lowest scores",
    "",
    "| Score | Post | Closest post (share of wording) | Boilerplate per 100 words | Repeated paragraphs |",
    "| --- | --- | --- | --- | --- |",
    ...r.lowest.map((x) => `| ${x.score} | ${x.path} | ${x.closest ? `${x.closest.path} (${Math.round(x.closest.containment * 100)}%)` : "none"} | ${x.boilerplatePer100} | ${Math.round(x.repeatedRatio * 100)}% |`),
    "",
    "## Posts with 30% or more of their wording in another post",
    "",
    ...(r.overlappingPairs.length ? r.overlappingPairs.map((p) => `- ${p.path} → ${p.other}: ${Math.round(p.containment * 100)}%`) : ["None."]),
  ];
  return lines.join("\n");
}
