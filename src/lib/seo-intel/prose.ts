import type { Nodes, Root, RootContent } from "mdast";
import { parseMarkdown } from "./changeset";

/**
 * The prose of an article and its readability (D-134). Pure and browser-safe: the editor's live SEO analysis runs it
 * on every pause in typing, the rules in article-rules.ts read it. Formulas, thresholds and limits are in
 * docs/seo/LIVE_ANALYSIS.md.
 *
 * Prose = what a reader reads as running text: headings, paragraphs (also inside lists and quotes). The body is parsed
 * with the same remark setup as the site (GFM, directives) and these are left out: code blocks and inline code, raw
 * HTML, MDX JSX/expressions, directives (callouts, figures, embeds…), tables, images, link/footnote definitions.
 */

/** Conventional thresholds (no site setting): Flesch's 25 is the news desk's default minimum (seo-agent news quality). */
export const READABILITY = {
  /** A sentence longer than this many words is long… */
  sentenceWords: 20,
  /** …and more than this share of long sentences is flagged. */
  longSentenceShare: 0.25,
  /** A paragraph longer than this many words is flagged. */
  paragraphWords: 150,
  /** More than this many words of prose without a subheading is flagged. */
  sectionWords: 300,
  /** More than this share of passive sentences is flagged. */
  passiveShare: 0.1,
  /** A Flesch reading ease below this is flagged. */
  minReadingEase: 25,
} as const;

export type ProseBlock = { kind: "heading"; level: number; text: string } | { kind: "paragraph"; text: string };
export type Prose = { blocks: ProseBlock[]; paragraphs: string[]; headings: { level: number; text: string }[] };

/** Node types that are not running text. MDX types are listed too, in case a body is ever parsed as MDX. */
const NOT_PROSE = new Set([
  "code",
  "inlineCode",
  "html",
  "mdxJsxFlowElement",
  "mdxJsxTextElement",
  "mdxFlowExpression",
  "mdxTextExpression",
  "mdxjsEsm",
  "containerDirective",
  "leafDirective",
  "textDirective",
  "table",
  "yaml",
  "toml",
  "math",
  "inlineMath",
  "definition",
  "footnoteDefinition",
  "footnoteReference",
  "image",
  "imageReference",
  "thematicBreak",
]);

function inlineText(node: Nodes): string {
  if (NOT_PROSE.has(node.type)) return "";
  if (node.type === "text") return node.value;
  if (node.type === "break") return " ";
  return "children" in node ? (node.children as Nodes[]).map(inlineText).join("") : "";
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function collect(nodes: readonly RootContent[], out: ProseBlock[]) {
  for (const n of nodes) {
    if (NOT_PROSE.has(n.type)) continue;
    if (n.type === "heading") {
      const text = clean(inlineText(n));
      if (text) out.push({ kind: "heading", level: n.depth, text });
    } else if (n.type === "paragraph") {
      const text = clean(inlineText(n));
      if (text) out.push({ kind: "paragraph", text });
    } else if (n.type === "list" || n.type === "listItem" || n.type === "blockquote") {
      collect(n.children as RootContent[], out);
    }
  }
}

/** Headings and paragraphs of a Markdown body, in order, as plain text. */
export function proseOf(markdown: string): Prose {
  const blocks: ProseBlock[] = [];
  collect((parseMarkdown(markdown) as Root).children, blocks);
  return {
    blocks,
    paragraphs: blocks.flatMap((b) => (b.kind === "paragraph" ? [b.text] : [])),
    headings: blocks.flatMap((b) => (b.kind === "heading" ? [{ level: b.level, text: b.text }] : [])),
  };
}

/** Words: runs of letters/digits, keeping "don't", "server-side", "Node.js" and "1.30" whole. */
export function wordsOf(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+(?:['’.\-][\p{L}\p{N}]+)*/gu) ?? [];
}

/** Abbreviations whose full stop does not end a sentence. */
const ABBREVIATIONS = /(?:^|\s)(?:e\.g|i\.e|etc|vs|cf|approx|incl|Mr|Mrs|Ms|Dr|Prof|St|No|Fig|Inc|Ltd|Jr|Sr)\.$/i;

/** Sentences of one paragraph: a split after . ! ? … (and closing quotes) before a capital letter or a digit. */
export function sentencesOf(paragraph: string): string[] {
  const parts = paragraph.split(/(?<=[.!?…]['"”’)\]]*)\s+(?=['"“‘(\[]*[\p{Lu}\p{N}])/u);
  const out: string[] = [];
  for (const part of parts) {
    if (out.length && ABBREVIATIONS.test(out[out.length - 1]!)) out[out.length - 1] += ` ${part}`;
    else out.push(part);
  }
  return out.map((s) => s.trim()).filter((s) => wordsOf(s).length > 0);
}

/**
 * English syllables by vowel groups (the seo-agent's news readability uses the same rule): count runs of a, e, i, o,
 * u, y; a final silent "e" does not count (except in "-le" and "-ee"); at least one. A word without letters (a
 * number) counts as one syllable.
 */
export function syllables(word: string): number {
  const w = word.toLowerCase().normalize("NFKD").replace(/[^a-z]/g, "");
  if (!w) return 1;
  let n = w.match(/[aeiouy]+/g)?.length ?? 0;
  if (w.endsWith("e") && n > 1 && !w.endsWith("le") && !w.endsWith("ee")) n -= 1;
  return Math.max(1, n);
}

/** Flesch reading ease: 206.835 − 1.015 × (words ÷ sentences) − 84.6 × (syllables ÷ words). Higher is easier. */
export function fleschReadingEase(words: number, sentences: number, syllableCount: number): number | null {
  if (words === 0 || sentences === 0) return null;
  return Math.round((206.835 - 1.015 * (words / sentences) - 84.6 * (syllableCount / words)) * 10) / 10;
}

/** Flesch's own bands. */
export function readingEaseBand(score: number): string {
  if (score >= 90) return "very easy";
  if (score >= 80) return "easy";
  if (score >= 70) return "fairly easy";
  if (score >= 60) return "plain English";
  if (score >= 50) return "fairly difficult";
  if (score >= 30) return "difficult";
  return "very difficult";
}

/** Irregular past participles common in technical writing (regular ones end in -ed). */
const IRREGULAR_PARTICIPLES =
  "arisen|beaten|begun|bent|bitten|blown|bound|bred|broken|brought|built|burnt|bought|caught|chosen|cut|dealt|done|drawn|driven|eaten|fallen|fed|felt|fled|fought|found|forbidden|forgotten|forgiven|frozen|given|grown|heard|held|hidden|hit|hung|hurt|kept|known|laid|led|left|lent|let|lit|lost|made|meant|met|overridden|overwritten|paid|proven|put|quit|read|rebuilt|rewritten|ridden|risen|run|rung|said|seen|sent|set|sewn|shaken|shot|shown|shut|sold|sought|spent|split|spoken|spread|spun|stolen|struck|stuck|sung|sunk|swept|sworn|taken|taught|thought|thrown|told|torn|understood|undertaken|upheld|withdrawn|woken|won|worn|woven|wound|written";
/** -ed words that are not participles. */
const NOT_PARTICIPLES = new Set(["indeed", "need", "speed", "seed", "feed", "breed", "exceed", "proceed", "succeed", "hundred", "embed", "shred"]);
const PASSIVE = new RegExp(
  `\\b(?:am|is|are|was|were|be|been|being|get|gets|got|gotten|getting)\\s+(?:(?:not|never|also|often|always|usually|still|just|then|now|already|\\p{L}+ly)\\s+){0,2}(\\p{L}{2,}ed|${IRREGULAR_PARTICIPLES})\\b`,
  "giu",
);

/**
 * A simple passive-voice heuristic: a form of "be" or "get", up to two adverbs, then a past participle ("is deployed",
 * "was not built", "got rejected", "has been written"). Limits: it also counts adjectives that look like participles
 * ("is interested", "are based on"), misses participles not in the list, and is English-only.
 */
export function isPassive(sentence: string): boolean {
  for (const m of sentence.matchAll(PASSIVE)) if (!NOT_PARTICIPLES.has(m[1]!.toLowerCase())) return true;
  return false;
}

export type Readability = {
  words: number;
  sentences: number;
  paragraphs: number;
  syllables: number;
  /** Flesch reading ease; null when there is no prose yet. */
  readingEase: number | null;
  band: string | null;
  longSentenceShare: number;
  longSentences: string[];
  longParagraphs: { words: number; start: string }[];
  /** Stretches of prose longer than READABILITY.sectionWords without a subheading; `after` = the heading before it. */
  longSections: { words: number; after: string | null }[];
  passiveShare: number;
  passiveSentences: string[];
};

const excerpt = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function readabilityOf(prose: Prose): Readability {
  let words = 0;
  let syllableCount = 0;
  const sentences: string[] = [];
  const longParagraphs: Readability["longParagraphs"] = [];
  const longSections: Readability["longSections"] = [];
  let section = { words: 0, after: null as string | null };
  const closeSection = () => {
    if (section.words > READABILITY.sectionWords) longSections.push(section);
  };
  for (const b of prose.blocks) {
    if (b.kind === "heading") {
      closeSection();
      section = { words: 0, after: b.text };
      continue;
    }
    const w = wordsOf(b.text);
    words += w.length;
    syllableCount += w.reduce((s, x) => s + syllables(x), 0);
    section.words += w.length;
    if (w.length > READABILITY.paragraphWords) longParagraphs.push({ words: w.length, start: excerpt(b.text, 60) });
    sentences.push(...sentencesOf(b.text));
  }
  closeSection();
  const long = sentences.filter((s) => wordsOf(s).length > READABILITY.sentenceWords);
  const passive = sentences.filter(isPassive);
  const readingEase = fleschReadingEase(words, sentences.length, syllableCount);
  return {
    words,
    sentences: sentences.length,
    paragraphs: prose.paragraphs.length,
    syllables: syllableCount,
    readingEase,
    band: readingEase === null ? null : readingEaseBand(readingEase),
    longSentenceShare: sentences.length ? long.length / sentences.length : 0,
    longSentences: long.map((s) => excerpt(s)),
    longParagraphs,
    longSections,
    passiveShare: sentences.length ? passive.length / sentences.length : 0,
    passiveSentences: passive.map((s) => excerpt(s)),
  };
}
