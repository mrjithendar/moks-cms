## D-413 Lab cloud sandbox accounts and workload identity federation (KAN-208, Phase 29, 2026-12-17)

- **Why.** Phase 29 of the Lab plan (KAN-188): some Lab experiments (a minimal Lambda, for example) need a real
  cloud. The Lab may reuse cloud accounts the owner approved once, but must get short-lived credentials per experiment,
  never a stored key, and only for a verified sandbox account.
- **What existed.** One Lab settings page (`src/app/admin/settings/sections/lab.tsx`: targets, live status, settings),
  admin-only, audited target records (`src/lib/lab-targets`, migration 0119) with opaque credential references that are
  never shown. The Lab itself refuses commands that need cloud credentials (`seo-agent/app/execution/lab_limits.py`
  marks them unverifiable) and emulates clouds (`lab_emulators.py`: moto, fake-gcs). Recipes carry `max_budget_usd`.
- **Gaps.** No record of a cloud account, no identity federation, no way to tell a sandbox from production, no
  connection test, no alert when an account cannot be reached.
- **Decision.**
  1. **Account records** (`lab_cloud_account`, migration 0124): provider (`aws`, `azure`, `gcp`), the account's public
     id (12 digits for AWS), allowed regions, the tenant it serves (`scope`), the trust policy reference (the IAM role
     ARN the broker assumes), status (`pending`, `enabled`, `disabled`, `revoked`), `is_sandbox` (a CHECK keeps it
     true), who approved it and when, and the connection status. No secret is stored or accepted: values that look
     like an access key, a private key, a JWT or `password=` are refused. CHECKs in the database: only an AWS account
     with an approver, an approval time and a role can be enabled; one registration per account (tenants cannot
     share an account). Changing an enabled account's role or regions sends it back to pending. Revoking is final.
  2. **Sandbox registry in Git** (`src/lib/lab-cloud/policy/sandbox-registry.json`, versioned, **empty by default**):
     the approved sandbox accounts with their tenant, and accounts known to be production. An account can be enabled,
     and a session issued, only when the registry lists it as a sandbox for that tenant and not as production. Adding
     an account to the registry is a reviewed pull request after the owner's approval.
  3. **Credential broker** (`src/lib/lab-cloud/broker.ts`), a trusted server-side component of the CMS, separate from
     anything that runs generated code: Lab pods never hold the workload identity token, never call the broker and
     never receive credentials from it; only the apply path of an approved, policy-checked plan (D-414) asks it. It
     refuses, calling nothing, unless: `LAB_CLOUD_CREDENTIALS=on` (default off); the experiment is not revoked; the
     account is AWS, enabled, a sandbox, of the same tenant and allows the region; the registry agrees; the broker's
     federation settings are complete; and its own projected service-account token has the configured issuer,
     audience (`sts.amazonaws.com`) and subject, a valid signature (JWKS, node:crypto, RS256 or ES256) and is not
     expired. It then calls STS `AssumeRoleWithWebIdentity` for at most an hour with a session policy that narrows the
     role to the experiment's region and to roles named `moks-lab-<experiment>-*`. Such a role can be created only with
     the `moks-lab-boundary` permissions boundary (k8s-deployments `terraform/modules/lab-sandbox-aws`), can carry only
     Lambda's basic execution policy and can be passed only to Lambda; inline role policies, new managed policies,
     boundary or trust changes, unauthenticated function URLs, invoke grants to everyone, users, access keys,
     Organizations, account and further role-assumption actions are denied. The identity STS reports (the assumed-role ARN) must be
     the registered account and not a production one; otherwise the credentials are dropped, the account is marked
     `identity_mismatch` or `production_account`, and a critical audit entry and a metric are written. Each issued
     session is recorded in `lab_cloud_session` (experiment, tenant, session name, region, expiry; never credentials).
  4. **Revocation.** Revoking an experiment (`POST /api/admin/lab/cloud/revocations`) or an account refuses every new
     session at once (the broker reads both per request, and again just before it records a session, so a revocation
     that lands while STS answers still wins). Issued AWS sessions cannot be recalled; they expire within the hour, and
     the runbook below adds a deny for sessions issued before the revocation.
  5. **Connection test** (`POST /api/admin/lab/cloud/accounts/:id/test`): the same checks, then a 15-minute session
     whose session policy allows only `sts:GetCallerIdentity`; the account STS reports is compared with the record,
     the outcome stored, the credentials dropped. It provisions nothing and records no session. With the broker off it
     calls nothing and says so.
  6. **Azure and GCP** are modelled (`PROVIDER_CAPABILITIES`) and their adapters answer "unsupported" without a call;
     their accounts can be recorded but never enabled.
  7. **No credential in logs.** Every log field and audit detail of `src/lib/lab-cloud` goes through `redact.ts`
     (credential-like keys, access key ids, JWTs, private keys). A test captures the console during issuance and
     refusals (including an STS error that echoes the token) and finds none of them.
  8. **Admin.** Settings → AI & SEO → Lab gains an expandable "Cloud sandbox accounts" section (no new page or tab):
     accounts, tenant, regions, state, approver, connection status, Test connection, Approve and enable, Disable,
     Revoke, and a form to record an account. Admin-only API under `/api/admin/lab/cloud/accounts`; every change is in
     the audit log (`lab.cloud.*`).
  9. **Metrics and alerts.** `moks_lab_cloud_accounts{connection_status}` (from the database),
     `moks_lab_cloud_credential_refusals_total{reason}` and `moks_lab_cloud_sessions_issued_total{provider,purpose}`.
     Alerts (group `jithendar-com-lab-cloud` in `docs/seo/prometheus-alerts.yml`, handed to the cluster repository):
     `LabCloudTrustMissing` and `LabCloudIdentityRefused`.
- **Not wired (requires manual configuration).** The AWS adapter (`src/lib/lab-cloud/sts.ts`) is implemented with plain
  `fetch` (AssumeRoleWithWebIdentity needs no signing) and tested against a fake; nothing in production calls it while
  `LAB_CLOUD_CREDENTIALS` is off. Turning it on needs, all by the owner: a public OIDC discovery document and JWKS for
  the K3s service-account issuer; the issuer registered as an IAM identity provider in the sandbox account with
  audience `sts.amazonaws.com`; a role whose trust policy accepts only the broker's subject; a projected token volume
  and the issuer's JWKS mounted in the web Deployment (k8s-deployments); the account in the registry; and enabling it
  here. No real account id is in this repository.
- **Rollback.** Disable the account (or revoke the experiment): no new session is issued; sessions already issued expire
  within the hour. Audit history stays; cleanup is authorised separately (D-415). The schema rollback
  (`src/db/rollback/0124_lab_cloud_account.down.sql`) drops the three tables, which also leaves no session issuable.

### Runbook: trust missing

`LabCloudTrustMissing` fires when an account's connection status is `trust_missing` for 15 minutes. Read the account's
row in Settings → AI & SEO → Lab → Cloud sandbox accounts: "broker federation settings missing" names the unset
`LAB_CLOUD_OIDC_*` / `LAB_CLOUD_TOKEN_FILE` variables; an STS code (`AccessDenied`, `InvalidIdentityToken`,
`IDPRejectedClaim`) means the account does not trust the identity. Check, in the sandbox account: the IAM OIDC identity
provider exists for the issuer URL and lists the audience; the role's trust policy allows
`sts:AssumeRoleWithWebIdentity` for that provider with `:sub` equal to `LAB_CLOUD_OIDC_SUBJECT` and `:aud` equal to the
audience; the issuer's discovery document and JWKS are reachable from the internet. Then press Test connection.

### Runbook: identity refused

`LabCloudIdentityRefused` (critical) fires when STS answered for another account than the one registered, or for one
listed as production. The credentials were dropped and no session was recorded. Disable the account, compare the role
ARN with the account id and the registry, and find out why the role resolves to that account before enabling it again.
To cut off sessions issued before a revocation, add to the role's policy a `Deny` on `*` with the condition
`aws:TokenIssueTime` less than the revocation time.
