import { costOverview } from "@/lib/lab-cost/store";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/costs — the Lab cost ledger and forecasts (KAN-219, D-424): reconciled charges (accrued estimates
 * and settled invoice lines, each counted once), cost per successful verification per run group and article (failed
 * attempts included), invoice checks, and, with LAB_COST_FORECAST on, per-configuration forecasts with their
 * time-separated error against the baseline and the pre-approval panel of experiments being planned. Read-only.
 * Admins only.
 */
export const GET = seoRoute("lab-costs", {}, async () => json(await costOverview()));
