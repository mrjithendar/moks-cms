## Skill registry: versioned SKILL.md packages for the CrewAI agents (D-177, 2026-12-06)

- **Why.** The owner's Phase 4 brief (centralized CrewAI skill registry). The owner chose a file registry beside the
  admin's skills (D-96) over extending `seo_agent_skills`.
- **What changed.**
  - `seo-agent/app/skill_registry/`: discovery and validation (CrewAI's SKILL.md parser), the lock file, the
    assignments, the store (`crew_skill_states`, `crew_skill_versions`, `crew_skill_audit`, `crew_skill_executions`, the
    agent's own tables), the per-run plan, the execution record, CLI `python -m app.skill_registry validate|list|lock`.
  - `seo-agent/app/data/skills/`: ten skills (content-research, seo-content-optimization, editorial-writing,
    fact-checking, image-seo, technical-diagram-review, content-quality-review, seo-performance-analysis,
    content-performance-analysis, internal-linking), `skills.lock.json`, `skill_assignments.yaml` (the seven #334 agents).
  - `crews/common.py`: `run_crew` gets skills through `skills_for_run` and records them after the run;
    `crews/skills.py`: `AgentSkill.source` and `sha256`; `agents/runner.py`: the Visual Auditor's vision call gets and
    records its skills the same way (test `test_skills_reach_the_agent_by_its_crew_key_only` now names its admin skills
    apart from the registry's).
  - `main.py`: tables and registration at start-up; `GET /skills/registry`, `POST /skills/registry/{name}/activate|deactivate`,
    `GET /skills/registry/{audit,versions,executions}`. Metric `seo_crew_skill_executions_total`.
  - Docs: `docs/seo/SKILLS.md`, `docs/seo/CREWS.md`, `docs/seo/DECISIONS.md` D-177, `seo-agent/README.md`.
- **Manual steps.** None. The tables appear at the agent's next start. No agent gets a registry skill until a flow runs
  the D-175 agents.
