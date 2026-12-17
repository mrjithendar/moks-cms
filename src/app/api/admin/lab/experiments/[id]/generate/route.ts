import { runGenerateStage } from "@/lib/lab-experiments/generator/stage";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/experiments/:id/generate — runs the queued generate job of an approved experiment: generates the
 * Terraform, handlers, fixtures and harness, validates them and records the outcome and every finding on the stage
 * (KAN-212, D-417). It writes nothing outside the database, calls no cloud API and applies nothing.
 */
export const POST = seoRoute<{ id: string }>("lab-experiment-generate", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => json(await runGenerateStage(ctx.actor, id)));
