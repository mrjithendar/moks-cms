## How we tested this: no cluster names, the true environment, checked results (2026-12-16)

Fixes from the Phase 15 review of phases 08 to 14 (D-349 addendum).

- **Problem.** The reader section could show the real cluster's node and pod names, IP addresses and internal host
  names from `k3s-ro` examples; it always said the examples ran on isolated test systems; and it believed any stored
  "passed" (records are stored as sent, with no check of collector or checksum). An edited multi-line block also kept
  its old pass, because only the command's first line was matched.
- **Change.**
  - Second redaction pass (`publicText`) and the lab's `sanitize` now remove internal host names, AWS-style node names,
    IPv4 (not loopback) and IPv6 addresses, Deployment pod names and lower-case `password=` style values. Commands are
    kept as the article shows them.
  - `k3s-ro` examples show no output on the page; their environment reads "Read-only access to a live Kubernetes
    cluster", and the limitation line says what ran where.
  - `verifyRecord` recomputes the lab's checksum and requires a trusted collector before a pass, an environment or a
    tool version is shown. A shared Python-built fixture checks both sides hash alike.
  - `commandInBody` (reverify.ts) matches the whole command; the page and the weekly re-verification use it.
  - `classify` no longer turns a flow class of `passed` into a pass.
- **Tests.** `tests/verification-summary.test.tsx` (leak probe, live and mixed environments, five ways a record can fail
  its check, the shared fixture, edited multi-line block), `tests/editorial-reverify.test.ts` (edited block not
  re-run), `seo-agent/tests/test_verification_records.py` (new redactions, commands kept, `classify`, fixture rebuilt).
- **Migration.** None. **Rollback.** Revert the commit.
