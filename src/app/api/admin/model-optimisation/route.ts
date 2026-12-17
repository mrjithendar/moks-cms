import { optimisationOverview } from "@/lib/model-optimisation/store";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/model-optimisation — model and recipe optimisation (KAN-220, D-425): each task family's pinned
 * baseline and its version history, every recorded candidate compared with it on paired measurements and ranked (or
 * why it is not recommended), the recommendations under review and the rollouts. Read-only; calls no model and starts
 * no evaluation. Admins only.
 */
export const GET = seoRoute("model-optimisation", {}, async () => json(await optimisationOverview()));
