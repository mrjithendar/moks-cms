import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { absoluteUrl } from "@/config/site";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { headingsOf, imagesOf, linksOf, normalizeForMatch } from "@/lib/seo-intel/article-rules";
import { OUTLINE_MARKER } from "@/lib/seo-intel/calendar";
import type { ImageRole } from "./types";
import { LINKED_BY } from "../calendar-topics";
import type { ImageFact, PostFacts, QualityFacts, QualitySettings, RequestedImage } from "./checks";
import { labBlockForFlag, labTranscriptOf, type LabBlock } from "../lab-transcript";
import { aiDrafted } from "./checks";
import { claimReviews } from "./store";
import { articleTopicText, authorContextFor, experienceEvidence, type AuthorExperience } from "../author-experience";
import type { EvidenceItem, SourceConflict } from "./types";
import { getResearchSettings } from "../research";
import { MIN_CREDIBILITY_DEFAULT } from "../research-policy";
import { closestPost } from "./originality";

/**
 * Article quality validation (D-180): everything the rules look at, read from the database for one post as it is now.
 * Reading only: nothing here changes a post, a media item or a calendar item.
 *
 * Tables that later phases add (seo_editorial_research, media.credit, seo_topic_candidates.validation_status) are read
 * through `to_jsonb(row)` or after a `to_regclass` check, so this works before and after they exist.
 */

type PostRow = {
  id: string;
  collection: string;
  slug: string;
  title: string;
  description: string;
  body: string;
  category: string;
  tags: string[] | string;
  content_type: string;
  seo_title: string | null;
  seo_description: string | null;
  focus_keyphrase: string | null;
  canonical_url: string | null;
  featured_image: { src: string; alt: string } | null;
  social_image: { src: string; alt: string } | null;
  social_title: string | null;
  social_description: string | null;
  custom_json_ld: string | null;
  noindex: boolean;
  sources: { title: string; url: string; publisher: string }[] | null;
  status: string;
  version: number;
  published_at: string | null;
  updated_at: string | null;
};

const pgArray = (v: string[] | string | null | undefined): string[] => (Array.isArray(v) ? v : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",").filter(Boolean) : []);
const json = <T>(v: unknown): T => (typeof v === "string" ? (JSON.parse(v) as T) : (v as T));
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

export async function loadPost(db: Db, postId: string): Promise<PostFacts | null> {
  const [p] = rowsOf<PostRow>(
    await db.execute(sql`
      select id, collection, slug, title, description, body, category, tags, content_type, seo_title, seo_description, focus_keyphrase, canonical_url,
        featured_image, social_image, social_title, social_description, custom_json_ld, noindex, sources, status, version, published_at, updated_at
      from post where id = ${postId} and deleted_at is null`),
  );
  if (!p) return null;
  const path = `/${p.collection}/${p.slug}`;
  return {
    id: String(p.id),
    collection: p.collection,
    slug: p.slug,
    path,
    url: absoluteUrl(path),
    title: p.title,
    description: p.description,
    body: p.body ?? "",
    category: p.category,
    tags: pgArray(p.tags),
    contentType: p.content_type,
    seoTitle: p.seo_title,
    seoDescription: p.seo_description,
    focusKeyphrase: p.focus_keyphrase?.trim() || null,
    canonicalUrl: p.canonical_url,
    featuredImage: json<{ src: string; alt: string } | null>(p.featured_image),
    socialImage: json<{ src: string; alt: string } | null>(p.social_image),
    socialTitle: p.social_title,
    socialDescription: p.social_description,
    customJsonLd: p.custom_json_ld,
    noindex: Boolean(p.noindex),
    sources: json<PostRow["sources"]>(p.sources) ?? [],
    status: p.status,
    version: Number(p.version),
    publishedAt: iso(p.published_at),
    updatedAt: iso(p.updated_at),
  };
}

type CalendarRow = { id: string; title: string; status: string; pipeline_state: string; target_date: string | null; post_id: string | null; fingerprint: string | null; brief: Record<string, unknown> | null; owner_id?: string | null };

export async function loadCalendar(db: Db, opts: { calendarId?: string | null; postId?: string | null }): Promise<CalendarRow | null> {
  const rows = opts.calendarId
    ? rowsOf<CalendarRow>(await db.execute(sql`select id, title, status, pipeline_state, target_date::text as target_date, post_id, fingerprint, brief, owner_id from seo_editorial_calendar where id = ${opts.calendarId}`))
    : rowsOf<CalendarRow>(
        await db.execute(sql`select id, title, status, pipeline_state, target_date::text as target_date, post_id, fingerprint, brief, owner_id from seo_editorial_calendar where post_id = ${opts.postId ?? null} and status <> 'dropped' order by updated_at desc limit 1`),
      );
  const c = rows[0];
  return c ? { ...c, id: String(c.id), post_id: c.post_id ? String(c.post_id) : null, brief: json<Record<string, unknown> | null>(c.brief) } : null;
}

/** The section heading above each image in the body, in order of appearance (null before the first heading). */
export function imageSections(body: string): (string | null)[] {
  const headings = headingsOf(body);
  const out: (string | null)[] = [];
  const lines = body.split("\n");
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    if (fence) return;
    const count = [...line.matchAll(/!\[[^\]]*\]\([^)\s]+|<img\s[^>]*>/g)].length;
    const heading = [...headings].reverse().find((h) => h.line <= i + 1)?.text ?? null;
    for (let n = 0; n < count; n++) out.push(heading);
  });
  return out;
}

/**
 * The text of the section under `heading` (to the next heading of the same or a higher level), without image markup:
 * what a diagram or an inline image there must agree with. Clipped to `max` characters (a prompt, not a page).
 */
export function sectionText(body: string, heading: string | null, max = 4000): string {
  if (!heading) return "";
  const hs = headingsOf(body);
  const i = hs.findIndex((h) => h.text === heading);
  if (i < 0) return "";
  const h = hs[i]!;
  const next = hs.slice(i + 1).find((x) => x.level <= h.level);
  const lines = body.split("\n").slice(h.line, next ? next.line - 1 : undefined);
  const text = lines
    .join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)|<img\s[^>]*>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

type MediaRow = { id: string; filename: string; content_type: string; size_bytes: number; width: number | null; height: number | null; alt: string; title: string; caption: string; description: string; tags: unknown; ai_generated: boolean; checksum_sha256: string | null; status: string; visibility: string; kind: string; credit: string | null };

async function mediaRows(db: Db, ids: string[]): Promise<Map<string, MediaRow>> {
  if (!ids.length) return new Map();
  const rows = rowsOf<MediaRow>(
    await db.execute(sql`
      select m.id, m.filename, m.content_type, m.size_bytes, m.width, m.height, m.alt, m.title, m.caption, m.description, m.tags, m.ai_generated,
        m.checksum_sha256, m.status, m.visibility, m.kind, to_jsonb(m)->>'credit' as credit
      from media m where m.id in (${sql.join(
        ids.map((i) => sql`${i}::uuid`),
        sql`, `,
      )})`),
  );
  return new Map(rows.map((r) => [String(r.id), r]));
}

/** Every image the post shows: its cover, its social image (when separate) and each image in the body. */
export async function loadImages(db: Db, post: PostFacts): Promise<ImageFact[]> {
  const { mediaIdOf } = await import("@/lib/media-gen/labels");
  const { resolveImage } = await import("@/lib/media");
  const body = imagesOf(post.body);
  const sections = imageSections(post.body);
  const raw: { key: string; src: string; alt: string; role: ImageRole; section: string | null }[] = [];
  if (post.featuredImage) raw.push({ key: "featured", src: post.featuredImage.src, alt: post.featuredImage.alt ?? "", role: "featured", section: null });
  if (post.socialImage && post.socialImage.src !== post.featuredImage?.src) raw.push({ key: "social", src: post.socialImage.src, alt: post.socialImage.alt ?? "", role: "social", section: null });
  body.forEach((b, i) => raw.push({ key: `body:${i + 1}`, src: b.src, alt: b.alt, role: "inline", section: sections[i] ?? null }));
  const ids = [...new Set(raw.map((x) => mediaIdOf(x.src)).filter((x): x is string => !!x))];
  const media = await mediaRows(db, ids);
  const out: ImageFact[] = [];
  for (const x of raw) {
    const id = mediaIdOf(x.src);
    const m = id ? media.get(id) : undefined;
    const tags = m ? (Array.isArray(json<unknown>(m.tags)) ? (json<string[]>(m.tags) ?? []) : []) : [];
    const lowTags = tags.map((t) => String(t).toLowerCase());
    const infographic = lowTags.includes("infographic");
    if (m) {
      const resolved = m.status === "ready" && m.visibility === "public" && m.kind === "images";
      out.push({
        key: x.key,
        src: x.src,
        role: infographic && x.role === "inline" ? "infographic" : x.role,
        mediaId: id,
        resolved,
        alt: x.alt,
        caption: m.caption ?? "",
        title: m.title ?? "",
        description: m.description ?? "",
        filename: m.filename,
        width: m.width ?? null,
        height: m.height ?? null,
        bytes: m.size_bytes === null || m.size_bytes === undefined ? null : Number(m.size_bytes),
        contentType: m.content_type,
        aiGenerated: Boolean(m.ai_generated),
        infographic,
        drawio: lowTags.includes("drawio"),
        credit: m.credit ?? null,
        checksum: m.checksum_sha256,
        section: x.section,
      });
      continue;
    }
    // Not a media upload: a site image (public/images or pushed to R2), or nothing.
    const site = id ? undefined : await resolveImage(x.src).catch(() => undefined);
    out.push({
      key: x.key,
      src: x.src,
      role: x.role,
      mediaId: id,
      resolved: Boolean(site),
      alt: x.alt,
      caption: "",
      title: "",
      description: "",
      filename: x.src.split("/").pop() ?? null,
      width: site?.width ?? null,
      height: site?.height ?? null,
      bytes: null,
      contentType: site ? (site.svg ? "image/svg+xml" : null) : null,
      aiGenerated: false,
      infographic: false,
      credit: null,
      checksum: null,
      section: x.section,
    });
  }
  return out;
}

function hashOf(post: PostFacts, images: ImageFact[], publishedAt: string | null): string {
  const subject = {
    v: 1,
    post: { ...post, version: undefined, updatedAt: undefined, status: undefined, url: undefined, publishedAt },
    images: images.map((i) => ({ k: i.key, s: i.src, a: i.alt, c: i.caption, cr: i.credit, w: i.width, h: i.height, b: i.bytes, m: i.mediaId, d: i.description })),
  };
  return createHash("sha256").update(JSON.stringify(subject)).digest("hex");
}

/**
 * What the checks are about, as one hash: a change to any of it makes earlier results and approvals stale.
 * The publication time is not content (KAN-167, D-397): scheduling a post sets it, and when it counted, scheduling
 * made the checks stale, so a scheduled post waited for checks that nothing runs again. The status, version and
 * update time are left out for the same reason, and so is the publication approval's hash (editorial_content_hash).
 * A post with no publication time hashes exactly as before.
 */
export function contentHash(post: PostFacts, images: ImageFact[]): string {
  return hashOf(post, images, null);
}

/** The hashes a stored run may carry for the post as it is now: today's, and the one runs stored before D-397 (with the publication time in it). */
export function contentHashes(post: PostFacts, images: ImageFact[]): string[] {
  const now = contentHash(post, images);
  const before = post.publishedAt === null ? now : hashOf(post, images, post.publishedAt);
  return before === now ? [now] : [now, before];
}

/** Whether a run's stored hash is about the post as it is now. */
export function isCurrentHash(hashes: readonly string[] | null | undefined, stored: string | null | undefined): boolean {
  return !!hashes && !!stored && hashes.includes(stored);
}

async function tableExists(db: Db, name: string): Promise<boolean> {
  const [r] = rowsOf<{ t: string | null }>(await db.execute(sql`select to_regclass(${name})::text as t`));
  return !!r?.t;
}

function researchFacts(r: Record<string, unknown> | null): QualityFacts["research"] {
  if (!r) return null;
  const sources = Array.isArray(r.sources) ? r.sources.length : 0;
  const claims = Array.isArray(r.claims) ? (r.claims as { claim?: unknown; verified?: unknown }[]) : [];
  return { status: String(r.status ?? ""), sources, unverifiedClaims: claims.filter((c) => c.verified === false).map((c) => String(c.claim ?? "")).filter(Boolean) };
}

async function loadTopic(db: Db, calendarId: string): Promise<QualityFacts["topic"]> {
  const [row] = rowsOf<{ t: Record<string, unknown> }>(await db.execute(sql`select to_jsonb(x) as t from seo_topic_candidates x where x.calendar_id = ${calendarId} and x.selected_by is distinct from ${LINKED_BY} order by x.updated_at desc nulls last limit 1`));
  if (!row) return null;
  const t = json<Record<string, unknown>>(row.t);
  const validation = (t.validation && typeof t.validation === "object" ? t.validation : {}) as { outcome?: unknown; override?: unknown };
  // Phase 5 records validation_status; before it, the D-161 verdict's outcome.
  const status = typeof t.validation_status === "string" ? t.validation_status : typeof validation.outcome === "string" ? validation.outcome : null;
  return { status, overridden: !!validation.override };
}

async function loadDraft(db: Db, calendarId: string | null, postId: string): Promise<{ draft: QualityFacts["draft"]; document: Record<string, unknown> | null }> {
  const [d] = rowsOf<{ id: string; calendar_id: string | null; kind: string; flags: unknown; document: unknown }>(
    await db.execute(sql`
      select id, calendar_id, kind, flags, document from seo_drafts
      where kind in ('new_article', 'git_import') and (${calendarId}::uuid is not null and calendar_id = ${calendarId}::uuid or article_id = ${postId}::uuid)
      order by created_at desc limit 1`),
  );
  if (!d) return { draft: null, document: null };
  const flags = (json<unknown[]>(d.flags) ?? []).filter((x): x is { code: string; severity: string; message: string; resolved?: unknown } => !!x && typeof x === "object");
  const doc = json<Record<string, unknown> | null>(d.document) ?? {};
  const sources = Array.isArray(doc.sources) ? (doc.sources as { url?: unknown }[]).map((s) => String(s?.url ?? "")).filter(Boolean) : [];
  return {
    draft: { id: String(d.id), calendarId: d.calendar_id ? String(d.calendar_id) : null, kind: d.kind, flags: flags.map((x) => ({ code: String(x.code ?? ""), severity: String(x.severity ?? ""), message: String(x.message ?? ""), resolved: !!x.resolved })), sources },
    document: doc,
  };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Phase 11 (D-355): the evidence on record for an article's claims, read from what earlier steps stored: the research
 * brief's quoted evidence (claims research marked verified or supported) and the excerpts it retrieved from its
 * sources (Phase 07, when present), the Lab output of the draft's commands that passed, and the author's notes on the
 * calendar item, and (KAN-168) the author's approved experiences relevant to the article. A model's verdict alone is
 * never evidence: only text a source, the Lab or the author gave.
 */
export function evidenceOf(input: { research: Record<string, unknown> | null; document: Record<string, unknown> | null; brief: Record<string, unknown> | null; experiences?: Pick<AuthorExperience, "id" | "statement" | "scope" | "happenedOn">[] }): {
  evidence: EvidenceItem[];
  unverified: string[];
  researchSources: string[];
  transcript: LabBlock[];
  sourceConflicts: SourceConflict[];
} {
  const evidence: EvidenceItem[] = [];
  const r = input.research ?? {};
  const sources = (Array.isArray(r.sources) ? r.sources : []) as Record<string, unknown>[];
  const sourceBy = new Map(sources.map((x) => [str(x.id), x]));
  const urlOf = (id: unknown) => str(sourceBy.get(str(id))?.url) || null;
  const staleOf = (id: unknown) => sourceBy.get(str(id))?.stale === true;
  const versionOf = (id: unknown) => str(sourceBy.get(str(id))?.version) || null;
  // KAN-172: a source's credibility score, when the research stored one (briefs before KAN-172 have none: not gated).
  const scoreOf = (x: Record<string, unknown> | undefined): number | null => {
    const v = (x?.credibility as { score?: unknown } | undefined)?.score;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const sourceByUrl = new Map(sources.map((x) => [str(x.url), x]));
  const credibilityOf = (ids: unknown[]): number | null => {
    const scores = ids.map((id) => scoreOf(sourceBy.get(str(id)))).filter((v): v is number => v !== null);
    return scores.length ? Math.max(...scores) : null;
  };
  const claims = (Array.isArray(r.claims) ? r.claims : []) as Record<string, unknown>[];
  const unverified: string[] = [];
  for (const c of claims) {
    const support = str(c.support);
    const ok = support ? support === "supported" || support === "partial" : c.verified === true;
    const ids = Array.isArray(c.sourceIds) ? c.sourceIds : Array.isArray(c.citedSourceIds) ? c.citedSourceIds : [];
    if (!ok) {
      if (str(c.claim)) unverified.push(str(c.claim));
      continue;
    }
    const quote = str(c.evidence).trim();
    if (!quote) continue;
    evidence.push({ kind: "research", ref: `research:${str(c.id) || evidence.length}`, text: quote, url: urlOf(ids[0]), version: versionOf(ids[0]), stale: ids.length > 0 && ids.every(staleOf), versionMismatch: false, retrievedAt: str(sourceBy.get(str(ids[0]))?.accessedAt) || null, credibility: credibilityOf(ids) });
  }
  const details = (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>;
  const excerpts = (Array.isArray(r.evidence) ? r.evidence : Array.isArray(details.evidence) ? details.evidence : []) as Record<string, unknown>[];
  for (const e of excerpts) {
    const status = str(e.status);
    const text = str(e.excerpt).trim();
    // KAN-161: an excerpt the research found to contradict a claim is kept too, so the article's claim is checked
    // against it (claims.ts reads its polarity; it never counts as support for the opposite statement).
    if (!text || (status && status !== "supported" && status !== "partial" && status !== "contradicted")) continue;
    // The research stores a version mismatch as its note (a string); KAN-175: a page about another version never supports.
    const mismatch = e.versionMismatch === true || str(e.versionMismatch).trim() !== "";
    evidence.push({ kind: "excerpt", ref: `evidence:${str(e.id) || evidence.length}`, text, url: str(e.url) || urlOf(e.sourceId), version: str(e.version) || versionOf(e.sourceId), stale: e.stale === true || staleOf(e.sourceId), versionMismatch: mismatch, retrievedAt: str(e.retrievedAt) || null, credibility: e.sourceId ? credibilityOf([e.sourceId]) : scoreOf(sourceByUrl.get(str(e.url))) });
  }
  const transcript = labTranscriptOf(input.document);
  for (const b of transcript) {
    if (b.outcome !== "passed" || b.timedOut) continue;
    evidence.push({ kind: "lab", ref: `lab:${b.block}`, text: `${b.command}\n${b.stdout}`, url: null, version: null, stale: false, versionMismatch: false, retrievedAt: null });
  }
  const notes = str(input.brief?.authorNotes).trim();
  if (notes) evidence.push({ kind: "author_notes", ref: "notes", text: notes, url: null, version: null, stale: false, versionMismatch: false, retrievedAt: null });
  // KAN-168: the author's approved experiences relevant to this article (the caller picks the active, relevant ones).
  for (const e of input.experiences ?? []) evidence.push(experienceEvidence(e));
  return { evidence, unverified, researchSources: sources.map((x) => str(x.url)).filter(Boolean), transcript, sourceConflicts: sourceConflictsOf(r, urlOf) };
}

/**
 * KAN-175 (D-380): the points two retrieved sources state differently, as the research run's evidence check found them
 * (conflicts with origin "deterministic"). A conflict only the researcher model reported is no evidence either way.
 */
export function sourceConflictsOf(r: Record<string, unknown>, urlOf: (id: unknown) => string | null = () => null): SourceConflict[] {
  const out: SourceConflict[] = [];
  for (const c of (Array.isArray(r.conflicts) ? r.conflicts : []) as Record<string, unknown>[]) {
    if (!c || typeof c !== "object" || c.origin !== "deterministic") continue;
    const positions = (Array.isArray(c.positions) ? c.positions : []) as Record<string, unknown>[];
    const sides = positions.map((p) => ({ text: str(p?.claim), url: (Array.isArray(p?.sourceIds) ? urlOf(p.sourceIds[0]) : null) ?? null })).filter((p) => p.text);
    if (sides.length < 2) continue;
    out.push({ claim: str(c.topic), kind: str(c.kind) || "conflict", sides, note: str(c.note) });
  }
  return out;
}

async function loadResearchRow(db: Db, calendarId: string): Promise<Record<string, unknown> | null> {
  if (!(await tableExists(db, "public.seo_editorial_research"))) return null;
  const [row] = rowsOf<{ r: Record<string, unknown> }>(await db.execute(sql`select to_jsonb(x) as r from seo_editorial_research x where x.calendar_id = ${calendarId} order by x.created_at desc limit 1`));
  return row ? json<Record<string, unknown>>(row.r) : null;
}

async function loadInternalLinks(db: Db, body: string): Promise<QualityFacts["internalLinks"]> {
  const { checkInternal } = await import("@/lib/seo-intel/broken-links");
  const paths = [...new Set(linksOf(body).internal.map((p) => p.replace(/(.)\/+$/, "$1") || "/"))].filter((p) => !/^\/(media|images|_next)\//.test(p));
  const out: QualityFacts["internalLinks"] = [];
  for (const path of paths.slice(0, 200)) {
    const r = await checkInternal(db, path);
    if (r.status === "skipped") continue;
    out.push({ path, ok: r.status === "ok" || r.status === "redirect", reason: r.status === "redirect" ? `redirects to ${r.finalUrl}` : r.status === "broken" ? `HTTP ${r.httpStatus ?? 404}` : null });
  }
  return out;
}

/**
 * The most similar live post by text (TF-IDF cosine, duplicate_content), and (KAN-171) the published post whose wording
 * the article overlaps most by shingles (originality_score). One read of the corpus for both.
 */
async function loadSimilar(db: Db, post: PostFacts): Promise<{ similar: QualityFacts["similar"]; corpusMatch: QualityFacts["corpusMatch"] }> {
  const { loadLinkCorpus, tfidf, cosine } = await import("@/lib/seo-intel/internal-links");
  const corpus = (await loadLinkCorpus(db)).filter((d) => d.id !== post.id);
  if (!corpus.length) return { similar: null, corpusMatch: null };
  const self = { id: post.id, path: post.path, title: post.title, body: post.body, category: post.category, tags: post.tags, publishedAt: null, queries: [] };
  const vectors = tfidf([...corpus, self]);
  let best: QualityFacts["similar"] = null;
  for (const d of corpus) {
    const score = cosine(vectors.get(self.id), vectors.get(d.id));
    if (!best || score > best.score) best = { path: d.path, title: d.title, score: Math.round(score * 1000) / 1000 };
  }
  return { similar: best, corpusMatch: closestPost(post.body, corpus) };
}

async function loadCannibalization(db: Db, post: PostFacts): Promise<QualityFacts["cannibalization"]> {
  const out: QualityFacts["cannibalization"] = [];
  if (post.focusKeyphrase) {
    const key = normalizeForMatch(post.focusKeyphrase);
    const rows = rowsOf<{ collection: string; slug: string; title: string; focus_keyphrase: string }>(
      await db.execute(sql`select collection, slug, title, focus_keyphrase from post where deleted_at is null and status in ('published', 'scheduled') and id <> ${post.id} and focus_keyphrase is not null and focus_keyphrase <> ''`),
    );
    for (const r of rows) if (normalizeForMatch(r.focus_keyphrase) === key) out.push({ path: `/${r.collection}/${r.slug}`, title: r.title, reason: `has the same focus keyphrase "${r.focus_keyphrase}"` });
  }
  const { loadSearchConsole, queryKey } = await import("@/lib/editorial/validation");
  const gsc = await loadSearchConsole(db);
  const k = queryKey(post.focusKeyphrase ?? post.title);
  for (const row of k ? (gsc.byKey.get(k) ?? []) : []) {
    let path = row.page;
    try {
      path = new URL(row.page).pathname.replace(/(.)\/+$/, "$1");
    } catch {
      /* already a path */
    }
    if (path === post.path || row.position === null || row.position > 20 || out.some((o) => o.path === path)) continue;
    out.push({ path, title: path, reason: `already ranks #${Math.round(row.position)} for "${row.query}" in Search Console` });
  }
  return out.slice(0, 10);
}

async function loadSiblings(db: Db, c: CalendarRow, postId: string): Promise<QualityFacts["siblings"]> {
  const rows = rowsOf<{ id: string; title: string; fingerprint: string | null; post_id: string | null }>(
    await db.execute(sql`
      select id, title, fingerprint, post_id from seo_editorial_calendar
      where id <> ${c.id} and status <> 'dropped' and pipeline_state <> 'cancelled'
        and ((${c.fingerprint}::text is not null and fingerprint = ${c.fingerprint}) or lower(btrim(title)) = lower(btrim(${c.title})) or post_id = ${postId})`),
  );
  const pick = (r: { id: string; title: string }) => ({ id: String(r.id), title: r.title });
  return {
    sameTopic: rows.filter((r) => c.fingerprint && r.fingerprint === c.fingerprint).map(pick),
    samePost: rows.filter((r) => r.post_id && String(r.post_id) === postId).map(pick),
    sameTitle: rows.filter((r) => r.title.trim().toLowerCase() === c.title.trim().toLowerCase()).map(pick),
  };
}

function requestedOf(brief: Record<string, unknown> | null): RequestedImage[] {
  const raw = Array.isArray(brief?.images) ? (brief!.images as { kind?: unknown; status?: unknown; mediaId?: unknown; note?: unknown; target?: { heading?: unknown } }[]) : [];
  return raw.map((i) => ({
    kind: i.kind === "infographic" ? "infographic" : "article",
    status: i.status === "inserted" || i.status === "failed" ? i.status : "requested",
    ...(typeof i.mediaId === "string" ? { mediaId: i.mediaId } : {}),
    ...(typeof i.note === "string" ? { note: i.note } : {}),
    section: typeof i.target?.heading === "string" ? i.target.heading : null,
  }));
}

export type GatheredFacts = { facts: QualityFacts; hash: string; hashes: string[]; calendar: CalendarRow | null };

/** The facts for one post (and its calendar item, when it has one). Null when the post is gone. */
export async function gatherFacts(db: Db, target: { postId: string; calendarId?: string | null }, settings: QualitySettings, now = new Date()): Promise<GatheredFacts | null> {
  const post = await loadPost(db, target.postId);
  if (!post) return null;
  const calendar = await loadCalendar(db, target.calendarId ? { calendarId: target.calendarId } : { postId: post.id });
  const images = await loadImages(db, post);
  const hash = contentHash(post, images);
  const hashes = contentHashes(post, images);
  const [{ findDuplicatePosts, duplicateIssues }, { publishIssues }, { getValidationSettings }, { aiLabels }, { parseCustomJsonLd }] = await Promise.all([
    import("@/lib/post-duplicates"),
    import("@/lib/posts"),
    import("@/lib/editorial/validation"),
    import("@/lib/media-gen/labels"),
    import("@/lib/seo/custom-jsonld"),
  ]);
  const duplicates = duplicateIssues(await findDuplicatePosts(db, post, post.id));
  const dupSet = new Set(duplicates);
  const custom = post.customJsonLd?.trim() ? parseCustomJsonLd(post.customJsonLd) : null;
  const [earlier] = calendar
    ? rowsOf<{ approved_by: string; approved_at: string }>(
        await db.execute(sql`select approved_by, approved_at from seo_quality_runs where calendar_id = ${calendar.id} and approved_at is not null and content_hash <> ${hash} order by approved_at desc limit 1`),
      )
    : [];
  const [{ draft, document }, researchRow] = await Promise.all([loadDraft(db, calendar?.id ?? null, post.id), calendar ? loadResearchRow(db, calendar.id) : Promise.resolve(null)]);
  const author = await authorContextFor(db, { ownerId: calendar?.owner_id ?? null, articleText: articleTopicText({ title: post.title, description: post.description, category: post.category, tags: post.tags, brief: calendar?.brief ?? null }) }, now);
  const ev = evidenceOf({ research: researchRow, document, brief: calendar?.brief ?? null, experiences: author.experiences });
  const { similar, corpusMatch } = await loadSimilar(db, post);
  const resolvedBlocks = (draft?.flags ?? []).filter((x) => x.resolved).map((x) => labBlockForFlag(x.message, ev.transcript)).filter((b): b is number => b !== null);
  const facts: QualityFacts = {
    now,
    post,
    calendar: calendar ? { id: calendar.id, title: calendar.title, status: calendar.status, pipelineState: calendar.pipeline_state, targetDate: calendar.target_date, postId: calendar.post_id } : null,
    draft,
    research: researchFacts(researchRow),
    topic: calendar ? await loadTopic(db, calendar.id) : null,
    topicGateOn: (await getValidationSettings(db)).enabled,
    images,
    requested: requestedOf(calendar?.brief ?? null),
    duplicates,
    similar,
    internalLinks: await loadInternalLinks(db, post.body),
    cannibalization: await loadCannibalization(db, post),
    siblings: calendar ? await loadSiblings(db, calendar, post.id) : { sameTopic: [], samePost: [], sameTitle: [] },
    publishIssues: (await publishIssues(post.id, now)).filter((i) => !dupSet.has(i)),
    outline: post.body.trimStart().startsWith(OUTLINE_MARKER),
    customJsonLdError: custom && !custom.ok ? custom.error : null,
    aiLabelsOn: await aiLabels(),
    earlierApproval: earlier ? { by: earlier.approved_by, at: new Date(earlier.approved_at).toISOString() } : null,
    settings,
    claimContext: {
      aiDrafted: aiDrafted({ draft }),
      evidence: ev.evidence,
      unverified: ev.unverified,
      sourceConflicts: ev.sourceConflicts,
      reviews: await claimReviews(db, post.id),
      // KAN-172: the owner's lowest source credibility score; the default when the setting cannot be read.
      minCredibility: await getResearchSettings(db)
        .then((s) => s.minCredibility)
        .catch(() => MIN_CREDIBILITY_DEFAULT),
    },
    lab: { transcript: ev.transcript, resolvedBlocks },
    researchSources: ev.researchSources,
    corpusMatch,
  };
  return { facts, hash, hashes, calendar };
}
