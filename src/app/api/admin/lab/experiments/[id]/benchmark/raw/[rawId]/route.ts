import { rawExport } from "@/lib/lab-experiments/benchmark/service";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/experiments/:id/benchmark/raw/:rawId — exports one stored raw result set exactly as recorded: the
 * matrix, the build (source digest, flags, package digests) and every record, with its digest (KAN-214, D-419).
 */
export const GET = seoRoute<{ id: string; rawId: string }>("lab-benchmark-raw", { mutating: false, rate: { max: 30, windowSeconds: 600 } }, async (_req, _ctx, { id, rawId }) => json({ raw: await rawExport(id, rawId) }));
