import type { Section } from "../media-gen/plan";

/**
 * Where a visual helps the reader understand a calendar draft (Phase 09, D-348). Pure and deterministic: no model is
 * asked. The owner's numbers (Images in drafts) are a maximum, not a quota: a section only gets a visual when its own
 * text gives the visual something to explain, so a short or framing section (introduction, conclusion, FAQ, further
 * reading) never gets a decorative picture just to reach the number.
 *
 * - A technical diagram (drawn by the site from the article's own words) needs at least two things to relate: system
 *   terms, figures, dates or ordered steps. Ranked by how many it has, then by length (as before D-348).
 * - An illustration (an image model's picture of one section) needs enough prose to explain one idea
 *   (ILLUSTRATION_MIN_WORDS) and a sign that the section explains something (a system term, steps, or the words of a
 *   mechanism: flow, request, between, how, why…). Ranked by length (as before D-348).
 */

/** Headings of sections that frame the article rather than explain something: no new visual there. */
const FRAMING_HEADING =
  /^(intro(duction)?|overview|background|conclusions?|summary|in summary|wrap[- ]?up|final (thoughts|words)|closing thoughts|faqs?|frequently asked questions|references|sources|further reading|resources|related (reading|articles|posts)|next steps|tl;?dr|key takeaways|takeaways|about the author|acknowledg(e)?ments|changelog|updates?)\b/i;

/** Words that say a section explains how or why something works (one idea an illustration can show). */
const MECHANISM = /\b(flow|flows|pipeline|architecture|request|requests|response|between|through|then|sends?|calls?|routes?|connects?|component|components|layer|layers|stage|stages|step|steps|cycle|lifecycle|how|why|works?|process|translates?|replaces?|compares?|issues?|controller|loop|queue|cache)\b/gi;

/** Fewer words than this cannot carry one clear idea for an image model; it would be decoration. */
export const ILLUSTRATION_MIN_WORDS = 80;
/** A diagram must relate at least this many things (terms, figures, dates, ordered steps). */
export const DIAGRAM_MIN_SIGNALS = 2;

export type VisualNeed = {
  /** The best visual for the section, or null when none helps. */
  kind: "diagram" | "illustration" | null;
  /** Rank among sections of the same kind (higher first). */
  diagramScore: number;
  illustrationScore: number;
  /** Why (or why not), in one short line for the draft's image row and the review page. */
  reason: string;
};

const signalsOf = (s: Section) => s.figures + s.dates + s.terms.length + (s.orderedItems >= 3 ? 1 : 0);

export function isFramingHeading(heading: string): boolean {
  return FRAMING_HEADING.test(heading.replace(/^[\d.)\s]+/, "").trim());
}

/** How much a visual helps one section (pure). */
export function visualNeed(s: Section): VisualNeed {
  const none = (reason: string): VisualNeed => ({ kind: null, diagramScore: 0, illustrationScore: 0, reason });
  if (s.level === 0 || !s.heading) return none("The introduction gets the cover, not an inline visual.");
  if (s.visuals > 0) return none("The section already has a visual.");
  if (s.words === 0) return none("The section has no prose (code or a list only).");
  if (isFramingHeading(s.heading)) return none(`"${s.heading}" frames the article; a picture there would be decoration.`);
  const signals = signalsOf(s);
  const mechanism = new Set((s.text.match(MECHANISM) ?? []).map((w) => w.toLowerCase())).size;
  const diagramScore = signals >= DIAGRAM_MIN_SIGNALS ? signals * 1000 + s.words : 0;
  const illustrates = s.words >= ILLUSTRATION_MIN_WORDS && (s.terms.length > 0 || s.orderedItems > 0 || mechanism >= 2);
  const illustrationScore = illustrates ? s.words : 0;
  const parts: string[] = [];
  if (s.terms.length) parts.push(`names ${s.terms.slice(0, 3).join(", ")}`);
  if (s.figures + s.dates) parts.push(`${s.figures + s.dates} figure${s.figures + s.dates === 1 ? "" : "s"} or date${s.figures + s.dates === 1 ? "" : "s"}`);
  if (s.orderedItems >= 3) parts.push(`${s.orderedItems} ordered steps`);
  if (diagramScore) return { kind: "diagram", diagramScore, illustrationScore, reason: `A diagram can relate what the section ${parts.join(", ") || "describes"}.` };
  if (illustrationScore) return { kind: "illustration", diagramScore, illustrationScore, reason: `${s.words} words explaining how or why something works${s.terms.length ? ` (${s.terms.slice(0, 2).join(", ")})` : ""}: one picture can show the idea.` };
  if (s.words < ILLUSTRATION_MIN_WORDS) return none(`Only ${s.words} words: too little for a visual to explain.`);
  return none("The section states facts or opinions without a mechanism a visual could explain.");
}
