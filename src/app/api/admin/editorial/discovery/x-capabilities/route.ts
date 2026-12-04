import { getXCapabilities, probeXCapabilities } from "@/lib/editorial/x-api";
import { json, SeoApiError, seoRoute } from "@/lib/seo-intel/http";
import { xToken } from "@/lib/seo-intel/x-topics";

export const dynamic = "force-dynamic";

/** GET /api/admin/editorial/discovery/x-capabilities — what the last probe found (never the token). */
export const GET = seoRoute("x-capabilities", {}, async () => json({ capabilities: await getXCapabilities() }));

/**
 * POST /api/admin/editorial/discovery/x-capabilities — ask X which discovery endpoints this account may call: one
 * request per endpoint (four), counted against X's monthly request cap. At most 5 checks an hour per admin.
 */
export const POST = seoRoute("x-capabilities-probe", { mutating: true, rate: { max: 5, windowSeconds: 3600 }, auditPrefix: "editorial" }, async (_req, ctx) => {
  const { effectiveEnv } = await import("@/lib/runtime-settings");
  const token = xToken(await effectiveEnv({ fresh: true }));
  if (!token) throw new SeoApiError("No X bearer token is set (Settings → Editorial calendar → X API).", 409, "x_off");
  const caps = await probeXCapabilities(token, { actorId: ctx.actor.id });
  await ctx.audit("x.capabilities", "x-api", { states: Object.fromEntries(Object.entries(caps.endpoints).map(([k, v]) => [k, v?.state])) });
  return json({ capabilities: caps });
});
