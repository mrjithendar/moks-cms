## D-177 A skill registry of versioned SKILL.md packages beside the admin's skills (Phase 4, 2026-12-06)

- **Why.** The owner's Phase 4 brief: a reusable skill registry for the CrewAI agents, with ten skills, each a SKILL.md
  with fixed sections, assigned to the seven Phase 3 agents (PR #334), with discovery, registration, loading,
  validation, versioning, activation, dependencies, execution metadata, audit history and missing/invalid detection;
  assignments configurable without changing agent code; only the skills relevant to the task; the exact version per
  execution; agents unable to change their own skills; no admin UI yet; no crew per skill.
- **Beside D-96, not inside it (owner's choice, 2026-12-06).** The Phase 1 assessment recommended extending
  `seo_agent_skills` instead (one store). Asked, the owner chose the file registry: the shipped skills are
  code-reviewed, semantically versioned packages; the admin's own skills stay live-editable in the admin. This is the
  split D-96 already had (defaults in code, admin skills in the table). Both go through the same injection
  (`crews/skills.py select`, activated CrewAI skills in the cached system prompt) and the same per-agent limits. Next
  step for one home for built-ins: move the 25 D-96 defaults into packages.
- **CrewAI's own API.** crewai 1.15.41 implements the Agent Skills standard (`crewai.skills`): the registry parses with
  `load_skill_metadata` / `load_skill_resources` and `SkillFrontmatter`, and hands agents `Skill` objects at
  INSTRUCTIONS level through `Agent(skills=…)`. Our fields go in `metadata` (`version`, `task-kinds`, `requires`,
  `owner`), as the standard allows. Not used, for the D-96 reasons: progressive disclosure (`load_skill` tool outside
  the allowlist, the model may skip a skill) and registry refs (downloads at run time).
- **Packages in `seo-agent/app/data/skills/`.** The runner image copies only `app/`, and flow runs execute in their own
  pods (D-114). References (`references/*.md`) are appended to the instructions: the agents have no file tool.
  `scripts/` and `assets/` are refused (no code execution, D-57).
- **A version means one text.** `skills.lock.json` holds each skill's version and the sha256 of its files; a mismatch
  refuses the skill in CI and at run time, and the lock command refuses a changed skill whose version was not raised.
  The service also records every (name, version, sha256) it ships (`crew_skill_versions`): a version first seen with
  other files is refused. Files are re-hashed before every run (tampering after load is refused and audited).
- **One way to get skills.** `SkillRegistry.skills_for_run` (registry plan + admin skills, shadowing) is what
  `run_crew` and the Visual Auditor's vision call (`agents/runner.py`, D-175) use; both record with the same rows.
- **Assignments are data.** `skill_assignments.yaml`: profiles (one per agent job) bound to `<crew>.<agent>` keys,
  with skills in order and optional version pins. A profile's skill must have its dependencies in the same profile, so
  a dependency never reaches an agent that was not given it. The file is checked against the per-agent limits when
  read. Only #334's agents are bound; the older crews keep only admin skills until bound.
- **Relevant to the task.** Run tags `task:<kind>` narrow each profile to the skills for those kinds plus what they
  require. No `task:` tag means every assigned skill: a caller that does not tag never loses skills silently. An
  unknown kind is ignored with a warning, for the same reason (three later phases first guessed kind names).
- **Activation is runtime state, not a file edit.** `crew_skill_states` (no row = active), switched through the
  agent's internal API with an actor and reason, audited in `crew_skill_audit`. Unreadable states in a process that
  never read them: registry skills are left out of the run (a switched-off skill must not come back during a database
  hiccup); after one read, the last known states are used.
- **The agent's own tables, no web migration.** Created at start-up by the service like `seo_agent_settings`; the web
  app does not read them yet, and the future admin page will go through the internal API, as Admin settings does.
- **Execution record.** One `crew_skill_executions` row per crew run × agent × skill considered (loaded with version
  and sha256, skipped, failed, with the reason and the run's status); admin skills too. Written after the run; a
  cancelled run writes it in the background; a failed write never fails the run.
- **Not now.** The admin page; moving the D-96 defaults; retention for the execution rows.
