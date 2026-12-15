# Skill registry (D-177)

Versioned CrewAI skills that ship with the SEO agent, assigned to agents by a data file, switched on and off at run
time, and recorded per crew run. Code: `seo-agent/app/skill_registry/`. The admin's own skills (D-96, AI room →
Skills, `seo_agent_skills`) are unchanged and run beside these; see "Two kinds of skills" below.

## What a skill is

A directory `seo-agent/app/data/skills/<name>/` in the Agent Skills format that CrewAI 1.15
implements (`crewai.skills`):

```
seo-agent/app/data/skills/fact-checking/
  SKILL.md              frontmatter + instructions (required)
  references/*.md       optional; appended to the instructions under "## Reference: <name>"
```

`SKILL.md` frontmatter (CrewAI's `SkillFrontmatter`; `metadata` values are strings, as the standard allows):

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | lowercase, digits and hyphens; must equal the directory name |
| `description` | yes | what the skill does and when to use it (≤ 1,024 characters) |
| `license`, `compatibility` | no | as in the standard |
| `metadata.version` | yes | semantic version `X.Y.Z`; raise it whenever any file of the skill changes |
| `metadata.task-kinds` | yes | space-separated task kinds the skill is for (list below) |
| `metadata.requires` | no | space-separated skills this one builds on; they load with it and never reach an agent that was not given them |
| `metadata.owner` | no | who maintains it |

The body must have these `##` sections: Purpose, Activation criteria, Required inputs, Execution instructions,
Constraints, Expected output, Error and escalation conditions. Only `SKILL.md` and `references/*.md` are allowed (the
crews have no code execution, so `scripts/` and `assets/` are refused). At most 8,000 characters per skill with its
references, and no `<skill>` tags.

Task kinds: `research`, `fact-check`, `strategy`, `planning`, `writing`, `revision`, `seo`, `internal-linking`,
`image`, `diagram`, `visual-audit`, `quality-review`, `performance-analysis`, `reporting`, and (D-346) `architecture`,
`examples`, `troubleshooting`, which draft_topic_flow adds from the article's writing format.

The skills are in `app/` because the runner image (`seo-agent/Dockerfile`) copies only `app/`; flow runs execute in
their own pods (D-114).

## The twelve skills and who gets them

`seo-agent/app/data/skill_assignments.yaml` binds profiles to crew agents (`<crew>.<agent>` or `<crew>.*`, matched as
D-96 matches skills). The agents are Phase 3's (D-175, `app/agents/`):

| Profile | Agent key | Skills |
|---|---|---|
| Editorial Researcher | `editorial_intelligence.researcher` | content-research, fact-checking |
| Editorial Strategist | `editorial_intelligence.strategist` | content-research, seo-content-optimization |
| Content Writer | `editorial_intelligence.writer` | editorial-writing, technical-accuracy, technical-formats, seo-content-optimization, internal-linking, image-seo |
| SEO Strategist | `editorial_intelligence.seo_strategist` | seo-content-optimization, seo-performance-analysis, internal-linking |
| Visual Auditor | `visual_quality.visual_auditor` | image-seo, technical-diagram-review |
| Content Performance Analyst | `performance_intelligence.performance_analyst` | content-performance-analysis, seo-performance-analysis |
| Editorial Quality Reviewer | `editorial_intelligence.quality_reviewer` | fact-checking, content-quality-review, technical-accuracy, seo-content-optimization |
| Diagram Writer (D-209) | `visual.diagram_writer` | image-seo, technical-diagram-review |

Dependencies: internal-linking requires seo-content-optimization; technical-diagram-review requires image-seo;
content-quality-review requires fact-checking. technical-accuracy (accuracy, research synthesis, evidence-backed
conclusions) and technical-formats (architecture descriptions, practical examples, troubleshooting) came with D-346; with
six registry skills the writer is at the per-agent limit, so an admin skill bound to it may not fit (the run log says
which was left out, `crew_skill_skipped`). The older crews (editorial, optimization, news, report, promotion) get
no registry skills until a profile binds them.

A skill can be pinned in a profile: `fact-checking@1` (any 1.x.y), `@1.2` (1.2.z) or `@1.2.3`. An installed version
outside the pin is not loaded for that profile.

## Versions: the lock file

`seo-agent/app/data/skills.lock.json` records each skill's version and the sha256 of its files. A skill whose files no
longer match the hash recorded for its version is refused (`changed_without_version_bump`), in CI and at run time.
The service also records every (name, version, sha256) it ships in `crew_skill_versions` at start-up; a version first
seen with other files is refused there too (`version_reused`), so one version number always names one text.

Changing a skill:

```
# edit the files, raise metadata.version in SKILL.md, then
cd seo-agent && uv run python -m app.skill_registry lock      # refuses an unbumped or lowered version
uv run python -m app.skill_registry validate                   # every skill, the lock and the assignments
uv run python -m app.skill_registry list
```

`tests/test_skill_registry.py` fails until the lock matches and every skill and assignment is valid.

## Which skills a run gets

Before a crew is built, `run_crew` calls `registry.skills_for_run(web, tags)`. For each profile:

1. **Available:** installed, valid, locked at its version, pin satisfied, not deactivated, files unchanged since they
   were loaded (re-hashed every run).
2. **Dependencies:** a skill whose required skill is not available to the same profile is left out too, with why.
3. **Relevant to the task:** if the run names task kinds (run tags `task:<kind>`), only the skills for those kinds,
   plus what they require. A run without `task:` tags gets every available skill of its agents' profiles, so a caller
   that does not tag never loses skills silently. An unknown kind (`task:draft`) is ignored with a warning
   (`skill_unknown_task_kind`), never taken as "nothing is relevant".

The tags apply to every agent of the crew run, so a run with several agents sends the union of their kinds. Which
kinds load which skills:

| Agent | Skill: the task kinds that load it |
|---|---|
| Editorial Researcher | content-research: `research` `strategy` `planning`; fact-checking: `fact-check` `research` `quality-review` |
| Editorial Strategist | content-research: as above; seo-content-optimization: `seo` `strategy` `planning` `writing` `revision` `quality-review` |
| Content Writer | editorial-writing: `writing` `revision`; technical-accuracy: `writing` `revision` `fact-check` `quality-review`; technical-formats: `architecture` `examples` `troubleshooting`; seo-content-optimization: as above; internal-linking: `internal-linking` `writing` `revision` `seo`; image-seo: `image` `visual-audit` `writing` |
| SEO Strategist | seo-content-optimization, internal-linking: as above; seo-performance-analysis: `performance-analysis` `seo` `reporting` |
| Visual Auditor | image-seo: as above; technical-diagram-review: `diagram` `visual-audit` |
| Content Performance Analyst | content-performance-analysis: `performance-analysis` `reporting` `planning`; seo-performance-analysis: as above |
| Editorial Quality Reviewer | fact-checking, technical-accuracy, seo-content-optimization: as above; content-quality-review: `quality-review` `revision` |
| Diagram Writer | technical-diagram-review (and image-seo, which it requires): its runs are tagged `task:diagram` |

A skill that requires another brings it along (internal-linking → seo-content-optimization, technical-diagram-review
→ image-seo, content-quality-review → fact-checking).

The chosen skills go in front of the admin skills (D-96) and reach each agent through `crews/skills.py select` as
activated CrewAI skills in its cached system prompt (no `load_skill` tool). An admin skill with a registry skill's
name is left out (`crew_skill_shadowed`): CrewAI keeps only the first skill of a name. The per-agent limits (6 skills,
20,000 characters) cover both kinds; the assignments are checked against them when the file is read.

A model call outside CrewAI that renders skills itself does the same: `skills_for_run`, `select`, then `record_run`
(the Visual Auditor's vision call, `app/agents/runner.py` `_vision_attempt`, records every attempt with its result).

## Activation and audit

Every skill is active unless switched off. Switching is at run time, for every agent, on AI & automation → Skills →
the skill (D-183), which calls the agent's internal API (token `SEO_AGENT_TOKEN`):

```
POST /skills/registry/{name}/deactivate   {"actor": "you@example.com", "reason": "…"}
POST /skills/registry/{name}/activate     {"actor": "you@example.com"}
```

A change reaches every pod within 15 seconds (the states cache). If the states cannot be read and were never read by
that process, registry skills are left out of the run (`skill_states_unavailable`) rather than risk using one that was
switched off; after one successful read, the last known states are used.

`crew_skill_audit` keeps, append-only: `registered`, `version_changed`, `activated`, `deactivated`, `assigned`,
`unassigned`, `assignment_reset`, `integrity_failed`, with actor, version and details (the agent and the reason for an
assignment change). The web app's own `audit_log` also records every change made on the Skills page
(`seo.crewai.skill.*`).

## Assignments changed in the admin (D-183)

`skill_assignments.yaml` is the default. An admin can assign a skill to one agent or take it away on the skill's page;
that change is stored in `crew_skill_assignments` (skill, agent_ref, assigned, reason, updated_by, updated_at), audited,
and **wins over the file** (owner's decision, 2026-12-06). Reset to Git default deletes the row: the file decides
again. Changing an agent back to what the file says also deletes the row, so only real differences are stored.

- At run time an agent with a change gets its own profile (`override:<crew>.<agent>`): its file skills, minus those taken
  away, plus those assigned. A `<crew>.*` bind covering it is spelled out agent by agent, so the crew's other agents keep
  theirs.
- A change is refused (422) when it would leave a skill without a skill it requires on that agent, or take the agent
  over `MAX_PER_AGENT` (6) skills or `MAX_CHARS_PER_AGENT` (20,000) characters; and for an agent whose crew the file
  assigns as a whole when that crew is not one of the Phase 3 crews (change the file instead).
- Read like the activation states: never read by the process → registry skills are left out of the run
  (`assignment overrides unavailable`); after one read, the last known changes. A change itself always reads the
  current rows first, never the cache.

## Preview and test runs (D-183)

- **Preview** (`POST /skills/registry/{name}/preview {agent}`): whether the agent gets the skill now and why not (not
  assigned, disabled, a requirement missing, files changed), and the exact `<skill>` block it receives. No model call.
- **Test run** (`skill_test_flow`, app/flows/skill_test.py): runs one agent once, with the skill added for that run only
  (the registry's `FORCED` context variable: the skill and what it requires, even while disabled or unassigned), on an
  input the admin writes, checked against the agent's input model before the run starts (422). Same tier, time limit,
  retries, budget guard, run history, transcripts and execution records as any run. It saves nothing: no assignment, no
  state change, no topic, draft or article; the agent's answer stays in the run's outputs. Only a person in the admin
  starts one (`MANUAL_ONLY`), one at a time per skill (lock target `skill:<name>`). The run reports whether the skill
  really reached the agent (`loaded`).

## Execution record

After every crew run, one `crew_skill_executions` row per agent and skill considered: `loaded` (with the exact version
and sha256), `skipped` (deactivated, not relevant to the run's tasks, a dependency missing, the agent's limit reached,
or an admin skill displaced by a registry skill) or `failed` (not installed, not valid, pinned to another version,
files changed), the reason, and how the run ended. Admin skills are recorded too (version `N`, sha256 of their text).
A record that cannot be written never fails the run (`skill_executions_not_recorded`).

Metric: `seo_crew_skill_executions_total{skill, status}` (`skill` is a registry skill's name or `admin`).

## Internal API

| Endpoint | Returns |
|---|---|
| `GET /skills/registry` | every skill (version, sha256, task kinds, dependencies, valid, active and who changed it, profiles, issues), the profiles, every problem |
| `POST /skills/registry/{name}/activate`, `/deactivate` | the skill's state; `{actor, reason?}`; 404 for an unknown skill |
| `POST /skills/registry/{name}/assign`, `/unassign` | the agent's skills; `{actor, agent, reason?}`; 422 when a requirement or a limit would break |
| `POST /skills/registry/{name}/assignments/{agent}/reset` | the agent's skills after dropping the change; `{actor, reason?}` |
| `POST /skills/registry/{name}/preview` | `{agent}` → assigned, the run decision and reason, the exact text |
| `GET /agents` | the three crews and seven agents, each with its skills (from the file and changed in the admin) |
| `GET /skills/registry/audit?skill=&limit=` | the audit trail, newest first |
| `GET /skills/registry/versions?skill=` | every version seen, with its sha256 |
| `GET /skills/registry/executions?run_id=&skill=&limit=` | the execution record |

## Agents cannot change their skills

- The text comes only from the package files in the image; the pods' root file system is read-only.
- Loaded skills are frozen objects; nothing in the registry writes a skill's text, and no crew tool reaches it.
- Files are re-hashed before every run and must match the loaded hash, the lock file and the version history.
- Skills arrive activated: CrewAI's `load_skill` tool is never offered, and registry refs (`@org/name`, downloads
  from CrewAI's platform) are never used.

## Tables (the agent's own)

Created at start-up by the service, like `seo_agent_settings`; no web app migration. A run pod only reads states and
appends rows.

| Table | Contents |
|---|---|
| `crew_skill_states` | name → active, reason, updated_by, updated_at (no row = active) |
| `crew_skill_versions` | (name, version) → sha256, registered_at |
| `crew_skill_audit` | id, at, actor, action, skill, version, detail |
| `crew_skill_executions` | id, at, run_id, crew, agent, skill, source, version, sha256, status, reason, run_status |
| `crew_skill_assignments` | (skill, agent_ref) → assigned, reason, updated_by, updated_at (D-183; no row = the file decides) |

Rollback: drop the five tables after reverting the code; nothing else reads them. Dropping only
`crew_skill_assignments` returns every agent to `skill_assignments.yaml`.

## Two kinds of skills

| | Registry skills (this file) | Admin skills (D-96) |
|---|---|---|
| Written | in Git, reviewed like code | on AI room → Skills, live |
| Versions | semantic, locked to a hash | an integer that rises on save |
| Assigned | `skill_assignments.yaml`, changed per agent on the skill's page (D-183) | the skill's own agent list and tags |
| Switched off | the skill's page (internal API), audited | the admin page, audited |
| Text edited in the admin | never | yes |
| Exported | already in Git | crewconfig `skills/` |

Both reach agents through the same code and limits.

## Not yet

- Moving the 25 D-96 built-in skills into packages, so built-in skills have one home.
- Retention for `crew_skill_executions` (a few dozen rows per crew run).
