import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { setFeatured } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

/** Set a kept image as an article's featured image (the article saved as a new revision). */
export const POST = mediaRoute<{ id: string }>("set generated featured image", { mutating: true }, async (req, actor, { id }) => {
  const body = (await req.json().catch(() => null)) as { postId?: unknown } | null;
  return mediaJson(await setFeatured(actor, id, typeof body?.postId === "string" && /^[0-9a-f-]{36}$/.test(body.postId) ? body.postId : undefined));
});
