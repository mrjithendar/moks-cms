## Every topic and article gets one content decision with a reason (D-386, KAN-163, 2026-12-16)

- One vocabulary (create, update, merge, expand, refresh, retire) decided by fixed rules in `src/lib/editorial/decision.ts`,
  mapped from the five existing ones (validation outcome, topic outcome, Results suggestion, maintenance status,
  ranking strategy). Topics are decided at validation; published articles by the daily maintenance scan.
- Calendar → item details: "Content decision" with the reason, the numbers and Propose / Confirm / Dismiss. Merge and
  retire are proposals an admin confirms; nothing is unpublished or redirected automatically. A decayed article with
  backlinks (or unknown backlinks) is refreshed, never retired.
- Migration 0112 (additive, rollback in `src/db/rollback/`), metrics `moks_editorial_content_decision_total` and
  `moks_editorial_content_decision_proposals_total`, MCP `list_calendar` returns the decision.
