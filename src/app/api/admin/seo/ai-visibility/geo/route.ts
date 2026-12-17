import { z } from "zod";
import { getDb } from "@/db";
import {
  activateQuerySet,
  addManualObservation,
  brandConfig,
  budgetRequestSchema,
  createQuerySet,
  createQuerySetFromPrompts,
  decideBudget,
  discardDraft,
  estimateBudget,
  GeoError,
  generateGeoRecommendations,
  geoOverview,
  manualSchema,
  parseQueryLines,
  requestBudget,
  reviewObservation,
} from "@/lib/seo-intel/ai-geo/store";
import { geoSettingsPatch, getGeoSettings, updateGeoSettings } from "@/lib/seo-intel/ai-geo/settings";
import { json, parse, SeoApiError, seoRoute, UUID } from "@/lib/seo-intel/http";
import { getSeoSettings } from "@/lib/seo-intel/settings";

export const dynamic = "force-dynamic";

const id = z.string().regex(UUID);
const note = z.string().trim().max(1000).nullish();
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_from_prompts"), label: z.string().trim().max(120).optional() }),
  z.object({ action: z.literal("set_create"), label: z.string().trim().min(1).max(120), note, lines: z.string().max(60_000) }),
  z.object({ action: z.literal("set_activate"), id }),
  z.object({ action: z.literal("set_discard"), id }),
  z.object({ action: z.literal("budget_estimate"), querySetId: id, providers: budgetRequestSchema.shape.providers, runs: budgetRequestSchema.shape.runs, assumedUnitUsd: budgetRequestSchema.shape.assumedUnitUsd }),
  z.object({ action: z.literal("budget_request") }).merge(budgetRequestSchema),
  z.object({ action: z.literal("budget_decide"), id, decision: z.enum(["approve", "reject", "revoke"]), note }),
  z.object({ action: z.literal("observation_add") }).merge(manualSchema),
  z.object({ action: z.literal("observation_review"), id, decision: z.enum(["accept", "reject"]), note }),
  z.object({ action: z.literal("recommend") }),
  z.object({ action: z.literal("settings"), patch: geoSettingsPatch }),
]);

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GeoError) throw new SeoApiError(err.message, err.status, err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : "invalid", err.issues);
    throw err;
  }
}

/**
 * GET /api/admin/seo/ai-visibility/geo — measured AI search visibility (KAN-223, D-428): query set versions, budget
 * approvals, paid runs with their coverage, the recomputed visibility (denominators, sample counts, dates; unavailable
 * apart), manual observations waiting for review, and the latest observations.
 *
 * POST `{action, …}` — query sets (from prompts, create from lines, approve and activate = editorial review, restore a
 * retired version, discard a draft), budgets for paid queries (estimate, request, approve / reject / revoke), manual
 * observations (record for review, accept / reject), suggestions for editorial review, settings. Nothing here calls a
 * provider, spends money, edits a post or publishes. Admins only, same origin; every change is audit-logged.
 */
export const GET = seoRoute("ai-geo", {}, async () => {
  const s = await getSeoSettings();
  return json(await geoOverview(await getDb(), { maxPrompts: s.aiVisibility.maxPrompts }));
});

export const POST = seoRoute("ai-geo", { mutating: true, rate: { max: 60, windowSeconds: 600 } }, async (_req, ctx) => {
  const b = parse(body, ctx.body);
  const db = await getDb();
  const by = ctx.actor.label;
  return run(async () => {
    switch (b.action) {
      case "set_from_prompts": {
        const r = await createQuerySetFromPrompts(db, by, b.label);
        await ctx.audit("ai_visibility.query_set.create", r.id, { version: r.version, items: r.items, from: "prompts" });
        return json({ ...r, message: `Draft version ${r.version} with ${r.items} quer(ies). Review the intents, markets and target pages, then approve it.` }, 201);
      }
      case "set_create": {
        const p = parseQueryLines(b.lines);
        if (p.errors.length) throw new GeoError("Some lines are not valid.", 400, p.errors);
        const r = await createQuerySet(db, { label: b.label, note: b.note, items: p.items }, by);
        await ctx.audit("ai_visibility.query_set.create", r.id, { version: r.version, items: p.items.length, from: "lines" });
        return json({ ...r, message: `Draft version ${r.version} with ${p.items.length} quer(ies). Approve it to make it the active version.` }, 201);
      }
      case "set_activate": {
        const r = await activateQuerySet(db, b.id, by);
        await ctx.audit(r.restored ? "ai_visibility.query_set.restore" : "ai_visibility.query_set.approve", b.id, { ...r });
        return json({ ...r, message: `${r.restored ? "Restored" : "Approved"} version ${r.version}${r.retired ? `; version ${r.retired} is retired (kept)` : ""}. Paid queries of it need a budget approval.` });
      }
      case "set_discard": {
        const ok = await discardDraft(db, b.id);
        if (!ok) throw new GeoError("Only a draft that was never approved can be discarded.", 409);
        await ctx.audit("ai_visibility.query_set.discard", b.id, {});
        return json({ ok: true });
      }
      case "budget_estimate": {
        const s = await getSeoSettings();
        return json(await estimateBudget(db, b, s.aiVisibility.maxPrompts));
      }
      case "budget_request": {
        const s = await getSeoSettings();
        const { action, ...input } = b;
        void action;
        const r = await requestBudget(db, input, by, s.aiVisibility.maxPrompts);
        await ctx.audit("ai_visibility.budget.request", r.id, { querySetId: input.querySetId, providers: input.providers, runs: input.runs, maxUsd: input.maxUsd, estimateUsd: r.estimateUsd });
        return json({ ...r, message: `Budget requested: estimate $${r.estimateUsd.toFixed(4)}, cap $${input.maxUsd.toFixed(2)}. Nothing is asked until an admin approves it.` }, 201);
      }
      case "budget_decide": {
        const a = await decideBudget(db, b.id, b.decision, by, b.note ?? null);
        await ctx.audit(`ai_visibility.budget.${b.decision}`, b.id, { status: a.status, queryVersion: a.query_version, providers: a.providers, maxUsd: a.max_usd, estimateUsd: a.estimate_usd, validUntil: a.valid_until });
        return json({ approval: a, message: `Budget ${a.status}.` });
      }
      case "observation_add": {
        const { action, ...input } = b;
        void action;
        const brand = brandConfig(await getSeoSettings(), await getGeoSettings(db));
        const r = await addManualObservation(db, input, by, brand);
        await ctx.audit("ai_visibility.observation.add", r.id, { itemId: input.itemId, provider: input.provider, observedOn: input.observedOn, mentionType: input.mentionType });
        return json({ ...r, message: "Recorded for review. It counts once someone accepts it." }, 201);
      }
      case "observation_review": {
        await reviewObservation(db, b.id, b.decision, by, b.note ?? null);
        await ctx.audit(`ai_visibility.observation.${b.decision}`, b.id, { note: b.note ?? null });
        return json({ ok: true });
      }
      case "recommend": {
        const r = await generateGeoRecommendations(db, await getSeoSettings());
        const summary = r.paused ? { paused: true } : { created: r.created, refreshed: r.refreshed, reviewed: r.reviewed, evaluated: r.evaluations.length };
        await ctx.audit("ai_visibility.recommend", undefined, summary);
        return json({ ...summary, message: r.paused ? "Suggestions are paused." : `${r.created} new suggestion(s), ${r.refreshed} refreshed, ${r.reviewed} already decided and left as they are. They wait in Recommendations for review.` });
      }
      case "settings": {
        const r = await updateGeoSettings(db, by, b.patch);
        const pick = (x: typeof r.before) => ({ ambiguousNames: x.ambiguousNames, windowDays: x.windowDays, minSamples: x.minSamples, maxSuggestions: x.maxSuggestions, recommendationsPaused: x.recommendationsPaused });
        await ctx.audit("ai_visibility.geo_settings", "seo_ai_geo", { before: pick(r.before), after: pick(r.after) });
        return json({ settings: r.after, message: "Saved." });
      }
    }
  });
});
