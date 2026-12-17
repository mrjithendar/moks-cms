## Lab cloud sessions scoped to the experiment; destroy gets a delete-only session (D-441, KAN-188 WS4, 2026-12-17)

- `src/lib/lab-cloud/broker.ts`: the experiment session policy names the experiment's own functions and log groups,
  denies untagged creates; `purpose: "cleanup"` issues a delete-only session after a revocation or quarantine
  (`cleanupSessionPolicy`). `src/lib/lab-experiments/lifecycle/lifecycle.ts`: destroy asks for it.
  `src/lib/metrics.ts`: the issued counter takes the cleanup purpose.
- Commands: `npx vitest run tests/lab-cloud-accounts.test.ts tests/lab-experiments-lifecycle.test.ts` (27 passed).
- Open: `lab-infra/v1` still allows `aws_iam_role_policy`, which every session denies (a new policy version is the
  owner's call). Nothing is on in production: `LAB_CLOUD_CREDENTIALS` stays off until the owner connects a sandbox
  account.
