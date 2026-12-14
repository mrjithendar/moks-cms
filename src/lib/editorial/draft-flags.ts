import { sql } from "drizzle-orm";
import { type Db, getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { isLinkCheckNote } from "@/lib/seo-intel/note-kind";

/**
 * A person marks an AI draft's fact-check error fixed (D-198, KAN-36).
 *
 * The content checks (eligibility.ts contentIssues, pipeline.ts validation, a person's Schedule) count the error flags
 * stored on the item's latest new_article draft. Before D-198 nothing could clear one: an edit of the post re-validated
 * against the same stored flags, so "CI/CD Tools Compared" and "Terraform & IaC" stayed at Validation failed for days
 * after their causes were known. Only a full regenerate escaped.
 *
 * A resolved flag stays on the draft with `resolved: {by, label, at}` (the report still counts the errors the crew
 * made) and never blocks again. Resolving is a person's act only: no flow or agent calls it.
 */

export type DraftFlag = { code?: string; severity: string; message: string; resolved?: { by: string | null; label: string; at: string } };

/** The SQL condition for a flag `f` (a jsonb element) that blocks the content checks: an error nobody marked fixed. */
export const blockingFlag = sql`f->>'severity' = 'error' and f->'resolved' is null`;

export const isBlocking = (f: { severity: string; resolved?: unknown }) => f.severity === "error" && !f.resolved;

/** A flag a person can mark fixed: a blocking error, or an open link-check warning (KAN-133), which blocks nothing. */
export const isResolvable = (f: { severity: string; message?: string; resolved?: unknown }) => isBlocking(f) || (!f.resolved && isLinkCheckNote(String(f.message ?? "")));

const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" ");

/**
 * The same note as handoff.ts uniqueNotes() merges: equal words, or one's words start the other's. The editor shows one
 * line for such duplicates, so marking that line fixed marks every copy.
 */
export function sameNote(a: string, b: string): boolean {
  const x = words(a);
  const y = words(b);
  return x === y || x.startsWith(`${y} `) || y.startsWith(`${x} `);
}

export class DraftFlagError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The draft whose notes the editor shows for a post (handoff.ts crewNotesForPost): its latest calendar new_article draft. */
async function latestDraft(db: Db, postId: string) {
  const [d] = rowsOf<{ id: string; calendar_id: string | null; flags: unknown }>(
    await db.execute(sql`select id, calendar_id, flags from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null order by created_at desc limit 1`),
  );
  return d ?? null;
}

const flagsOf = (raw: unknown): DraftFlag[] => {
  const v = typeof raw === "string" ? JSON.parse(raw) : raw;
  return Array.isArray(v) ? (v as DraftFlag[]) : [];
};

/**
 * Marks the post's draft errors that match `message` fixed (`incomplete: true`: the "crew stopped early" error), then
 * sends a Validation-failed item back to be checked at once. Returns how many flags changed and how many still block.
 */
export async function resolveDraftFlag(
  actor: Pick<Actor, "id" | "label">,
  postId: string,
  target: { message: string } | { incomplete: true },
  opts: { db?: Db } = {},
): Promise<{ resolved: number; remaining: number; rechecked: boolean }> {
  const db = opts.db ?? (await getDb());
  const draft = await latestDraft(db, postId);
  if (!draft) throw new DraftFlagError("This post has no AI draft notes.", 404);
  const flags = flagsOf(draft.flags);
  const at = new Date().toISOString();
  const matches = (f: DraftFlag) => ("incomplete" in target ? f.code === "incomplete" : f.code !== "incomplete" && sameNote(f.message, target.message));
  let resolved = 0;
  const next = flags.map((f) => {
    if (!f || typeof f !== "object" || !isResolvable(f) || !matches(f)) return f;
    resolved++;
    return { ...f, resolved: { by: actor.id ?? null, label: actor.label, at } };
  });
  if (!resolved) throw new DraftFlagError("No open fact-check error matches this note: it may have been marked fixed already.", 409);
  await db.execute(sql`update seo_drafts set flags = ${JSON.stringify(next)}::jsonb, updated_at = now() where id = ${draft.id}`);
  const remaining = next.filter((f) => f && typeof f === "object" && isBlocking(f)).length;
  let rechecked = false;
  if (draft.calendar_id) {
    const { moveTo } = await import("./pipeline");
    const what = "incomplete" in target ? "the incomplete draft" : `"${target.message.slice(0, 160)}"`;
    rechecked = await moveTo(draft.calendar_id, "images_generated", {
      actor: actor.label,
      db,
      from: ["validation_failed"],
      note: `${actor.label} marked ${what} fixed; checking it again.`,
      detail: { resolvedFlags: resolved, remaining, draftId: draft.id },
    });
  }
  return { resolved, remaining, rechecked };
}
