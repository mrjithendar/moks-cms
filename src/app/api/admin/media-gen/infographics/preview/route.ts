import { previewInfographic } from "@/lib/infographics/service";
import { mediaJson, mediaRoute } from "@/lib/media-gen/http";

export const dynamic = "force-dynamic";

/** POST {spec}: the infographic as a PNG, drawn and not stored (the dialog's Preview, D-141). */
export const POST = mediaRoute("preview infographic", { mutating: true }, async (req, actor) => {
  const body = (await req.json().catch(() => null)) as { spec?: unknown } | null;
  if (!body) return mediaJson({ error: "Bad request." }, 400);
  const png = await previewInfographic(actor, body.spec);
  return new Response(new Uint8Array(png), { headers: { "Content-Type": "image/png", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
});
