import { createAccount, listAccounts } from "@/lib/lab-cloud/accounts";
import { brokerConfig, federationGaps } from "@/lib/lab-cloud/config";
import { createAccountInput, PROVIDER_CAPABILITIES, SANDBOX_REGISTRY } from "@/lib/lab-cloud/model";
import { json, parse, seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/**
 * GET /api/admin/lab/cloud/accounts — the Lab's cloud sandbox accounts (KAN-208, D-413), the providers' capabilities,
 * the sandbox registry's version and whether the broker is on and has its federation settings (names only, never a
 * value). POST records an account, pending: `{name, provider, accountRef, regions, scope, trustRef?}`. No secret is
 * accepted. Admins only; audit-logged (lab.cloud.account.*).
 */
export const GET = seoRoute("lab-cloud-accounts", {}, async () => {
  const c = brokerConfig();
  return json({
    accounts: await listAccounts(),
    providers: PROVIDER_CAPABILITIES,
    registry: { version: SANDBOX_REGISTRY.version, sandbox: SANDBOX_REGISTRY.sandbox.length, production: SANDBOX_REGISTRY.production.length },
    broker: { enabled: c.enabled, audience: c.audience, missing: federationGaps(c), sessionSeconds: c.sessionSeconds },
  });
});

export const POST = seoRoute("lab-cloud-accounts-create", { mutating: true, rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const input = parse(createAccountInput, ctx.body ?? {});
  return json({ account: await createAccount(ctx.actor, input) }, 201);
});
