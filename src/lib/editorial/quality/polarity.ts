/**
 * Polarity contradictions (KAN-161, D-376): whether a piece of evidence states the same thing as a claim with the
 * opposite meaning. Word overlap and equal numbers cannot see this: "reduces memory by 30%" and "increases memory by
 * 30%" share every word but one. Pure and deterministic: no model is asked anything.
 *
 * Each sentence is split into clauses ("…, but …", "…; …"). For every clause of the claim with at least two content
 * words, the clause of the evidence that carries most of them (half or more, polarity words left out) is compared:
 * - an axis both state with opposite poles: direction (increases / reduces, faster / slower, improves / degrades,
 *   more / fewer), state (enabled / disabled, supported / unsupported, required / optional, allowed / denied,
 *   available / unavailable, introduced / deprecated), bound (minimum / maximum, at least / at most), order
 *   (before / after) and truth (always / never, true / false);
 * - otherwise a negation on one side only ("supports" / "does not support").
 * Two flips cancel ("not unsupported" is "supported"). "Not only … but also", "whether or not" and "no more than" are
 * not negations.
 *
 * seo-agent/app/research_evidence.py (polarity_contradiction) implements the same rules; the shared fixture
 * seo-agent/tests/fixtures/claim_polarity.json fails whichever side is changed alone.
 */

import { compareQuantities, quantitiesOf } from "./quantities";

export type PolarityKind = "negation" | "direction" | "state" | "bound" | "order" | "truth";
export type PolarityConflict = {
  kind: PolarityKind;
  /** The word on the claim's side that flips its meaning ("" for the side without a negation). */
  claimWord: string;
  evidenceWord: string;
  /** Share of the claim clause's content words the evidence clause states (0–1). */
  overlap: number;
  claimClause: string;
  evidenceClause: string;
};

/** The share of a claim clause's content words an evidence clause must state before their polarity is compared. */
export const POLARITY_OVERLAP = 0.5;
const MIN_CONTENT_WORDS = 2;

// Axis → [kind, words of the positive pole, words of the negative pole]. Order matters: the first conflicting axis wins.
const AXES: [string, PolarityKind, string[], string[]][] = [
  ["amount", "direction", ["increase", "increases", "increased", "increasing", "raise", "raises", "raised", "raising", "grow", "grows", "grew", "grown", "growing", "rise", "rises", "rose", "risen", "more", "higher", "larger", "bigger", "boost", "boosts", "boosted"], ["decrease", "decreases", "decreased", "decreasing", "reduce", "reduces", "reduced", "reducing", "reduction", "lower", "lowers", "lowered", "lowering", "less", "fewer", "smaller", "shrink", "shrinks", "shrank", "shrunk", "shrinking", "decline", "declines", "declined"]],
  ["speed", "direction", ["faster", "quicker"], ["slower"]],
  ["quality", "direction", ["improve", "improves", "improved", "improving", "improvement", "better"], ["degrade", "degrades", "degraded", "degrading", "degradation", "worse", "worsen", "worsens", "worsened"]],
  ["enabled", "state", ["enable", "enables", "enabled", "enabling"], ["disable", "disables", "disabled", "disabling"]],
  ["supported", "state", ["support", "supports", "supported", "supporting"], ["unsupported"]],
  ["required", "state", ["require", "requires", "required", "requiring", "mandatory"], ["optional"]],
  ["allowed", "state", ["allow", "allows", "allowed", "allowing", "permit", "permits", "permitted"], ["deny", "denies", "denied", "denying", "forbid", "forbids", "forbidden", "disallow", "disallows", "disallowed", "prohibit", "prohibits", "prohibited"]],
  ["available", "state", ["available"], ["unavailable"]],
  ["lifecycle", "state", ["introduce", "introduces", "introduced", "added"], ["deprecate", "deprecates", "deprecated", "removed"]],
  ["bound", "bound", ["minimum", "min"], ["maximum", "max"]],
  ["order", "order", ["before"], ["after"]],
  ["truth", "truth", ["always", "true"], ["false"]],
];
const LEXICON = new Map<string, { axis: string; pole: 1 | -1 }>();
for (const [axis, , pos, neg] of AXES) {
  for (const w of pos) LEXICON.set(w, { axis, pole: 1 });
  for (const w of neg) LEXICON.set(w, { axis, pole: -1 });
}
const KIND_OF = new Map(AXES.map(([axis, kind]) => [axis, kind]));

/** Multi-word markers, read (and removed) before single words: longest first. */
const PHRASES: [RegExp, { axis: string; pole: 1 | -1 } | "negation" | null][] = [
  [/\b(?:not only|not just|not merely|not simply|whether or not|if not|or not)\b/g, null],
  [/\b(?:no|not) (?:more|greater|higher|larger) than\b/g, { axis: "bound", pole: -1 }],
  [/\b(?:no|not) (?:less|fewer|lower|smaller) than\b/g, { axis: "bound", pole: 1 }],
  [/\bat most\b|\bup to\b/g, { axis: "bound", pole: -1 }],
  [/\bat least\b/g, { axis: "bound", pole: 1 }],
  [/\bprior to\b/g, { axis: "order", pole: 1 }],
  [/\bno longer\b/g, "negation"],
];
const NEGATIONS = new Set(["not", "no", "never", "cannot", "without", "neither", "none", "nothing", "nobody"]);
const isNegation = (w: string) => NEGATIONS.has(w) || w.endsWith("n't");

// The same stop words as research_evidence.STOPWORDS.
const STOP = new Set(
  ("a an the and or but if of to in on at by for with from as is are was were be been being it its this that these those " +
    "can may might will would should could do does did done has have had not no yes than then so such into onto over under " +
    "about after before also any all each every both more most less least other only same own very via per which who whom " +
    "whose what when where why how you your we our they their there here use used using uses").split(" "),
);

const QUOTES: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "−": "-" };
export const normalizePolarity = (s: string) =>
  (s || "")
    .normalize("NFKC")
    .replace(/[‘’“”–—−]/g, (ch) => QUOTES[ch] ?? ch)
    .toLowerCase()
    .replace(/[*_`#>|[\]]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const stem = (w: string) => {
  for (const end of ["ing", "ed", "es", "e", "s"]) if (w.length > end.length + 3 && w.endsWith(end)) return w.slice(0, -end.length);
  return w;
};

/** The clauses of a text: sentences, then "…, but …", "…; …", "…: …". */
export function clausesOf(text: string): string[] {
  const out: string[] = [];
  const t = normalizePolarity(text).replace(PHRASES[0]![0], " ");
  for (const sentence of t.split(/(?<=[.!?])\s+|\n+/)) {
    for (const clause of sentence.split(/,?\s+(?:but|however|whereas|although|though|yet)\s+|;\s*|:\s+|\s+-\s+/)) {
      const c = clause.trim();
      if (c) out.push(c);
    }
  }
  return out;
}

type Markers = { negations: string[]; axes: Map<string, Map<1 | -1, string>>; content: Set<string> };

/** The polarity markers and content words of one clause (already normalised). */
export function markersOf(clause: string): Markers {
  const axes = new Map<string, Map<1 | -1, string>>();
  const negations: string[] = [];
  const mark = (axis: string, pole: 1 | -1, word: string) => {
    const m = axes.get(axis) ?? new Map<1 | -1, string>();
    if (!m.has(pole)) m.set(pole, word);
    axes.set(axis, m);
  };
  let rest = ` ${clause} `;
  for (const [re, what] of PHRASES) {
    rest = rest.replace(re, (m) => {
      if (what === "negation") negations.push(m);
      else if (what) mark(what.axis, what.pole, m);
      return " ";
    });
  }
  const content = new Set<string>();
  for (const [w] of rest.matchAll(/[a-z0-9]+(?:['.][a-z0-9]+)*/g)) {
    if (isNegation(w)) {
      negations.push(w);
      continue;
    }
    const lx = LEXICON.get(w);
    if (lx) {
      mark(lx.axis, lx.pole, w);
      continue;
    }
    if (STOP.has(w)) continue;
    const version = /^v?\d+(?:\.\d+)+$/.test(w);
    if (!version && (/^\d+$/.test(w) || w.length <= 2)) continue;
    for (const part of version ? [w] : w.split(/['.]/)) if (part.length > 2 && !STOP.has(part)) content.add(version ? part : stem(part));
  }
  return { negations, axes, content };
}

const single = (m: Map<1 | -1, string> | undefined) => (m && m.size === 1 ? ([...m.entries()][0] as [1 | -1, string]) : null);

/** Whether two clauses about the same thing state it with opposite meanings. */
export function compareMarkers(claim: Markers, evidence: Markers): Pick<PolarityConflict, "kind" | "claimWord" | "evidenceWord"> | null {
  const negClaim = claim.negations.length % 2 === 1;
  const negEvidence = evidence.negations.length % 2 === 1;
  let explained = false;
  for (const [axis, kind] of KIND_OF) {
    const a = single(claim.axes.get(axis));
    const b = single(evidence.axes.get(axis));
    if (!a || !b) continue;
    if (a[0] !== b[0]) {
      if (negClaim === negEvidence) return { kind, claimWord: a[1], evidenceWord: b[1] };
      explained = true; // two flips: "not unsupported" is "supported"
    }
  }
  if (explained || negClaim === negEvidence) return null;
  const claimWord = negClaim ? claim.negations[0]! : "";
  const evidenceWord = negEvidence ? evidence.negations[0]! : "";
  const always = (m: Markers) => single(m.axes.get("truth"))?.[1] === "always";
  if ((evidenceWord === "never" && always(claim)) || (claimWord === "never" && always(evidence))) {
    return { kind: "truth", claimWord: claimWord || "always", evidenceWord: evidenceWord || "always" };
  }
  return { kind: "negation", claimWord, evidenceWord };
}

/**
 * Whether two clauses state figures of the same kind and none of them agree (KAN-164): "after the migration it is 45 ms"
 * and "before the migration it was 120 ms" are two states, not one statement read both ways. The figures decide those
 * (matchQuantities), so "reduces memory by 30%" against "increases memory by 50%" is still contradicted there.
 */
function otherFigures(claim: string, evidence: string): boolean {
  const a = quantitiesOf(claim);
  const b = quantitiesOf(evidence);
  const shared = new Set(a.map((q) => q.family).filter((f) => b.some((q) => q.family === f)));
  if (!shared.size) return false;
  return !a.some((x) => shared.has(x.family) && b.some((y) => y.family === x.family && compareQuantities(x, y) !== "different"));
}

/**
 * Whether a passage gives a figure for both sides of a change, so "before" in one clause and "after" in another are two
 * states, not the claim read the other way round (KAN-175, Case 2): "query latency dropped from 120 ms to 45 ms after the
 * migration" against "before the migration it was 120 ms; after the migration it is 45 ms". The claim clause and the
 * clause compared with it state figures of one family, and another clause of the passage, with the claim's order word,
 * states a figure of that family too; the figures then decide (matchQuantities, with the change facet). Mirrors
 * _both_states in research_evidence.py.
 */
function bothStates(clause: string, cm: Markers, best: string, ev: { clause: string; m: Markers }[]): boolean {
  const side = single(cm.axes.get("order"));
  if (!side) return false;
  const bq = quantitiesOf(best);
  const families = new Set(quantitiesOf(clause).map((q) => q.family).filter((f) => bq.some((q) => q.family === f)));
  if (!families.size) return false;
  return ev.some((e) => {
    if (e.clause === best) return false;
    const o = single(e.m.axes.get("order"));
    return !!o && o[0] === side[0] && quantitiesOf(e.clause).some((q) => families.has(q.family));
  });
}

/**
 * The first contradiction between a claim and a piece of evidence, or null: for each claim clause, the evidence clause
 * that carries most of its content words is compared when it carries at least POLARITY_OVERLAP of them.
 */
export function polarityContradiction(claim: string, evidence: string): PolarityConflict | null {
  const ev = clausesOf(evidence).map((c) => ({ clause: c, m: markersOf(c) }));
  if (!ev.length) return null;
  for (const clause of clausesOf(claim)) {
    const cm = markersOf(clause);
    if (cm.content.size < MIN_CONTENT_WORDS) continue;
    let best: (typeof ev)[number] | null = null;
    let bestShare = 0;
    for (const e of ev) {
      let shared = 0;
      for (const w of cm.content) if (e.m.content.has(w)) shared++;
      const share = shared / cm.content.size;
      if (share > bestShare) [best, bestShare] = [e, share];
    }
    if (!best || bestShare < POLARITY_OVERLAP) continue;
    if (otherFigures(clause, best.clause)) continue;
    const got = compareMarkers(cm, best.m);
    if (got && got.kind === "order" && bothStates(clause, cm, best.clause, ev)) continue;
    if (got) return { ...got, overlap: Math.round(bestShare * 100) / 100, claimClause: clause, evidenceClause: best.clause };
  }
  return null;
}

/** "The evidence says "increases"; the article says "reduces"." for a reviewer. */
export function polarityReason(c: Pick<PolarityConflict, "kind" | "claimWord" | "evidenceWord">, subject = "the article"): string {
  if (c.kind === "negation") {
    return c.evidenceWord ? `The evidence negates it ("${c.evidenceWord}"); ${subject} states it as true.` : `${cap(subject)} negates it ("${c.claimWord}"); the evidence states it as true.`;
  }
  return `The evidence says "${c.evidenceWord}"; ${subject} says "${c.claimWord}".`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
