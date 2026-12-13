## Editorial admin: workflows board, agents, registry skills in the admin (D-183, 2026-12-06)

- **Why.** The owner's Phase 10 brief, the part that needs only Phases 2–4. Calendar lifecycle columns, the Quality page
  and SEO & performance follow once Phases 5–9 merge.
- **What changed.**
  - Migration `0080_agent_executions.sql` (+ rollback): `seo_agent_executions`, one row per agent execution.
  - seo-agent `agents/executions.py` (new; `run_agent` records every execution, never failing it), `agents/describe.py`
    (new; `GET /agents`), `skill_registry/{store,registry}.py` (`crew_skill_assignments`: admin changes win over
    `skill_assignments.yaml`, reset, preview, `FORCED` for test runs), `flows/skill_test.py` (new `skill_test_flow`,
    admin-only), `main.py` (assign/unassign/preview/reset routes, `GET /agents`), `scripts/db-role.sql` (INSERT on the
    new table).
  - Web: `/admin/crewai/workflows` (`lib/editorial/workflows.ts`, `WorkflowActions`), `/admin/crewai/agents` and
    `/admin/crewai/agents/[ref]` (`lib/editorial/agents.ts`), the Skills page's versioned skills and
    `/admin/automation/skills/registry/[name]` (`SkillRegistryControls`), `POST/GET /api/admin/crewai/skills/{name}`,
    the run page's skill test result; Retry on failed, timed-out and cancelled runs (`/api/admin/crewai/runs/{id}`);
    console tabs Workflows and Agents; menu entries; user guide entries.
  - Tests: `tests/editorial-admin.test.ts`; the 401/403 sweep now covers `/api/admin/editorial` and `/api/admin/crewai`;
    seo-agent `tests/test_agent_admin.py` (with PostgreSQL: migration 0080 and its rollback, the assignment store).
  - Docs: `docs/seo/SKILLS.md` (assignments changed in the admin, preview and test runs), D-183.
- **Manual steps.** None: migration 0080 runs at the web app's start; the agent's new table appears at its next start;
  the self-managed role needs `scripts/db-role.sql` re-applied for the INSERT grant (otherwise executions are not
  recorded and the agent logs `agent_execution_not_recorded`).
