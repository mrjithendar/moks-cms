## Lab cloud sandbox accounts and workload identity federation (D-413, KAN-208, Phase 29, 2026-12-17)

- New table `lab_cloud_account` with `lab_cloud_session` and `lab_cloud_revocation` (migration 0124, rollback
  `src/db/rollback/0124_lab_cloud_account.down.sql`), Drizzle definitions at the end of `src/db/schema.ts`.
- `src/lib/lab-cloud/`: `model.ts` (records, validation, provider capabilities, registry check), `policy/
  sandbox-registry.json` (versioned, empty), `oidc.ts` (projected token checks with node:crypto), `sts.ts` (adapter
  interface; AWS AssumeRoleWithWebIdentity over plain fetch, not wired; Azure and GCP unsupported), `broker.ts`
  (issuance, connection test, revocation), `accounts.ts` (admin store), `config.ts`, `redact.ts`.
- Admin API `/api/admin/lab/cloud/accounts` (GET, POST), `/accounts/:id` (GET, PATCH enable/disable/revoke),
  `/accounts/:id/test` (POST), `/revocations` (POST). Lab settings page: expandable "Cloud sandbox accounts" section
  (`lab-cloud.tsx`, `LabCloudActions.tsx`).
- Metrics `moks_lab_cloud_accounts`, `moks_lab_cloud_credential_refusals_total`, `moks_lab_cloud_sessions_issued_total`;
  alerts `LabCloudTrustMissing`, `LabCloudIdentityRefused` (new group `jithendar-com-lab-cloud`, combined file
  regenerated with `scripts/build-alerts.py`).
- Tests: `tests/lab-cloud-accounts.test.ts` (migration, admin-only records, registry, tenant separation, permitted /
  expired / wrong-audience / bad-signature / revoked / production / mismatched identity, trust missing and its alert,
  connection test, log capture for credential leaks, AWS adapter parsing, page render).
- Off by default: `LAB_CLOUD_CREDENTIALS` unset, registry empty. Requires manual configuration before any real use
  (D-413 "Not wired"): OIDC issuer and JWKS, IAM identity provider and role in a sandbox account, projected token in
  the web Deployment, the account in the registry, and the owner enabling it.
