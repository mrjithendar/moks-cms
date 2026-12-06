"""The workflow registry: every flow in SPECS with its definition (declared in catalogue.py, or the defaults), checked
once when it is built, so a mistake stops the service at start instead of surfacing as a run that never starts:

- a definition or a trigger names a flow that does not exist;
- a flow is declared twice, or has an empty version;
- an event trigger would start a flow only a person may start (approval-only, console-only), or waits for a status a
  run never ends with;
- the dependency graph (an event trigger is an edge from the flow it waits for to the flow it starts) has a cycle,
  which would start runs for ever;
- a retry policy names an unknown kind of failure, or a definition an unknown credential group.

`describe()` is GET /workflows: name, version, input and output JSON Schema, how each may be started, what it waits for
and what waits for it, its retry policy, time limit, runs at once, resources and credentials."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from typing import Any

from .definition import CREDENTIALS, END_STATUSES, ERROR_TYPES, EventTrigger, RunOutputs, WorkflowDefinition

# Input and output keys whose values are the ids a run concerns, for a workflow that declares no `subjects` of its own:
# topic candidates (seo_topic_candidates: discovery, selection, validation) → seo_flow_runs.topic_ids; editorial calendar
# items (seo_editorial_calendar: drafting, images, publishing) → calendar_ids; articles → article_ids. Two kinds of row,
# two columns: a flow that knows a candidate and its calendar item records both, so an item's runs are one exact query.
TOPIC_KEYS = ("topic_id", "topic_ids", "candidate_id", "candidate_ids")
CALENDAR_KEYS = ("calendar_id", "calendar_ids", "calendar_entry_id", "calendar_entry_ids")
ARTICLE_KEYS = ("article_id", "article_ids", "post_id", "post_ids")
MAX_SUBJECTS = 100


class RegistryError(Exception):
    pass


def _ids(values: Iterable[Any]) -> list[str]:
    out: list[str] = []
    for v in values:
        for item in v if isinstance(v, (list, tuple, set, frozenset)) else [v]:
            s = str(item).strip()[:200] if item not in (None, "") else ""
            if s and s not in out:
                out.append(s)
    return out[:MAX_SUBJECTS]


def default_subjects(inputs: Mapping[str, Any], outputs: Mapping[str, Any]) -> dict[str, list[str]]:
    both = [inputs or {}, outputs or {}]
    return {
        "topic_ids": _ids(m.get(k) for m in both for k in TOPIC_KEYS if m.get(k) not in (None, "", [])),
        "calendar_ids": _ids(m.get(k) for m in both for k in CALENDAR_KEYS if m.get(k) not in (None, "", [])),
        "article_ids": _ids(m.get(k) for m in both for k in ARTICLE_KEYS if m.get(k) not in (None, "", [])),
    }


class Registry:
    def __init__(
        self,
        specs: Mapping[str, Any],
        declared: Iterable[WorkflowDefinition] = (),
        *,
        approval_only: frozenset[str] = frozenset(),
        manual_only: frozenset[str] = frozenset(),
        schedulable: frozenset[str] = frozenset(),
        mcp: frozenset[str] = frozenset(),
    ):
        self.specs = dict(specs)
        self.approval_only, self.manual_only, self.schedulable, self.mcp = approval_only, manual_only, schedulable, mcp
        self._defs: dict[str, WorkflowDefinition] = {}
        for wf in declared:
            if wf.name not in self.specs:
                raise RegistryError(f"workflow {wf.name}: no flow of that name in app/flows SPECS")
            if wf.name in self._defs:
                raise RegistryError(f"workflow {wf.name}: declared twice")
            self._defs[wf.name] = wf
        self._check()
        self._downstream: dict[str, list[tuple[WorkflowDefinition, EventTrigger]]] = {}
        for wf in self._defs.values():
            for t in wf.after:
                self._downstream.setdefault(t.on, []).append((wf, t))

    def _check(self) -> None:
        for wf in self._defs.values():
            if not str(wf.version).strip():
                raise RegistryError(f"workflow {wf.name}: empty version")
            if unknown := set(wf.retry.on) - set(ERROR_TYPES):
                raise RegistryError(f"workflow {wf.name}: retry on unknown failures {sorted(unknown)}")
            if wf.credentials is not None and (unknown := set(wf.credentials) - CREDENTIALS):
                raise RegistryError(f"workflow {wf.name}: unknown credential groups {sorted(unknown)}")
            for n, what in ((wf.timeout_s, "timeout_s"), (wf.max_concurrent, "max_concurrent"), (wf.retry.max_attempts, "retry.max_attempts")):
                if n is not None and n < 1:
                    raise RegistryError(f"workflow {wf.name}: {what} must be at least 1 (or empty)")
            if wf.after and (wf.name in self.approval_only or wf.name in self.manual_only):
                raise RegistryError(f"workflow {wf.name}: only a person may start it, so no event can")
            for t in wf.after:
                if t.on not in self.specs:
                    raise RegistryError(f"workflow {wf.name}: waits for unknown flow {t.on}")
                if not t.when or not set(t.when) <= END_STATUSES:
                    raise RegistryError(f"workflow {wf.name}: waits for {t.on} to end with {sorted(t.when)}; a run ends with one of {sorted(END_STATUSES)}")
        # The dependency graph must be acyclic: upstream → downstream edges, depth-first with colours.
        edges: dict[str, list[str]] = {}
        for wf in self._defs.values():
            for t in wf.after:
                edges.setdefault(t.on, []).append(wf.name)
        state: dict[str, int] = {}

        def visit(node: str, path: list[str]) -> None:
            state[node] = 1
            for nxt in edges.get(node, []):
                if state.get(nxt) == 1:
                    cycle = [*path[path.index(nxt) :], nxt] if nxt in path else [node, nxt]
                    raise RegistryError(f"workflow dependencies form a cycle: {' → '.join(cycle)}")
                if state.get(nxt) is None:
                    visit(nxt, [*path, nxt])
            state[node] = 2

        for node in list(edges):
            if state.get(node) is None:
                visit(node, [node])

    # lookups -----------------------------------------------------------------------------------------------------------

    def __contains__(self, name: object) -> bool:
        return name in self.specs

    def get(self, name: str) -> WorkflowDefinition:
        return self._defs.get(name) or WorkflowDefinition(name)

    def declared(self, name: str) -> bool:
        return name in self._defs

    def downstream(self, name: str) -> list[tuple[WorkflowDefinition, EventTrigger]]:
        """The workflows started when a run of `name` ends, with the trigger that starts each."""
        return list(self._downstream.get(name, []))

    def upstream(self, name: str) -> list[str]:
        return [t.on for t in self.get(name).after]

    def has_dependents(self, name: str) -> bool:
        return bool(self._downstream.get(name))

    def event_started(self, name: str) -> bool:
        """An event may start it (it declares a trigger)."""
        return bool(self.get(name).after)

    def subjects(self, name: str, inputs: Mapping[str, Any], outputs: Mapping[str, Any] | None = None) -> dict[str, list[str]]:
        wf = self.get(name)
        try:
            got = (wf.subjects or default_subjects)(inputs or {}, outputs or {})
        except Exception:  # a run is never refused or failed for its subject ids
            got = default_subjects(inputs or {}, outputs or {})
        return {key: _ids(got.get(key) or []) for key in ("topic_ids", "calendar_ids", "article_ids")}

    # GET /workflows ----------------------------------------------------------------------------------------------------

    def describe(self, settings: Any = None) -> list[dict[str, Any]]:
        from .retry import max_attempts

        out = []
        for name, spec in self.specs.items():
            wf = self.get(name)
            out.append(
                {
                    "name": name,
                    "version": wf.version,
                    "declared": name in self._defs,
                    "description": wf.description,
                    "inputs_schema": spec.input_model.model_json_schema(),
                    "outputs_schema": (wf.output_model or RunOutputs).model_json_schema(),
                    "triggers": {
                        "manual": name not in self.approval_only,
                        "approval": name in self.approval_only,
                        "schedule": name in self.schedulable,
                        "mcp": name in self.mcp,
                        "events": [{"on": t.on, "when": sorted(t.when)} for t in wf.after],
                    },
                    "upstream": self.upstream(name),
                    "downstream": [d.name for d, _t in self.downstream(name)],
                    "retry": {
                        "retryable": wf.retry.retryable,
                        "on": sorted(wf.retry.on),
                        "max_attempts": wf.retry.max_attempts,
                        **({"attempts_now": max_attempts(wf, settings)} if settings is not None else {}),
                    },
                    "timeout_s": wf.timeout_s,
                    "max_concurrent": wf.max_concurrent,
                    "resources": wf.resources.as_k8s() if wf.resources else None,
                    "credentials": sorted(wf.credentials) if wf.credentials is not None else None,
                }
            )
        return out


_DEFAULT: Registry | None = None


def default_registry() -> Registry:
    """The service's registry: SPECS and the catalogue. Built once (and so checked once) per process."""
    global _DEFAULT
    if _DEFAULT is None:
        from ..flows import APPROVAL_ONLY, CRON_FLOWS, MANUAL_ONLY, MCP_KICKOFF_ALLOWLIST, SPECS
        from .catalogue import DECLARED

        _DEFAULT = Registry(SPECS, DECLARED, approval_only=APPROVAL_ONLY, manual_only=MANUAL_ONLY, schedulable=CRON_FLOWS, mcp=MCP_KICKOFF_ALLOWLIST)
    return _DEFAULT
