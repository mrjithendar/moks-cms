/**
 * The kind of an AI draft note (D-215, KAN-48). The writer labels each claim it could not settle (D-203): unsupported,
 * not_run, author_confirm or editor_note. The web app stores each as a flag whose message is "<claim>: <reason>", the
 * reason being a fixed text per kind (FACT_CHECK_REASONS in seo-agent/app/flows/draft_topic.py; a test keeps the two
 * equal). The kind is read back from that text, so drafts saved before this change are split the same way.
 *
 * An editor_note asks nothing of the editor (what the writer changed, what data was missing): the editor and the
 * review page list those apart, under "Writer's notes", so the notes that need a person stand out.
 */

export const FACT_CHECK_REASONS = {
  unsupported: "Not among the research brief's verified facts: check it against an official source, or remove it.",
  not_run: "Not run in the lab: run it and copy the recorded output, or keep the article's note that it was not run.",
  author_confirm: "Only the author can confirm this (first-hand experience or opinion): confirm it, or remove it.",
  editor_note: "A note from the writer for the editor.",
} as const;

export type NoteKind = keyof typeof FACT_CHECK_REASONS;

type Note = { message: string; severity: string; code?: string };

/** The writer's kind of a note, or null for every other flag (a link, a keyword, an error). */
export function noteKind(message: string): NoteKind | null {
  const m = message.trimEnd();
  for (const [kind, reason] of Object.entries(FACT_CHECK_REASONS) as [NoteKind, string][]) {
    if (m.endsWith(`: ${reason}`)) return kind;
  }
  return null;
}

/** A writer's note without its reason, which only repeats that it is a note ("…: A note from the writer for the editor."). */
export function noteText(message: string): string {
  return noteKind(message) === "editor_note" ? message.trimEnd().slice(0, -(FACT_CHECK_REASONS.editor_note.length + 2)) : message;
}

/** A note that asks nothing of the editor: a writer's note that is not an error. */
export function isWriterNote(n: Note): boolean {
  return n.severity !== "error" && noteKind(n.message) === "editor_note";
}

/** The notes that need a person (in order) and the writer's notes (in order). */
export function splitNotes<T extends Note>(notes: T[]): { check: T[]; writer: T[] } {
  return { check: notes.filter((n) => !isWriterNote(n)), writer: notes.filter(isWriterNote) };
}

/**
 * KAN-133: the start of every link-check flag's reason (LINK_CHECK_PREFIX in seo-agent/app/flows/lab_verify.py; a test
 * keeps the two equal). The message is "<url>: Link check: <what happened>". These are warnings that a person can still
 * mark fixed, so the editor stops listing a link once it is corrected.
 */
export const LINK_CHECK_PREFIX = "Link check:";

export function isLinkCheckNote(message: string): boolean {
  return message.includes(`: ${LINK_CHECK_PREFIX} `);
}
