## D-372 Topic discovery changes the owner chose, applied by migration 0109 (Phase 04, 2026-12-16)

- **Why.** The Phase 04 production readiness review (docs/engineering/topic-discovery-yield.md, #579) left eight
  owner decisions. On 2026-12-15 the owner chose every recommendation ("Do all the recommended stuff") and on
  2026-12-16 asked for Phase 04 to be worked on so the changes do not wait on clicks through admin. The tools this
  work runs with can only read settings, so the changes go through a reviewed migration, as D-324 did for the fonts.
- **What changed.** `src/db/migrations/0109_discovery_owner_choices.sql`:
  1. Content sources: Istio news, Prometheus blog, Argo project blog and the PyPI release feeds for langchain,
     crewai, mcp and litellm are added if missing and switched on; the GitHub API sources for istio, prometheus,
     argo-cd, langchain, crewAI and the MCP Python SDK are switched off. Kubernetes, Terraform, Kong, Grafana and the
     MCP TypeScript SDK stay as they are.
  2. DataForSEO seed keywords: "devops" and "aws updates" become "mcp server", "ai agent framework", "kubernetes
     security" and "llm inference kubernetes"; a new `seedRefreshId`, as a save from the settings page would set.
     Still one keyword-ideas request a day (about $0.0116 at most, D-178 estimate).
  3. X discovery: two searches (MCP & AI Agents, Kubernetes & EKS, the same queries as those spike topics) and the X
     interval 1440 minutes. Trend locations stay empty and spike topics are not reused.
  4. X topic spikes: Python & FastAPI Tooling, Platform Engineering, GitHub Actions & CI/CD and Terraform & OpenTofu
     removed (14 to 10). With 10 daily counts and 2 searches of 2 requests once a day, X uses about 434 requests a
     month, under the 500 cap (Inferred: one count request per topic per run, two per search per run).
- **Safety.** It applies only where the seed keywords are still exactly the seven reviewed; the first statement then
  writes a gate row to `audit_log` (`migration.0109.discovery_owner_choices`) with the values before, and every
  other statement needs that row. Each step also checks that its value is still the reviewed one, so an edit made by
  hand since is kept. A fresh database or another site is not touched. Topic discovery stays switched on or off as it
  is (the owner stopped `find_content_topics_flow` and decides when it runs again); no cap, budget or threshold moves.
- **Rollback.** `src/db/rollback/0109_discovery_owner_choices.down.sql` (manual) restores the discovery settings, the
  spike topics and each source's on/off state from the gate row and marks the added feeds deleted.
- **Tests.** `tests/migration-0109.test.ts`: applied once with the expected values, a second run changes nothing,
  another site's seeds leave everything alone, hand edits are kept, and the rollback restores the values before.
