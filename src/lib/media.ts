import { createHash } from "node:crypto";
import { and, eq, lt, sql } from "drizzle-orm";
import { imageSize } from "image-size";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "./audit";
import { readLocalImage } from "./images";
import { findSiteImage } from "./site-images";
import type { Actor } from "./posts";
import { PostError } from "./posts";
import { deleteObject, getObject, headObject, IMMUTABLE, mediaObjectKey, normaliseContext, presignPut, putObject, storageReady, type MediaKind } from "./storage";

export const MEDIA_PREFIX = "/media/";
const MEDIA_SRC = /^\/media\/([0-9a-f-]{36})\/[^/?#]+$/;
const MB = 1024 * 1024;

/** What may be uploaded, by kind. Types are checked against the file's bytes, never its name. SVG is refused: it can carry scripts. */
export const MEDIA_RULES: Record<MediaKind, { maxBytes: number; types: Record<string, string>; label: string }> = {
  images: { maxBytes: 10 * MB, label: "JPEG, PNG, WebP, AVIF or GIF", types: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif", "image/gif": "gif" } },
  videos: { maxBytes: 200 * MB, label: "MP4 or WebM", types: { "video/mp4": "mp4", "video/webm": "webm" } },
  audio: { maxBytes: 50 * MB, label: "MP3, M4A, Ogg or WAV", types: { "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav" } },
  documents: { maxBytes: 20 * MB, label: "PDF", types: { "application/pdf": "pdf" } },
};
export const MAX_IMAGE_BYTES = MEDIA_RULES.images.maxBytes;
const MAX_IMAGE_SIDE = 12_000;

export function kindOf(contentType: string): MediaKind | null {
  for (const [kind, rule] of Object.entries(MEDIA_RULES) as [MediaKind, (typeof MEDIA_RULES)[MediaKind]][]) {
    if (contentType in rule.types) return kind;
  }
  return null;
}

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** Identify a file from its first bytes (at least 16). Returns the MIME type or null if it is not an allowed format. */
export function sniffContentType(head: Uint8Array): string | null {
  if (head.length < 12) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (ascii(head, 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") return "image/gif";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return "image/webp";
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WAVE") return "audio/wav";
  if (ascii(head, 4, 8) === "ftyp") {
    const brand = ascii(head, 8, 12);
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    return "video/mp4";
  }
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "video/webm";
  if (ascii(head, 0, 4) === "OggS") return "audio/ogg";
  if (ascii(head, 0, 3) === "ID3" || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0)) return "audio/mpeg";
  if (ascii(head, 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

/** The bytes must be the declared type. An M4A whose container brand is generic MP4 is still audio. */
function sameType(declared: string, sniffed: string | null): boolean {
  return declared === sniffed || (declared === "audio/mp4" && sniffed === "video/mp4");
}

export function sanitizeFilename(name: string, ext: string): string {
  const base = name.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "file";
  return `${base}.${ext === "jpeg" ? "jpg" : ext}`;
}

export const mediaSrc = (m: { id: string; filename: string }) => `${MEDIA_PREFIX}${m.id}/${m.filename}`;

export type UploadResult = { ok: true; id: string; src: string; width: number; height: number } | { ok: false; error: string };

type ImageCheck = { ok: true; contentType: string; ext: string; width: number; height: number } | { ok: false; error: string };

/** Validate image bytes by content: allowed format, decodable dimensions, sane size. */
export function inspectImage(bytes: Buffer): ImageCheck {
  if (bytes.length === 0) return { ok: false, error: "The file is empty." };
  if (bytes.length > MAX_IMAGE_BYTES) return { ok: false, error: `Images must be ${MAX_IMAGE_BYTES / MB} MB or smaller.` };
  const contentType = sniffContentType(bytes.subarray(0, 32));
  const ext = contentType ? MEDIA_RULES.images.types[contentType] : undefined;
  if (!contentType || !ext) return { ok: false, error: `Use a ${MEDIA_RULES.images.label} image (SVG is not allowed).` };
  let info: { width?: number; height?: number };
  try {
    info = imageSize(bytes);
  } catch {
    return { ok: false, error: "That file is not a readable image." };
  }
  if (!info.width || !info.height) return { ok: false, error: "That file is not a readable image." };
  if (info.width > MAX_IMAGE_SIDE || info.height > MAX_IMAGE_SIDE) return { ok: false, error: `Images must be at most ${MAX_IMAGE_SIDE} pixels on each side.` };
  return { ok: true, contentType, ext, width: info.width, height: info.height };
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const md5Base64 = (b: Buffer) => createHash("md5").update(b).digest("base64");

/**
 * Store an image uploaded through the server (editor and media library): validate by content, write it
 * to R2 under jithendar/www/media/images/{yyyy}/{mm}/{id}.{ext} with an MD5 integrity check, record it.
 */
export async function storeUpload(file: { name: string; bytes: Buffer }, alt: string, userId: string, context = "library"): Promise<UploadResult> {
  if (!(await storageReady())) return { ok: false, error: "Media storage (Cloudflare R2) is not configured. An admin must set it up under Admin → Storage first." };
  const check = inspectImage(file.bytes);
  if (!check.ok) return check;
  if (!alt.trim()) return { ok: false, error: "Alt text is required." };
  const id = crypto.randomUUID();
  const filename = sanitizeFilename(file.name, check.ext);
  const storageKey = mediaObjectKey("images", id, check.ext);
  await putObject(storageKey, file.bytes, { contentType: check.contentType, cacheControl: IMMUTABLE, contentMd5: md5Base64(file.bytes) });
  const db = await getDb();
  await db.insert(schema.media).values({
    id,
    filename,
    contentType: check.contentType,
    storageKey,
    storageBackend: "r2",
    kind: "images",
    checksumSha256: sha256(file.bytes),
    context: normaliseContext(context),
    sizeBytes: file.bytes.length,
    width: check.width,
    height: check.height,
    alt: alt.trim().slice(0, 300),
    uploadedBy: userId,
  });
  return { ok: true, id, src: mediaSrc({ id, filename }), width: check.width, height: check.height };
}

/** Record an image whose bytes are already in R2 at `storageKey` (an accepted AI generation). */
export async function recordImage(row: { id: string; filename: string; storageKey: string; contentType: string; sizeBytes: number; width: number; height: number; alt: string; checksumSha256: string; context: string; userId: string }) {
  const db = await getDb();
  await db.insert(schema.media).values({
    id: row.id,
    filename: row.filename,
    contentType: row.contentType,
    storageKey: row.storageKey,
    storageBackend: "r2",
    kind: "images",
    checksumSha256: row.checksumSha256,
    context: normaliseContext(row.context),
    sizeBytes: row.sizeBytes,
    width: row.width,
    height: row.height,
    alt: row.alt,
    uploadedBy: row.userId,
  });
}

// --- Direct (presigned) uploads: large files go from the browser straight to R2 ------------------

const PENDING_TTL_MS = 60 * 60 * 1000;
const MAX_PENDING_PER_USER = 5;

export type UploadIntent = { id: string; uploadUrl: string; headers: Record<string, string>; expiresInSeconds: number };

/**
 * Step 1: validate the declared file and return a 10-minute presigned PUT for exactly that type and size.
 * The row stays "pending" (invisible everywhere) until step 2 verifies what actually arrived.
 */
export async function createUploadIntent(
  actor: Actor,
  input: { filename: string; contentType: string; size: number; sha256: string; alt?: string; visibility?: string; context?: string },
): Promise<UploadIntent> {
  if (actor.role !== "admin" && actor.role !== "author") throw new PostError("Not allowed.", 403);
  if (!(await storageReady())) throw new PostError("Media storage (Cloudflare R2) is not configured.", 409);
  const kind = kindOf(input.contentType);
  if (!kind) throw new PostError("That file type is not allowed. Use an image, MP4/WebM video, MP3/M4A/Ogg/WAV audio or a PDF.", 415);
  const rule = MEDIA_RULES[kind];
  if (!Number.isInteger(input.size) || input.size <= 0) throw new PostError("The file is empty.", 400);
  if (input.size > rule.maxBytes) throw new PostError(`${kind[0]!.toUpperCase()}${kind.slice(1)} must be ${rule.maxBytes / MB} MB or smaller.`, 413);
  if (!/^[0-9a-f]{64}$/.test(input.sha256)) throw new PostError("Missing file checksum.", 400);
  const alt = (input.alt ?? "").trim().slice(0, 300);
  if (kind === "images" && !alt) throw new PostError("Alt text is required for images.", 400);
  const visibility = input.visibility === "private" ? "private" : "public";

  await purgeStaleUploads();
  const db = await getDb();
  const [{ n } = { n: 0 }] = rowsOf<{ n: number }>(
    await db.execute(sql`select count(*)::int as n from media where status = 'pending' and uploaded_by = ${actor.id}`),
  );
  if (Number(n) >= MAX_PENDING_PER_USER) throw new PostError("Too many uploads in progress. Wait for them to finish.", 429);

  const ext = rule.types[input.contentType]!;
  const id = crypto.randomUUID();
  const storageKey = mediaObjectKey(kind, id, ext);
  await db.insert(schema.media).values({
    id,
    filename: sanitizeFilename(input.filename, ext),
    contentType: input.contentType,
    storageKey,
    storageBackend: "r2",
    kind,
    visibility,
    status: "pending",
    checksumSha256: input.sha256,
    context: normaliseContext(input.context),
    sizeBytes: input.size,
    alt,
    uploadedBy: actor.id,
  });
  const expiresInSeconds = 600;
  const uploadUrl = await presignPut(storageKey, input.contentType, input.size, expiresInSeconds);
  // The browser sends these with the PUT (the bucket's CORS policy must allow both headers).
  return { id, uploadUrl, headers: { "Content-Type": input.contentType, "Cache-Control": IMMUTABLE }, expiresInSeconds };
}

/** Step 2: check what arrived (size, SHA-256, real type, image dimensions); anything wrong is deleted. */
export async function completeUpload(actor: Actor, id: string): Promise<UploadResult> {
  const db = await getDb();
  const [row] = await db.select().from(schema.media).where(and(eq(schema.media.id, id), eq(schema.media.status, "pending")));
  if (!row || (row.uploadedBy !== actor.id && actor.role !== "admin")) throw new PostError("Upload not found.", 404);
  const reject = async (error: string): Promise<UploadResult> => {
    await deleteObject(row.storageKey).catch(() => undefined);
    await db.delete(schema.media).where(eq(schema.media.id, id));
    return { ok: false, error };
  };
  const head = await headObject(row.storageKey);
  if (!head) return reject("The file did not arrive. Check your connection and try again.");
  if (head.size !== row.sizeBytes) return reject("The uploaded file is not the size that was declared.");

  const res = await getObject(row.storageKey);
  if (!res?.Body) return reject("The file could not be read back.");
  const hash = createHash("sha256");
  const keep: Buffer[] = [];
  let first: Buffer | undefined;
  for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
    const b = Buffer.from(chunk);
    hash.update(b);
    first ??= b;
    if (row.kind === "images") keep.push(b);
  }
  if (hash.digest("hex") !== row.checksumSha256) return reject("The file was corrupted in transit (checksum mismatch). Try again.");
  if (!first || !sameType(row.contentType, sniffContentType(first.subarray(0, 32)))) return reject(`The file is not a valid ${row.contentType} file.`);

  let width: number | null = null;
  let height: number | null = null;
  if (row.kind === "images") {
    const check = inspectImage(Buffer.concat(keep));
    if (!check.ok) return reject(check.error);
    width = check.width;
    height = check.height;
  }
  await db.update(schema.media).set({ status: "ready", width, height }).where(eq(schema.media.id, id));
  await audit(actor, "media.upload", id, { kind: row.kind, bytes: row.sizeBytes, visibility: row.visibility });
  return { ok: true, id, src: mediaSrc(row), width: width ?? 0, height: height ?? 0 };
}

/** Pending uploads older than an hour were abandoned: remove their objects and rows. */
export async function purgeStaleUploads(now = Date.now()): Promise<number> {
  const db = await getDb();
  const stale = await db
    .select({ id: schema.media.id, key: schema.media.storageKey })
    .from(schema.media)
    .where(and(eq(schema.media.status, "pending"), lt(schema.media.createdAt, new Date(now - PENDING_TTL_MS))))
    .limit(50);
  for (const s of stale) {
    await deleteObject(s.key).catch(() => undefined);
    await db.delete(schema.media).where(eq(schema.media.id, s.id));
  }
  return stale.length;
}

// --- Reading ------------------------------------------------------------------------------------

/** `aiGenerated`: set (true) only for an uploaded image an image model made (media.ai_generated, D-143). */
export type ResolvedImage = { src: string; width: number; height: number; svg: boolean; aiGenerated?: boolean };

/** Resolve a content image src (/images/... file on disk or in R2, or public /media/... upload) to its intrinsic size. */
export async function resolveImage(src: string): Promise<ResolvedImage | undefined> {
  const m = MEDIA_SRC.exec(src);
  if (m) {
    const db = await getDb();
    const [row] = await db
      .select({ width: schema.media.width, height: schema.media.height, kind: schema.media.kind, status: schema.media.status, visibility: schema.media.visibility, aiGenerated: schema.media.aiGenerated })
      .from(schema.media)
      .where(eq(schema.media.id, m[1]!));
    if (!row || row.kind !== "images" || row.status !== "ready" || row.visibility !== "public" || !row.width || !row.height) return undefined;
    return { src, width: row.width, height: row.height, svg: false, ...(row.aiGenerated ? { aiGenerated: true } : {}) };
  }
  // A file on disk (public/images/) wins, as it does when it is requested: Next serves public/ before any route.
  const local = readLocalImage(src);
  if (local) return { src: local.src, width: local.width, height: local.height, svg: local.svg };
  // Otherwise a site image in R2. Pages request its stored form (the .webp of a pushed .png).
  const pushed = await findSiteImage(src);
  return pushed && pushed.contentType.startsWith("image/") ? { src: pushed.servedPath, width: pushed.width, height: pushed.height, svg: pushed.contentType === "image/svg+xml" } : undefined;
}

export type ResolvedMedia = { src: string; kind: MediaKind; contentType: string; alt: string };

/** Resolve a /media/... src of any kind (video, audio, documents) for the content shortcodes. */
export async function resolveMedia(src: string): Promise<ResolvedMedia | undefined> {
  const m = MEDIA_SRC.exec(src);
  if (!m) return undefined;
  const db = await getDb();
  const [row] = await db.select().from(schema.media).where(eq(schema.media.id, m[1]!));
  if (!row || row.status !== "ready" || row.visibility !== "public") return undefined;
  return { src, kind: row.kind as MediaKind, contentType: row.contentType, alt: row.alt };
}

/** Delete an upload (object + row). Refused while a post or page still references it. */
export async function deleteMedia(actor: Actor, id: string) {
  if (actor.role !== "admin" && actor.role !== "author") throw new PostError("Not allowed.", 403);
  const db = await getDb();
  const [row] = await db.select().from(schema.media).where(eq(schema.media.id, id));
  if (!row) throw new PostError("File not found.", 404);
  const needle = `${MEDIA_PREFIX}${row.id}/`;
  const [{ n } = { n: 0 }] = rowsOf<{ n: number }>(
    await db.execute(sql`
    select (select count(*) from post where body like ${"%" + needle + "%"} or featured_image->>'src' like ${needle + "%"} or social_image->>'src' like ${needle + "%"})
         + (select count(*) from page where body like ${"%" + needle + "%"} or featured_image->>'src' like ${needle + "%"}) as n`),
  );
  if (Number(n) > 0) throw new PostError(`This file is used by ${n} post(s) or page(s). Remove it there first.`, 409);
  // Objects still on the legacy S3 bucket are left in place (that bucket is read-only to the site).
  if (row.storageBackend === "r2") await deleteObject(row.storageKey);
  await db.delete(schema.media).where(eq(schema.media.id, id));
  await audit(actor, "media.delete", id, { key: row.storageKey, backend: row.storageBackend });
}

/** How many posts/pages reference each media item (shown before deleting shared media). */
export async function mediaUsage(ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const db = await getDb();
  // The database finds the ids in every post and page (body, featured and social image) and counts the rows that
  // name each one, so only ids cross the wire. Until 2026-12-15 every post body (drafts included, several MB) was
  // read into the web pod and scanned here on each visit to the media library, about 2-5 s a page.
  const re = `${MEDIA_PREFIX}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/`;
  const found = rowsOf<{ id: string; n: number }>(
    await db.execute(sql`select m[1] as id, count(distinct src)::int as n from (
        select 'post:' || id as src, regexp_matches(coalesce(body, '') || ' ' || coalesce(featured_image->>'src', '') || ' ' || coalesce(social_image->>'src', ''), ${re}, 'g') as m from post
        union all
        select 'page:' || slug as src, regexp_matches(coalesce(body, '') || ' ' || coalesce(featured_image->>'src', ''), ${re}, 'g') as m from page
      ) t group by 1`),
  );
  // Logos, banners, icons and share images selected in Admin → Appearance (published or draft).
  const { configMediaIds } = await import("./site-config/store");
  const fromConfig = await configMediaIds().catch(() => new Map<string, number>());
  const inTexts = new Map(found.map((r) => [r.id, Number(r.n)]));
  for (const id of ids) out.set(id, (inTexts.get(id) ?? 0) + (fromConfig.get(id) ?? 0));
  return out;
}

export const MEDIA_DETAIL_LIMITS = { alt: 300, title: 200, caption: 500, description: 2000, tags: 400 } as const;

/** "a, b, c" → up to 15 lower-case tags of at most 40 characters. */
export function parseTags(v: string): string[] {
  return [...new Set(v.split(",").map((t) => t.trim().toLowerCase().slice(0, 40)).filter(Boolean))].slice(0, 15);
}

/** Attachment details (alt text, title, caption, description), as in WordPress's media library. */
export async function updateMediaDetails(actor: Actor, id: string, raw: { alt?: unknown; title?: unknown; caption?: unknown; description?: unknown; tags?: unknown }) {
  if (actor.role !== "admin" && actor.role !== "author") throw new PostError("Not allowed.", 403);
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").trim().slice(0, max) : "");
  const values = {
    alt: text(raw.alt, MEDIA_DETAIL_LIMITS.alt),
    title: text(raw.title, MEDIA_DETAIL_LIMITS.title),
    caption: text(raw.caption, MEDIA_DETAIL_LIMITS.caption),
    description: text(raw.description, MEDIA_DETAIL_LIMITS.description),
  };
  const db = await getDb();
  const [row] = await db.select({ kind: schema.media.kind }).from(schema.media).where(eq(schema.media.id, id));
  if (!row) throw new PostError("File not found.", 404);
  if (row.kind === "images" && !values.alt) throw new PostError("Images need alt text: describe what the image shows for people using screen readers.", 400);
  const tags = typeof raw.tags === "string" ? parseTags(raw.tags.slice(0, MEDIA_DETAIL_LIMITS.tags)) : undefined;
  await db.update(schema.media).set({ ...values, ...(tags ? { tags } : {}) }).where(eq(schema.media.id, id));
  await audit(actor, "media.details", id, { fields: Object.keys(values).filter((k) => values[k as keyof typeof values]) });
}

export type MediaUse = { kind: "post" | "page"; title: string; editHref: string; publicPath: string | null };

/** Posts and pages that reference one media item (body, featured or social image). */
export async function mediaUsedIn(id: string): Promise<MediaUse[]> {
  const needle = `${MEDIA_PREFIX}${id}/`;
  const like = `%${needle}%`;
  const db = await getDb();
  const posts = rowsOf<{ id: string; title: string; collection: string; slug: string; status: string }>(
    await db.execute(sql`select id, title, collection, slug, status from post
      where deleted_at is null and (body like ${like} or featured_image->>'src' like ${needle + "%"} or social_image->>'src' like ${needle + "%"}) order by saved_at desc limit 50`),
  );
  const pages = rowsOf<{ slug: string; title: string }>(
    await db.execute(sql`select slug, title from page where deleted_at is null and (body like ${like} or featured_image->>'src' like ${needle + "%"}) order by title limit 50`),
  );
  return [
    ...posts.map((p) => ({ kind: "post" as const, title: p.title, editHref: `/admin/posts/${p.id}`, publicPath: p.status === "published" ? `/${p.collection}/${p.slug}` : null })),
    ...pages.map((p) => ({ kind: "page" as const, title: p.title, editHref: `/admin/pages/${p.slug}`, publicPath: `/${p.slug}` })),
  ];
}

/** Delete several items; each is checked like a single delete (files still in use are skipped). */
export async function deleteMediaMany(actor: Actor, ids: string[]): Promise<{ deleted: number; skipped: { id: string; reason: string }[] }> {
  const skipped: { id: string; reason: string }[] = [];
  let deleted = 0;
  for (const id of [...new Set(ids)].slice(0, 200)) {
    try {
      await deleteMedia(actor, id);
      deleted++;
    } catch (error) {
      if (!(error instanceof PostError)) throw error;
      skipped.push({ id, reason: error.message });
    }
  }
  return { deleted, skipped };
}

/** Edit an item's alt text/description (used as the default when it is inserted again). */
export async function updateMediaAlt(actor: Actor, id: string, alt: string) {
  if (actor.role !== "admin" && actor.role !== "author") throw new PostError("Not allowed.", 403);
  const text = alt.trim().slice(0, 300);
  const db = await getDb();
  const [row] = await db.update(schema.media).set({ alt: text }).where(eq(schema.media.id, id)).returning({ id: schema.media.id, kind: schema.media.kind });
  if (!row) throw new PostError("File not found.", 404);
  if (row.kind === "images" && !text) throw new PostError("Images need alt text.", 400);
  await audit(actor, "media.alt", id, {});
}
