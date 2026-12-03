import { aiCrawlerAllowed, type AiCrawler, type AiCrawlerPolicy } from "./ai-crawlers";
import { rulesAllow } from "./robots-rules";

/**
 * Content Signals (D-125): how a crawler's operator may USE what it fetched, stated in robots.txt next to the rules
 * that say what it may FETCH. Specification read 2026-12-03 at https://contentsignals.org/ (Cloudflare's Content
 * Signals Policy, CC0) and https://developers.cloudflare.com/bots/additional-configurations/managed-robots-txt/
 * (page dated 2026-11-02). The spec defines exactly three signals, each `yes` or `no`, written as one
 * `Content-Signal:` line inside a `User-Agent` group:
 *
 *   search    building a search index and providing search results (e.g., returning hyperlinks and short excerpts
 *             from your website's contents). Search does not include providing AI-generated search summaries.
 *   ai-input  inputting content into one or more AI models (e.g., retrieval augmented generation, grounding, or other
 *             real-time taking of content for generative AI search answers).
 *   ai-train  training or fine-tuning AI models.
 *
 * A signal left out neither grants nor restricts. Cloudflare also tests an optional `use=` extension; it is not part
 * of the published spec and is not written here.
 *
 * Mapping from the AI crawler policy (Settings → Search & SEO → Robots.txt & AI crawlers, D-124), nothing invented:
 * - `ai-input` ← "Answer engines (AI search and citations)": those crawlers fetch pages to answer a question and cite
 *   them, which is the spec's ai-input.
 * - `ai-train` ← "Model training".
 * - `search` ← whether the group may crawl the site at all (`/` allowed by its rules): the policy has no switch for
 *   classic search, and the site is built to be found, so it is `yes` unless the robots.txt rules shut the group out.
 * An AI crawler's own group follows its own decision for its own purpose (a per-crawler exception included) and the
 * policy for the other purpose: GPTBot allowed as an exception while training is blocked says ai-train=yes, every
 * other group ai-train=no. A blocked crawler's group (`Disallow: /`) gets no line: it may not fetch anything.
 */
export const CONTENT_SIGNALS_SPEC_URL = "https://contentsignals.org/";

export type ContentSignal = { search: boolean; aiInput: boolean; aiTrain: boolean };

const yn = (b: boolean) => (b ? "yes" : "no");

/** The line's value, in the order of the spec's examples: `ai-train=no, search=yes, ai-input=yes`. */
export function contentSignalValue(s: ContentSignal): string {
  return `ai-train=${yn(s.aiTrain)}, search=${yn(s.search)}, ai-input=${yn(s.aiInput)}`;
}

type Rules = readonly { key: string; value: string }[];

/** The signal of the `*` group, and of every group that starts from it (crawlers the extra rules name). */
export function contentSignalFor(policy: AiCrawlerPolicy, rules: Rules): ContentSignal {
  return { search: rulesAllow(rules, "/"), aiInput: policy.search === "allow", aiTrain: policy.training === "allow" };
}

/** An AI crawler's group: null when the crawler is blocked (no line). */
export function aiCrawlerContentSignal(c: AiCrawler, policy: AiCrawlerPolicy, rules: Rules): ContentSignal | null {
  if (!aiCrawlerAllowed(c, policy)) return null;
  return {
    search: rulesAllow(rules, "/"),
    aiInput: c.purpose === "search" ? true : policy.search === "allow",
    aiTrain: c.purpose === "training" ? true : policy.training === "allow",
  };
}

/**
 * The Content Signals Policy as published at contentsignals.org (and in Cloudflare's managed robots.txt), as robots.txt
 * comments. It gives the lines their meaning, so robots.txt carries it whenever it carries Content-Signal lines.
 */
export const CONTENT_SIGNALS_POLICY: readonly string[] = [
  "# As a condition of accessing this website, you agree to",
  "# abide by the following content signals:",
  "",
  "# (a)  If a content-signal = yes, you may collect content",
  "# for the corresponding use.",
  "# (b)  If a content-signal = no, you may not collect content",
  "# for the corresponding use.",
  "# (c)  If the website operator does not include a content",
  "# signal for a corresponding use, the website operator",
  "# neither grants nor restricts permission via content signal",
  "# with respect to the corresponding use.",
  "",
  "# The content signals and their meanings are:",
  "",
  "# search: building a search index and providing search",
  "# results (e.g., returning hyperlinks and short excerpts",
  "# from your website's contents).  Search does not include",
  "# providing AI-generated search summaries.",
  "# ai-input: inputting content into one or more AI models",
  "# (e.g., retrieval augmented generation, grounding, or other",
  "# real-time taking of content for generative AI search",
  "# answers).",
  "# ai-train: training or fine-tuning AI models.",
  "",
  "# ANY RESTRICTIONS EXPRESSED VIA CONTENT SIGNALS ARE EXPRESS",
  "# RESERVATIONS OF RIGHTS UNDER ARTICLE 4 OF THE EUROPEAN",
  "# UNION DIRECTIVE 2019/790 ON COPYRIGHT AND RELATED RIGHTS",
  "# IN THE DIGITAL SINGLE MARKET.",
  "",
];
