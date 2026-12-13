import "server-only";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { audit } from "../audit";
import { log } from "../log";
import { MEDIA_PREFIX, sanitizeFilename, storeUpload, updateMediaDetails } from "../media";
import { recordMediaAssetStored } from "../metrics";
import type { Actor } from "../posts";
import { PostError } from "../posts";
import { getObject, IMMUTABLE, mediaObjectKey, normaliseContext, putObject, storageReady } from "../storage";
import { DRAWIO_LIMITS, DRAWIO_MIME, drawioAlt, drawioText, readDrawio, writeDrawio, type DrawioModel } from "./drawio";
import { DiagramRenderError, renderDrawioPng } from "./render";

/**
 * Keep a draw.io diagram (D-209): its rendered PNG in the media library like an infographic (tags "infographic,
 * diagram, drawio", so the article checks treat it as a diagram), and next to it the canonical .drawio file it was drawn
 * from, a private document only staff can download. The PNG is always drawn from exactly the file that is stored.
 */

/** Where the .drawio file of a diagram is, as `diagram_source.drawio` keeps it. */
export type DrawioFile = { mediaId: string; src: string; filename: string; bytes: number; sha256: string };
export type SavedDiagram = { mediaId: string; src: string; width: number; height: number; bytes: number; alt: string; title: string; drawio: DrawioFile; cells: number };

const staff = (a: Actor) => a.role === "admin" || a.role === "author";
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Check a file and read it, or refuse with its problems (400, one per line). */
export function checkedModel(xml: string): DrawioModel {
  const r = readDrawio(xml);
  if (!r.ok) throw new PostError("The draw.io file cannot be used.", 400, r.problems);
  return r.model;
}

/** Store the canonical .drawio text as a private document of the media library. */
async function storeDrawioFile(xml: string, title: string, userId: string, context: string): Promise<DrawioFile> {
  if (!(await storageReady())) throw new PostError("Media storage (Cloudflare R2) is not configured. An admin must set it up under Admin → Storage first.", 409);
  const bytes = Buffer.from(xml, "utf8");
  const id = crypto.randomUUID();
  const filename = sanitizeFilename(title || "diagram", "drawio");
  // Object keys take a short extension; the file name people download keeps .drawio.
  const storageKey = mediaObjectKey("documents", id, "xml");
  await putObject(storageKey, bytes, { contentType: DRAWIO_MIME, cacheControl: IMMUTABLE, contentMd5: createHash("md5").update(bytes).digest("base64") });
  const db = await getDb();
  const digest = sha256(bytes);
  await db.insert(schema.media).values({
    id,
    filename,
    contentType: DRAWIO_MIME,
    storageKey,
    storageBackend: "r2",
    kind: "documents",
    checksumSha256: digest,
    context: normaliseContext(context),
    sizeBytes: bytes.length,
    alt: "",
    title: `draw.io source: ${title}`.slice(0, 200),
    description: "The draw.io file the diagram image was drawn from. Open it in diagrams.net to edit it, then upload it again on the draft's review page.",
    tags: ["drawio", "diagram-source"],
    visibility: "private",
    uploadedBy: userId,
  });
  return { mediaId: id, src: `${MEDIA_PREFIX}${id}/${filename}`, filename, bytes: bytes.length, sha256: digest };
}

/**
 * Draw a checked diagram and keep both files: the PNG (alt text `alt`, else written from the diagram) and the .drawio.
 * `context` is the media library folder (posts/<id>).
 */
export async function saveDrawioDiagram(actor: Actor, input: { model: DrawioModel; title?: string; alt?: string | null; context: string }): Promise<SavedDiagram> {
  if (!staff(actor)) throw new PostError("Not allowed.", 403);
  const title = (input.title?.trim() || input.model.name).slice(0, 120);
  const model = { ...input.model, name: title };
  const file = writeDrawio(model);
  // Drawn from the stored text read back, so the image is the file's, whatever the model held.
  const stored = readDrawio(file);
  if (!stored.ok) throw new PostError("The draw.io file cannot be used.", 400, stored.problems);
  let png: { png: Buffer; width: number; height: number };
  try {
    png = await renderDrawioPng(stored.model);
  } catch (e) {
    if (e instanceof DiagramRenderError) throw new PostError(e.message, 422);
    throw e;
  }
  const alt = (input.alt?.trim() || drawioAlt(stored.model, title)).replace(/\s+/g, " ").slice(0, 300);
  const up = await storeUpload({ name: `${title} diagram.png`, bytes: png.png }, alt, actor.id, input.context);
  if (!up.ok) throw new PostError(up.error, 409);
  const drawio = await storeDrawioFile(file, title, actor.id, input.context);
  const description = `${drawioText(stored.model, title)}\n\nDiagram drawn by the site from a draw.io file (${drawio.filename}); its words are exactly the ones above, not drawn by an image model.`;
  await updateMediaDetails(actor, up.id, { alt, title: `Diagram: ${title}`.slice(0, 200), caption: "", description, tags: "infographic, diagram, drawio" });
  await audit(actor, "media.diagram", up.id, { format: "drawio", source: drawio.mediaId, cells: stored.model.cells.length });
  recordMediaAssetStored("drawio_diagram");
  log.info("draw.io diagram stored", { operation: "media_drawio", mediaId: up.id, drawioId: drawio.mediaId, cells: stored.model.cells.length });
  return { mediaId: up.id, src: up.src, width: up.width, height: up.height, bytes: png.png.length, alt, title, drawio, cells: stored.model.cells.length };
}

/** The stored .drawio text of a diagram (the review page's download and "Open in diagrams.net"). */
export async function readDrawioFile(mediaId: string): Promise<{ xml: string; filename: string }> {
  const db = await getDb();
  const [m] = await db.select({ key: schema.media.storageKey, filename: schema.media.filename, contentType: schema.media.contentType, size: schema.media.sizeBytes }).from(schema.media).where(eq(schema.media.id, mediaId));
  if (!m || m.contentType !== DRAWIO_MIME) throw new PostError("The draw.io file is not in the media library.", 404);
  if (Number(m.size) > DRAWIO_LIMITS.maxBytes) throw new PostError("The stored draw.io file is larger than allowed.", 413);
  const res = await getObject(m.key);
  if (!res?.Body) throw new PostError("The draw.io file could not be read from storage. Try again.", 503);
  return { xml: Buffer.from(await res.Body.transformToByteArray()).toString("utf8"), filename: m.filename };
}
