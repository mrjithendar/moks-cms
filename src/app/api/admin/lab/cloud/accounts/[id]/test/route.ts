import { getAccount } from "@/lib/lab-cloud/accounts";
import { testConnection } from "@/lib/lab-cloud/broker";
import { json, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/lab/cloud/accounts/:id/test — connection test (KAN-208, D-413): reads the identity STS reports for the
 * account's role with a session that may only read its own identity, compares it with the account recorded, stores the
 * outcome and drops the credentials. Provisions nothing. With LAB_CLOUD_CREDENTIALS off it calls nothing and says so.
 * Admins only; audit-logged (lab.cloud.account.test).
 */
export const POST = seoRoute<{ id: string }>("lab-cloud-account-test", { mutating: true, rate: { max: 10, windowSeconds: 600 } }, async (_req, ctx, { id }) => {
  const result = await testConnection(ctx.actor, id);
  return json({ result, account: await getAccount(id) });
});
