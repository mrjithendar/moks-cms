import { mediaJson, mediaRoute } from "@/lib/media-gen/http";
import { markUsed } from "@/lib/media-gen/jobs";

export const dynamic = "force-dynamic";

/** The author approved a kept image (D-147): `{ target: "featured" | "inline" }`. Audit and job log only; the post changes when it is saved. */
export const POST = mediaRoute<{ id: string }>("approve generated image", { mutating: true }, async (req, actor, { id }) => {
  const body = (await req.json().catch(() => null)) as { target?: unknown } | null;
  return mediaJson(await markUsed(actor, id, body?.target === "featured" ? "featured" : "inline"));
});
