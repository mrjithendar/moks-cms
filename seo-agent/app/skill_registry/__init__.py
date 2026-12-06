"""The CrewAI skill registry (D-177, docs/seo/SKILLS.md): versioned SKILL.md packages in app/data/skills/, assigned to
agents by app/data/skill_assignments.yaml, activated and audited at run time, and recorded per crew run.

    package.py      one skill directory → a validated SkillPackage (CrewAI's own SKILL.md parser)
    lock.py         app/data/skills.lock.json: one version = one set of files
    assignments.py  profiles: which crew agents get which skills
    store.py        activation, version history, audit, execution records (the agent's own tables)
    registry.py     SkillRegistry: discovery, validation, registration, activation, the per-run plan, records
    __main__.py     python -m app.skill_registry validate | list | lock
"""

from .assignments import Profile, SkillPin
from .package import REQUIRED_SECTIONS, SKILLS_DIR, TASK_KINDS, Issue, SkillPackage
from .registry import Decision, RunPlan, RunSkills, SkillRegistry, UnknownSkill, install, reset, runtime
from .store import ExecutionRow, MemorySkillStore, PgSkillStore, SkillState

__all__ = [
    "REQUIRED_SECTIONS",
    "SKILLS_DIR",
    "TASK_KINDS",
    "Decision",
    "ExecutionRow",
    "Issue",
    "MemorySkillStore",
    "PgSkillStore",
    "Profile",
    "RunPlan",
    "RunSkills",
    "SkillPackage",
    "SkillPin",
    "SkillRegistry",
    "SkillState",
    "UnknownSkill",
    "install",
    "reset",
    "runtime",
]
