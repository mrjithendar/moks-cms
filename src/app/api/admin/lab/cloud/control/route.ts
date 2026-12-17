import { z } from "zod";
import { killSwitchState, setKillSwitch } from "@/lib/lab-cloud/control";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET/PUT /api/admin/lab/cloud/control — the Lab cloud provisioning kill switch (KAN-210, D-415). Off by default and
 * when unreadable; provisioning also needs LAB_CLOUD_PROVISIONING=on. Turning it off never stops cleanup. PUT
 * `{enabled, reason}`; admins only; audit-logged in the audit log and the append-only Lab cloud audit.
 */
export const GET = seoRoute("lab-cloud-control", { rate: { max: 60, windowSeconds: 60 } }, async () => json({ killSwitch: await killSwitchState(), envFlag: process.env.LAB_CLOUD_PROVISIONING === "on" }));

export const PUT = seoRoute("lab-cloud-control-set", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(z.object({ enabled: z.boolean(), reason: z.string().trim().min(3).max(300) }).strict(), ctx.body ?? {});
  return json({ killSwitch: await setKillSwitch(ctx.actor, input.enabled, input.reason) });
});
