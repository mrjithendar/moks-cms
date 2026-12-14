import { z } from "zod";

/**
 * One title per topic (D-280, KAN-118). Topics, calendar items and posts take the same titles: at most TITLE_MAX
 * characters, the post's limit (lib/content/schema.ts). A topic or calendar title is never cut silently: a longer one is
 * refused with titleTooLong at every entry point (Calendar → Add an item, Topics → Edit, the calendar item's title, the
 * MCP tools). Only a title stored before the limit (or one a crew proposes) is fitted, at a word, by fitTitle.
 *
 * Whose words: a person's topic (added or edited by a person) keeps the title as written everywhere (D-196); the
 * validator's improved title is only a suggestion. A discovered topic takes the validator's improved title.
 */
export const TITLE_MAX = 110;

export const titleTooLong = (n: number) => `Titles can be at most ${TITLE_MAX} characters (you have ${n}).`;

/** A topic or calendar title: trimmed, at least `min` characters, at most TITLE_MAX with titleTooLong as the message. */
export const titleField = (min = 5) =>
  z
    .string()
    .trim()
    .min(min)
    .refine((s) => s.length <= TITLE_MAX, { error: (iss) => titleTooLong(String(iss.input ?? "").trim().length) });

/**
 * A title that fits TITLE_MAX: unchanged when it does; else cut at the last whole word that fits (never mid-word), with
 * trailing punctuation dropped. `shortened` says whether it was cut, so the caller can say so and keep the original.
 */
export function fitTitle(title: string, max = TITLE_MAX): { title: string; shortened: boolean } {
  const t = title.replace(/\s+/g, " ").trim();
  if (t.length <= max) return { title: t, shortened: false };
  const head = t.slice(0, max + 1);
  const cut = head.lastIndexOf(" ");
  const kept = (cut > 0 ? head.slice(0, cut) : t.slice(0, max)).replace(/[\s,;:.\-–—(/&]+$/u, "").trim();
  return { title: kept || t.slice(0, max), shortened: true };
}

/**
 * A person chose this topic's words: added it by hand, or edited it (Topics → Edit). It keeps its title as written, is
 * scheduled as soon as it is valid (not left to the next ranking run's cap), and its category is never refused.
 */
export function personsTopic(t: { signals: Record<string, unknown> | null }): boolean {
  const manual = t.signals?.manual;
  const edited = t.signals?.edited;
  return Boolean((manual && typeof manual === "object" && !Array.isArray(manual)) || (edited && typeof edited === "object"));
}

/** The one title a topic shows before it is on the calendar: a person's as written, a discovered one's improved title. */
export function topicTitle(t: { title: string; improvedTitle: string | null; signals: Record<string, unknown> | null }): string {
  return personsTopic(t) ? t.title : t.improvedTitle || t.title;
}

/** The validator's title when it differs from the one shown: Topics → Details shows it as "Suggested title". */
export function suggestedTitle(t: { title: string; improvedTitle: string | null; signals: Record<string, unknown> | null }, shown: string): string | null {
  const s = t.improvedTitle?.trim();
  return personsTopic(t) && s && s !== shown ? s : null;
}

/**
 * Whether a calendar item's title is a person's, so the drafting crew may not reword it (D-280): an item a person added
 * (brief.source manual), whose title a person set (brief.titleFixed), or made from a person's topic.
 */
export function personsCalendarTitle(brief: Record<string, unknown> | null, topicSignals: Record<string, unknown> | null): boolean {
  return Boolean(brief?.titleFixed === true || brief?.source === "manual" || (topicSignals && personsTopic({ signals: topicSignals })));
}
