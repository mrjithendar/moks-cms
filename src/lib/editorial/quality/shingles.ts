/**
 * Word shingles (KAN-171, D-389): exact, MinHash-free n-gram overlap between an article and other texts, for the
 * originality checks (originality.ts). Pure and browser-safe.
 *
 * Mirrored by seo-agent app/flows/shingles.py (the writer's copy check): seo-agent/tests/fixtures/shingles.json is
 * read by both test suites, so a change to one side that the other does not make fails a test.
 *
 * - Prose only: fenced and inline code, <pre> blocks, block quotes (Markdown `>` and <blockquote>), quoted spans in
 *   double quotation marks, headings, table rows, link targets, images and HTML/MDX tags are left out. A quotation or a
 *   code sample is allowed to match its source word for word; the article's own sentences are not.
 * - Words: Unicode-normalised (NFKD, accents dropped), lower case, split on anything that is not a letter or digit.
 * - A shingle is SHINGLE_SIZE consecutive words of one paragraph (never across paragraphs). Sets are bounded to
 *   MAX_SHINGLES per text, so the work per article is bounded however long a text is.
 */
export const SHINGLE_SIZE = 5;
export const MAX_SHINGLES = 20_000;

/** A text to compare with: a research source (its retrieved excerpts) or a published post. */
export type ShingleSource = { ref: string; url: string | null; text: string };

const FENCE_CLOSED = /^ {0,3}(```|~~~)[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm;
const FENCE_OPEN = /^ {0,3}(```|~~~)[\s\S]*$/m;
const BLOCKQUOTE_HTML = /<blockquote\b[\s\S]*?<\/blockquote>/gi;
const PRE_HTML = /<pre\b[\s\S]*?<\/pre>/gi;
const SKIP_LINE = /^\s{0,3}(#{1,6}\s|>|\|)|^\s*(import|export)\s/;
const LIST_MARK = /^\s*([-*+]|\d+[.)])\s+/;
const INLINE_CODE = /`[^`\n]*`/g;
const IMAGE = /!\[[^\]]*\]\([^)]*\)/g;
const LINK = /\[([^\]]*)\]\([^)]*\)/g;
const TAG = /<[^>\n]+>/g;
const QUOTED = /“[^”\n]{1,600}”|"[^"\n]{1,600}"/g;

/** The words of a text: NFKD, accents dropped, lower case, split on what is not a letter or digit. */
export function wordsOf(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** The prose paragraphs of a Markdown/MDX text as plain text (see the module comment for what is left out). */
export function proseTexts(text: string): string[] {
  let t = (text ?? "").replace(/\r\n?/g, "\n");
  t = t.replace(FENCE_CLOSED, "\n\n").replace(FENCE_OPEN, "\n\n");
  t = t.replace(BLOCKQUOTE_HTML, "\n\n").replace(PRE_HTML, "\n\n");
  const out: string[] = [];
  for (const block of t.split(/\n[ \t]*\n/)) {
    const lines = block.split("\n").filter((l) => l.trim() && !SKIP_LINE.test(l));
    if (!lines.length) continue;
    const joined = lines
      .map((l) => l.replace(LIST_MARK, ""))
      .join(" ")
      .replace(INLINE_CODE, " ")
      .replace(IMAGE, " ")
      .replace(LINK, "$1")
      .replace(TAG, " ")
      .replace(QUOTED, " ");
    if (wordsOf(joined).length) out.push(joined.replace(/\s+/g, " ").trim());
  }
  return out;
}

/** The prose paragraphs of a Markdown/MDX text, each as its words. */
export function proseParagraphs(text: string): string[][] {
  return proseTexts(text).map(wordsOf);
}

/** The SHINGLE_SIZE-word shingles of some paragraphs, at most `max` of them (first come, first kept). */
export function shingleSet(paragraphs: string[][], k: number = SHINGLE_SIZE, max: number = MAX_SHINGLES): Set<string> {
  const out = new Set<string>();
  for (const words of paragraphs) {
    for (let i = 0; i + k <= words.length; i++) {
      if (out.size >= max) return out;
      out.add(words.slice(i, i + k).join(" "));
    }
  }
  return out;
}

const shared = (a: Set<string>, b: Set<string>) => {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let n = 0;
  for (const x of small) if (big.has(x)) n++;
  return n;
};

/** |a ∩ b| / |a ∪ b|; 0 when both are empty. */
export function jaccard(a: Set<string>, b: Set<string>): number {
  const n = shared(a, b);
  const union = a.size + b.size - n;
  return union ? n / union : 0;
}

/** |a ∩ b| / |a|: the share of a found in b; 0 when a is empty. */
export function containment(a: Set<string>, b: Set<string>): number {
  return a.size ? shared(a, b) / a.size : 0;
}

export type CopiedParagraph = { paragraph: number; source: number; share: number; words: number; excerpt: string };

/**
 * Article paragraphs (of at least `minWords` words) whose shingles are, at `share` or more, found in one source. Each
 * paragraph is reported once, with the source it copies most. Sources are given as their shingle sets.
 */
export function copiedParagraphs(paragraphs: string[][], sources: Set<string>[], opts: { minWords: number; share: number }): CopiedParagraph[] {
  const out: CopiedParagraph[] = [];
  paragraphs.forEach((words, i) => {
    if (words.length < opts.minWords) return;
    const mine = shingleSet([words]);
    let best: { source: number; share: number } | null = null;
    sources.forEach((s, j) => {
      const c = containment(mine, s);
      if (c >= opts.share && (!best || c > best.share)) best = { source: j, share: c };
    });
    const b = best as { source: number; share: number } | null;
    if (b) out.push({ paragraph: i, source: b.source, share: b.share, words: words.length, excerpt: words.slice(0, 25).join(" ") });
  });
  return out;
}

/** The share of the article's shingles found in each source (containment of the article in it). */
export function sourceOverlap(article: Set<string>, sources: Set<string>[]): { source: number; share: number }[] {
  return sources.map((s, i) => ({ source: i, share: containment(article, s) }));
}
