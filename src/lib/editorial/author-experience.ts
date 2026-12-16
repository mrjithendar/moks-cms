import { and, desc, eq, sql } from "drizzle-orm";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { EvidenceItem } from "./quality/types";

/**
 * KAN-168 (D-388): approved experiences. An author confirms first-hand statements ("I ran Kafka on EKS in production at
 * <company> for two years") on their Author profile; in an article the crew writes, a first-person claim is supported
 * only by a matching active experience, a Lab recording of the run or the author's notes on the calendar item.
 *
 * Everything here is deterministic: which experiences are active, which are relevant to an article, and whether a
 * claim names another organisation than the one the experience happened at. A model never decides any of it.
 */

export type AuthorExperience = {
  id: string;
  authorId: string;
  statement: string;
  scope: string;
  topics: string[];
  happenedOn: string | null;
  expiresAt: Date | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  revokedBy: string | null;
  revokedAt: Date | null;
  createdAt: Date;
};

/** Where the evidence ref of an experience starts (quality claims store it, the metrics count by it). */
export const EXPERIENCE_REF = "experience:";

/** The most experiences handed to the writer and to the claim check for one article. */
export const MAX_RELEVANT = 12;

export type ExperienceState = "active" | "pending" | "revoked" | "expired";

/** Approved, not revoked and not past its end of validity. Nothing else may support a claim. */
export function experienceState(e: Pick<AuthorExperience, "approvedAt" | "revokedAt" | "expiresAt">, now: Date): ExperienceState {
  if (e.revokedAt) return "revoked";
  if (e.expiresAt && e.expiresAt.getTime() <= now.getTime()) return "expired";
  if (!e.approvedAt) return "pending";
  return "active";
}

const STOP = new Set(
  "a an and are as at be but by for from has have how i in into is it its me my of on or our over that the their them then there these this those to up us was we were what when where which while who why will with you your about after before between during more most some than through under using use used also just like only very".split(" "),
);

/** Lower-case words of two or more letters (digits and +#.- kept inside: k8s, c++, node.js), stop words left out. */
export function topicWords(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of (text || "").toLowerCase().matchAll(/[a-z0-9][a-z0-9+#.-]*[a-z0-9+#]|[a-z]/g)) {
    const w = m[0];
    if (w.length >= 2 && !STOP.has(w)) out.add(w);
  }
  return out;
}

/**
 * How relevant an experience is to an article: each of its topics found in the article's words counts 2, each other
 * word its statement shares with them 1. An experience with no topics needs two shared words; with topics, one topic.
 */
export function relevance(e: Pick<AuthorExperience, "statement" | "topics">, articleWords: Set<string>): number {
  let score = 0;
  let topicHits = 0;
  for (const t of e.topics) {
    const words = [...topicWords(t)];
    if (words.length && words.every((w) => articleWords.has(w))) {
      score += 2;
      topicHits++;
    }
  }
  let shared = 0;
  for (const w of topicWords(e.statement)) if (articleWords.has(w)) shared++;
  if (e.topics.length ? topicHits === 0 : shared < 2) return 0;
  return score + shared;
}

/** The active experiences relevant to an article (its title, keywords, category, outline), most relevant first. */
export function relevantExperiences<T extends AuthorExperience>(list: T[], articleText: string, now: Date, limit = MAX_RELEVANT): T[] {
  const words = topicWords(articleText);
  return list
    .filter((e) => experienceState(e, now) === "active")
    .map((e) => ({ e, score: relevance(e, words) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.e.createdAt.getTime() - a.e.createdAt.getTime())
    .slice(0, limit)
    .map((x) => x.e);
}

export { organisationsNamed, scopeConflict } from "./author-scope";

/** An experience as evidence for the claim check: the author's own words, with its scope. */
export function experienceEvidence(e: Pick<AuthorExperience, "id" | "statement" | "scope" | "happenedOn">): EvidenceItem {
  const text = e.scope ? `${e.statement} (${e.scope})` : e.statement;
  return { kind: "author_notes", ref: `${EXPERIENCE_REF}${e.id}`, text, url: null, version: null, stale: false, versionMismatch: false, retrievedAt: e.happenedOn, scope: e.scope };
}

/** What the writer receives for one experience (draft_topic_flow, WriterInput.approved_experiences). */
export function experienceForWriter(e: Pick<AuthorExperience, "id" | "statement" | "scope" | "happenedOn">): { id: string; statement: string; scope: string; happenedOn: string | null } {
  return { id: e.id, statement: e.statement, scope: e.scope, happenedOn: e.happenedOn };
}

// --- database ----------------------------------------------------------------------------------------------------------

const tableReady = async (db: Db, table: string) =>
  rowsOf<{ ok: boolean }>(await db.execute(sql`select to_regclass(${`public.${table}`}) is not null as ok`))[0]?.ok === true;

/** Every experience of an author, newest first (revoked and expired ones included, for the profile page). */
export async function listExperiences(db: Db, authorId: string, limit = 200): Promise<AuthorExperience[]> {
  if (!(await tableReady(db, "author_experience"))) return [];
  const rows = await db
    .select()
    .from(schema.authorExperience)
    .where(eq(schema.authorExperience.authorId, authorId))
    .orderBy(desc(schema.authorExperience.createdAt))
    .limit(limit);
  return rows as AuthorExperience[];
}

/**
 * The author whose experiences an article may draw on: the calendar item's owner, otherwise the site's primary author
 * (site.json `primaryAuthor`, an author profile slug). Null when neither resolves.
 */
export async function articleAuthorId(db: Db, ownerId: string | null | undefined): Promise<string | null> {
  if (ownerId) return ownerId;
  let slug = "";
  try {
    const { loadSiteFile } = await import("@/config/site-files");
    slug = loadSiteFile().primaryAuthor;
  } catch {
    return null;
  }
  if (!slug) return null;
  const [p] = await db.select({ userId: schema.authorProfile.userId }).from(schema.authorProfile).where(eq(schema.authorProfile.slug, slug)).limit(1);
  return p?.userId ?? null;
}

/** The author's profile facts and active experiences relevant to an article, for the writer and the claim check. */
export async function authorContextFor(
  db: Db,
  input: { ownerId: string | null | undefined; articleText: string },
  now = new Date(),
): Promise<{ authorId: string | null; expertise: string[]; writingPreferences: string; experiences: AuthorExperience[] }> {
  const authorId = await articleAuthorId(db, input.ownerId);
  if (!authorId) return { authorId: null, expertise: [], writingPreferences: "", experiences: [] };
  const [profile] = rowsOf<{ expertise: string[] | null; writing_preferences: string | null }>(
    await db.execute(sql`select to_jsonb(a)->'expertise' as expertise, to_jsonb(a)->>'writing_preferences' as writing_preferences from author_profile a where a.user_id = ${authorId}`),
  );
  const expertise = Array.isArray(profile?.expertise) ? profile.expertise.map(String) : [];
  return { authorId, expertise, writingPreferences: profile?.writing_preferences ?? "", experiences: relevantExperiences(await listExperiences(db, authorId), input.articleText, now) };
}

export class ExperienceError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

type Actor = { id: string; label: string; role: string };

/** Only the author themselves or an admin may add, approve or revoke an author's experiences. */
export function mayManage(actor: Pick<Actor, "id" | "role">, authorId: string): boolean {
  return actor.role === "admin" || actor.id === authorId;
}

export type ExperienceInput = { statement: string; scope: string; topics: string[]; happenedOn: string | null; expiresAt: string | null };

/** Check and normalise what a person typed. Errors are actionable sentences. */
export function parseExperienceInput(raw: { statement?: unknown; scope?: unknown; topics?: unknown; happenedOn?: unknown; expiresAt?: unknown }, now = new Date()): ExperienceInput {
  const statement = String(raw.statement ?? "").replace(/\s+/g, " ").trim();
  if (statement.length < 10) throw new ExperienceError("Write the experience as a sentence of at least 10 characters.");
  if (statement.length > 1000) throw new ExperienceError("Keep the experience under 1,000 characters.");
  const scope = String(raw.scope ?? "").replace(/\s+/g, " ").trim();
  if (scope.length > 300) throw new ExperienceError("Keep where it happened under 300 characters.");
  const topics = [...new Set(String(Array.isArray(raw.topics) ? raw.topics.join(",") : (raw.topics ?? "")).split(/[,\n]/).map((t) => t.trim().toLowerCase()).filter(Boolean))];
  if (topics.length > 20) throw new ExperienceError("Give at most 20 topics.");
  if (topics.some((t) => t.length > 60)) throw new ExperienceError("Keep each topic under 60 characters.");
  const date = (v: unknown, label: string) => {
    const s = String(v ?? "").trim();
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw new ExperienceError(`${label} must be a date (YYYY-MM-DD).`);
    return s;
  };
  const happenedOn = date(raw.happenedOn, "When it happened");
  if (happenedOn && Date.parse(`${happenedOn}T00:00:00Z`) > now.getTime()) throw new ExperienceError("When it happened cannot be in the future.");
  const expiresAt = date(raw.expiresAt, "Valid until");
  if (expiresAt && Date.parse(`${expiresAt}T23:59:59Z`) <= now.getTime()) throw new ExperienceError("Valid until must be a future date.");
  return { statement, scope, topics, happenedOn, expiresAt };
}

/**
 * Add an experience. Typed by the author themselves, it is approved as it is saved (writing it is confirming it);
 * typed by an admin for another author, it is approved by that admin. Audited in the same transaction.
 */
export async function addExperience(db: Db, actor: Actor, authorId: string, input: ExperienceInput): Promise<string> {
  if (!mayManage(actor, authorId)) throw new ExperienceError("Only the author or an admin can add an author's experiences.", 403);
  const { audit } = await import("@/lib/audit");
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .insert(schema.authorExperience)
      .values({
        authorId,
        statement: input.statement,
        scope: input.scope,
        topics: input.topics,
        happenedOn: input.happenedOn,
        expiresAt: input.expiresAt ? new Date(`${input.expiresAt}T23:59:59Z`) : null,
        approvedBy: actor.id,
        approvedAt: now,
        createdBy: actor.id,
      })
      .returning({ id: schema.authorExperience.id });
    await audit(actor, "author_experience.approve", authorId, { experienceId: row!.id, scope: input.scope, topics: input.topics }, { db: tx as unknown as Db });
    return row!.id;
  });
}

/** Revoke an experience: it stops supporting claims from the next quality check on. Kept, never deleted. Idempotent. */
export async function revokeExperience(db: Db, actor: Actor, id: string): Promise<boolean> {
  const { audit } = await import("@/lib/audit");
  return db.transaction(async (tx) => {
    const [e] = await tx.select().from(schema.authorExperience).where(eq(schema.authorExperience.id, id)).for("update");
    if (!e) throw new ExperienceError("That experience no longer exists.", 404);
    if (!mayManage(actor, e.authorId)) throw new ExperienceError("Only the author or an admin can revoke an author's experiences.", 403);
    if (e.revokedAt) return false;
    await tx
      .update(schema.authorExperience)
      .set({ revokedAt: new Date(), revokedBy: actor.id, updatedAt: new Date() })
      .where(and(eq(schema.authorExperience.id, id), sql`${schema.authorExperience.revokedAt} is null`));
    await audit(actor, "author_experience.revoke", e.authorId, { experienceId: id }, { db: tx as unknown as Db });
    return true;
  });
}

/**
 * Observability: first-person claims of the latest quality run per post that an approved experience supports, and all
 * first-person claims of those runs (gauge moks_editorial_first_hand_claims{support}).
 */
export async function firstHandClaimSupport(db: Db): Promise<{ experience: number; notes: number; lab: number; none: number }> {
  if (!(await tableReady(db, "seo_quality_claims"))) return { experience: 0, notes: 0, lab: 0, none: 0 };
  const [r] = rowsOf<{ experience: string | number; notes: string | number; lab: string | number; none: string | number }>(
    await db.execute(sql`
      with latest as (select distinct on (post_id) id from seo_quality_runs order by post_id, started_at desc)
      select count(*) filter (where c.evidence_ref like ${`${EXPERIENCE_REF}%`} and c.verdict = 'supported') as experience,
        count(*) filter (where c.evidence_ref not like ${`${EXPERIENCE_REF}%`} and c.verdict = 'supported' and c.method = 'author_notes') as notes,
        count(*) filter (where c.verdict = 'supported' and c.method = 'lab') as lab,
        count(*) filter (where c.verdict <> 'supported') as none
      from seo_quality_claims c join latest l on l.id = c.run_id where 'first_hand' = any(c.kinds)`),
  );
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return { experience: n(r?.experience), notes: n(r?.notes), lab: n(r?.lab), none: n(r?.none) };
}

/**
 * The words an article is about, for relevance: its titles, description, category, tags and the brief's keywords and
 * outline. Not the body: almost any experience shares a word or two with a long body.
 */
export function articleTopicText(input: { title?: unknown; description?: unknown; category?: unknown; tags?: unknown; brief?: Record<string, unknown> | null }): string {
  const b = input.brief ?? {};
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : typeof x === "object" && x ? String((x as { heading?: unknown; title?: unknown }).heading ?? (x as { title?: unknown }).title ?? "") : "")) : []);
  return [input.title, input.description, input.category, ...list(input.tags), b.title, b.targetKeyword, b.primaryKeyword, b.angle, ...list(b.keywords), ...list(b.secondaryKeywords), ...list(b.outline)]
    .filter((x) => typeof x === "string" && x.trim())
    .join(" \n ");
}
