/**
 * Sections and placement for images in the text (D-143, D-147). Pure and client-safe.
 *
 * - sectionsOf: a Markdown text's top-level sections (the highest heading level used; deeper headings belong to their
 *   section), with what they already hold (images, figures, tables) and the figures, dates and system terms in them.
 *   The editor uses it to say when the section at the cursor already has a visual.
 * - anchorAt / anchorIndex: where an article image or infographic goes. When the author starts one, the block at the
 *   cursor (its text) and its section are remembered; when the result is approved, possibly minutes and many edits
 *   later, that block is found again by its text (the nearest match to its old position), else the end of its section,
 *   else the end of the text. sectionEndIndex and insertAtSectionEnd do the section part for the visual editor's
 *   top-level blocks and for Markdown.
 *
 * (D-143's "Plan images" suggestions were removed by D-147: the editor offers exactly a featured image, an article
 * image and an infographic.)
 */

export type Section = {
  /** 0 = the text before the first heading; 1… = the top-level sections in order. */
  index: number;
  heading: string;
  /** The heading's level (2 for `##`); 0 for the introduction. */
  level: number;
  /** Which heading of this level and text it is (1 = the first), to find it again after edits. */
  ordinal: number;
  text: string;
  words: number;
  /** Images, figures, galleries, videos and embeds already in the section. */
  visuals: number;
  orderedItems: number;
  tableRows: number;
  /** Distinct figures (numbers), years and versions excluded. */
  figures: number;
  /** Distinct years and version numbers. */
  dates: number;
  /** Distinct system terms found (see TECH_TERMS), in the order the section first uses them. */
  terms: string[];
};

/**
 * Terms that name parts of a system (a section's `terms`). Matched as whole words, case-insensitively.
 */
export const TECH_TERMS = [
  "kubernetes", "k8s", "k3s", "cluster", "node", "pod", "pods", "deployment", "ingress", "gateway", "service mesh", "istio", "sidecar",
  "load balancer", "proxy", "dns", "vpc", "subnet", "aws", "gcp", "azure", "lambda", "s3", "ec2", "eks", "rds", "terraform", "helm",
  "argo cd", "pipeline", "ci/cd", "github actions", "runner", "registry", "container", "docker", "api", "database", "postgres", "redis",
  "valkey", "queue", "kafka", "cache", "worker", "scheduler", "microservice", "microservices", "frontend", "backend", "llm", "rag",
  "embedding", "embeddings", "vector", "retriever", "reranker", "agent", "crew", "model", "inference", "prometheus", "grafana", "loki",
  "otel", "collector", "webhook", "cdn", "storage", "bucket", "r2",
];
const TERM_RES = TECH_TERMS.map((t) => [t, new RegExp(`(?<![\\w-])${t.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?![\\w-])`, "i")] as const);

const VISUAL_LINE = /!\[[^\]]*\]\(|^\s*:{2,3}(figure|gallery|video|embed|audio|image)\b|<(img|figure|video)\b/i;
const HEADING = /^(#{2,6})\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** Numbers standing alone (not the digits of k8s, EC2 or 100ms), with their decimal and thousands separators. */
const NUMBER = /(?<![\p{L}\p{N}._-])\d+(?:[.,]\d+)*(?![\p{L}_])/gu;
const YEAR = /^(19|20)\d{2}$/;
/** Versions: v1.31, v2 is not one; 1.31.2 (three parts) is. A bare 3.5 is a figure. */
const VERSION = /\bv\d+(?:\.\d+)+\b|\b\d+\.\d+\.\d+\b/gi;

/** Markdown/MDX to the words a reader sees (code, tags, shortcode lines, image and link syntax removed). */
export function readable(md: string): string {
  return md
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*:{2,3}[a-z-]+.*$/gim, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`[^`]*`/g, " ")
    .replace(/[#>*_|~]+/g, " ")
    .replace(/^\s*[-+]\s+/gm, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const countWords = (s: string) => (s ? s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length : 0);

type Raw = { heading: string; level: number; lines: string[]; visuals: number; ordered: number; table: number };

/**
 * The top-level sections of a Markdown text. Headings inside fenced code are not headings. The top level is the
 * highest heading level used (2 for `##`); the text before the first such heading is section 0.
 */
export function sectionsOf(md: string): Section[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let fenced = false;
  const marks: (number | null)[] = lines.map((l) => {
    if (FENCE.test(l)) {
      fenced = !fenced;
      return null;
    }
    if (fenced) return null;
    const m = HEADING.exec(l);
    return m ? m[1]!.length : null;
  });
  const top = Math.min(7, ...marks.filter((m): m is number => m !== null));
  const raws: Raw[] = [{ heading: "", level: 0, lines: [], visuals: 0, ordered: 0, table: 0 }];
  fenced = false;
  lines.forEach((l, i) => {
    if (FENCE.test(l)) fenced = !fenced;
    if (marks[i] === top) {
      raws.push({ heading: HEADING.exec(l)![2]!.trim(), level: top, lines: [], visuals: 0, ordered: 0, table: 0 });
      return;
    }
    const cur = raws[raws.length - 1]!;
    if (fenced || FENCE.test(l)) return; // code is not prose: no words, figures, terms or images from it
    if (VISUAL_LINE.test(l)) cur.visuals += 1;
    if (/^\s*\d+[.)]\s+\S/.test(l)) cur.ordered += 1;
    if (/^\s*\|.*\|\s*$/.test(l) && !/^\s*\|?[\s:|-]+\|?\s*$/.test(l)) cur.table += 1;
    cur.lines.push(l);
  });
  const seen = new Map<string, number>();
  return raws.map((r, index) => {
    const text = readable(r.lines.join("\n"));
    const all = `${r.heading} ${text}`;
    const versions = new Set((all.match(VERSION) ?? []).map((v) => v.replace(/^v/i, "").toLowerCase()));
    const numbers = [...new Set((all.replace(VERSION, " ").match(NUMBER) ?? []).map((n) => n.replace(/,(?=\d{3}\b)/g, "")))];
    const years = numbers.filter((n) => YEAR.test(n));
    const key = `${r.level}|${r.heading}`;
    const ordinal = (seen.get(key) ?? 0) + 1;
    seen.set(key, ordinal);
    return {
      index,
      heading: r.heading,
      level: r.level,
      ordinal,
      text,
      words: countWords(text),
      visuals: r.visuals,
      orderedItems: r.ordered,
      tableRows: r.table,
      figures: numbers.filter((n) => !YEAR.test(n)).length,
      dates: years.length + versions.size,
      // In reading order, so the reason names them as the section does.
      terms: TERM_RES.map(([t, re]) => [t, all.search(re)] as const)
        .filter(([, at]) => at >= 0)
        .sort((a, b) => a[1] - b[1])
        .map(([t]) => t),
    };
  });
}

/** A section's label in messages: its heading, or "Introduction" for the text before the first heading. */
export const sectionLabel = (s: Pick<Section, "heading">) => s.heading || "Introduction";

// --- Putting a result where it belongs ------------------------------------------------------------------------------

export type SectionTarget = { heading: string; level: number; ordinal: number; index: number };
export type Block = { heading?: { level: number; text: string } };

/**
 * Where a visual for `target` goes among a document's top-level blocks: the index of the first block after the
 * section (the next heading of the same or a higher level), or blocks.length for the end. The section is found by its
 * heading's text and level (the `ordinal`-th such heading), else by its position among that level's headings, so
 * edits elsewhere since the plan was made do not move it. null when the section is gone.
 */
export function sectionEndIndex(blocks: Block[], target: SectionTarget): number | null {
  const level = target.level;
  let start = -1;
  if (level === 0) start = -1; // the introduction: before the first heading
  else {
    let n = 0;
    start = blocks.findIndex((b) => b.heading?.level === level && b.heading.text.trim() === target.heading.trim() && ++n === target.ordinal);
    if (start < 0) {
      let k = 0;
      start = blocks.findIndex((b) => b.heading?.level === level && ++k === target.index);
    }
    if (start < 0) return null;
  }
  for (let i = start + 1; i < blocks.length; i++) {
    const h = blocks[i]!.heading;
    if (h && (level === 0 || h.level <= level)) return i;
  }
  return blocks.length;
}

/** The same for Markdown text (the editor's Markdown mode): `snippet` is inserted at the end of the target section. */
export function insertAtSectionEnd(md: string, target: SectionTarget, snippet: string): string | null {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let fenced = false;
  const blocks: (Block & { line: number })[] = [];
  lines.forEach((l, i) => {
    if (FENCE.test(l)) fenced = !fenced;
    const m = !fenced && !FENCE.test(l) ? HEADING.exec(l) : null;
    if (m) blocks.push({ heading: { level: m[1]!.length, text: m[2]!.trim() }, line: i });
  });
  const at = sectionEndIndex(blocks, target);
  if (at === null) return null;
  const line = at < blocks.length ? blocks[at]!.line : lines.length;
  const before = lines.slice(0, line).join("\n").replace(/\s+$/, "");
  const after = lines.slice(line).join("\n").replace(/^\s+/, "");
  return `${before}${before ? "\n\n" : ""}${snippet.trim()}\n${after ? `\n${after}` : ""}`;
}

// --- Remembering where the author asked for an image ----------------------------------------------------------------

/** Where the author asked for an image: the top-level block at the cursor (its text) and the section it is in. */
export type Anchor = { blockIndex: number; blockText: string; section: SectionTarget };
export type AnchorBlock = Block & { text: string };

const squash = (t: string) => t.replace(/\s+/g, " ").trim();
const KEY_LENGTH = 80;

/**
 * The anchor of top-level block `index`. An empty block (a fresh line) anchors to the nearest non-empty block before
 * it, so the image goes where the author was about to write.
 */
export function anchorAt(blocks: AnchorBlock[], index: number): Anchor {
  let i = Math.max(0, Math.min(index, blocks.length - 1));
  while (i > 0 && !squash(blocks[i]?.text ?? "")) i--;
  const levels = blocks.flatMap((b) => (b.heading ? [b.heading.level] : []));
  const top = levels.length ? Math.min(...levels) : 0;
  let section: SectionTarget = { heading: "", level: 0, ordinal: 1, index: 0 };
  let k = 0;
  for (let j = 0; j <= i && top; j++) {
    const h = blocks[j]?.heading;
    if (!h || h.level !== top) continue;
    k++;
    const text = squash(h.text);
    const ordinal = blocks.slice(0, j + 1).filter((b) => b.heading?.level === top && squash(b.heading.text) === text).length;
    section = { heading: text, level: top, ordinal, index: k };
  }
  return { blockIndex: i, blockText: squash(blocks[i]?.text ?? "").slice(0, KEY_LENGTH), section };
}

/**
 * The index of the block a result goes before (blocks.length: the end). After the anchored block, found by its text
 * (the match nearest its old position); else at the end of its section; else at the end of the text.
 */
export function anchorIndex(blocks: AnchorBlock[], a: Anchor): number {
  if (a.blockText) {
    let best = -1;
    blocks.forEach((b, i) => {
      if (squash(b.text).startsWith(a.blockText) && (best < 0 || Math.abs(i - a.blockIndex) < Math.abs(best - a.blockIndex))) best = i;
    });
    if (best >= 0) return best + 1;
  }
  const end = sectionEndIndex(blocks, a.section);
  return end ?? blocks.length;
}

/** Whether the section of `target` already has an image, figure, gallery or video in this Markdown. */
export function sectionHasVisual(markdown: string, target: SectionTarget): boolean {
  const all = sectionsOf(markdown);
  const s = target.level === 0 ? all[0] : (all.find((x) => x.level === target.level && squash(x.heading) === squash(target.heading) && x.ordinal === target.ordinal) ?? all[target.index]);
  return Boolean(s && s.visuals > 0);
}
