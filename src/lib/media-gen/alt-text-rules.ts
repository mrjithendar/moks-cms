/**
 * The rules an AI alt text suggestion meets before a person sees it (D-132). Pure and dependency-free: the server
 * cleans the model's answer with it, the review screens show its limit and flags, the tests check it.
 *
 * - It describes what is visible, in at most 125 characters (a common screen-reader guideline), cut at a word.
 * - It does not start with "Image of", "Picture of", "Photo of" and the like: a screen reader already says "image".
 *   "Screenshot", "diagram", "chart" and "illustration" stay: they say what kind of image it is.
 * - It names no people. The model is told so; a name cannot be detected reliably, so likely ones are flagged and the
 *   person who reviews the suggestion is the guard.
 */

export const ALT_TEXT_MAX = 125;

export type AltFlag = "people_visible" | "may_name_person" | "trimmed";

export const ALT_FLAGS: AltFlag[] = ["people_visible", "may_name_person", "trimmed"];

/** What each flag asks the reviewer to check. */
export const ALT_FLAG_LABEL: Record<AltFlag, string> = {
  people_visible: "People are visible: check that the text describes them without naming or identifying anyone.",
  may_name_person: "This may name a person: remove any name before accepting.",
  trimmed: `Shortened to ${ALT_TEXT_MAX} characters at a word: check that it still reads well.`,
};

const ARTICLE = String.raw`(?:(?:this|the|an?|here\s+is\s+an?|there\s+is\s+an?)\s+)?`;
const ADJECTIVE = String.raw`(?:(?:close-?up|cropped|stock|digital|colou?r|black[- ]and[- ]white|aerial)\s+)?`;
const NOUN = String.raw`(?:image|picture|photo|photograph|pic|snapshot)`;
const LINK = String.raw`(?:\s+(?:of|showing|that\s+shows|which\s+shows|shows|depicting|depicts|featuring|displaying|with|is))*`;
/** "Image of", "A photo showing", "This picture depicts", "Image:" … at the start. */
const LEADING = new RegExp(String.raw`^${ARTICLE}${ADJECTIVE}${NOUN}\b${LINK}\s*[:,–—-]?\s*`, "i");
/** A label the model may put first ("Alt text:", "Alt:", "Description:"). */
const LABEL = /^(?:alt(?:ernative)?(?:\s+text)?|description)\s*:\s*/i;
/** Short words a cut must not end on. */
const DANGLING = /\s+(?:a|an|the|and|or|but|of|with|in|on|at|to|for|by|from|into|onto|over|under|while|as)$/i;

const HONORIFIC = /\b(?:Mr|Mrs|Ms|Miss|Mx|Dr|Prof|Professor|Sir|Dame|Lord|Lady|President|Senator|King|Queen|Prince|Princess)\.?\s+[A-Z][a-z]/;
/** Two capitalised words in a row ("Jane Doe"): a likely name when people are in the picture. */
const NAME_PAIR = /\b[A-Z][a-z]+(?:[-'][A-Za-z]+)?\s+[A-Z][a-z]+(?:[-'][A-Za-z]+)?\b/;

/** The text without a leading "Image of …" (any number of them, e.g. "Image: a photo of …"). */
export function stripLeadingPhrase(text: string): string {
  let out = text.replace(LABEL, "");
  for (let i = 0; i < 3; i++) {
    const next = out.replace(LEADING, "");
    if (next === out || !next.trim()) break;
    out = next;
  }
  return out;
}

/** At most `max` characters, cut at the last whole word (never mid-word, never on "and", "of" …). */
export function trimAtWord(text: string, max = ALT_TEXT_MAX): { text: string; trimmed: boolean } {
  if (text.length <= max) return { text, trimmed: false };
  const head = text.slice(0, max + 1);
  const space = head.lastIndexOf(" ");
  // One very long word: cut it; otherwise end at the last space that fits.
  let out = space > max / 2 ? head.slice(0, space) : text.slice(0, max);
  for (let i = 0; i < 3; i++) out = out.replace(/[\s,;:–—-]+$/, "").replace(DANGLING, "");
  return { text: out.replace(/[\s,;:–—-]+$/, ""), trimmed: true };
}

/** Does the text look like it names a person? A heuristic for the review screen, never a guarantee. */
export function mayNamePerson(text: string, peopleVisible: boolean | null): boolean {
  if (HONORIFIC.test(text)) return true;
  // Without people in the picture, capitalised pairs are product and place names ("Google Cloud Console").
  return peopleVisible !== false && NAME_PAIR.test(text);
}

/**
 * The model's alt text made to meet the rules: one line, no label or quotes, no leading "Image of", capitalised, at
 * most 125 characters. `peopleVisible` is the model's own answer (null when it gave none). Flags say what to check.
 */
export function cleanAltText(raw: string, opts: { peopleVisible: boolean | null }): { text: string; flags: AltFlag[] } {
  let text = raw.replace(/\s+/g, " ").trim();
  text = text.replace(/^["'“‘`]+|["'”’`]+$/g, "").trim();
  text = stripLeadingPhrase(text).trim();
  text = text.replace(/^["'“‘`]+|["'”’`]+$/g, "").trim();
  if (text) text = text[0]!.toUpperCase() + text.slice(1);
  const cut = trimAtWord(text);
  const flags: AltFlag[] = [];
  if (opts.peopleVisible) flags.push("people_visible");
  if (cut.text && mayNamePerson(cut.text, opts.peopleVisible)) flags.push("may_name_person");
  if (cut.trimmed) flags.push("trimmed");
  return { text: cut.text, flags };
}

/** Only known flags, in a stable order (values read back from the database or the browser). */
export function knownFlags(v: unknown): AltFlag[] {
  return Array.isArray(v) ? ALT_FLAGS.filter((f) => v.includes(f)) : [];
}
