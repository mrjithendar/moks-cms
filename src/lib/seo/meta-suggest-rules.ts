import { figuresMissing } from "../infographics/spec";
import { DESCRIPTION_LENGTH, SEO_TITLE_MAX } from "./field-limits";

/**
 * The checks every AI suggestion for an SEO title or meta description passes before an author sees it (D-131). Pure,
 * no I/O: the server (lib/seo/meta-suggest.ts) runs them on the model's answer, and the editor's Suggest button
 * (components/admin/editor/SeoSuggest.tsx) reads the limits from here.
 */

export type MetaField = "seoTitle" | "seoDescription";

/** The content schema's shortest SEO title for a post (lib/content/schema.ts). */
export const SEO_TITLE_MIN = 10;

/** How many options an author is shown for a field. */
export const OPTIONS_SHOWN = 3;

/** The same limits as the editors' counters and maxLength (lib/seo/field-limits.ts). */
export const META_LIMITS: Record<MetaField, { min: number; max: number }> = {
  seoTitle: { min: SEO_TITLE_MIN, max: SEO_TITLE_MAX },
  seoDescription: { min: DESCRIPTION_LENGTH.min, max: DESCRIPTION_LENGTH.max },
};

export const FIELD_NAME: Record<MetaField, string> = { seoTitle: "SEO title", seoDescription: "meta description" };

const QUOTES = /^["'“”‘’«»](.*)["'“”‘’«»]$/s;
const LABEL = /^(?:(?:option\s*\d+|seo title|search title|title|meta description|description)\s*[:–—-]\s*|\d+[.)]\s+)/i;

/** One line, without wrapping quotes or a label the model put in front ("Option 2: …", "1. …"). */
export function cleanOption(text: string): string {
  let s = text.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 2; i++) {
    s = s.replace(LABEL, "").trim();
    const q = QUOTES.exec(s);
    if (q) s = q[1]!.trim();
  }
  return s;
}

/**
 * Numbers (counts, versions, years, dates, percentages) in `option` that the article does not contain: a cheap guard
 * against invented facts, by the infographics' rule (lib/infographics/spec.ts, D-141): thousands separators ignored,
 * digits inside words count ("k8s"), and a number inside a longer one is not found (2 is not in 2026, 1.2 not in
 * 1.25). Number words ("three") are not checked.
 */
export function unsupportedNumbers(option: string, articleText: string): string[] {
  return figuresMissing(option, articleText);
}

export type DroppedOption = { text: string; reason: string };

/**
 * The model's candidates → at most OPTIONS_SHOWN options an author may see: cleaned, within the field's limits, with no
 * number the article does not state, not a repeat of another option or of the field's current text. The rest are
 * dropped with the reason (fed back to the model when nothing survives).
 */
export function screenOptions(field: MetaField, candidates: string[], ctx: { articleText: string; current?: string | null }): { kept: string[]; dropped: DroppedOption[] } {
  const { min, max } = META_LIMITS[field];
  const seen = new Set<string>(ctx.current?.trim() ? [ctx.current.trim().toLowerCase()] : []);
  const kept: string[] = [];
  const dropped: DroppedOption[] = [];
  for (const raw of candidates) {
    const text = cleanOption(raw);
    const numbers = unsupportedNumbers(text, ctx.articleText);
    const reason = !text
      ? "empty"
      : text.length > max
        ? `${text.length} characters, more than the ${max} allowed`
        : text.length < min
          ? `${text.length} characters, fewer than the ${min} required`
          : numbers.length
            ? `contains ${numbers.join(", ")}, which the article does not state`
            : seen.has(text.toLowerCase())
              ? "the same as another option or the current text"
              : null;
    if (reason) dropped.push({ text, reason });
    else {
      seen.add(text.toLowerCase());
      kept.push(text);
    }
  }
  return { kept: kept.slice(0, OPTIONS_SHOWN), dropped };
}
