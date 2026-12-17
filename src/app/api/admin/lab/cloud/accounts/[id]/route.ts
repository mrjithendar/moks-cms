import { getAccount, updateAccount } from "@/lib/lab-cloud/accounts";
import { updateAccountInput } from "@/lib/lab-cloud/model";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/cloud/accounts/:id — one cloud sandbox account (KAN-208, D-413).
 * PATCH `{name?, regions?, trustRef?, action?: "enable" | "disable" | "revoke"}`. Enable records the admin as the
 * approver and needs the account in the sandbox registry, an IAM role ARN and a region; a changed role or region list
 * sends an enabled account back to pending. Revoke is final and refuses every new session. Refused (422) with reasons.
 * Admins only; audit-logged.
 */
export const GET = seoRoute<{ id: string }>("lab-cloud-account", {}, async (_req, _ctx, { id }) => json({ account: await getAccount(id) }));

export const PATCH = seoRoute<{ id: string }>("lab-cloud-account-update", { mutating: true, rate: { max: 30, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const patch = parse(updateAccountInput, ctx.body ?? {});
  return json({ account: await updateAccount(ctx.actor, id, patch) });
});
