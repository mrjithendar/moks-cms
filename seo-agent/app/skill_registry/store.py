"""Where the registry keeps what changes at run time: activation, the versions it has seen, the audit trail and which
skill versions each crew run used. Never the skills' text: that comes only from the package files in the image.

The agent's own tables, created at start-up by the service (like seo_agent_settings, app/admin_settings/store.py; no
web app migration). A run pod only reads and appends.

    crew_skill_states      name → active (no row: active), who changed it, when and why
    crew_skill_versions    (name, version) → sha256, first seen: the version history, and the guard that one version
                           always means the same files
    crew_skill_audit       append-only: registered, version_changed, activated, deactivated, integrity_failed
    crew_skill_executions  one row per crew run × agent × skill: loaded (with version and sha256), skipped or failed,
                           why, and how the run ended
    crew_skill_assignments (skill, agent) → assigned or not: an admin's change to skill_assignments.yaml for one
                           agent (D-183). No row: the YAML decides. A row wins over the YAML (owner, 2026-12-06)
"""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Protocol

log = logging.getLogger("seo_agent.skills")

DDL = (
    """create table if not exists crew_skill_states (
  name text primary key,
  active boolean not null,
  reason text,
  updated_by text not null,
  updated_at timestamptz not null default now()
)""",
    """create table if not exists crew_skill_versions (
  name text not null,
  version text not null,
  sha256 text not null,
  registered_at timestamptz not null default now(),
  primary key (name, version)
)""",
    """create table if not exists crew_skill_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor text not null,
  action text not null,
  skill text not null,
  version text,
  detail jsonb not null default '{}'::jsonb
)""",
    "create index if not exists crew_skill_audit_skill_at on crew_skill_audit (skill, at desc)",
    """create table if not exists crew_skill_executions (
  id bigserial primary key,
  at timestamptz not null default now(),
  run_id text,
  crew text not null,
  agent text not null,
  skill text not null,
  source text not null,
  version text,
  sha256 text,
  status text not null,
  reason text,
  run_status text
)""",
    "create index if not exists crew_skill_executions_run on crew_skill_executions (run_id)",
    "create index if not exists crew_skill_executions_skill_at on crew_skill_executions (skill, at desc)",
    """create table if not exists crew_skill_assignments (
  skill text not null,
  agent_ref text not null,
  assigned boolean not null,
  reason text,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  primary key (skill, agent_ref)
)""",
)
MAX_ACTOR = 200
MAX_REASON = 500
MAX_LIST = 500


@dataclass(frozen=True)
class SkillState:
    active: bool
    reason: str | None = None
    updated_by: str | None = None
    updated_at: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"active": self.active, "reason": self.reason, "updated_by": self.updated_by, "updated_at": self.updated_at}


@dataclass(frozen=True)
class AssignmentOverride:
    """An admin's assignment of one skill to one agent ("<crew>.<agent>"), over the YAML: `assigned` True adds the
    skill to that agent, False takes it away."""

    skill: str
    agent_ref: str
    assigned: bool
    reason: str | None = None
    updated_by: str | None = None
    updated_at: str | None = None

    def as_dict(self) -> dict[str, Any]:
        return {"skill": self.skill, "agent": self.agent_ref, "assigned": self.assigned, "reason": self.reason, "updated_by": self.updated_by, "updated_at": self.updated_at}


@dataclass(frozen=True)
class Registration:
    """What registering one (name, version, sha256) found: `new` (first time this version is seen), `known` (seen,
    same files) or `conflict` (seen with other files: the version was reused for different text)."""

    name: str
    version: str
    sha256: str
    status: str
    registered_sha256: str | None = None
    previous_version: str | None = None


@dataclass(frozen=True)
class ExecutionRow:
    run_id: str | None
    crew: str
    agent: str
    skill: str
    source: str  # registry | admin
    version: str | None
    sha256: str | None
    status: str  # loaded | skipped | failed
    reason: str | None
    run_status: str | None


def _iso(v: Any) -> str | None:
    return v.isoformat() if isinstance(v, datetime) else (str(v) if v is not None else None)


class SkillStore(Protocol):
    async def ensure_schema(self) -> None: ...
    async def states(self) -> dict[str, SkillState]: ...
    async def set_state(self, name: str, active: bool, actor: str, reason: str | None, version: str | None) -> SkillState: ...
    async def register(self, items: list[tuple[str, str, str]], actor: str) -> list[Registration]: ...
    async def add_audit(self, actor: str, action: str, skill: str, version: str | None, detail: dict[str, Any]) -> None: ...
    async def audit(self, skill: str | None, limit: int) -> list[dict[str, Any]]: ...
    async def versions(self, skill: str | None) -> list[dict[str, Any]]: ...
    async def record(self, rows: list[ExecutionRow]) -> None: ...
    async def executions(self, run_id: str | None, skill: str | None, limit: int) -> list[dict[str, Any]]: ...
    async def assignments(self) -> dict[tuple[str, str], AssignmentOverride]: ...
    async def set_assignment(self, skill: str, agent_ref: str, assigned: bool, actor: str, reason: str | None, version: str | None) -> AssignmentOverride: ...
    async def clear_assignment(self, skill: str, agent_ref: str, actor: str, reason: str | None, version: str | None, action: str = "assignment_reset") -> bool: ...


@dataclass
class MemorySkillStore:
    """The same behaviour in memory (tests, and a process with no database). `fail` makes every call raise it."""

    state_rows: dict[str, SkillState] = field(default_factory=dict)
    version_rows: dict[tuple[str, str], dict[str, Any]] = field(default_factory=dict)
    audit_rows: list[dict[str, Any]] = field(default_factory=list)
    execution_rows: list[dict[str, Any]] = field(default_factory=list)
    assignment_rows: dict[tuple[str, str], AssignmentOverride] = field(default_factory=dict)
    fail: Exception | None = None

    def _check(self) -> None:
        if self.fail is not None:
            raise self.fail

    def _now(self) -> str:
        return datetime.now(UTC).isoformat()

    async def ensure_schema(self) -> None:
        self._check()

    async def states(self) -> dict[str, SkillState]:
        self._check()
        return dict(self.state_rows)

    async def set_state(self, name: str, active: bool, actor: str, reason: str | None, version: str | None) -> SkillState:
        self._check()
        st = SkillState(active, reason, actor, self._now())
        self.state_rows[name] = st
        await self.add_audit(actor, "activated" if active else "deactivated", name, version, {"reason": reason} if reason else {})
        return st

    async def register(self, items: list[tuple[str, str, str]], actor: str) -> list[Registration]:
        self._check()
        out: list[Registration] = []
        for name, version, sha in items:
            row = self.version_rows.get((name, version))
            if row is not None:
                out.append(Registration(name, version, sha, "known" if row["sha256"] == sha else "conflict", row["sha256"]))
                continue
            prev = [v for (n, v), r in sorted(self.version_rows.items(), key=lambda kv: kv[1]["registered_at"]) if n == name]
            self.version_rows[(name, version)] = {"name": name, "version": version, "sha256": sha, "registered_at": self._now()}
            previous = prev[-1] if prev else None
            await self.add_audit(actor, "version_changed" if previous else "registered", name, version, {"sha256": sha, **({"previous_version": previous} if previous else {})})
            out.append(Registration(name, version, sha, "new", previous_version=previous))
        return out

    async def add_audit(self, actor: str, action: str, skill: str, version: str | None, detail: dict[str, Any]) -> None:
        self._check()
        self.audit_rows.append({"id": len(self.audit_rows) + 1, "at": self._now(), "actor": actor, "action": action, "skill": skill, "version": version, "detail": dict(detail)})

    async def audit(self, skill: str | None, limit: int) -> list[dict[str, Any]]:
        self._check()
        rows = [r for r in self.audit_rows if skill is None or r["skill"] == skill]
        return [dict(r) for r in reversed(rows)][:limit]

    async def versions(self, skill: str | None) -> list[dict[str, Any]]:
        self._check()
        return [dict(r) for r in sorted(self.version_rows.values(), key=lambda r: (r["name"], r["registered_at"])) if skill is None or r["name"] == skill]

    async def record(self, rows: list[ExecutionRow]) -> None:
        self._check()
        for r in rows:
            self.execution_rows.append({"id": len(self.execution_rows) + 1, "at": self._now(), **r.__dict__})

    async def executions(self, run_id: str | None, skill: str | None, limit: int) -> list[dict[str, Any]]:
        self._check()
        rows = [r for r in self.execution_rows if (run_id is None or r["run_id"] == run_id) and (skill is None or r["skill"] == skill)]
        return [dict(r) for r in reversed(rows)][:limit]


    async def assignments(self) -> dict[tuple[str, str], AssignmentOverride]:
        self._check()
        return dict(self.assignment_rows)

    async def set_assignment(self, skill: str, agent_ref: str, assigned: bool, actor: str, reason: str | None, version: str | None) -> AssignmentOverride:
        self._check()
        row = AssignmentOverride(skill, agent_ref, assigned, reason, actor, self._now())
        self.assignment_rows[(skill, agent_ref)] = row
        await self.add_audit(actor, "assigned" if assigned else "unassigned", skill, version, {"agent": agent_ref, **({"reason": reason} if reason else {})})
        return row

    async def clear_assignment(self, skill: str, agent_ref: str, actor: str, reason: str | None, version: str | None, action: str = "assignment_reset") -> bool:
        self._check()
        had = self.assignment_rows.pop((skill, agent_ref), None) is not None
        if had:
            await self.add_audit(actor, action, skill, version, {"agent": agent_ref, "reset_to_git": True, **({"reason": reason} if reason else {})})
        return had


class PgSkillStore:
    """Postgres, through the agent's async pool (rows as dicts). States are cached for `ttl_s`: a crew run reads them
    once, and a deactivation reaches every pod within that time."""

    def __init__(self, pool: Any, ttl_s: float = 15.0):
        self.pool, self.ttl = pool, ttl_s
        self._states: dict[str, SkillState] | None = None
        self._at = 0.0
        self._assignments: dict[tuple[str, str], AssignmentOverride] | None = None
        self._assignments_at = 0.0

    async def ensure_schema(self) -> None:
        async with self.pool.connection() as c, c.transaction():
            for stmt in DDL:
                await c.execute(stmt)

    async def states(self) -> dict[str, SkillState]:
        now = time.monotonic()
        if self._states is not None and now - self._at < self.ttl:
            return dict(self._states)
        async with self.pool.connection() as c:
            cur = await c.execute("select name, active, reason, updated_by, updated_at from crew_skill_states")
            self._states = {r["name"]: SkillState(bool(r["active"]), r["reason"], r["updated_by"], _iso(r["updated_at"])) for r in await cur.fetchall()}
        self._at = now
        return dict(self._states)

    async def set_state(self, name: str, active: bool, actor: str, reason: str | None, version: str | None) -> SkillState:
        from psycopg.types.json import Jsonb

        async with self.pool.connection() as c, c.transaction():
            cur = await c.execute(
                "insert into crew_skill_states (name, active, reason, updated_by) values (%s, %s, %s, %s) "
                "on conflict (name) do update set active = excluded.active, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now() "
                "returning updated_at",
                (name, active, reason, actor),
            )
            row = await cur.fetchone()
            await c.execute(
                "insert into crew_skill_audit (actor, action, skill, version, detail) values (%s, %s, %s, %s, %s)",
                (actor, "activated" if active else "deactivated", name, version, Jsonb({"reason": reason} if reason else {})),
            )
        self._states = None  # this pod sees its own change at once
        return SkillState(active, reason, actor, _iso(row["updated_at"]) if row else None)

    async def register(self, items: list[tuple[str, str, str]], actor: str) -> list[Registration]:
        from psycopg.types.json import Jsonb

        out: list[Registration] = []
        async with self.pool.connection() as c:
            for name, version, sha in items:
                async with c.transaction():
                    cur = await c.execute(
                        "insert into crew_skill_versions (name, version, sha256) values (%s, %s, %s) on conflict (name, version) do nothing returning name",
                        (name, version, sha),
                    )
                    if await cur.fetchone() is None:
                        cur = await c.execute("select sha256 from crew_skill_versions where name = %s and version = %s", (name, version))
                        row = await cur.fetchone()
                        known = row["sha256"] if row else sha
                        out.append(Registration(name, version, sha, "known" if known == sha else "conflict", known))
                        continue
                    cur = await c.execute(
                        "select version from crew_skill_versions where name = %s and version <> %s order by registered_at desc limit 1",
                        (name, version),
                    )
                    prev = await cur.fetchone()
                    previous = prev["version"] if prev else None
                    await c.execute(
                        "insert into crew_skill_audit (actor, action, skill, version, detail) values (%s, %s, %s, %s, %s)",
                        (actor, "version_changed" if previous else "registered", name, version, Jsonb({"sha256": sha, **({"previous_version": previous} if previous else {})})),
                    )
                    out.append(Registration(name, version, sha, "new", previous_version=previous))
        return out

    async def add_audit(self, actor: str, action: str, skill: str, version: str | None, detail: dict[str, Any]) -> None:
        from psycopg.types.json import Jsonb

        async with self.pool.connection() as c:
            await c.execute("insert into crew_skill_audit (actor, action, skill, version, detail) values (%s, %s, %s, %s, %s)", (actor, action, skill, version, Jsonb(detail)))

    async def audit(self, skill: str | None, limit: int) -> list[dict[str, Any]]:
        async with self.pool.connection() as c:
            cur = await c.execute(
                "select id, at, actor, action, skill, version, detail from crew_skill_audit where (%s::text is null or skill = %s) order by id desc limit %s",
                (skill, skill, limit),
            )
            return [{**r, "at": _iso(r["at"])} for r in await cur.fetchall()]

    async def versions(self, skill: str | None) -> list[dict[str, Any]]:
        async with self.pool.connection() as c:
            cur = await c.execute(
                "select name, version, sha256, registered_at from crew_skill_versions where (%s::text is null or name = %s) order by name, registered_at",
                (skill, skill),
            )
            return [{**r, "registered_at": _iso(r["registered_at"])} for r in await cur.fetchall()]

    async def record(self, rows: list[ExecutionRow]) -> None:
        if not rows:
            return
        async with self.pool.connection() as c, c.cursor() as cur:
            await cur.executemany(
                "insert into crew_skill_executions (run_id, crew, agent, skill, source, version, sha256, status, reason, run_status) "
                "values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                [(r.run_id, r.crew, r.agent, r.skill, r.source, r.version, r.sha256, r.status, r.reason, r.run_status) for r in rows],
            )

    async def executions(self, run_id: str | None, skill: str | None, limit: int) -> list[dict[str, Any]]:
        async with self.pool.connection() as c:
            cur = await c.execute(
                "select id, at, run_id, crew, agent, skill, source, version, sha256, status, reason, run_status from crew_skill_executions "
                "where (%s::text is null or run_id = %s) and (%s::text is null or skill = %s) order by id desc limit %s",
                (run_id, run_id, skill, skill, limit),
            )
            return [{**r, "at": _iso(r["at"])} for r in await cur.fetchall()]

    async def assignments(self) -> dict[tuple[str, str], AssignmentOverride]:
        now = time.monotonic()
        if self._assignments is not None and now - self._assignments_at < self.ttl:
            return dict(self._assignments)
        async with self.pool.connection() as c:
            cur = await c.execute("select skill, agent_ref, assigned, reason, updated_by, updated_at from crew_skill_assignments")
            self._assignments = {
                (r["skill"], r["agent_ref"]): AssignmentOverride(r["skill"], r["agent_ref"], bool(r["assigned"]), r["reason"], r["updated_by"], _iso(r["updated_at"])) for r in await cur.fetchall()
            }
        self._assignments_at = now
        return dict(self._assignments)

    async def set_assignment(self, skill: str, agent_ref: str, assigned: bool, actor: str, reason: str | None, version: str | None) -> AssignmentOverride:
        from psycopg.types.json import Jsonb

        async with self.pool.connection() as c, c.transaction():
            cur = await c.execute(
                "insert into crew_skill_assignments (skill, agent_ref, assigned, reason, updated_by) values (%s, %s, %s, %s, %s) "
                "on conflict (skill, agent_ref) do update set assigned = excluded.assigned, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = now() "
                "returning updated_at",
                (skill, agent_ref, assigned, reason, actor),
            )
            row = await cur.fetchone()
            await c.execute(
                "insert into crew_skill_audit (actor, action, skill, version, detail) values (%s, %s, %s, %s, %s)",
                (actor, "assigned" if assigned else "unassigned", skill, version, Jsonb({"agent": agent_ref, **({"reason": reason} if reason else {})})),
            )
        self._assignments = None  # this pod sees its own change at once
        return AssignmentOverride(skill, agent_ref, assigned, reason, actor, _iso(row["updated_at"]) if row else None)

    async def clear_assignment(self, skill: str, agent_ref: str, actor: str, reason: str | None, version: str | None, action: str = "assignment_reset") -> bool:
        from psycopg.types.json import Jsonb

        async with self.pool.connection() as c, c.transaction():
            cur = await c.execute("delete from crew_skill_assignments where skill = %s and agent_ref = %s returning skill", (skill, agent_ref))
            had = await cur.fetchone() is not None
            if had:
                await c.execute(
                    "insert into crew_skill_audit (actor, action, skill, version, detail) values (%s, %s, %s, %s, %s)",
                    (actor, action, skill, version, Jsonb({"agent": agent_ref, "reset_to_git": True, **({"reason": reason} if reason else {})})),
                )
        self._assignments = None
        return had
