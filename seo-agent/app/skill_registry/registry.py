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

Agents cannot change their skills: the text comes only from package files in the image (read-only root file system),
is held in frozen objects, is re-hashed against the loaded hash before every run, and must match the hash the lock
file and the version history recorded for its version. Nothing here writes a skill's text, and no crew tool reaches
the registry. CrewAI's `load_skill` tool is never offered (skills arrive activated), and registry refs (@org/name,
downloads from CrewAI's platform) are never used.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from ..crews.skills import MAX_CHARS_PER_AGENT, MAX_PER_AGENT, AgentSkill
from . import assignments as assignments_mod
from . import lock as lock_mod
from .assignments import Profile
from .package import SKILLS_DIR, TASK_KINDS, Issue, SkillPackage, dependency_order, digest, discover
from .store import MAX_ACTOR, MAX_LIST, MAX_REASON, ExecutionRow, MemorySkillStore, Registration, SkillState, SkillStore

log = logging.getLogger("seo_agent.skills")

STATE_TIMEOUT_S = 5.0
RECORD_TIMEOUT_S = 10.0
SYSTEM_ACTOR = "seo-agent"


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
        if not self.profiles:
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
        for p in self.profiles:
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
                if states is None:
                    status[pin.name] = ("skipped", "activation state unavailable")
                    continue
                st = states.get(pin.name)
                if st is not None and not st.active:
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
        return {
            "valid": self.valid,
            "states_available": states is not None,
            "skills": skills,
            "profiles": [p.summary() for p in self.profiles],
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
