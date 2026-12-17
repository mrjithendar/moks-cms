import { mediaFile } from "@/lib/lab-experiments/media/service";
import { seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/experiments/:id/media/:assetId — one asset's stored file, for an administrator to review
 * (KAN-215, D-420). Served as a download in a sandbox (an SVG cannot run anything), never cached, with its checksum.
 */
export const GET = seoRoute<{ id: string; assetId: string }>("lab-media-file", { mutating: false, rate: { max: 120, windowSeconds: 600 } }, async (_req, _ctx, { id, assetId }) => {
  const f = await mediaFile(id, assetId);
  return new Response(new Uint8Array(f.body), {
    status: 200,
    headers: {
      "Content-Type": f.contentType,
      "Content-Disposition": `${f.status === "approved" || f.status === "pending_review" ? "inline" : "attachment"}; filename="${assetId}"`,
      "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "X-Lab-Media-Sha256": f.sha256,
    },
  });
});
