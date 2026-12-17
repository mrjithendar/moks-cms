import { experimentPanel } from "@/lib/lab-cost/store";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/costs/experiments/:id[?config=recipe@version/model] — what approving this experiment is forecast
 * to cost and take (KAN-219, D-424): with LAB_COST_FORECAST on, the forecast per successful verification and for its
 * planned rounds with an interval, the method and its error against the baseline, the Phase 31 budget remaining and
 * cheaper equivalent configurations (advice only); with it off, the approved static estimate. Unknown costs ask for
 * manual review. Read-only: reserves, approves and changes nothing. Admins only.
 */
export const GET = seoRoute<{ id: string }>("lab-costs-panel", {}, async (_req, ctx, { id }) => json({ panel: await experimentPanel(id, { configKey: ctx.query.get("config") ?? undefined }) }));
