import { saveInfographic } from "@/lib/infographics/service";
import { mediaJson, mediaRoute } from "@/lib/media-gen/http";

export const dynamic = "force-dynamic";

/** POST {spec, alt, context}: draw the infographic and keep it in the media library (D-141). */
export const POST = mediaRoute("save infographic", { mutating: true }, async (req, actor) => {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") return mediaJson({ error: "Bad request." }, 400);
  return mediaJson(await saveInfographic(actor, body as Record<string, unknown>), 201);
});
