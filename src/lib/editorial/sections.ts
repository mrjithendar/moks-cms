import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Role } from "../auth";
import { log } from "../log";
import { PostError, updatePost, type Actor } from "../posts";

/**
 * D-346: rewrite chosen sections of a calendar article without touching the rest. An editor picks up to
 * SECTIONS_MAX H2 sections on the Calendar ("Rewrite sections"); draft_topic_flow rewrites only those, and this module
 * splices each rewrite into the post as it is when the run saves, under its own heading. Everything else in the post —
 * the other sections, the title and the search fields — stays exactly as the editor left it.
 *
 * A section is the text from its "## " heading line to the next H2 (or the end of the body); "##" inside a code fence
 * is not a heading. Each picked section's hash (sha256 of its text, trimmed) is taken when it is picked; a section whose
 * text changed since is not replaced (a conflict), so a person's edit made while the crew writes is never lost. The
 * write is a normal post update (reason "ai-sections"), so it is a new revision and approvals of the old text lapse
 * (D-340: approvals follow the editorial content hash).
 */

export const SECTIONS_MAX = 5;

export type Section = { heading: string; key: string; start: number; end: number; text: string };

const FENCE = /^\s{0,3}(```|~~~)/;
const H2 = /^##(?!#)\s+(.+?)\s*#*\s*$/;

/** The key two headings are matched by: case, spacing and closing #s ignored (seo-agent draft_topic.py _heading_key). */
export const headingKey = (h: string) => h.replace(/\s+#+\s*$/, "").trim().toLowerCase().split(/\s+/).join(" ");

/** The body's H2 sections in order, with their offsets in `body`. Text before the first H2 is not a section. */
export function splitSections(body: string): Section[] {
  const out: Section[] = [];
  let fence: string | null = null;
  let offset = 0;
  const starts: { heading: string; start: number }[] = [];
  for (const line of body.split("\n")) {
    const f = FENCE.exec(line);
    if (f) fence = fence === null ? f[1]! : fence === f[1] ? null : fence;
    else if (fence === null) {
      const h = H2.exec(line);
      if (h) starts.push({ heading: h[1]!.trim(), start: offset });
    }
    offset += line.length + 1;
  }
  starts.forEach((s, i) => {
    const end = i + 1 < starts.length ? starts[i + 1]!.start : body.length;
    out.push({ heading: s.heading, key: headingKey(s.heading), start: s.start, end, text: body.slice(s.start, end) });
  });
  return out;
}

/** The hash a section is picked and checked by: sha256 hex of its text, trimmed. */
export const sectionHash = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

/** The section a heading names; null when none or more than one has that heading (then it cannot be picked). */
export function findSection(sections: Section[], heading: string): Section | null {
  const hits = sections.filter((s) => s.key === headingKey(heading));
  return hits.length === 1 ? hits[0]! : null;
}

export type SectionRewrite = { heading: string; base_hash: string; body_mdx: string };

/**
 * The body with each rewrite put under its heading. A section that is gone, ambiguous or changed since it was picked
 * is a conflict and nothing is replaced for it. A section that already holds exactly the rewrite (a retried save) is
 * left as it is.
 */
export function spliceSections(body: string, rewrites: SectionRewrite[]): { body: string; conflicts: string[]; replaced: string[]; oldText: string[] } {
  const sections = splitSections(body);
  const conflicts: string[] = [];
  const edits: { start: number; end: number; text: string; heading: string; old: string }[] = [];
  for (const r of rewrites) {
    const s = findSection(sections, r.heading);
    if (!s) {
      conflicts.push(r.heading);
      continue;
    }
    const headingLine = s.text.split("\n", 1)[0]!;
    const next = `${headingLine}\n\n${r.body_mdx.trim()}\n`;
    if (s.text.trim() === next.trim()) continue; // already saved
    if (sectionHash(s.text) !== r.base_hash) {
      conflicts.push(r.heading);
      continue;
    }
    // Keep the blank line that separated the section from the next one.
    const trailing = /\n\s*$/.test(s.text) && s.end < body.length ? "\n" : "";
    edits.push({ start: s.start, end: s.end, text: next + trailing, heading: s.heading, old: s.text });
  }
  let out = body;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { body: out, conflicts, replaced: edits.map((e) => e.heading), oldText: edits.map((e) => e.old) };
}

type Source = { title: string; url: string; publisher: string };
const oneLine = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** The post's sources plus the rewrite's new ones (by URL), so links the new text cites are listed. */
export function mergeSources(current: Source[], document: Record<string, unknown>, max = 40): Source[] {
  const seen = new Set(current.map((s) => s.url));
  const added: Source[] = [];
  for (const raw of Array.isArray(document.source_references) ? document.source_references : []) {
    const s = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    const url = oneLine(s.url);
    const title = oneLine(s.title);
    if (!title || !/^https?:\/\/[^\s]+$/i.test(url) || seen.has(url) || added.length >= max) continue;
    seen.add(url);
    added.push({ title, url, publisher: oneLine(s.publisher) || new URL(url).hostname.replace(/^www\./, "") });
  }
  return [...current, ...added];
}

type Flag = { code?: string; severity: "error" | "warning"; message: string; resolved?: unknown };

/**
 * The notes the editor sees after the rewrite (the newest calendar draft row's flags, handoff.ts crewNotesForPost):
 * the earlier draft's notes still about text in the post, and the rewrite's own. A note whose claim was only in a
 * replaced section, and is not in the new text, is dropped with it.
 */
export function carriedFlags(previous: Flag[], fresh: Flag[], replacedText: string[], newBody: string): Flag[] {
  const old = replacedText.join("\n").toLowerCase();
  const now = newBody.toLowerCase();
  const kept = previous.filter((f) => {
    const claim = String(f.message ?? "").split(": ")[0]!.replace(/…$/, "").trim().toLowerCase();
    return !(claim.length >= 12 && old.includes(claim) && !now.includes(claim));
  });
  const seen = new Set(kept.map((f) => `${f.code}|${f.message}`));
  return [...kept, ...fresh.filter((f) => !seen.has(`${f.code}|${f.message}`))].slice(0, 60);
}

export class SectionsError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code = "error",
  ) {
    super(message);
  }
}

const sectionsBody = z.object({
  draftId: z.string().uuid(),
  runId: z.string().max(80).nullable().optional(),
  researchId: z.string().uuid().nullable().optional(),
  dryRun: z.boolean().default(false),
  sections: z.array(z.object({ heading: z.string().min(1).max(200), base_hash: z.string().regex(/^[a-f0-9]{64}$/), body_mdx: z.string().min(1).max(30_000) })).min(1).max(SECTIONS_MAX),
  document: z.record(z.string(), z.unknown()).default({}),
  model: z.string().max(80).nullable().optional(),
  promptVersion: z.string().max(40).nullable().optional(),
});

type Row = {
  id: string; status: string; thread_id: string | null; calendar_id: string | null; trigger: string | null; article_id: string; flags: unknown; document: unknown;
  p_title: string; p_description: string; p_seo_title: string | null; p_seo_description: string | null; p_body: string; p_status: string; p_version: number; p_deleted: string | null; p_sources: unknown;
  author_id: string; author_role: string; author_email: string;
};

const asArr = (v: unknown): unknown[] => (Array.isArray(v) ? v : typeof v === "string" ? ((JSON.parse(v) as unknown[] | null) ?? []) : []);
const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" ? (v as Record<string, unknown>) : typeof v === "string" ? (JSON.parse(v) as Record<string, unknown>) : null);

async function readRow(db: Db, draftId: string): Promise<Row | undefined> {
  const [r] = rowsOf<Row>(
    await db.execute(sql`
      select d.id, d.status, d.thread_id, d.calendar_id, d.trigger, d.article_id, d.flags, d.document,
        p.title as p_title, p.description as p_description, p.seo_title as p_seo_title, p.seo_description as p_seo_description, p.body as p_body,
        p.status as p_status, p.version as p_version, p.deleted_at as p_deleted, p.sources as p_sources,
        p.author_id, u.role as author_role, u.email as author_email
      from seo_drafts d join post p on p.id = d.article_id join "user" u on u.id = p.author_id
      where d.id = ${draftId}`),
  );
  return r;
}

/**
 * POST /calendar/{id}/sections (seo-agent callback). dryRun: splice the sections into the post as it is now and check
 * the whole article (validateNewArticle); nothing is written. Otherwise: write the spliced body (and any new sources)
 * into the post as the post's author, close the draft row and return the new version. Conflicts are reported, never
 * forced.
 */
export async function sectionsCallback(calendarId: string, raw: unknown, deps: { validate?: (db: Db, articleId: string, doc: Record<string, unknown>) => Promise<{ errors: string[]; flags: Flag[] }> } = {}) {
  const parsed = sectionsBody.safeParse(raw ?? {});
  if (!parsed.success) throw new SectionsError(`Invalid request: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const b = parsed.data;
  const db = await getDb();
  const validate = deps.validate ?? (async (d: Db, id: string, doc: Record<string, unknown>) => (await import("../seo-agent/callbacks")).validateNewArticle(d, id, doc));
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await readRow(db, b.draftId);
    if (!r) throw new SectionsError("Draft not found.", 404, "not_found");
    if (r.thread_id !== r.id) throw new SectionsError("This draft is not managed by an agent run.", 403, "not_owned");
    if (r.calendar_id !== calendarId) throw new SectionsError("The draft belongs to another calendar item.", 400, "invalid");
    if (r.trigger !== "sections") throw new SectionsError("This draft is not a section rewrite.", 400, "invalid");
    if (!["generating", "ready_for_review", "generation_failed", "superseded"].includes(r.status)) throw new SectionsError(`This draft is ${r.status.replace(/_/g, " ")}.`, 409, "conflict");
    if (r.p_deleted || !["draft", "review"].includes(r.p_status)) return { ok: false, errors: [`The post is ${r.p_deleted ? "deleted" : r.p_status}: sections are rewritten only in a draft or in-review post.`], flags: [], conflicts: [] };

    const splice = spliceSections(r.p_body, b.sections);
    if (r.status === "superseded") {
      // Closed by a save that already landed (the agent's request timed out after the write): the same answer again.
      // Anything else means another run or a person closed it, and this run writes nothing.
      if (!splice.conflicts.length && !splice.replaced.length && !b.dryRun) return { ok: true, version: Number(r.p_version), replaced: [] };
      throw new SectionsError("This draft is superseded.", 409, "conflict");
    }
    if (splice.conflicts.length) return { ok: false, errors: [], flags: [], conflicts: splice.conflicts };
    const sources = mergeSources(asArr(r.p_sources) as Source[], b.document);
    const full = { ...b.document, title: r.p_title, seo_title: r.p_seo_title, meta_description: r.p_seo_description || r.p_description, body_mdx: splice.body, sources };
    const v = await validate(db, r.article_id, full);
    if (b.dryRun || v.errors.length) return { ok: false, dryRun: b.dryRun, errors: v.errors, flags: v.flags, conflicts: [] };
    if (!splice.replaced.length) return { ok: true, version: Number(r.p_version), replaced: [] }; // a retried save that already landed

    const actor: Actor = { id: r.author_id, role: (["admin", "author"].includes(r.author_role) ? r.author_role : "admin") as Role, label: r.author_email };
    const patch: Record<string, unknown> = { body: splice.body, ...(sources.length > asArr(r.p_sources).length ? { sources } : {}) };
    let row: { version: number };
    try {
      row = await updatePost(actor, r.article_id, patch, { baseVersion: Number(r.p_version), reason: "ai-sections", incompleteDrafts: true, notifySearchEngines: false });
    } catch (e) {
      if (attempt === 0 && e instanceof PostError && e.status === 409) continue; // saved meanwhile: splice into that version
      throw e;
    }
    // The earlier draft's notes (copied onto this row when the rewrite started, startSectionRewrite), minus those only
    // about replaced text, plus the rewrite's: crewNotesForPost and the Calendar read the newest row.
    const flags = carriedFlags(asArr(r.flags) as Flag[], v.flags, splice.oldText, splice.body);
    const document = { ...(asObj(r.document) ?? {}), body_mdx: splice.body, rewritten_sections: splice.replaced, sections_research_id: b.researchId ?? null };
    const summary = `Rewrote ${splice.replaced.length === 1 ? "1 section" : `${splice.replaced.length} sections`} in the post (version ${row.version}): ${splice.replaced.join(", ")}`.slice(0, 2000);
    await db.execute(sql`
      update seo_drafts set status = 'superseded', flags = ${JSON.stringify(flags)}::jsonb, document = ${JSON.stringify(document)}::jsonb, summary = ${summary},
        failure_reason = null, model = ${b.model ?? null}, prompt_version = ${b.promptVersion ?? null}, generated_at = now(), updated_at = now(), attempts = attempts + 1,
        research_id = coalesce(${b.researchId ?? null}::uuid, research_id)
      where id = ${r.id}`);
    log.info("calendar sections rewritten", { operation: "seo_sections", outcome: "saved", sections: splice.replaced.length, version: row.version });
    return { ok: true, version: row.version, replaced: splice.replaced };
  }
  return { ok: false, errors: ["The post kept changing while the sections were saved; try again."], flags: [], conflicts: [] };
}

/** The headings of an item's post a person can pick (Calendar → Rewrite sections): each H2 that is the only one with its heading. */
export async function sectionsOfItem(calendarId: string, db?: Db): Promise<{ headings: string[]; max: number }> {
  db ??= await getDb();
  const [r] = rowsOf<{ body: string | null }>(await db.execute(sql`select p.body from seo_editorial_calendar c join post p on p.id = c.post_id and p.deleted_at is null where c.id = ${calendarId}`));
  const sections = splitSections(String(r?.body ?? ""));
  return { headings: sections.filter((s) => findSection(sections, s.heading) === s).map((s) => s.heading), max: SECTIONS_MAX };
}
