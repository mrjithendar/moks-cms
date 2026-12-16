## Publishing approvals, version integrity, mandatory blockers and transactional audit records (KAN-184, D-383, 2026-12-16)

- Migration 0110 (`src/db/migrations/0110_publication_audit_strict.sql`, rollback in `src/db/rollback/`): the
  publishing record's trigger allows only the erasure of one address at a time; swapping an address is refused.
  `src/lib/privacy/service.ts` names the erased address (`moks.erased_address`).
- `src/lib/editorial/publication.ts`: the quality review's approval is `approvePublication` (source "quality"); the
  critical blockers are read through `gates.critical`; approval, record and audit entry in one transaction; the
  rollback's exemption recorded.
- `src/lib/seo-intel/publish.ts`: approve-later and the agent's approval fail closed on their governance record.
- `src/lib/editorial/settings.ts`, the pause and settings routes: audits in the settings transaction.
  `src/lib/audit.ts`: severities for `editorial.pause`, `editorial.resume`, `editorial.settings.update`.
- `src/lib/metrics.ts`: `moks_editorial_publication_refused_total{path, reason}`.
- Tests: `tests/publishing-approval-integrity.test.ts` (20; 13 fail on master).
- A claim the evidence contradicts (KAN-161, merged) fails `claim_evidence`, a critical blocker, so every path refuses it; a test shows the chain.
- Not done here: G-DUP-3 stays open.
