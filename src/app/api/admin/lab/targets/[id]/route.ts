import { updateInput } from "@/lib/lab-targets/model";
import { getTarget, updateTarget } from "@/lib/lab-targets/store";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/targets/:id — one Lab target (never its credential reference).
 * PATCH — edit it, enable or disable it, or put it in maintenance (KAN-192, D-406): `{name?, concurrency?,
 * timeoutSeconds?, enabled?, maintenance?, selector?, hostname?, credentialRef?}`. Refused (422) when the result would
 * break the policy: another selector, an unsupported target enabled, a secret in place of a reference. Disabled or in
 * maintenance, linux-lab takes no new Lab Job: runs queue in the Lab Manager and nothing runs anywhere else. Admins
 * only; audit-logged.
 */
export const GET = seoRoute<{ id: string }>("lab-target", {}, async (_req, _ctx, { id }) => json({ target: await getTarget(id) }));

export const PATCH = seoRoute<{ id: string }>("lab-target-update", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const patch = parse(updateInput, ctx.body ?? {});
  return json({ target: await updateTarget(ctx.actor, id, patch) });
});
