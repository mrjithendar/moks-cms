import { createHash } from "node:crypto";
import { scopeConflict } from "../author-scope";
import { normalizePolarity, polarityContradiction, polarityReason, type PolarityConflict } from "./polarity";
import { contextWords, matchQuantities, quantitiesOf, quantityClaim, restated, stripQuantities, type Quantity, type QuantityFacet } from "./quantities";
import type { ClaimConfidence, ClaimDecision, ClaimKind, ClaimVerdict, EvaluatedClaim, EvidenceItem, SourceConflict } from "./types";

/**
 * Claim-to-evidence (Phase 11, D-355): every material factual claim of an article, matched against the evidence on
 * record for it. Pure and deterministic: no model is asked anything here, and a model's opinion is never evidence.
 *
 * 1. extractClaims finds the sentences that state something a reader could check: a figure (a percentage, a speed-up,
 *    a latency or throughput, money, a count), a software version, a dated event, a production claim ("used in
 *    production by most…") or a first-hand claim ("we tested", "in my experience"). The figure, production and
 *    first-hand patterns are the writing checks' own (seo-agent/app/flows/writing.py, Phase 08); a shared fixture
 *    (tests/fixtures/claim-patterns.json) keeps the two in step. A sentence framed as an opinion ("I think…") is an
 *    opinion, not a material claim.
 * 2. evaluateClaims gives each claim one verdict from the evidence the article has on record: the research brief's
 *    quoted evidence, the excerpts research retrieved from its sources, the Lab's output of commands that passed, and
 *    the author's notes. A claim is supported only when the evidence states its figures and most of its words.
 *
 * 3. Before anything counts as support, every evidence item is checked for a polarity contradiction (KAN-161, D-376,
 *    polarity.ts): the same statement with the opposite direction, state, bound, order or a negation ("reduces" /
 *    "increases", "supports" / "does not support"). Such a claim is contradicted with high confidence, and an item
 *    that contradicts a claim never supports it.
 *
 * 4. Quantities with units (KAN-164, D-377, quantities.ts: memory and storage sizes, CPU, durations and retention, rates,
 *    ports, replica counts, percentages and percentage points, money) are compared as values in a base unit, never as
 *    digits: "8 GB" is supported by "8192 MB", "30 seconds" by "0.5 minutes", while "5%" is not supported by "5 percentage
 *    points" and "30 MB" never by "30 seconds". Evidence that states the same thing with another value in the same
 *    dimension ("16 GB" for "8 GB", "30 days" for "7 days", "port 8443" for "port 443") contradicts it; GB against GiB
 *    is left to a person.
 *
 * 5. Before any of that, a claim that states a point the research's sources disagree on (KAN-175, D-380: the research run
 *    found two retrieved sources stating it differently) needs review: whichever side the article takes, a person
 *    decides which source is right. In a crew draft it blocks approval until a person accepts it.
 *
 * Verdicts: supported, contradicted (the evidence states the same thing with other figures, or with the opposite
 * meaning), unsupported (nothing on
 * record states it), outdated (the evidence is stale, or names a newer version), opinion, needs_review (a person has to
 * judge it: a cited page whose text was not retrieved, a first-hand claim in an article a person wrote).
 */

// --- patterns (mirrored from seo-agent/app/flows/writing.py; keep both in step with tests/fixtures/claim-patterns.json) ---

export const FIRST_PERSON =
  /\b(in (my|our) (experience|testing|tests|benchmarks?|production|clusters?|team|setup|environment|projects?)|(i|we)('ve| have)? (tested|benchmarked|measured|deployed|migrated|built|tried|found|saw|noticed|learned|spent|struggled|discovered|ran|run this|have been running|have run)|(i|we) (use|run|operate) (it|this|them) (in|for) production)\b/i;
export const PRODUCTION =
  /\b((is|are) (widely |heavily )?used in production by|used in production at|powers? (production|most|many) (workloads|systems|companies)|(trusted|used|adopted) by (thousands|millions|hundreds|most|many) of (companies|teams|organizations|engineers)|(fortune|industry) (500 )?leaders (use|rely))\b/i;
export const NUMBER_CLAIMS =
  /(?<![\w.])(\d+(?:[.,]\d+)?)\s?(%|percent\b)|(?<![\w.])(\d+(?:\.\d+)?)\s?[x×]\s+(faster|slower|cheaper|more|less|fewer|better|improvement|reduction|speedup|throughput)\b|(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(ms|milliseconds|µs|microseconds|rps|req\/s|requests per second|qps|tps|ops\/s|gb\/s|mb\/s)\b|[$€£]\s?(\d[\d,]*(?:\.\d+)?)\s?(k|m|bn|million|billion)?|(?<![\w.])(\d[\d,]*(?:\.\d+)?)\s?(usd|dollars|euros)\b/i;

/** Counts stated as facts: "over 10,000 stars", "more than 40 regions". */
const COUNT = /\b(over|more than|less than|fewer than|up to|about|around|nearly|almost|at least)\s+\d[\d,]*(?:\.\d+)?\s*(k|m|million|billion|thousand)?\b/i;
/** A software version: "v1.29", "version 3", "Kubernetes 1.29", "Python 3.12.1". */
const VERSION = /\bv(\d+(?:\.\d+){1,3})\b|\bversion\s+(\d+(?:\.\d+){0,3})\b|\b([A-Z][\w.+-]*[A-Za-z])\s+(\d+\.\d+(?:\.\d+){0,2})(?![\d.]*\s?(?:%|percent|x|ms|s\b|seconds|gb|mb))/;
const MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December";
/** A dated event: "released in 2024", "since March 2023", "as of 2025". */
const DATE = new RegExp(`\\b(released|launched|announced|deprecated|removed|introduced|added|since|as of|in|from|until)\\s+(?:(?:${MONTHS})\\s+(?:\\d{1,2},?\\s+)?)?((?:19|20)\\d{2})\\b`, "i");
/** A sentence framed as the writer's opinion. */
const OPINION = /^(i think|i believe|i feel|in my (view|opinion)|imo\b|personally\b|arguably\b|i prefer|i'd (rather|recommend|argue)|my (take|favourite|favorite)|to me\b)|\b(i think|i believe|in my opinion)\b/i;

const STOP = new Set(
  "about above after again against also although among another because been before being below between both cannot could does doing down during each either every from further have having here into itself just more most much must never only other over same should since some such than that their them then there these they this those through under until very were what when where which while will with within without would your yours".split(" "),
);

export const normalizeClaim = (s: string) => s.toLowerCase().replace(/[`*_~"“”'’]/g, "").replace(/\s+/g, " ").trim();
export const claimKeyOf = (s: string) => createHash("sha256").update(normalizeClaim(s)).digest("hex").slice(0, 32);

/** Every number in a text, normalised (commas dropped, trailing .0 dropped): writing.py _numbers. */
export function numbersOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of (text || "").matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    let n = m[0].replace(/,/g, "");
    if (n.includes(".")) n = n.replace(/0+$/, "").replace(/\.$/, "");
    out.add(n);
  }
  return out;
}

export function wordsOf(text: string): Set<string> {
  return new Set([...(text || "").toLowerCase().matchAll(/[a-z][a-z0-9'+#-]{3,}/g)].map((m) => m[0].replace(/'s$/, "")).filter((w) => !STOP.has(w)));
}

/** The kinds of checkable statement a sentence makes. */
export function claimKinds(sentence: string): ClaimKind[] {
  const out: ClaimKind[] = [];
  if (NUMBER_CLAIMS.test(sentence) || COUNT.test(sentence)) out.push("number");
  if (quantityClaim(sentence)) out.push("quantity");
  if (VERSION.test(sentence)) out.push("version");
  if (DATE.test(sentence)) out.push("date");
  if (PRODUCTION.test(sentence)) out.push("production");
  if (FIRST_PERSON.test(sentence)) out.push("first_hand");
  return out;
}

/**
 * A product named with a major release only: "PostgreSQL 15", "Node 20" (KAN-164). Read only to compare a claim with its
 * evidence (never to make a sentence a claim): a number with a unit after it is a figure, not a release, and words that
 * number parts of a text or a plan ("Step 3", "Tier 2") are not products.
 */
const MAJOR = /\b([A-Z][A-Za-z][\w+-]*)\s+(\d{1,3})(?![\d.,]\d|\d|\s?%)/g;
const NOT_PRODUCTS = new Set(
  "step steps table figure fig chapter section part phase level tier day days week weeks month months year years page pages item items option options stage stages round rounds case cases example rule rules question questions note notes appendix version release sprint q quarter top the a an and or of in on at by for to with".split(" "),
);
export function majorsOf(sentence: string): { product: string; major: number }[] {
  const figures = quantitiesOf(sentence);
  const out: { product: string; major: number }[] = [];
  for (const m of sentence.matchAll(MAJOR)) {
    const product = m[1]!.toLowerCase();
    const at = m.index! + m[0].length - m[2]!.length;
    if (NOT_PRODUCTS.has(product) || figures.some((q) => at >= q.start && at < q.end)) continue;
    out.push({ product, major: Number(m[2]) });
  }
  return out;
}

/** The versions a sentence names, as "product version" (product lower-case, "" when not named). */
export function versionsOf(sentence: string): { product: string; version: string }[] {
  const out: { product: string; version: string }[] = [];
  const re = new RegExp(VERSION.source, "g");
  for (const m of sentence.matchAll(re)) {
    if (m[1]) out.push({ product: "", version: m[1] });
    else if (m[2]) out.push({ product: "", version: m[2] });
    else if (m[3] && m[4]) out.push({ product: m[3].toLowerCase(), version: m[4] });
  }
  return out;
}

export type ExtractedClaim = {
  key: string;
  position: number;
  /** The H2 the sentence sits under (null before the first H2): the section a rewrite would change. */
  section: string | null;
  text: string;
  kinds: ClaimKind[];
  /** Links in the sentence (as written). */
  links: string[];
  opinion: boolean;
  material: boolean;
};

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const TAG_LINE = /^\s*<\/?[A-Za-z][\w.:-]*[^>]*>?\s*$|^\s*(import|export)\s/;
const LINK = /(!?)\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;

/** Sentences of a paragraph (split after . ! ? before a capital, a digit, a quote or a bracket). */
function sentencesOf(para: string): string[] {
  return para
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(“`*[])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

/**
 * The prose of an article (fenced code, MDX tag lines, imports, tables, HTML and image markup left out), as paragraphs
 * with their H2 and the links they hold.
 */
export function proseOf(body: string): { text: string; section: string | null; links: { text: string; url: string }[] }[] {
  const out: { text: string; section: string | null; links: { text: string; url: string }[] }[] = [];
  let fence: string | null = null;
  let section: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    const raw = buf.join(" ").trim();
    buf = [];
    if (!raw) return;
    const links: { text: string; url: string }[] = [];
    const text = raw
      .replace(LINK, (_m, bang: string, label: string, url: string) => {
        if (bang) return "";
        links.push({ text: label, url });
        return label;
      })
      .replace(/<[^>\n]+>/g, "")
      .replace(/`([^`\n]*)`/g, "$1")
      .replace(/\*\*|__/g, "")
      .replace(/\[\^[^\]]+\]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) out.push({ text, section, links });
  };
  for (const line of body.split("\n")) {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      flush();
      if (!fence) fence = f[1]!.slice(0, 3);
      else if (f[1]!.startsWith(fence)) fence = null;
      continue;
    }
    if (fence) continue;
    const h = HEADING.exec(line);
    if (h) {
      flush();
      if (h[1]!.length <= 2) section = h[2]!.trim();
      continue;
    }
    if (!line.trim() || TAG_LINE.test(line) || /^\s*\|/.test(line) || /^\s*\[\^[^\]]+\]:/.test(line)) {
      flush();
      continue;
    }
    // A list item starts its own paragraph.
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      buf.push(line.replace(/^\s*([-*+]|\d+[.)])\s+/, ""));
      continue;
    }
    buf.push(line.replace(/^\s*>\s?/, ""));
  }
  flush();
  return out;
}

/** The material claims (and opinions) of an article, in reading order. A sentence that states nothing checkable is left out. */
export function extractClaims(body: string, disputed?: (sentence: string) => boolean): ExtractedClaim[] {
  const out: ExtractedClaim[] = [];
  const seen = new Set<string>();
  for (const para of proseOf(body)) {
    for (const s of sentencesOf(para.text)) {
      const kinds = claimKinds(s);
      // KAN-175: a plain statement (no figure, version, date or marker) is a claim only when the evidence on record
      // states the opposite or the research sources disagree on it; otherwise it is left out as before.
      if (!kinds.length && !disputed?.(s)) continue;
      const key = claimKeyOf(s);
      if (seen.has(key)) continue;
      seen.add(key);
      const opinion = OPINION.test(s) && !kinds.includes("first_hand");
      out.push({ key, position: out.length, section: para.section, text: s.slice(0, 600), kinds, links: para.links.filter((l) => s.includes(l.text)).map((l) => l.url), opinion, material: !opinion });
    }
  }
  return out;
}

// --- evaluation ------------------------------------------------------------------------------------------------------

export type ClaimContext = {
  /** The article was written by the editorial crew (a new_article draft), not by a person. */
  aiDrafted: boolean;
  evidence: EvidenceItem[];
  /** Research claims marked not verified: a sentence that states one of them is unsupported. */
  unverified: string[];
  /** KAN-175: points two sources the research read state differently; a sentence stating either side needs review. */
  sourceConflicts?: SourceConflict[];
  /** A person's decision on a claim (by claim key), kept across runs. */
  reviews: Record<string, { decision: ClaimDecision; by: string; at: string; note: string | null }>;
  /**
   * KAN-172 (D-379): the lowest source credibility score that supports a claim in a crew draft. A research or excerpt
   * item whose source scored below it cannot support one; an item with no score (a brief from before KAN-172) is not
   * gated. Absent or 0: no minimum.
   */
  minCredibility?: number | null;
};

type Match = { item: EvidenceItem; overlap: number; numbersOk: boolean; sharedNumbers: number };

/** The quantities of a text, read once per text (an evidence item is compared with every claim of the article). */
const QUANTITIES = new Map<string, Quantity[]>();
function quantitiesCached(text: string): Quantity[] {
  let got = QUANTITIES.get(text);
  if (!got) {
    if (QUANTITIES.size > 2000) QUANTITIES.clear();
    got = quantitiesOf(text);
    QUANTITIES.set(text, got);
  }
  return got;
}

/**
 * Whether the evidence states the claim's figures: every quantity as an equal value in its base unit (KAN-164), and
 * every other number (a version, a year, a plain count) as written.
 */
function match(claim: string, item: EvidenceItem): Match {
  const cw = wordsOf(claim);
  const ew = wordsOf(item.text);
  let shared = 0;
  for (const w of cw) if (ew.has(w)) shared++;
  const overlap = cw.size ? shared / cw.size : 0;
  const cq = quantitiesCached(claim);
  const quantities = matchQuantities(cq, quantitiesCached(item.text));
  const cn = [...numbersOf(stripQuantities(claim, cq))];
  const en = numbersOf(item.text);
  const sharedNumbers = cn.filter((n) => en.has(n)).length + (cq.length - quantities.missing.length);
  return { item, overlap, numbersOk: quantities.ok && cn.every((n) => en.has(n)), sharedNumbers };
}

/** Words for topical overlap, units and quantities left out, crudely stemmed ("retains" and "retained" are one word). */
const topicWords = (text: string) => new Set([...wordsOf(stripQuantities(text, quantitiesCached(text)))].map((w) => w.replace(/(ing|ed|es|s)$/, "")));
const QUANTITY_OVERLAP = 0.6;

type QuantityConflict = { item: EvidenceItem; claim: Quantity; evidence: Quantity; sentence: string; overlap: number };
type QuantityContextFinding = { item: EvidenceItem; claim: Quantity; evidence: Quantity[]; facet: QuantityFacet | "subject"; sentence: string; overlap: number };
type QuantityFindings = { conflicts: QuantityConflict[]; ambiguous: QuantityConflict[]; unread: QuantityConflict[]; unclear: QuantityContextFinding[]; misplaced: QuantityContextFinding[] };

/**
 * The evidence sentences about the same thing as the claim (most of its words) that state one of its quantities with
 * another value of the same thing, from items that do not state it as written (KAN-164). `ambiguous` holds the same for
 * a size stated only in the other byte scale (GB against GiB); `unclear` for a figure the sentence gives for two things
 * the claim does not tell apart (the client and the server timeout); `misplaced` for the equal figure stated only of
 * something else (8 GB of storage for 8 GB of memory).
 */
function quantityConflicts(claim: string, evidence: EvidenceItem[]): QuantityFindings {
  const out: QuantityFindings = { conflicts: [], ambiguous: [], unread: [], unclear: [], misplaced: [] };
  const cq = quantitiesCached(claim);
  const cw = topicWords(claim);
  if (!cq.length || !cw.size) return out;
  for (const item of evidence) {
    if (matchQuantities(cq, quantitiesCached(item.text)).ok) continue;
    const sentences = item.text.split(/(?<=[.!?])\s+|\n+/);
    for (const [i, own] of sentences.entries()) {
      if (!quantitiesCached(own).length) continue;
      const overlapOf = (text: string) => {
        const sw = topicWords(text);
        let shared = 0;
        for (const w of cw) if (sw.has(w)) shared++;
        return shared / cw.size;
      };
      // "The cache TTL was 10 minutes. It is now 5 minutes.": a sentence that names its subject only through the one
      // before or after it is read with them, as research_evidence.py reads a passage with its neighbours (KAN-164).
      let sentence = own;
      let overlap = overlapOf(own);
      if (overlap < QUANTITY_OVERLAP) {
        sentence = sentences.slice(Math.max(0, i - 1), i + 2).join(" ");
        overlap = overlapOf(sentence);
      }
      if (overlap < QUANTITY_OVERLAP) continue;
      const sq = quantitiesCached(sentence);
      const m = matchQuantities(cq, sq);
      // KAN-175 follow-up (D11): the same figures in another arrangement or form ("a 90-day certificate is renewed at 60
      // days", "renewal on day 60") are no contradiction: a person checks which figure is which.
      const c = m.conflicts.find((x) => !restated(x, cq, sentence, sq));
      const r = c ? undefined : m.conflicts[0];
      const a = m.ambiguous[0];
      const u = m.unclear[0];
      const p = m.misplaced[0];
      if (c) out.conflicts.push({ item, claim: c.claim, evidence: c.evidence, sentence, overlap });
      else if (a) out.ambiguous.push({ item, claim: a.claim, evidence: a.evidence, sentence, overlap });
      else if (r) out.unread.push({ item, claim: r.claim, evidence: r.evidence, sentence, overlap });
      else if (u) out.unclear.push({ item, claim: u.claim, evidence: u.evidence, facet: u.facet, sentence, overlap });
      else if (p) out.misplaced.push({ item, claim: p.claim, evidence: [p.evidence], facet: p.facet, sentence, overlap });
      if (c || a) break;
    }
  }
  const order = (x: { item: EvidenceItem; overlap: number }, y: { item: EvidenceItem; overlap: number }) => STRENGTH[y.item.kind] - STRENGTH[x.item.kind] || y.overlap - x.overlap;
  out.conflicts.sort(order);
  out.ambiguous.sort(order);
  out.unread.sort(order);
  out.unclear.sort(order);
  out.misplaced.sort(order);
  return out;
}

/** "the memory", "the client", "the database": what a figure is a figure of, for a reason a reviewer reads. */
const ofWhat = (q: Quantity, facet: QuantityFacet | "subject") => {
  const words = contextWords(q, facet);
  return facet === "subject" || facet === "side" || facet === "flow" || facet === "traffic" || facet === "allocation" ? `the ${words}` : words;
};

const cmpVersion = (a: string, b: string) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

const STRENGTH: Record<EvidenceItem["kind"], number> = { lab: 4, excerpt: 3, research: 2, author_notes: 1 };

type Verdict = { verdict: ClaimVerdict; confidence: ClaimConfidence; method: string; evidence: Match | null; reason: string; applicableVersion: string | null; excerpt?: string };

/** Share of the words of `a` that `b` states. */
function share(a: string, b: string): number {
  const aw = topicWords(a);
  if (!aw.size) return 0;
  const bw = topicWords(b);
  let n = 0;
  for (const w of aw) if (bw.has(w)) n++;
  return n / aw.size;
}

const CONFLICT_MATCH = 0.6;

/**
 * KAN-175: the conflict a claim takes a side in: it states the research claim the sources disagree on, or one side's
 * excerpt (most of the words either way).
 */
function sourceConflictOf(claim: string, conflicts: SourceConflict[]): SourceConflict | null {
  for (const sc of conflicts) {
    const texts = [sc.claim, ...sc.sides.map((s) => s.text)].filter(Boolean);
    if (texts.some((t) => share(claim, t) >= CONFLICT_MATCH || share(t, claim) >= CONFLICT_MATCH)) return sc;
  }
  return null;
}

const sideWords = (s: SourceConflict["sides"][number]) => `${s.url ?? "a source"} says “${s.text.length > 200 ? `${s.text.slice(0, 199)}…` : s.text}”`;

function judge(c: ExtractedClaim, ctx: ClaimContext): Verdict {
  if (c.opinion) return { verdict: "opinion", confidence: "high", method: "opinion_marker", evidence: null, reason: "Framed as the writer's opinion.", applicableVersion: null };
  // KAN-175: the sources the research read disagree on this point; neither side is evidence until a person decides.
  const disputed = sourceConflictOf(c.text, ctx.sourceConflicts ?? []);
  if (disputed) {
    const [a, b] = disputed.sides;
    const item: EvidenceItem = { kind: "excerpt", ref: `conflict:${claimKeyOf(disputed.claim || a!.text)}`, text: a!.text, url: a!.url, version: null, stale: false, versionMismatch: false, retrievedAt: null };
    return {
      verdict: "needs_review",
      confidence: "medium",
      method: "conflicting_sources",
      evidence: match(c.text, item),
      reason: `The research sources disagree on this: ${sideWords(a!)}; ${sideWords(b!)}. A person decides which is right.`,
      applicableVersion: null,
      excerpt: `${a!.text} | ${b!.text}`,
    };
  }
  const hasNumbers = numbersOf(c.text).size > 0;
  const firstHand = c.kinds.includes("first_hand");
  const pool = firstHand && ctx.aiDrafted ? ctx.evidence.filter((e) => e.kind === "lab" || e.kind === "author_notes") : ctx.evidence;
  // KAN-161: every item on record is checked for the same statement with the opposite meaning; one that contradicts
  // the claim never supports it.
  const conflicts = new Map<EvidenceItem, PolarityConflict>();
  for (const e of ctx.evidence) {
    const got = polarityContradiction(c.text, e.text);
    if (got) conflicts.set(e, got);
  }
  const matches = pool.map((e) => match(c.text, e)).sort((a, b) => STRENGTH[b.item.kind] - STRENGTH[a.item.kind] || b.overlap - a.overlap);
  // KAN-168: an approved experience at another organisation than the claim names does not support it.
  const says = (m: Match) => !conflicts.has(m.item) && !scopeConflict(c.text, m.item) && (hasNumbers ? m.numbersOk && m.overlap >= 0.3 : m.overlap >= 0.5);
  // KAN-172: in a crew draft, a source below the owner's credibility minimum says it but does not support it.
  const floor = ctx.aiDrafted && ctx.minCredibility ? ctx.minCredibility : 0;
  const weak = (e: EvidenceItem) => floor > 0 && (e.kind === "research" || e.kind === "excerpt") && typeof e.credibility === "number" && e.credibility < floor;
  const supportedBy = (m: Match) => says(m) && !weak(m.item);
  const best = matches.find(supportedBy) ?? null;
  const weakOnly = best ? null : (matches.find((m) => says(m) && weak(m.item)) ?? null);
  const versions = versionsOf(c.text);
  const applicableVersion = versions.length ? versions.map((v) => `${v.product ? `${v.product} ` : ""}${v.version}`).join(", ") : null;

  if (conflicts.size) {
    const [item, conflict] = [...conflicts].sort(([a, x], [b, y]) => STRENGTH[b.kind] - STRENGTH[a.kind] || y.overlap - x.overlap)[0]!;
    const others = best ? ` ${cap(KIND_WORDS[best.item.kind])} states it as written: a person decides which is right.` : "";
    return {
      verdict: "contradicted",
      // Deterministic, so high; medium when other evidence on record states it as written (the sources disagree).
      confidence: best ? "medium" : "high",
      method: `polarity_${conflict.kind}`,
      evidence: match(c.text, item),
      reason: `${cap(KIND_WORDS[item.kind])} contradicts it. ${polarityReason(conflict)}${others}`,
      applicableVersion,
      excerpt: item.text.length <= 400 ? item.text : conflictExcerpt(item.text, conflict.evidenceClause),
    };
  }

  // KAN-164: the same thing with another value in the same dimension ("16 GB" for "8 GB", "30 days" for "7 days").
  const quantity = quantityConflicts(c.text, ctx.evidence);
  const qc = quantity.conflicts[0];
  if (qc) {
    const others = best ? ` ${cap(KIND_WORDS[best.item.kind])} states it as written: a person decides which is right.` : "";
    return {
      verdict: "contradicted",
      confidence: "medium",
      method: "quantity_compare",
      evidence: match(c.text, qc.item),
      reason: `${cap(KIND_WORDS[qc.item.kind])} states ${qc.evidence.raw}; the article says ${qc.claim.raw}.${others}`,
      applicableVersion,
      excerpt: qc.sentence,
    };
  }

  // A newer version of the same product in the evidence: the article is behind.
  for (const v of versions.filter((x) => x.product)) {
    for (const e of ctx.evidence) {
      for (const ev of versionsOf(e.text)) {
        if (ev.product === v.product && cmpVersion(ev.version, v.version) > 0 && match(c.text, e).overlap >= 0.3) {
          return { verdict: "outdated", confidence: "medium", method: "version_compare", evidence: match(c.text, e), reason: `The evidence names ${ev.product} ${ev.version}; the article says ${v.version}.`, applicableVersion };
        }
      }
    }
  }
  // The same product with a newer major release in the evidence ("PostgreSQL 16" for "PostgreSQL 15"): a figure stated of
  // the newer release says nothing about the older one, and the article may be behind.
  for (const v of majorsOf(c.text)) {
    for (const e of ctx.evidence) {
      const newer = majorsOf(e.text).find((x) => x.product === v.product && x.major > v.major);
      const same = majorsOf(e.text).some((x) => x.product === v.product && x.major === v.major);
      if (newer && !same && match(c.text, e).overlap >= 0.3) {
        return { verdict: "outdated", confidence: "medium", method: "version_compare", evidence: match(c.text, e), reason: `The evidence names ${newer.product} ${newer.major}; the article says ${v.major}.`, applicableVersion };
      }
    }
  }
  if (best) {
    if (best.item.stale || best.item.versionMismatch) {
      return { verdict: "outdated", confidence: "medium", method: best.item.kind, evidence: best, reason: best.item.versionMismatch ? "The supporting source is about another version." : "The supporting source is older than the research's freshness limit.", applicableVersion: applicableVersion ?? best.item.version };
    }
    const confidence: ClaimConfidence = best.item.kind === "lab" || best.item.kind === "excerpt" ? "high" : "medium";
    return { verdict: "supported", confidence, method: best.item.kind, evidence: best, reason: `Stated by ${KIND_WORDS[best.item.kind]}.`, applicableVersion: applicableVersion ?? best.item.version };
  }
  if (weakOnly) {
    const where = hostOf(weakOnly.item.url) ?? KIND_WORDS[weakOnly.item.kind];
    return {
      verdict: "unsupported",
      confidence: "high",
      method: "low_credibility",
      evidence: weakOnly,
      reason: `Only ${where} states it, and that source's credibility score is ${weakOnly.item.credibility}, below the minimum of ${floor}. Cite a source that scores at least ${floor}, or a person accepts the claim.`,
      applicableVersion,
    };
  }
  // KAN-164: the evidence states the size only in the other byte scale (8 GiB for 8 GB): a person checks the unit.
  const qa = quantity.ambiguous[0];
  if (qa) {
    return {
      verdict: "needs_review",
      confidence: "low",
      method: "quantity_unit",
      evidence: match(c.text, qa.item),
      reason: `${cap(KIND_WORDS[qa.item.kind])} states ${qa.evidence.raw}; the article says ${qa.claim.raw}. Decimal and binary units differ (1 GB is 1000 MB, 1 GiB is 1024 MiB): a person checks which is meant.`,
      applicableVersion,
      excerpt: qa.sentence,
    };
  }
  // KAN-175 follow-up: the evidence gives another value of the figure but also writes its number in a form not read as
  // a quantity ("renewal on day 60"): likely the same statement in other words, so not contradicted, but not shown to
  // be support either. A person checks.
  const qr = quantity.unread[0];
  if (qr) {
    return {
      verdict: "needs_review",
      confidence: "low",
      method: "quantity_context",
      evidence: match(c.text, qr.item),
      reason: `${cap(KIND_WORDS[qr.item.kind])} states the article's figures in another arrangement or form: ${qr.evidence.raw} where the article says ${qr.claim.raw}, and ${qr.claim.raw} elsewhere. A person checks which figure is which.`,
      applicableVersion,
      excerpt: qr.sentence,
    };
  }
  // KAN-164: the evidence gives the figure for two things the claim does not tell apart (the client and the server
  // timeout for "the timeout"): a person decides which the article means.
  const qu = quantity.unclear[0];
  if (qu) {
    const [e, other] = qu.evidence;
    const says = other
      ? `states ${e!.raw} for ${ofWhat(e!, qu.facet)} and ${other.raw} for ${ofWhat(other, qu.facet)}; the article says ${qu.claim.raw} without saying which`
      : `states ${e!.raw} for ${ofWhat(e!, qu.facet)}; the article says ${qu.claim.raw} for ${ofWhat(qu.claim, qu.facet)}`;
    return { verdict: "needs_review", confidence: "low", method: "quantity_context", evidence: match(c.text, qu.item), reason: `${cap(KIND_WORDS[qu.item.kind])} ${says}. A person checks which it is.`, applicableVersion, excerpt: qu.sentence };
  }
  // KAN-164: the equal figure, but of something else (8 GB of storage for 8 GB of memory): a matching number alone is
  // not support. Nothing on record states the claim.
  const qm = quantity.misplaced[0];
  if (qm) {
    const e = qm.evidence[0]!;
    return {
      verdict: ctx.aiDrafted ? "unsupported" : "needs_review",
      confidence: ctx.aiDrafted ? "medium" : "low",
      method: "quantity_context",
      evidence: match(c.text, qm.item),
      reason: `${cap(KIND_WORDS[qm.item.kind])} states ${e.raw} for ${ofWhat(e, qm.facet)}, not for ${ofWhat(qm.claim, qm.facet)}: nothing on record states ${qm.claim.raw} for ${ofWhat(qm.claim, qm.facet)}.`,
      applicableVersion,
      excerpt: qm.sentence,
    };
  }
  // The same statement with other figures: contradicted (a heuristic, so low confidence: a person confirms). A claim
  // whose figures all carry units was compared figure by figure above, with what each is a figure of (KAN-164): other
  // digits of another kind of thing (512Mi of memory for 500m of CPU, a yearly price for a monthly one) do not contradict it.
  const cq = quantitiesCached(c.text);
  const onlyQuantities = cq.length > 0 && numbersOf(stripQuantities(c.text, cq)).size === 0;
  const close = hasNumbers && !onlyQuantities ? matches.find((m) => m.overlap >= 0.6 && !m.numbersOk && m.sharedNumbers === 0 && numbersOf(m.item.text).size > 0) : null;
  if (close) return { verdict: "contradicted", confidence: "low", method: close.item.kind, evidence: close, reason: `${cap(KIND_WORDS[close.item.kind])} states this with other figures.`, applicableVersion };
  const flagged = ctx.unverified.find((u) => match(c.text, { kind: "research", ref: "", text: u, url: null, version: null, stale: false, versionMismatch: false, retrievedAt: null }).overlap >= 0.5);
  if (flagged) return { verdict: "unsupported", confidence: "high", method: "research_unverified", evidence: null, reason: "Research marked this claim as not verified by a source.", applicableVersion };
  if (firstHand && !ctx.aiDrafted) return { verdict: "needs_review", confidence: "low", method: "author_statement", evidence: null, reason: "A first-hand statement by the author: a person confirms it.", applicableVersion };
  if (firstHand) return { verdict: "unsupported", confidence: "high", method: "no_lab_or_notes", evidence: null, reason: "A first-hand claim in a crew draft with no Lab run or author's note behind it.", applicableVersion };
  if (c.links.some((l) => /^https?:\/\//i.test(l))) return { verdict: "needs_review", confidence: "low", method: "cited_not_retrieved", evidence: null, reason: "It cites a page whose text was not retrieved: a person checks the page says this.", applicableVersion };
  if (!ctx.aiDrafted) return { verdict: "needs_review", confidence: "low", method: "author_statement", evidence: null, reason: "Written by a person with no evidence on record: a person confirms it.", applicableVersion };
  return { verdict: "unsupported", confidence: "high", method: "no_evidence", evidence: null, reason: "No research, source excerpt, Lab output or author's note states it.", applicableVersion };
}

/** The sentence of an evidence item that holds the contradicting clause (the item can be longer than the excerpt shown). */
function conflictExcerpt(text: string, clause: string): string {
  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  const words = clause.split(" ").slice(0, 4).join(" ");
  return sentences.find((s) => normalizePolarity(s).includes(words)) ?? text;
}

const KIND_WORDS: Record<EvidenceItem["kind"], string> = { lab: "the Lab's output", excerpt: "a retrieved source excerpt", research: "the research brief's evidence", author_notes: "the author's notes" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hostOf = (url: string | null): string | null => {
  if (!url) return null;
  if (url.startsWith("/")) return "this site's article";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
};

/** Verdicts that need a person's acceptance (or a fix) before an AI-drafted article may be approved. */
export const PROBLEM_VERDICTS: ReadonlySet<ClaimVerdict> = new Set(["unsupported", "contradicted", "outdated", "needs_review"]);

/**
 * Whether a claim blocks approval. A person's rejection always does (the claim is wrong: fix it). Otherwise a material
 * claim with a problem verdict blocks in an article the crew wrote, until a person accepts it. In an article a person
 * wrote, the author is its source: problem claims are listed for the reviewer, not blocking (D-355), except a claim the
 * evidence on record contradicts with high confidence (KAN-161: it states the opposite), which blocks there too until
 * a person accepts it.
 */
export function claimBlocks(c: Pick<EvaluatedClaim, "material" | "verdict" | "review"> & Partial<Pick<EvaluatedClaim, "confidence">>, aiDrafted: boolean): boolean {
  if (c.review?.decision === "rejected") return true;
  if (c.review?.decision === "accepted") return false;
  if (c.material && c.verdict === "contradicted" && c.confidence === "high") return true;
  return aiDrafted && c.material && PROBLEM_VERDICTS.has(c.verdict);
}

/** KAN-175: a sentence the evidence contradicts (polarity) or that takes a side where the research sources disagree. */
function disputedBy(ctx: ClaimContext): (sentence: string) => boolean {
  const conflicts = ctx.sourceConflicts ?? [];
  const texts = ctx.evidence.map((e) => e.text).filter(Boolean);
  if (!conflicts.length && !texts.length) return () => false;
  return (s) => sourceConflictOf(s, conflicts) !== null || texts.some((t) => polarityContradiction(s, t) !== null);
}

export function evaluateClaims(body: string, ctx: ClaimContext): EvaluatedClaim[] {
  return extractClaims(body, disputedBy(ctx)).map((c) => {
    const v = judge(c, ctx);
    const review = ctx.reviews[c.key] ?? null;
    const e = v.evidence;
    const out: EvaluatedClaim = {
      key: c.key,
      position: c.position,
      section: c.section,
      claim: c.text,
      kinds: c.kinds,
      material: c.material,
      verdict: v.verdict,
      confidence: v.confidence,
      method: v.method,
      reason: v.reason,
      evidenceRef: e?.item.ref ?? null,
      sourceUrl: e?.item.url ?? c.links.find((l) => /^https?:\/\//i.test(l)) ?? null,
      applicableVersion: v.applicableVersion,
      evidence: e ? { kind: e.item.kind, excerpt: (v.excerpt ?? e.item.text).slice(0, 400), overlap: Math.round(e.overlap * 100) / 100, retrievedAt: e.item.retrievedAt, stale: e.item.stale } : null,
      review,
      blocking: false,
    };
    out.blocking = claimBlocks(out, ctx.aiDrafted);
    return out;
  });
}
