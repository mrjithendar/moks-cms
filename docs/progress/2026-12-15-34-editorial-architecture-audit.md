## Editorial architecture audit, Phase 01 (docs only, 2026-12-15)

The owner asked for a full audit of the editorial platform before any further change: every flow, crew, agent,
skill, tool, schedule and loop, traced from raw source to published article, with gaps and a prioritized backlog.

- New `docs/engineering/editorial-architecture.md`: system context, state systems, lifecycle sequence, triggers,
  Git versus database schedules, execution model, AI layer, callbacks, observability, a read-only live snapshot.
- New `docs/engineering/editorial-workflow-inventory.md`: all 55 flows with trigger, frequency, input, output,
  agents, skills, tools, dependencies, tables, API calls, failure, retry, resources and up/downstream; web loops;
  scheduled jobs.
- New `docs/engineering/editorial-gap-analysis.md`: findings tagged code, live or unverified; configuration and
  documentation drift; a backlog mapped to phases 02-15.
- No application code, migration, setting or production resource changed. Live data was read with the site MCP's
  read tools only.
- Commands: `npm run docs:check` (passed); the three Mermaid diagrams render with mermaid-cli 11 (passed).
