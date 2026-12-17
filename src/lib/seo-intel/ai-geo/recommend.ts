import { headingsOf, linksOf } from "../article-rules";
import { fingerprint, type Candidate, type Evidence } from "../rules";
import type { MentionType } from "./classify";

/**
 * KAN-223 (D-428): evidence-backed suggestions to make a verified page answer a tracked question more clearly (pure).
 *
 * A suggestion is made only when BOTH hold:
 * 1. the observations show a gap: at least `minSamples` answered observations of the query in the window, and the
 *    target page is a linked citation in fewer than half of them (unavailable observations are not answers);
 * 2. the page itself shows the matching shortcoming, measured from its Markdown or the latest site audit:
 *    - concise_answer: its first paragraph is longer than CONCISE_MAX_WORDS words (no short direct answer up front);
 *    - question_heading: no H2/H3 shares at least half of the question's significant words;
 *    - original_findings: no table and no code block while other sites are cited for the question;
 *    - provenance: no external source linked, or no updated date shown;
 *    - structured_data: the latest site audit found a structured data problem on the page.
 * Every suggestion goes to the review queue (category `ai_answer`, which no drafting automation acts on), says what was
 * measured, and passes `assertNoRankingPromise`. Nothing is written into the article and nothing is published.
 */
export const GEO_RULES = ["concise_answer", "question_heading", "original_findings", "provenance", "structured_data"] as const;
export type GeoRule = (typeof GEO_RULES)[number];
export const CONCISE_MAX_WORDS = 60;
export const GEO_METHOD = "ai-geo-recommend-v1";

export type GeoItem = { id: string; query: string; intent: string; locale: string; market: string; targetPath: string };
export type GeoPage = { path: string; url: string; articleId: string | null; title: string; body: string; updatedAt: string | null };
export type GeoObservation = { observedOn: string; provider: string; mentionType: MentionType; canonicalCitedUrls: string[]; sourceDomains: string[] };
export type SdIssue = { check: string; severity: string; message: string; scannedOn: string };

/** Wording that promises an outcome nobody controls. Every suggestion is checked against it; a match is refused. */
const PROMISE = /\b(guarantee[sd]?|guaranteeing|will (rank|appear first|be cited|get cited|be featured)|rank(?:ing)? (?:#|number |no\.? ?)1|(?:top|first) (?:spot|position|result|page)s?|boosts? (?:your )?rank(?:ing)?s?|outrank|ensures? (?:a )?(?:citation|visibility|ranking)s?|always (?:be )?cited)\b/i;

export class RankingPromiseError extends Error {}

export function assertNoRankingPromise(...texts: string[]): void {
  for (const t of texts) {
    const m = PROMISE.exec(t);
    if (m) throw new RankingPromiseError(`Unsupported promise refused: "${m[0]}". Suggestions describe what was measured, never an outcome.`);
  }
}

const STOP = new Set("the a an and or of to in on for with is are was were be how what why which when where who can does do should vs versus your you my i it its this that from by at as into about using use best".split(" "));
export const significantWords = (s: string) => [...new Set(s.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.-]*/gu)?.map((w) => w.replace(/[.-]+$/, "")).filter((w) => w.length >= 3 && !STOP.has(w)) ?? [])];

const fenceFree = (body: string) => body.replace(/(```|~~~)[\s\S]*?\1/g, "\n");

/** What the page's Markdown shows (pure). */
export function pageSignals(body: string, question: string) {
  const blocks = fenceFree(body)
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const lead = blocks.find((b) => !/^(#|!\[|\||[-*+] |>|<|\d+\. |import |export )/.test(b)) ?? "";
  const leadWords = lead ? lead.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").split(/\s+/).filter(Boolean).length : 0;
  const q = significantWords(question);
  const headings = headingsOf(body).filter((h) => h.level === 2 || h.level === 3);
  const overlap = headings.map((h) => {
    const w = new Set(significantWords(h.text));
    return { text: h.text, share: q.length ? q.filter((x) => w.has(x)).length / q.length : 0 };
  });
  const best = overlap.sort((a, b) => b.share - a.share)[0] ?? null;
  const lines = body.split("\n");
  const tables = lines.filter((l, i) => /^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? "")).length;
  const codeBlocks = (body.match(/^\s*(```|~~~)/gm) ?? []).length / 2;
  const { external } = linksOf(body);
  return { leadWords, headings: headings.length, bestHeading: best, questionWords: q, tables, codeBlocks: Math.floor(codeBlocks), externalLinks: external.length };
}

export type GeoInput = {
  item: GeoItem;
  page: GeoPage;
  observations: GeoObservation[];
  sdIssues: SdIssue[];
  window: { from: string; to: string };
  minSamples: number;
  siteHost: string;
};

export type GeoEvaluation = { itemId: string; query: string; targetPath: string; verdict: "gap" | "no_gap" | "insufficient_data"; answered: number; targetCited: number; unavailable: number; rules: GeoRule[] };

const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

export function geoCandidates(input: GeoInput): { evaluation: GeoEvaluation; candidates: Candidate[] } {
  const { item, page, window: w } = input;
  const answered = input.observations.filter((o) => o.mentionType !== "unavailable");
  const unavailable = input.observations.length - answered.length;
  const targetCited = answered.filter((o) => o.canonicalCitedUrls.some((u) => u.replace(/\/+$/, "") === page.url.replace(/\/+$/, ""))).length;
  const base: GeoEvaluation = { itemId: item.id, query: item.query, targetPath: item.targetPath, verdict: "insufficient_data", answered: answered.length, targetCited, unavailable, rules: [] };
  if (answered.length < input.minSamples) return { evaluation: base, candidates: [] };
  if (targetCited * 2 >= answered.length) return { evaluation: { ...base, verdict: "no_gap" }, candidates: [] };

  const period = `${w.from}..${w.to}`;
  const counts = { linked: 0, unlinked: 0, absent: 0 };
  for (const o of answered) counts[o.mentionType === "linked_citation" ? "linked" : o.mentionType === "unlinked_mention" ? "unlinked" : "absent"]++;
  const others = new Map<string, number>();
  for (const o of answered) for (const d of new Set(o.sourceDomains)) if (d && d !== input.siteHost && !d.endsWith(`.${input.siteHost}`)) others.set(d, (others.get(d) ?? 0) + 1);
  const topOthers = [...others].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  const observed: Evidence[] = [
    { metric: "ai_answers_observed", period, value: answered.length, valueText: `${answered.length} answered observation(s) of "${item.query}" (${[...new Set(answered.map((o) => o.provider))].sort().join(", ")}); ${unavailable} unavailable, not counted`, source: "rule", basis: "actual", detail: { method: GEO_METHOD, first: answered.map((o) => o.observedOn).sort()[0], last: answered.map((o) => o.observedOn).sort().at(-1) } },
    { metric: "target_cited", period, value: targetCited, valueText: `${page.path} cited in ${targetCited} of ${answered.length} (${pct(targetCited, answered.length)}); linked ${counts.linked}, unlinked mention ${counts.unlinked}, absent ${counts.absent}`, source: "rule", basis: "actual", detail: counts },
    ...(topOthers.length ? [{ metric: "cited_instead", period, value: topOthers.length, valueText: topOthers.map(([d, n]) => `${d} (${n})`).join(", "), source: "rule" as const, basis: "actual" as const }] : []),
  ];
  const s = pageSignals(page.body, item.query);
  const out: Candidate[] = [];
  const push = (rule: GeoRule, problem: string, proposedAction: string, pageEvidence: Evidence[], inputs: Candidate["inputs"]) => {
    const expectedImpact = "Not a forecast. A clearer, sourced answer is easier for readers and assistants to quote; no assistant or search engine commits to citing a page.";
    assertNoRankingPromise(problem, proposedAction, expectedImpact);
    out.push({
      fingerprint: fingerprint("ai_answer", rule, page.path, item.query.toLowerCase()),
      category: "ai_answer",
      ruleKey: `ai_answer.${rule}`,
      articleId: page.articleId,
      url: page.url,
      query: item.query,
      problem,
      proposedAction,
      evidence: [...observed, ...pageEvidence],
      inputs: { relevance: page.articleId ? 1 : 0.5, qualityGap: 1 - targetCited / answered.length, ...inputs },
      confidence: answered.length >= input.minSamples * 2 ? "medium" : "low",
      expectedImpact,
    });
  };
  if (s.leadWords > CONCISE_MAX_WORDS)
    push(
      "concise_answer",
      `The page opens with a ${s.leadWords}-word paragraph; the question "${item.query}" has no short, direct answer up front.`,
      `Add a direct answer of about ${CONCISE_MAX_WORDS} words or fewer near the top, in plain words, that you can stand behind; keep the detail below it.`,
      [{ metric: "lead_paragraph_words", period: "current", value: s.leadWords, source: "cms", basis: "actual" }],
      { effort: 0.2 },
    );
  if (!s.bestHeading || s.bestHeading.share < 0.5)
    push(
      "question_heading",
      `No section heading matches the question "${item.query}"${s.bestHeading ? ` (closest: "${s.bestHeading.text}", ${pct(Math.round(s.bestHeading.share * 100), 100)} of its words)` : " (the page has no H2 or H3)"}.`,
      "Add or rename one H2 or H3 so it states the reader's question, with the answer in the paragraph right under it.",
      [{ metric: "heading_match", period: "current", value: s.bestHeading?.share ?? 0, valueText: `${s.headings} H2/H3 heading(s); question words: ${s.questionWords.join(", ") || "—"}`, source: "cms", basis: "actual" }],
      { effort: 0.2 },
    );
  if (s.tables === 0 && s.codeBlocks === 0 && topOthers.length)
    push(
      "original_findings",
      `The page has no table or code example, while other sites are cited for "${item.query}".`,
      "If you have results of your own (a measurement, a configuration you ran, a reproducible example), add them with how you got them. Do not add figures you have not checked.",
      [{ metric: "original_material", period: "current", value: 0, valueText: "0 tables, 0 code blocks", source: "cms", basis: "actual" }],
      { effort: 0.6 },
    );
  if (s.externalLinks === 0 || !page.updatedAt)
    push(
      "provenance",
      `${s.externalLinks === 0 ? "The page links to no external source" : "The page links to its sources"}${page.updatedAt ? "" : " and shows no updated date"}.`,
      "Cite the primary sources the answer relies on (official documentation, specifications, release notes) and keep the reviewed date current when you check the facts.",
      [
        { metric: "external_links", period: "current", value: s.externalLinks, source: "cms", basis: "actual" },
        { metric: "updated_at", period: "current", value: null, valueText: page.updatedAt ?? "none", source: "cms", basis: page.updatedAt ? "actual" : "missing" },
      ],
      { effort: 0.3 },
    );
  const sd = input.sdIssues.filter((i) => /^(faq_schema|custom_schema|json_ld)/.test(i.check));
  if (sd.length)
    push(
      "structured_data",
      `The latest site audit (${sd[0]!.scannedOn}) found ${sd.length} structured data problem(s) on this page.`,
      "Fix the structured data so it says exactly what the page shows; do not add markup for questions or answers readers cannot see.",
      sd.slice(0, 5).map((i): Evidence => ({ metric: "structured_data_issue", period: i.scannedOn, value: null, valueText: `${i.check} (${i.severity}): ${i.message}`, source: "crawl", basis: "actual" })),
      { effort: 0.2 },
    );
  return { evaluation: { ...base, verdict: "gap", rules: out.map((c) => c.ruleKey.slice("ai_answer.".length) as GeoRule) }, candidates: out };
}
