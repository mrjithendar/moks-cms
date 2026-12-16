import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { PostError, updatePost, type Actor } from "../posts";
import type { Role } from "../auth";
import { DESCRIPTION_LENGTH, FOCUS_KEYPHRASE_MAX, SEO_TITLE_MAX } from "../seo/field-limits";
import { allowedTypes, typesRequiringSources, type Collection, type ContentType } from "@/config/taxonomy";
import { labBlockForFlag, labTranscriptOf } from "../editorial/lab-transcript";
import { fitTitle, personsCalendarTitle } from "../editorial/titles";

/**
 * Editorial calendar → CMS, with no separate review step: when the SEO agent finishes a calendar article (blog or
 * news), its title, meta description and body (and its SEO title, when the post has none) are written straight into
 * the item's CMS draft post. The owner edits
 * and publishes it in the normal post editor, or the publishing policy schedules it (lib/editorial/pipeline.ts).
 *
 * Only replaces the generated outline: if someone already edited the post body, nothing is overwritten and the draft
 * stays where it was. The crew's notes (fact-check flags) stay on the seo_drafts row and the editor shows them.
 */

/** Whether the text before a ```mdx fence is the reviewer's preamble, so the fence wraps the whole article. Otherwise
 * the fence is a code example inside it. Same rule as _is_wrapper in the retired Editorial crew (D-197). */
function isWrapper(before: string): boolean {
  const lead = before.trim();
  if (!lead) return true;
  const headings = lead.split("\n").filter((l) => /^#{1,6}\s/.test(l));
  if (headings.some((h) => !/^#{1,6}\s*(?:corrected|notes?|changes?|summary|review)\b/i.test(h))) return false;
  return /^#{1,6}\s*corrected\b/i.test(lead) || /^(?:here|below|the corrected|corrected)\b[^\n]*:$/i.test(lead);
}

/** The reviewer sometimes wraps the article: "## Corrected MDX body", notes, a ```mdx fence, then its notes after. */
export function cleanCrewBody(raw: string): string {
  // A trailing notes section the parser did not split off.
  const text = (raw ?? "").trim().replace(/\n#{1,6}\s*needs[_ ]fact[_ ]check[\s\S]*$/i, "").trim();
  const lines = text.split("\n");
  const open = lines.findIndex((l) => /^```(?:mdx|markdown|md)\s*$/i.test(l.trim()));
  if (open === -1 || !isWrapper(lines.slice(0, open).join("\n"))) return text.replace(/^#{1,6}\s*corrected\b[^\n]*\n+/i, "").trim();
  // Inner code blocks come in pairs of fence lines: with an odd count the last bare ``` closes the wrapper; with an
  // even count the wrapper was cut off (e.g. the crew hit its token cap) and everything after the opening is body.
  let inner = lines.slice(open + 1);
  const fences = inner.map((l, i) => (l.trim().startsWith("```") ? i : -1)).filter((i) => i !== -1);
  const last = fences.at(-1);
  if (fences.length % 2 === 1 && last !== undefined && inner[last]!.trim() === "```") inner = inner.slice(0, last);
  return inner.join("\n").trim();
}

/**
 * The draft's search-result title (seo_title), or null when it has none the post would
 * take (the content schema's 10–110 characters). Applied only to a post without an SEO title (handOffToCms and the
 * approval in publish.ts), so it never replaces one an editor set.
 */
export function crewSeoTitle(doc: Record<string, unknown>): string | null {
  const t = String(doc.seo_title ?? "").replace(/\s+/g, " ").trim();
  return t.length >= 10 && t.length <= SEO_TITLE_MAX ? t : null;
}

/** A URL slug from a title: lower-case words joined by hyphens, at most 80 characters, cut at a word. */
export function slugFromTitle(title: string): string {
  const words = title.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  let out = "";
  for (const w of words) {
    if ((out ? out.length + 1 : 0) + w.length > 80) break;
    out = out ? `${out}-${w}` : w;
  }
  return out;
}

type HandoffRow = { id: string; article_id: string; collection: string; kind: string; status: string; calendar_id: string | null; research_id: string | null; document: unknown; base_snapshot: unknown; p_body: string; p_status: string; p_version: number; p_deleted: string | null; p_description: string; p_title: string; p_seo_title: string | null; p_slug: string; p_published_at: string | null; p_featured_image: unknown; p_focus_keyphrase: string | null; p_social_title: string | null; p_social_description: string | null; p_content_type: string; p_tags: string[] | null; p_sources: unknown; c_title: string | null; c_brief: unknown; t_signals: unknown; author_id: string; author_role: string; author_email: string };

/** The post fields a draft_topic_flow draft may fill (D-179). Empty means "not set". */
export type TopicPostFields = { collection: string; seoTitle: string | null; focusKeyphrase: string | null; socialTitle: string | null; socialDescription: string | null; contentType: string; tags: string[]; sources: unknown[] };

const oneLine = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a draft was written by draft_topic_flow from a research brief (D-179), not by the retired new_article_flow (D-197). */
export const isTopicDraft = (doc: Record<string, unknown>, researchId?: string | null) => doc.flow === "draft_topic_flow" || Boolean(researchId);

/**
 * The fields a draft_topic_flow draft adds to the post on top of title, body and descriptions (D-179). Each one only
 * fills a field the post does not have yet, so nothing an editor set is replaced: focus keyphrase, Open Graph title and
 * description, tags and sources. The content type changes only to one the collection allows, and never to one that
 * needs sources the post would not have. Never written: the canonical URL (the post is its own canonical; the draft
 * records it for checking only), the category (a suggestion the editor sees in the draft) and the schema.org type
 * (derived from the content type, lib/seo/jsonld.ts).
 *
 * D-347 (Phase 07): citations survive a revision. When the post already has sources, a source of the new draft that
 * its body links to and the post does not list yet is added after the editor's own (which stay as they are, in their
 * order); a draft source the body does not cite is not added, so a source an editor removed does not come back.
 */
export function topicDraftPatch(doc: Record<string, unknown>, post: TopicPostFields, body = ""): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const focus = oneLine(doc.focus_keyword);
  if (focus && focus.length <= FOCUS_KEYPHRASE_MAX && !post.focusKeyphrase?.trim()) patch.focusKeyphrase = focus;
  const ogTitle = oneLine(doc.og_title);
  if (ogTitle.length >= 10 && ogTitle.length <= SEO_TITLE_MAX && !post.socialTitle?.trim()) patch.socialTitle = ogTitle;
  const ogDescription = oneLine(doc.og_description);
  if (ogDescription.length >= DESCRIPTION_LENGTH.min && ogDescription.length <= DESCRIPTION_LENGTH.max && !post.socialDescription?.trim()) patch.socialDescription = ogDescription;
  const sources = (Array.isArray(doc.source_references) ? doc.source_references : [])
    .map((s) => (s && typeof s === "object" ? (s as Record<string, unknown>) : {}))
    .map((s) => ({ title: oneLine(s.title), url: oneLine(s.url), publisher: oneLine(s.publisher) }))
    .filter((s) => s.title && /^https?:\/\/[^\s]+$/i.test(s.url))
    .filter((s, i, all) => all.findIndex((o) => o.url === s.url) === i)
    .map((s) => ({ ...s, publisher: s.publisher || new URL(s.url).hostname.replace(/^www\./, "") }));
  if (sources.length && !post.sources.length) patch.sources = sources;
  else if (sources.length && body) {
    const listed = new Set(post.sources.map((x) => citationKey(x && typeof x === "object" ? (x as Record<string, unknown>).url : "")).filter(Boolean));
    const cited = new Set([...body.matchAll(/https?:\/\/[^\s)\]>"'<]+/gi)].map((m) => citationKey(m[0])));
    const added = sources.filter((x) => cited.has(citationKey(x.url)) && !listed.has(citationKey(x.url)));
    if (added.length) patch.sources = [...post.sources, ...added];
  }
  const tags = [...new Set((Array.isArray(doc.tags) ? doc.tags : []).map((t) => oneLine(t).toLowerCase()).filter((t) => t && t.length <= 40))].slice(0, 8);
  if (tags.length && !post.tags.length) patch.tags = tags;
  const type = oneLine(doc.content_type).toLowerCase() as ContentType;
  const allowed = allowedTypes[post.collection as Collection] ?? [];
  const hasSources = post.sources.length > 0 || sources.length > 0;
  if (type && type !== post.contentType && allowed.includes(type) && (!typesRequiringSources.includes(type) || hasSources)) patch.contentType = type;
  return patch;
}

/** A URL compared as a citation: no fragment, trailing slash or trailing punctuation, host in lower case. */
function citationKey(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/[.,;:!?]+$/, "");
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return "";
  }
}

/** The slug a draft_topic_flow draft proposes: its own when well formed, else one from its title. */
export function topicDraftSlug(doc: Record<string, unknown>, title: string): string {
  const own = oneLine(doc.slug).toLowerCase();
  return own && own.length <= 80 && SLUG.test(own) ? own : slugFromTitle(title);
}

/** The summary under the title: the draft's excerpt when it fits the 50–160 characters, else its meta description. */
export function topicDraftDescription(doc: Record<string, unknown>, meta: string): string {
  const excerpt = oneLine(doc.excerpt);
  return excerpt.length >= DESCRIPTION_LENGTH.min && excerpt.length <= DESCRIPTION_LENGTH.max ? excerpt : meta;
}

const asObj = (v: unknown): Record<string, unknown> | null => (typeof v === "string" ? (JSON.parse(v) as Record<string, unknown>) : (v as Record<string, unknown> | null));
const asArr = (v: unknown): unknown[] => {
  const parsed = typeof v === "string" ? (JSON.parse(v) as unknown) : v;
  return Array.isArray(parsed) ? parsed : [];
};

/**
 * Move a finished calendar draft (blog or news) into its CMS post and start `image_generation_flow` for its cover when
 * it has none. The item becomes "drafted"; the editorial pipeline (lib/editorial/pipeline.ts, D-148) then waits for the
 * images, checks the post as strictly as publishing and applies the admin's publishing policy. Nothing is scheduled
 * here. A draft written by draft_topic_flow (D-179) fills more fields (topicDraftPatch) and starts no cover job: its
 * images come from add_images_to_draft_flow.
 */
export async function handOffToCms(draftId: string, db?: Db): Promise<{ handedOff: boolean; reason?: string; version?: number; imageJobId?: string | null }> {
  db ??= await getDb();
  const [r] = rowsOf<HandoffRow>(
    await db.execute(sql`
      select d.id, d.article_id, d.collection, d.kind, d.status, d.calendar_id, d.research_id, d.document, d.base_snapshot,
        p.body as p_body, p.status as p_status, p.version as p_version, p.deleted_at as p_deleted, p.description as p_description, p.title as p_title, p.seo_title as p_seo_title, p.slug as p_slug, p.published_at as p_published_at,
        p.featured_image as p_featured_image, p.focus_keyphrase as p_focus_keyphrase, p.social_title as p_social_title, p.social_description as p_social_description,
        p.content_type as p_content_type, p.tags as p_tags, p.sources as p_sources,
        c.title as c_title, c.brief as c_brief, (select t.signals from seo_topic_candidates t where t.calendar_id = d.calendar_id limit 1) as t_signals,
        p.author_id, u.role as author_role, u.email as author_email
      from seo_drafts d join post p on p.id = d.article_id join "user" u on u.id = p.author_id
      left join seo_editorial_calendar c on c.id = d.calendar_id
      where d.id = ${draftId}`),
  );
  if (!r) return { handedOff: false, reason: "not_found" };
  if (r.kind !== "new_article" || !r.calendar_id) return { handedOff: false, reason: "not_calendar" };
  if (r.status !== "ready_for_review") return { handedOff: false, reason: `status_${r.status}` };
  if (r.p_deleted || !["draft", "review"].includes(r.p_status)) return { handedOff: false, reason: "post_not_draft" };
  const doc = asObj(r.document) ?? {};
  const body = cleanCrewBody(String(doc.body_mdx ?? ""));
  if (!body) return { handedOff: false, reason: "empty_body" };
  const outline = String(asObj(r.base_snapshot)?.body ?? "");
  if (r.p_body.trim() !== outline.trim()) return { handedOff: false, reason: "post_edited" };

  const actor: Actor = { id: r.author_id, role: (["admin", "author"].includes(r.author_role) ? r.author_role : "admin") as Role, label: r.author_email };
  // D-280 (KAN-118): a person's title (their topic, or one they set on the item) is never reworded by the crew: the
  // post keeps the item's title and the crew's is only a suggestion in the draft's notes. Otherwise the post takes the
  // crew's title, fitted at a word, and the calendar item follows it (posts.ts followPostTitle), so the two agree.
  const crewTitle = String(doc.title ?? "").replace(/\s+/g, " ").trim();
  const fixed = r.c_title ? personsCalendarTitle(asObj(r.c_brief), asObj(r.t_signals)) : false;
  const title = fixed ? fitTitle(r.c_title!).title : crewTitle ? fitTitle(crewTitle).title : "";
  if (fixed && crewTitle && crewTitle !== title) await suggestTitle(db, draftId, crewTitle);
  const meta = String(doc.meta_description ?? "").trim();
  // The crew's search title only fills an empty field: one an editor set on the post is never replaced.
  const seoTitle = crewSeoTitle(doc);
  // A draft written by draft_topic_flow from a research brief (D-179) also fills the post's other search fields, and
  // add_images_to_draft_flow makes its images, so no cover job starts here.
  const topic = isTopicDraft(doc, r.research_id);
  const description = topic && meta ? topicDraftDescription(doc, meta) : meta;
  const patch: Record<string, unknown> = { body, ...(title && title !== r.p_title ? { title } : {}), ...(meta ? { description, seoDescription: meta } : {}), ...(seoTitle && !r.p_seo_title?.trim() ? { seoTitle } : {}) };
  if (topic) {
    const sources = asArr(r.p_sources);
    Object.assign(patch, topicDraftPatch(doc, { collection: r.collection, seoTitle: r.p_seo_title, focusKeyphrase: r.p_focus_keyphrase, socialTitle: r.p_social_title, socialDescription: r.p_social_description, contentType: r.p_content_type, tags: r.p_tags ?? [], sources }, body));
  }
  // The outline post's slug is the planned title plus a random suffix; a post never published takes the final title's
  // (D-152), or the slug draft_topic_flow proposed. Taken by another post: the old slug stays.
  const clean = title ? (topic && !fixed ? topicDraftSlug(doc, title) : slugFromTitle(title)) : "";
  if (clean && clean !== r.p_slug && !r.p_published_at) patch.slug = clean;
  const write = (p: Record<string, unknown>) => updatePost(actor, r.article_id, p, { baseVersion: Number(r.p_version), reason: "ai-draft", incompleteDrafts: true, notifySearchEngines: false });
  const row = await write(patch).catch((e: unknown) => {
    if (!(e instanceof PostError && e.status === 409 && patch.slug)) throw e;
    const { slug: _taken, ...rest } = patch;
    void _taken;
    return write(rest);
  });
  await db.execute(sql`update seo_drafts set status = 'superseded', summary = ${`Moved into the CMS editor (post version ${row.version}).`}, updated_at = now() where id = ${draftId} and status = 'ready_for_review'`);
  await db.execute(sql`update seo_editorial_calendar set status = 'in_review', updated_at = now() where id = ${r.calendar_id} and status in ('approved', 'drafting')`);

  // Automatically generate a featured cover image via `image_generation_flow` when the post has none yet: the same
  // simple request as the editor's Generate (lib/media-gen/simple.ts, owner 2026-12-04), one 16:9 image from the title
  // and summary as written.
  // D-184: not while the editorial calendar is paused with "also stop writing and images" (a draft that was being written
  // when the pause began): the item waits as drafted and the tick requests its cover after Resume.
  const [{ getEditorialSettings }, { workHalted, IMAGES_HELD_NOTE }] = await Promise.all([import("../editorial/settings"), import("../editorial/policy")]);
  const imagesHeld = !r.p_featured_image && workHalted(await getEditorialSettings());
  let imageJobId: string | null = null;
  // D-179: a draft written from research gets its images from add_images_to_draft_flow (cover included), not this job.
  if (!r.p_featured_image && !imagesHeld && !topic) {
    try {
      const [{ createJob }, { defaultPrompt, simpleRequest }] = await Promise.all([import("../media-gen/jobs"), import("../media-gen/simple")]);
      const created = await createJob({ kind: "person", actor }, simpleRequest(defaultPrompt(title || r.p_title, meta || r.p_description), null, { purpose: "featured", postId: r.article_id }), { sitePrompt: true });
      imageJobId = created.job.id;
    } catch (err) {
      log.warn("automatic featured image generation skipped", { operation: "seo_handoff_image", articleId: r.article_id, err });
    }
  }

  const { moveTo, OPEN_STATES } = await import("../editorial/pipeline");
  const note = imagesHeld ? IMAGES_HELD_NOTE : topic ? "Images: add_images_to_draft_flow." : imageJobId ? "Cover image requested." : null;
  await moveTo(r.calendar_id, "article_drafted", { actor: topic ? "draft_topic_flow" : "seo-agent", db, note, from: OPEN_STATES, detail: { draftId, postVersion: row.version, ...(imageJobId ? { imageJobId } : {}), ...(topic ? { researchId: r.research_id, fields: Object.keys(patch) } : {}) } });

  log.info("calendar draft moved into the CMS", { operation: "seo_handoff", outcome: "handed_off", imageJobId });
  return { handedOff: true, version: row.version, imageJobId };
}

/**
 * The crew's title for a person's topic, kept as a note on the draft (the editor shows the draft's notes): an
 * editor_note, which asks nothing of the editor and never blocks publishing (note-kind.ts). draft_topic_flow adds the
 * same note itself (check_document); it is added here only when missing.
 */
async function suggestTitle(db: Db, draftId: string, crewTitle: string): Promise<void> {
  const message = `Suggested title: ${crewTitle}: A note from the writer for the editor.`;
  await db.execute(sql`
    update seo_drafts set flags = coalesce(flags, '[]'::jsonb) || ${JSON.stringify([{ code: "suggested_title", severity: "warning", message: message.slice(0, 1000) }])}::jsonb
    where id = ${draftId} and not exists (select 1 from jsonb_array_elements(coalesce(flags, '[]'::jsonb)) f where f ->> 'message' like 'Suggested title:%')`);
}

/** The open calendar draft of a post, handed off if it is ready (the editor calls this so older drafts move too). */
export async function handOffForPost(postId: string): Promise<boolean> {
  const db = await getDb();
  const [d] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_drafts where article_id = ${postId} and kind = 'new_article' and calendar_id is not null and status = 'ready_for_review' limit 1`));
  if (!d) return false;
  try {
    return (await handOffToCms(d.id, db)).handedOff;
  } catch (err) {
    log.warn("calendar draft handoff failed", { err, operation: "seo_handoff" });
    return false;
  }
}

type Note = { severity: string; message: string };

const words = (s: string) => (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).join(" ");

/**
 * One note per claim. Drafts made before the seo-agent merged flags by their words list most claims twice: the SEO
 * editor's copy (backticks dropped, "->" for "→") and the reviewer's. Compared on words, the shorter of two notes that
 * start the same way is dropped; an error outranks a warning.
 */
export function uniqueNotes<T extends Note>(notes: T[]): T[] {
  const out: { key: string; note: T }[] = [];
  for (const note of notes) {
    const key = words(note.message);
    const i = out.findIndex((o) => o.key === key || o.key.startsWith(`${key} `) || key.startsWith(`${o.key} `));
    if (i === -1) {
      out.push({ key, note });
      continue;
    }
    const kept = out[i]!;
    const longer = key.length > kept.key.length ? { key, note } : kept;
    const error = note.severity === "error" || kept.note.severity === "error";
    out[i] = { key: longer.key, note: error ? { ...longer.note, severity: "error" } : longer.note };
  }
  return out.map((o) => o.note);
}

type Resolved = { by: string | null; label: string; at: string };
export type CrewNote = Note & { resolved?: Resolved; /** KAN-127: the lab block this flag is about (its transcript on the Review page). */ labBlock?: number };

/**
 * The crew's notes for a post's latest calendar draft (shown in the CMS editor). `resolved`: a person marked the error
 * fixed (D-198, draft-flags.ts); `incompleteBlocks`: the "crew stopped early" error is still open.
 */
export async function crewNotesForPost(postId: string): Promise<{ flags: CrewNote[]; incomplete: string | null; incompleteBlocks: boolean; incompleteFixedBy: string | null; draftId?: string } | null> {
  const db = await getDb();
  const [d] = rowsOf<{ id: string; flags: unknown; document: unknown }>(await db.execute(sql`select id, flags, document from seo_drafts where article_id = ${postId} and kind in ('new_article', 'git_import') and calendar_id is not null order by created_at desc limit 1`));
  if (!d) return null;
  const flags = ((typeof d.flags === "string" ? JSON.parse(d.flags) : d.flags) as (CrewNote & { code?: string })[] | null) ?? [];
  const doc = asObj(d.document) ?? {};
  const incompleteFlags = flags.filter((f) => f.code === "incomplete" && f.severity === "error");
  const reason = doc.incomplete ? String(doc.incomplete_reason ?? "the crew stopped early") : (incompleteFlags[0]?.message ?? null);
  const transcript = labTranscriptOf(doc);
  return {
    draftId: d.id,
    flags: uniqueNotes(flags.filter((f) => f.code !== "incomplete")).map((f) => {
      const block = transcript.length ? labBlockForFlag(f.message, transcript) : null;
      return block === null ? f : { ...f, labBlock: block };
    }),
    incomplete: reason,
    incompleteBlocks: incompleteFlags.some((f) => !f.resolved),
    incompleteFixedBy: incompleteFlags.find((f) => f.resolved)?.resolved?.label ?? null,
  };
}
