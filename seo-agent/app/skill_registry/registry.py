"""The skill registry: the packages (package.py), the lock (lock.py), the assignments (assignments.py) and the runtime
state (store.py) together, and the one place that decides which skill versions a crew run's agents get.

Per crew run (`plan`, called by app/crews/common.py run_crew before the agents are built), for each profile:

1. available: installed, valid, locked at its version, pinned version satisfied, not deactivated, files unchanged
   since they were loaded (re-hashed every run);
2. dependencies: a skill whose required skill is not available to the same profile is left out too, with why;
3. relevant: when the run says what it is doing (run tags `task:<kind>`, TASK_KINDS), only the skills whose
   task-kinds include one of them, plus what those require; a run that names no task kinds gets every available
   skill of the profile, so a caller that does not tag never loses skills silently. An unknown kind is ignored with a
   warning (skill_unknown_task_kind), never taken as "nothing is relevant".

The chosen skills become `AgentSkill`s (source "registry") in front of the web app's admin skills (D-96) in
`CrewRun.skills`; `build_agents` → `select` gives each agent the ones bound to it, as activated CrewAI skills in its
system prompt. An admin skill with a registry skill's name is left out (CrewAI keeps only the first skill of a name).
After the run, `rows` + `record` write one crew_skill_executions row per agent and skill: loaded (exact version and
sha256), skipped or failed, with the reason and the run's status.

Assignments an admin changes (D-183, owner 2026-12-06: the database wins over the YAML) are read per run like the
activation states, with the same fail-closed rule: never read → registry skills are left out; else the last known.
An agent with an override gets its own profile (`override:<crew>.<agent>`): its YAML skills, plus the ones assigned to
it, minus the ones taken away; a `<crew>.*` bind that covers it is spelled out agent by agent, so the others keep
theirs. A skill test run (skill_test_flow) adds the skill under test to one agent for that run only (`FORCED`), even
while the skill is deactivated; its files are checked like any other.

Agents cannot change their skills: the text comes only from package files in the image (read-only root file system),
is held in frozen objects, is re-hashed against the loaded hash before every run, and must match the hash the lock
file and the version history recorded for its version. Nothing here writes a skill's text, and no crew tool reaches
the registry. CrewAI's `load_skill` tool is never offered (skills arrive activated), and registry refs (@org/name,
downloads from CrewAI's platform) are never used.
"""

from __future__ import annotations

import asyncio
import contextlib
import contextvars
import hashlib
import logging
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..crews.skills import MAX_CHARS_PER_AGENT, MAX_PER_AGENT, AgentSkill
from . import assignments as assignments_mod
from . import lock as lock_mod
from .assignments import Profile, SkillPin
from .package import SKILLS_DIR, TASK_KINDS, Issue, SkillPackage, dependency_order, digest, discover
from .store import MAX_ACTOR, MAX_LIST, MAX_REASON, AssignmentOverride, ExecutionRow, MemorySkillStore, Registration, SkillState, SkillStore

log = logging.getLogger("seo_agent.skills")

STATE_TIMEOUT_S = 5.0
RECORD_TIMEOUT_S = 10.0
SYSTEM_ACTOR = "seo-agent"

# (agent ref, skill name) pairs a skill test run adds for that run only (app/flows/skill_test.py), activation aside.
FORCED: contextvars.ContextVar[tuple[tuple[str, str], ...]] = contextvars.ContextVar("skill_registry_forced", default=())


class AssignmentError(ValueError):
    """An assignment change the registry refuses (unknown agent, a missing dependency, over a per-agent limit)."""


def catalogue_refs() -> list[str]:
    """Every Phase 3 agent's "<crew>.<agent>" (app/agents/catalogue.py), the agents skills are assigned to."""
    from ..agents import AGENTS

    return sorted(a.ref for a in AGENTS.values())


def crew_refs(crew: str) -> list[str]:
    return [r for r in catalogue_refs() if r.startswith(f"{crew}.")]


class UnknownSkill(KeyError):
    """No skill of that name is installed."""


@dataclass(frozen=True)
class Decision:
    """What one profile gets of one skill in one run."""

    profile: str
    skill: str
    status: str  # loaded | skipped | failed
    reason: str | None
    bind: tuple[str, ...]
    version: str | None = None
    sha256: str | None = None


@dataclass
class RunPlan:
    skills: list[AgentSkill] = field(default_factory=list)
    decisions: list[Decision] = field(default_factory=list)
    tags: frozenset[str] = frozenset()

    def loaded(self) -> list[str]:
        return [s.ref for s in self.skills]


@dataclass
class RunSkills:
    """Every skill one run may hand out: the registry's for this run, then the web app's admin skills (D-96) whose
    names no registry skill takes (`shadowed` lists those that lost). Give `skills` to crews/skills.py `select`."""

    skills: list[AgentSkill]
    plan: RunPlan
    shadowed: list[AgentSkill] = field(default_factory=list)


def _admin_sha(s: AgentSkill) -> str:
    return hashlib.sha256(s.instructions.encode()).hexdigest()


def _binds(bind: Iterable[str], crew: str, agent: str) -> bool:
    keys = set(bind)
    return f"{crew}.{agent}" in keys or f"{crew}.*" in keys


class SkillRegistry:
    def __init__(
        self,
        root: Path = SKILLS_DIR,
        assignments_path: Path = assignments_mod.ASSIGNMENTS_PATH,
        lock_path: Path = lock_mod.LOCK_PATH,
        store: SkillStore | None = None,
    ):
        self.root, self.assignments_path, self.lock_path = root, assignments_path, lock_path
        self.store: SkillStore = store if store is not None else MemorySkillStore()
        self._last_states: dict[str, SkillState] | None = None
        self._last_overrides: dict[tuple[str, str], AssignmentOverride] | None = None
        self._integrity_reported: set[tuple[str, str]] = set()
        self._pending: set[asyncio.Task[None]] = set()
        self.reload()

    # --- discovery, validation ----------------------------------------------------------------------------------------

    def reload(self) -> None:
        """Discover the packages, check them against the lock, load and check the assignments."""
        packages, issues, found = discover(self.root)
        lock, lock_issues = lock_mod.read(self.lock_path)
        issues += lock_issues
        lock_problems = lock_mod.check(packages, found, lock) if not lock_issues else [Issue("not_locked", "no usable lock file", n) for n in packages]
        issues += lock_problems
        for i in lock_problems:
            if i.severity == "error" and i.skill:
                packages.pop(i.skill, None)
        profiles, a_issues = assignments_mod.load(self.assignments_path)
        issues += a_issues + assignments_mod.check(profiles, packages, found, max_skills=MAX_PER_AGENT, max_chars=MAX_CHARS_PER_AGENT)
        self.packages: dict[str, SkillPackage] = packages
        self.found: list[str] = found
        self.profiles: list[Profile] = profiles
        self.issues: list[Issue] = issues
        errors = [i for i in issues if i.severity == "error"]
        if errors:
            log.error(
                f"skill registry: {len(errors)} problem(s), the skills concerned are not loaded: " + "; ".join(f"{i.skill or i.profile or '-'}: {i.code}" for i in errors[:8]),
                extra={"event": "skill_registry_invalid", "issues": [i.as_dict() for i in errors[:50]]},
            )

    @property
    def valid(self) -> bool:
        return not any(i.severity == "error" for i in self.issues)

    def get(self, name: str) -> SkillPackage:
        pkg = self.packages.get(name)
        if pkg is None:
            raise UnknownSkill(name)
        return pkg

    def profiles_for(self, crew: str, agent: str) -> list[Profile]:
        return [p for p in self.profiles if p.binds(crew, agent)]

    def _why_unavailable(self, name: str) -> str:
        if name not in self.found:
            return "not installed"
        first = next((i for i in self.issues if i.skill == name and i.severity == "error" and i.profile is None), None)
        return f"not valid: {first.message}" if first else "not valid"

    def _refuse(self, name: str, issue: Issue) -> None:
        self.packages.pop(name, None)
        self.issues.append(issue)

    # --- registration (versions seen), activation ---------------------------------------------------------------------

    async def register(self, actor: str = SYSTEM_ACTOR) -> list[Registration]:
        """Record every valid package's version and hash (start-up of the service). A version first seen with other
        files means one version number now names two texts: that skill is refused until its version is raised."""
        results = await self.store.register([(p.name, p.version, p.sha256) for p in self.packages.values()], actor)
        for r in results:
            if r.status == "conflict":
                self._refuse(r.name, Issue("version_reused", f"{r.name} {r.version} was registered before with other files; raise its version", r.name))
                log.error(f"skill {r.name} {r.version} refused: its files differ from the ones first registered under that version", extra={"event": "skill_integrity_failed", "skill": r.name, "version": r.version})
                await self.store.add_audit(actor, "integrity_failed", r.name, r.version, {"sha256": r.sha256, "registered_sha256": r.registered_sha256})
            elif r.status == "new":
                log.info(f"skill {r.name} {r.version} registered" + (f" (was {r.previous_version})" if r.previous_version else ""), extra={"event": "skill_registered", "skill": r.name, "version": r.version})
        return results

    async def set_active(self, name: str, active: bool, actor: Any, reason: Any = None) -> SkillState:
        """Activate or deactivate an installed skill for every agent, recorded in the audit trail. A person or the
        future Skills admin does this through the internal API; no crew tool can."""
        if name not in self.found:
            raise UnknownSkill(name)
        who = " ".join(str(actor or "").split())[:MAX_ACTOR]
        if not who:
            raise ValueError("actor is required")
        why = " ".join(str(reason or "").split())[:MAX_REASON] or None
        pkg = self.packages.get(name)
        st = await self.store.set_state(name, active, who, why, pkg.version if pkg else None)
        self._last_states = None
        log.info(f"skill {name} {'activated' if active else 'deactivated'} by {who}" + (f": {why}" if why else ""), extra={"event": "skill_activated" if active else "skill_deactivated", "skill": name, "actor": who})
        return st

    async def _states(self) -> dict[str, SkillState] | None:
        try:
            states = await asyncio.wait_for(self.store.states(), timeout=STATE_TIMEOUT_S)
        except Exception as e:
            log.warning(
                "skill activation states unavailable" + ("; using the last known ones" if self._last_states is not None else "; registry skills are left out of this run"),
                extra={"event": "skill_states_unavailable", "error": type(e).__name__},
            )
            return self._last_states
        self._last_states = states
        return states

    async def _overrides(self) -> dict[tuple[str, str], AssignmentOverride] | None:
        try:
            rows = await asyncio.wait_for(self.store.assignments(), timeout=STATE_TIMEOUT_S)
        except Exception as e:
            log.warning(
                "skill assignment overrides unavailable" + ("; using the last known ones" if self._last_overrides is not None else "; registry skills are left out of this run"),
                extra={"event": "skill_assignments_unavailable", "error": type(e).__name__},
            )
            return self._last_overrides
        self._last_overrides = rows
        return rows

    # --- assignments: the YAML, then an admin's overrides (D-183) ------------------------------------------------------

    def assignable_agents(self) -> list[str]:
        """The agents an admin may assign skills to: every Phase 3 agent, and any agent the YAML names by its key."""
        explicit = {b for p in self.profiles for b in p.bind if not b.endswith(".*")}
        return sorted(set(catalogue_refs()) | explicit)

    def git_pins(self, ref: str) -> list[SkillPin]:
        """The YAML's skills for one agent, in prompt order (every profile that binds it; first listing wins)."""
        crew, _, agent = ref.partition(".")
        out: list[SkillPin] = []
        for p in self.profiles:
            if p.binds(crew, agent):
                out += [pin for pin in p.skills if all(x.name != pin.name for x in out)]
        return out

    def effective_pins(self, ref: str, overrides: dict[tuple[str, str], AssignmentOverride]) -> list[SkillPin]:
        """One agent's skills after the overrides: the YAML's, minus those taken away, plus those assigned."""
        pins = [pin for pin in self.git_pins(ref) if not ((o := overrides.get((pin.name, ref))) is not None and not o.assigned)]
        for (skill, r), o in sorted(overrides.items()):
            if r == ref and o.assigned and all(p.name != skill for p in pins):
                pins.append(SkillPin(skill))
        return pins

    def effective_profiles(self, overrides: dict[tuple[str, str], AssignmentOverride]) -> list[Profile]:
        touched = sorted({r for (_s, r) in overrides})
        if not touched:
            return list(self.profiles)
        out: list[Profile] = []
        for p in self.profiles:
            bind: list[str] = []
            for b in p.bind:
                crew, _, agent = b.partition(".")
                if agent == "*" and any(r.startswith(f"{crew}.") for r in touched) and crew_refs(crew):
                    bind += [r for r in crew_refs(crew) if r not in touched]  # spelled out, so the overridden agent drops out
                elif b not in touched:
                    bind.append(b)
            if bind:
                out.append(Profile(p.key, p.title, tuple(dict.fromkeys(bind)), p.skills))
        for ref in touched:
            pins = self.effective_pins(ref, overrides)
            if pins:
                out.append(Profile(f"override:{ref}", f"{ref} (changed in the admin)", (ref,), tuple(pins)))
        return out

    def _check_agent(self, agent: Any) -> str:
        ref = str(agent or "").strip()
        if ref not in self.assignable_agents():
            raise AssignmentError(f"unknown agent {ref!r}; known: {', '.join(self.assignable_agents())}")
        crew, _, _a = ref.partition(".")
        if any(f"{crew}.*" in p.bind for p in self.profiles) and not crew_refs(crew):
            raise AssignmentError(f"{ref}: its crew is assigned as a whole in skill_assignments.yaml ({crew}.*); change that file instead")
        return ref

    def _check_set(self, ref: str, pins: list[SkillPin]) -> None:
        """A changed skill set for one agent: every dependency present, within the per-agent limits."""
        names = {p.name for p in pins}
        usable = [self.packages[p.name] for p in pins if p.name in self.packages]
        for pkg in usable:
            missing = [d for d in pkg.requires if d not in names]
            if missing:
                raise AssignmentError(f"{pkg.name} requires {', '.join(missing)}, which {ref} would not have: assign it first, or take {pkg.name} away too")
        if len(usable) > MAX_PER_AGENT:
            raise AssignmentError(f"{ref} would have {len(usable)} skills; an agent gets at most {MAX_PER_AGENT}")
        chars = sum(len(u.instructions) for u in usable)
        if chars > MAX_CHARS_PER_AGENT:
            raise AssignmentError(f"{ref} would have {chars:,} characters of skills; an agent gets at most {MAX_CHARS_PER_AGENT:,}")

    async def _current_overrides(self) -> dict[tuple[str, str], AssignmentOverride]:
        rows = await asyncio.wait_for(self.store.assignments(), timeout=STATE_TIMEOUT_S)  # a write needs the real state
        self._last_overrides = rows
        return dict(rows)

    async def set_assignment(self, name: str, agent: Any, assigned: bool, actor: Any, reason: Any = None) -> dict[str, Any]:
        """Assign a skill to one agent, or take it away, over the YAML; audited. Matching the YAML again removes the
        override. Refused (AssignmentError) when it would break a dependency or a per-agent limit."""
        if name not in self.found:
            raise UnknownSkill(name)
        if assigned and name not in self.packages:
            raise AssignmentError(f"{name} is not valid ({self._why_unavailable(name)}), so it cannot be assigned")
        ref = self._check_agent(agent)
        who = " ".join(str(actor or "").split())[:MAX_ACTOR]
        if not who:
            raise ValueError("actor is required")
        why = " ".join(str(reason or "").split())[:MAX_REASON] or None
        overrides = await self._current_overrides()
        in_git = any(p.name == name for p in self.git_pins(ref))
        after = dict(overrides)
        if assigned == in_git:
            after.pop((name, ref), None)
        else:
            after[(name, ref)] = AssignmentOverride(name, ref, assigned)
        self._check_set(ref, self.effective_pins(ref, after))
        pkg = self.packages.get(name)
        version = pkg.version if pkg else None
        if assigned == in_git:  # back to what the YAML says: no override row
            await self.store.clear_assignment(name, ref, who, why, version, action="assigned" if assigned else "unassigned")
        else:
            await self.store.set_assignment(name, ref, assigned, who, why, version)
        self._last_overrides = None
        log.info(
            f"skill {name} {'assigned to' if assigned else 'taken from'} {ref} by {who}" + (f": {why}" if why else ""),
            extra={"event": "skill_assigned" if assigned else "skill_unassigned", "skill": name, "agent": ref, "actor": who},
        )
        return await self.agent_view(ref)

    async def reset_assignment(self, name: str, agent: Any, actor: Any, reason: Any = None) -> dict[str, Any]:
        """Drop an admin's override of one skill for one agent: the YAML decides again. Audited (assignment_reset)."""
        if name not in self.found:
            raise UnknownSkill(name)
        ref = self._check_agent(agent)
        who = " ".join(str(actor or "").split())[:MAX_ACTOR]
        if not who:
            raise ValueError("actor is required")
        why = " ".join(str(reason or "").split())[:MAX_REASON] or None
        overrides = await self._current_overrides()
        if (name, ref) in overrides:
            after = {k: v for k, v in overrides.items() if k != (name, ref)}
            self._check_set(ref, self.effective_pins(ref, after))
            pkg = self.packages.get(name)
            await self.store.clear_assignment(name, ref, who, why, pkg.version if pkg else None)
            self._last_overrides = None
            log.info(f"skill {name} for {ref} reset to skill_assignments.yaml by {who}", extra={"event": "skill_assignment_reset", "skill": name, "agent": ref, "actor": who})
        return await self.agent_view(ref)

    async def agent_view(self, ref: str, overrides: dict[tuple[str, str], AssignmentOverride] | None = None) -> dict[str, Any]:
        """One agent's skills: from the YAML, changed in the admin, and what it gets (before activation and relevance)."""
        if overrides is None:
            overrides = await self._overrides() or {}
        git = [p.name for p in self.git_pins(ref)]
        effective = self.effective_pins(ref, overrides)
        rows = []
        for pin in effective:
            o = overrides.get((pin.name, ref))
            pkg = self.packages.get(pin.name)
            rows.append({"name": pin.name, "source": "override" if o is not None else "git", "version": pkg.version if pkg else None, "chars": len(pkg.instructions) if pkg else 0, **({"override": o.as_dict()} if o else {})})
        removed = [{"name": skill, "override": o.as_dict()} for (skill, r), o in sorted(overrides.items()) if r == ref and not o.assigned]
        return {
            "agent": ref,
            "git": git,
            "skills": rows,
            "removed": removed,
            "chars": sum(r["chars"] for r in rows),
            "limits": {"skills": MAX_PER_AGENT, "chars": MAX_CHARS_PER_AGENT},
        }

    async def preview(self, name: str, agent: Any) -> dict[str, Any]:
        """What one agent would be given of one skill, without a model call: whether it gets it now and why, and the
        exact text that goes into its instructions."""
        if name not in self.found:
            raise UnknownSkill(name)
        ref = self._check_agent(agent)
        pkg = self.packages.get(name)
        plan = await self._plan(frozenset())
        crew, _, key = ref.partition(".")
        decision = next((d for d in plan.decisions if d.skill == name and _binds(d.bind, crew, key)), None)
        view = await self.agent_view(ref)
        from ..crews.skills import SKILLS_RULE

        return {
            "skill": name,
            "agent": ref,
            "valid": pkg is not None,
            "version": pkg.version if pkg else None,
            "assigned": any(s["name"] == name for s in view["skills"]),
            "decision": {"status": decision.status, "reason": decision.reason} if decision else {"status": "not_assigned", "reason": f"{name} is not assigned to {ref}"},
            "rule": SKILLS_RULE,
            "block": f'<skill name="{pkg.name}">\n{pkg.instructions}\n</skill>' if pkg else None,
            "chars": len(pkg.instructions) if pkg else 0,
            "agent_skills": view,
            "issues": [i.as_dict() for i in self.issues if i.skill == name],
        }

    async def preview_admin(self, raw: Any, agent: Any) -> dict[str, Any]:
        """`preview` for one of the web app's admin skills (D-96; KAN-183, D-393): the same answer shape, so the Skills
        page shows one kind of preview. The skill comes in the request (the current text or a stored version the
        admin may roll back to), is parsed exactly as a run parses it (app/crews/skills.py `parse`), and is matched
        against the agent as a run would: its agents (successor refs included), its tags (a tagged skill applies only
        on a run that carries one of them), a registry skill of the same name (which wins), and the agent's registry
        skills beside it. No model call, nothing stored."""
        from ..crews.skills import MAX_PER_AGENT as ADMIN_MAX
        from ..crews.skills import SKILLS_RULE, parse

        ref = str(agent or "").strip()
        crew, _, key = ref.partition(".")
        if not crew or not key:
            raise AssignmentError(f"unknown agent {ref!r}: use <crew>.<agent>")
        parsed = parse([raw] if isinstance(raw, dict) else [])
        if not parsed:
            raise ValueError("the skill is not valid as a run would read it (name, description, instructions and agents are needed; no <skill> tags)")
        s = parsed[0]
        try:
            view: dict[str, Any] | None = await self.agent_view(ref) if ref in self.assignable_agents() else None
        except Exception:  # the registry view is context; the admin skill's own answer does not depend on it
            view = None
        names_agent = s.applies(crew, key, frozenset(s.tags))  # its own tags given: only the agent decides here
        shadowed = s.name in self.found
        if not names_agent:
            decision: dict[str, str | None] = {"status": "not_assigned", "reason": f"{s.name} is not for {ref} (it names {', '.join(s.agents)})"}
        elif shadowed:
            decision = {"status": "skipped", "reason": "a registry skill has the same name and is used instead"}
        elif isinstance(raw, dict) and raw.get("enabled") is False:
            decision = {"status": "skipped", "reason": "the skill is disabled"}
        elif s.tags:
            decision = {"status": "conditional", "reason": f"loaded on runs that carry one of: {', '.join(s.tags)}"}
        else:
            decision = {"status": "loaded", "reason": None}
        return {
            "skill": s.name,
            "agent": ref,
            "source": "admin",
            "valid": True,
            "version": s.version,
            "sha256": _admin_sha(s),
            "assigned": names_agent,
            "decision": decision,
            "rule": SKILLS_RULE,
            "block": f'<skill name="{s.name}">\n{s.instructions}\n</skill>',
            "chars": len(s.instructions),
            "agent_skills": view,
            "limits": {"skills": ADMIN_MAX, "chars": MAX_CHARS_PER_AGENT},
            "issues": [],
        }

    # --- one crew run -------------------------------------------------------------------------------------------------

    async def _verified(self, pkg: SkillPackage) -> bool:
        try:
            ok = digest(pkg.path) == pkg.sha256
        except OSError:
            ok = False
        if not ok and (pkg.name, pkg.sha256) not in self._integrity_reported:
            self._integrity_reported.add((pkg.name, pkg.sha256))
            log.error(f"skill {pkg.name} refused: its files changed after they were loaded", extra={"event": "skill_integrity_failed", "skill": pkg.name, "version": pkg.version})
            with contextlib.suppress(Exception):
                await self.store.add_audit(SYSTEM_ACTOR, "integrity_failed", pkg.name, pkg.version, {"sha256": pkg.sha256, "reason": "files changed after load"})
        return ok

    async def plan(self, tags: Iterable[str] = ()) -> RunPlan:
        """The registry skills for one crew run. Never raises: a run goes on without registry skills rather than fail."""
        tagset = frozenset(tags)
        try:
            return await self._plan(tagset)
        except Exception as e:
            log.warning("skill registry could not plan this run; it runs without registry skills", extra={"event": "skill_plan_failed", "error": f"{type(e).__name__}: {str(e)[:200]}"})
            return RunPlan(tags=tagset)

    async def _plan(self, tags: frozenset[str]) -> RunPlan:
        forced = FORCED.get()
        overrides = await self._overrides() if (self.profiles or forced) else {}
        if overrides is not None and forced:
            overrides = dict(overrides)
            for ref, skill in forced:  # a test run's skill (and what it requires), for this run only
                pkg = self.packages.get(skill)
                for n in [skill, *(pkg.requires if pkg else ())]:
                    overrides[(n, ref)] = AssignmentOverride(n, ref, True, "skill test run", SYSTEM_ACTOR)
        profiles = self.effective_profiles(overrides) if overrides is not None else list(self.profiles)
        forced_in = {f"override:{ref}": {n for r, s in forced if r == ref for n in [s, *(self.packages[s].requires if s in self.packages else ())]} for ref, _s in forced}
        if not profiles:
            return RunPlan(tags=tags)
        asked = {t.split(":", 1)[1] for t in tags if t.startswith("task:")}
        kinds = asked & TASK_KINDS
        if asked - TASK_KINDS:  # a misspelt kind must not narrow the run to nothing: it is ignored, loudly
            log.warning(
                f"unknown task kind(s) {', '.join(sorted(asked - TASK_KINDS))} ignored; known: {', '.join(sorted(TASK_KINDS))}",
                extra={"event": "skill_unknown_task_kind", "kinds": sorted(asked - TASK_KINDS)},
            )
        states = await self._states()
        verified: dict[str, bool] = {}
        decisions: list[Decision] = []
        bound: dict[str, set[str]] = {}
        order: list[str] = []
        for p in profiles:
            status: dict[str, tuple[str, str]] = {}
            usable: dict[str, SkillPackage] = {}
            for pin in p.skills:
                pkg = self.packages.get(pin.name)
                if pkg is None:
                    status[pin.name] = ("failed", self._why_unavailable(pin.name))
                    continue
                if not pin.satisfied_by(pkg.version):
                    status[pin.name] = ("failed", f"pinned to {pin.pin}, installed {pkg.version}")
                    continue
                if states is None or overrides is None:
                    status[pin.name] = ("skipped", "activation state unavailable" if states is None else "assignment overrides unavailable")
                    continue
                st = states.get(pin.name)
                if st is not None and not st.active and pin.name not in forced_in.get(p.key, ()):
                    status[pin.name] = ("skipped", "deactivated" + (f" by {st.updated_by}" if st.updated_by else "") + (f": {st.reason}" if st.reason else ""))
                    continue
                if pin.name not in verified:
                    verified[pin.name] = await self._verified(pkg)
                if not verified[pin.name]:
                    status[pin.name] = ("failed", "its files changed after they were loaded")
                    continue
                usable[pin.name] = pkg
            # A skill whose dependency this profile cannot use goes too (and so, in turn, may its dependents).
            while True:
                bad = [(n, d) for n, pkg in usable.items() for d in pkg.requires if d not in usable]
                if not bad:
                    break
                for n, d in bad:
                    if n in usable:
                        del usable[n]
                        dep_status, dep_reason = status.get(d, ("failed", "not assigned to this profile"))
                        status[n] = (dep_status, f"requires {d}: {dep_reason}")
            relevant = [n for n, pkg in usable.items() if not kinds or pkg.task_kinds & kinds]
            chosen: set[str] = set()
            stack = list(relevant)
            while stack:
                n = stack.pop()
                if n in chosen:
                    continue
                chosen.add(n)
                stack += [d for d in usable[n].requires if d in usable]
            for n in usable:
                if n not in chosen:
                    status[n] = ("skipped", f"not relevant to this run's tasks ({', '.join(sorted(kinds))})")
            for n in dependency_order([pin.name for pin in p.skills if pin.name in chosen], self.packages):
                pkg = usable[n]
                decisions.append(Decision(p.key, n, "loaded", None, p.bind, pkg.version, pkg.sha256))
                bound.setdefault(n, set()).update(p.bind)
                order.append(n)
            for pin in p.skills:
                if pin.name in status:
                    st_, why = status[pin.name]
                    pkg_ = self.packages.get(pin.name)
                    decisions.append(Decision(p.key, pin.name, st_, why, p.bind, pkg_.version if pkg_ else None, pkg_.sha256 if pkg_ else None))
        skills = []
        for n in dependency_order(order, self.packages):
            pkg = self.packages[n]
            skills.append(AgentSkill(pkg.name, pkg.description, pkg.instructions, tuple(sorted(bound[n])), (), pkg.version, source="registry", sha256=pkg.sha256))
        return RunPlan(skills, decisions, tags)

    async def skills_for_run(self, web: Any, tags: Iterable[str] = ()) -> RunSkills:
        """The one way a run gets its skills, crew or single model call alike (run_crew; a vision call that renders
        skills itself does the same, then `record_run`). Never raises."""
        from ..crews import skills as admin

        plan = await self.plan(tags)
        admin_skills = await admin.fetch(web)
        taken = {s.name for s in plan.skills}
        shadowed = [s for s in admin_skills if s.name in taken]
        if shadowed:
            log.warning(
                f"admin skill(s) {', '.join(s.name for s in shadowed)} left out: a registry skill has the same name",
                extra={"event": "crew_skill_shadowed", "skills": [s.name for s in shadowed]},
            )
        return RunSkills([*plan.skills, *(s for s in admin_skills if s.name not in taken)], plan, shadowed)

    async def record_run(self, rs: RunSkills, *, run_id: str | None, crew: str, run_status: str | None, built: Iterable[tuple[str, str]], used: dict[str, list[str]]) -> None:
        """`rows` + `record` for a run that used `skills_for_run`."""
        await self.record(self.rows(rs.plan, run_id=run_id, crew=crew, run_status=run_status, built=built, used=used, skills=rs.skills, shadowed=rs.shadowed))

    def rows(
        self,
        plan: RunPlan | None,
        *,
        run_id: str | None,
        crew: str,
        run_status: str | None,
        built: Iterable[tuple[str, str]],
        used: dict[str, list[str]],
        skills: Iterable[AgentSkill],
        shadowed: Iterable[AgentSkill] = (),
    ) -> list[ExecutionRow]:
        """The execution record of one crew run: for each agent built (its skills crew key and agent key), every
        registry skill its profile was considered for, and every admin skill it got or lost to a registry skill."""
        by_ref = {s.ref: s for s in skills}
        shadowed = list(shadowed)
        out: list[ExecutionRow] = []
        seen: set[tuple[str, str]] = set()
        for skills_crew, agent in built:
            if (skills_crew, agent) in seen:
                continue
            seen.add((skills_crew, agent))
            got = used.get(agent, [])
            done: set[str] = set()
            for d in plan.decisions if plan else []:
                if not _binds(d.bind, skills_crew, agent) or d.skill in done:
                    continue
                done.add(d.skill)
                status, reason = d.status, d.reason
                if status == "loaded" and f"{d.skill}@{d.version}" not in got:
                    status, reason = "skipped", "left out: the agent's skill limit was reached"
                out.append(ExecutionRow(run_id, crew, agent, d.skill, "registry", d.version, d.sha256, status, reason, run_status))
            for ref in got:
                s = by_ref.get(ref)
                if s is None or s.source == "registry":
                    continue
                out.append(ExecutionRow(run_id, crew, agent, s.name, s.source, str(s.version), _admin_sha(s), "loaded", None, run_status))
            for s in shadowed:
                if s.applies(skills_crew, agent, plan.tags if plan else frozenset()):
                    out.append(ExecutionRow(run_id, crew, agent, s.name, s.source, str(s.version), _admin_sha(s), "skipped", "a registry skill has the same name", run_status))
        return out

    async def record(self, rows: list[ExecutionRow]) -> None:
        """Write the execution record. Never raises: a run's result does not depend on its bookkeeping."""
        if not rows:
            return
        from .. import metrics

        for r in rows:
            # Registry skills are a fixed set (the image's files); admin skills are anyone's names: one label for them.
            label = r.skill if r.source == "registry" and r.skill in self.found else "admin"
            metrics.SKILL_EXECUTIONS.labels(skill=label, status=r.status).inc()
        try:
            await asyncio.wait_for(self.store.record(rows), timeout=RECORD_TIMEOUT_S)
        except Exception as e:
            log.warning("skill executions not recorded", extra={"event": "skill_executions_not_recorded", "error": type(e).__name__, "rows": len(rows), "run_id": rows[0].run_id})

    def record_soon(self, rows: list[ExecutionRow]) -> None:
        """`record` without waiting (a cancelled run must not wait on its bookkeeping)."""
        if not rows:
            return
        task = asyncio.get_running_loop().create_task(self.record(rows))
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)

    async def drain(self) -> None:
        """Wait for the records `record_soon` started (tests; shutdown)."""
        while self._pending:
            batch = list(self._pending)
            await asyncio.gather(*batch, return_exceptions=True)
            self._pending.difference_update(batch)  # done tasks' callbacks may not have run yet

    # --- what the internal API shows -----------------------------------------------------------------------------------

    async def overview(self) -> dict[str, Any]:
        states = await self._states()
        skills = []
        for name in self.found:
            pkg = self.packages.get(name)
            st = (states or {}).get(name)
            entry: dict[str, Any] = pkg.summary() if pkg else {"name": name}
            entry["valid"] = pkg is not None
            entry["active"] = st.active if st is not None else (None if states is None else True)
            entry["state"] = st.as_dict() if st is not None else None
            entry["profiles"] = [p.key for p in self.profiles if any(s.name == name for s in p.skills)]
            entry["issues"] = [i.as_dict() for i in self.issues if i.skill == name]
            skills.append(entry)
        overrides = await self._overrides()
        agents = [await self.agent_view(ref, overrides or {}) for ref in self.assignable_agents()]
        for entry in skills:  # per skill, the agents it reaches and where that comes from (D-183)
            entry["agents"] = [
                {"ref": a["agent"], "source": row["source"], "assigned": True}
                for a in agents
                for row in a["skills"]
                if row["name"] == entry["name"]
            ] + [{"ref": a["agent"], "source": "override", "assigned": False} for a in agents for r in a["removed"] if r["name"] == entry["name"]]
        return {
            "valid": self.valid,
            "states_available": states is not None,
            "assignments_available": overrides is not None,
            "skills": skills,
            "profiles": [p.summary() for p in self.profiles],
            "agents": agents,
            "issues": [i.as_dict() for i in self.issues],
        }

    async def audit(self, skill: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        return await self.store.audit(skill, max(1, min(limit, MAX_LIST)))

    async def versions(self, skill: str | None = None) -> list[dict[str, Any]]:
        return await self.store.versions(skill)

    async def executions(self, run_id: str | None = None, skill: str | None = None, limit: int = 100) -> list[dict[str, Any]]:
        return await self.store.executions(run_id, skill, max(1, min(limit, MAX_LIST)))


# --- the process's registry -------------------------------------------------------------------------------------------

_registry: SkillRegistry | None = None


def runtime() -> SkillRegistry:
    """The registry crews use. In memory until `install` gives it the database (app/main.py build_container)."""
    global _registry
    if _registry is None:
        _registry = SkillRegistry()
    return _registry


def install(store: SkillStore) -> SkillRegistry:
    global _registry
    _registry = SkillRegistry(store=store)
    return _registry


def reset() -> None:
    global _registry
    _registry = None
