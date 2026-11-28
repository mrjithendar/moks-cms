import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { mediaRoute } from "@/lib/media-gen/http";
import { PostError } from "@/lib/posts";
import { getObject } from "@/lib/storage";

export const dynamic = "force-dynamic";

/** The preview of a result not (yet) in the media library: only its author or an admin, never cached. */
export const GET = mediaRoute<{ id: string }>("generated result preview", {}, async (req, actor, { id }) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new PostError("Not found.", 404);
  const db = await getDb();
  const [row] = await db.select().from(schema.imageGeneration).where(eq(schema.imageGeneration.id, id));
  if (!row || (row.userId !== actor.id && actor.role !== "admin")) throw new PostError("Not found.", 404);
  if (!row.tempKey) throw new PostError("This preview is gone: the result was kept in the media library or dropped.", 410);
  const range = req.headers.get("range") ?? undefined;
  const obj = await getObject(row.tempKey, range);
  if (!obj?.Body) throw new PostError("This preview has expired.", 410);
  const headers: Record<string, string> = { "Content-Type": row.contentType ?? "application/octet-stream", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Accept-Ranges": "bytes" };
  const o = obj as { ContentRange?: string; ContentLength?: number };
  if (o.ContentRange) headers["Content-Range"] = o.ContentRange;
  if (o.ContentLength !== undefined) headers["Content-Length"] = String(o.ContentLength);
  return new Response(obj.Body.transformToWebStream(), { status: o.ContentRange ? 206 : 200, headers });
});
