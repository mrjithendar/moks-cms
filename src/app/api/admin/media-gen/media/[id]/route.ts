import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { generationOfMedia } from "@/lib/media-gen/jobs";
import { PostError } from "@/lib/posts";

export const dynamic = "force-dynamic";

/** How a media library item was generated (its prompt, parameters, job), for its details panel. */
export const GET = mediaRoute<{ id: string }>("media generation details", {}, async (_req, actor, { id }) => {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new PostError("Not found.", 404);
  return mediaJson({ generation: await generationOfMedia(actor, id) });
});
