"""KAN-206 (D-411): stage checkpoints for any stage, resume from the last valid one, and reconciliation of side effects.

The research checkpoint of D-391 (app/flows/checkpoints.py) covers one stage of one flow. This ledger covers any stage of
any flow that opts in: a flow runs its stages through `StageLedger.run(...)` (the run manager puts one in
`CURRENT_LEDGER` when FLOW_RECOVERY is on), and each stage leaves one row per attempt in seo_flow_stage_checkpoints
(moks-cms migration 0122), written and read by the web app only (src/lib/editorial/stage-checkpoints.ts), as D-391's are:

    lineage          run:<run id>; a person's retry or a stage replay continues the lineage of the run it repeats
    stage, stage_order, attempt
    input_digest     sha256 of canonical JSON of everything the stage reads (code, never a model's verdict)
    idempotency_key  for a stage with a side effect: the key that makes the effect happen at most once
    effect           the kind of side effect (draft, upload, publish, lab_callback …), null for a pure stage
    output_ref       what the stage made ({"draftId": …}), never the content itself
    status           started → committed | uncertain → reconciled | invalidated

Rules:
- A stage whose latest committed checkpoint has the same input digest is not run again: its output_ref is reused (a
  resume after a restart, a person's retry, a replay of a later stage).
- A stage whose input digest changed runs again, and its checkpoint and every later stage's (stage_order ≥) are marked
  invalidated, never deleted; the web app also marks the Lab evidence recorded for that article invalidated.
- A stage with a side effect looks its idempotency key up first: an effect committed under that key (by an earlier
  attempt, or a callback that arrived twice) is reused, not made again. A second commit of the same key is a duplicate
  and returns the first one's output.
- An effect that started and was never confirmed (the process died, the call timed out) is ambiguous: `reconcile`
  checks it by its idempotency key (the ledger, then the effect's own reconciler) before anything is retried. Found:
  committed. Shown absent: the stage runs again under the same key. Unknown: the attempt waits for a person
  (status uncertain; the run ends error_type needs_reconciliation).
"""

from __future__ import annotations

import hashlib
import json
import logging
from collections.abc import Awaitable, Callable, Mapping
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any, Protocol

from .. import metrics
from . import failures

log = logging.getLogger("seo_agent.stages")

DIGEST_VERSION = 1
STARTED, COMMITTED, UNCERTAIN, RECONCILED, INVALIDATED = "started", "committed", "uncertain", "reconciled", "invalidated"
DONE = (COMMITTED, RECONCILED)
# What a reconciler answers: the effect's output (found), False (shown never to have happened), None (cannot tell).
Reconciler = Callable[[Mapping[str, Any]], Awaitable[dict[str, Any] | bool | None]]

CURRENT_LEDGER: ContextVar[StageLedger | None] = ContextVar("seo_flow_stage_ledger", default=None)


class NeedsReconciliation(Exception):
    """A stage's earlier attempt has an effect nobody confirmed: it is not run again until a person reconciles it."""


def input_digest(inputs: Any) -> str:
    text = json.dumps({"v": DIGEST_VERSION, "inputs": inputs}, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def lineage_of(row: Mapping[str, Any]) -> str:
    """run:<id>. A person's retry (key retry:<id>) or a stage replay (key replay:<id>:…) continues the lineage of the run
    it repeats, so it resumes from that run's checkpoints."""
    key = str(row.get("idempotency_key") or "")
    origin = row.get("trigger_run_id") if key.startswith(("retry:", "replay:")) and row.get("trigger_run_id") else row.get("run_id")
    return f"run:{origin}"


class CheckpointStore(Protocol):
    async def start(self, row: dict[str, Any]) -> dict[str, Any]: ...
    async def commit(self, lineage: str, stage: str, run_id: str, attempt: int, output_ref: dict[str, Any]) -> dict[str, Any]: ...
    async def mark(self, lineage: str, stage: str, run_id: str, attempt: int, status: str, output_ref: dict[str, Any] | None = None) -> None: ...
    async def latest(self, lineage: str) -> list[dict[str, Any]]: ...
    async def invalidate(self, lineage: str, from_order: int, reason: str) -> int: ...
    async def effect(self, idempotency_key: str) -> dict[str, Any] | None: ...
    async def count_uncertain(self) -> int: ...


@dataclass
class MemoryCheckpointStore:
    """The ledger in a list (tests; the web app's table has the same rules: one committed row per idempotency key)."""

    rows: list[dict[str, Any]] = field(default_factory=list)
    lab_invalidated: list[tuple[str, str]] = field(default_factory=list)  # (article id, reason)

    def _find(self, lineage: str, stage: str, run_id: str, attempt: int) -> dict[str, Any] | None:
        return next((r for r in self.rows if r["lineage"] == lineage and r["stage"] == stage and r["run_id"] == run_id and r["attempt"] == attempt), None)

    async def start(self, row: dict[str, Any]) -> dict[str, Any]:
        got = self._find(row["lineage"], row["stage"], row["run_id"], row["attempt"])
        if got is not None:
            return got
        r = {"status": STARTED, "output_ref": {}, "effect": None, "idempotency_key": None, "article_id": None, "invalidated_reason": None, **row}
        self.rows.append(r)
        return r

    async def commit(self, lineage: str, stage: str, run_id: str, attempt: int, output_ref: dict[str, Any]) -> dict[str, Any]:
        r = self._find(lineage, stage, run_id, attempt)
        if r is None:
            raise KeyError("no such stage attempt")
        if r["status"] in DONE:
            return {**r, "duplicate": True}
        key = r.get("idempotency_key")
        if key:
            same = await self.effect(key)
            if same is not None and same is not r:
                r.update(status=RECONCILED, output_ref=same["output_ref"])
                return {**r, "duplicate": True}
        r.update(status=COMMITTED, output_ref=dict(output_ref))
        return {**r, "duplicate": False}

    async def mark(self, lineage: str, stage: str, run_id: str, attempt: int, status: str, output_ref: dict[str, Any] | None = None) -> None:
        r = self._find(lineage, stage, run_id, attempt)
        if r is not None:
            r["status"] = status
            if output_ref is not None:
                r["output_ref"] = output_ref

    async def latest(self, lineage: str) -> list[dict[str, Any]]:
        best: dict[str, dict[str, Any]] = {}
        for r in self.rows:
            if r["lineage"] == lineage and r["status"] != INVALIDATED:
                best[r["stage"]] = r  # rows are in the order they were started: the last one per stage
        return sorted(best.values(), key=lambda r: (r["stage_order"], r["stage"]))

    async def invalidate(self, lineage: str, from_order: int, reason: str) -> int:
        n = 0
        for r in self.rows:
            if r["lineage"] == lineage and r["stage_order"] >= from_order and r["status"] != INVALIDATED:
                r.update(status=INVALIDATED, invalidated_reason=reason)
                n += 1
                if r.get("article_id"):
                    self.lab_invalidated.append((r["article_id"], reason))
        return n

    async def effect(self, idempotency_key: str) -> dict[str, Any] | None:
        return next((r for r in self.rows if r.get("idempotency_key") == idempotency_key and r["status"] in DONE), None)

    async def count_uncertain(self) -> int:
        return sum(1 for r in self.rows if r["status"] == UNCERTAIN)


class WebCheckpointStore:
    """The production store: the web app's callback POST /flows/stage-checkpoints (src/lib/editorial/stage-checkpoints.ts)."""

    def __init__(self, web: Any):
        self.web = web

    async def _op(self, op: str, **body: Any) -> Any:
        got = await self.web.stage_checkpoint({"op": op, **body})
        return got.get("result") if isinstance(got, dict) else None

    async def start(self, row: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._op("start", **row) or {})

    async def commit(self, lineage: str, stage: str, run_id: str, attempt: int, output_ref: dict[str, Any]) -> dict[str, Any]:
        return dict(await self._op("commit", lineage=lineage, stage=stage, run_id=run_id, attempt=attempt, output_ref=output_ref) or {})

    async def mark(self, lineage: str, stage: str, run_id: str, attempt: int, status: str, output_ref: dict[str, Any] | None = None) -> None:
        await self._op("mark", lineage=lineage, stage=stage, run_id=run_id, attempt=attempt, status=status, output_ref=output_ref)

    async def latest(self, lineage: str) -> list[dict[str, Any]]:
        return list(await self._op("latest", lineage=lineage) or [])

    async def invalidate(self, lineage: str, from_order: int, reason: str) -> int:
        return int(await self._op("invalidate", lineage=lineage, from_order=from_order, reason=reason) or 0)

    async def effect(self, idempotency_key: str) -> dict[str, Any] | None:
        got = await self._op("effect", idempotency_key=idempotency_key)
        return dict(got) if got else None

    async def count_uncertain(self) -> int:
        return int(await self._op("count_uncertain") or 0)


class StageLedger:
    """One run attempt's view of its lineage's checkpoints. `run` is the only thing a flow calls."""

    def __init__(self, store: CheckpointStore, *, run_id: str, lineage: str, attempt: int, flow: str = "other"):
        self.store, self.run_id, self.lineage, self.attempt, self.flow = store, run_id, lineage, max(1, int(attempt)), flow
        self.events: list[tuple[str, str]] = []  # (stage, reused | ran | invalidated | duplicate): what this attempt did

    async def run(
        self,
        stage: str,
        order: int,
        inputs: Any,
        fn: Callable[[], Awaitable[dict[str, Any]]],
        *,
        effect: str | None = None,
        key: str | None = None,
        article_id: str | None = None,
    ) -> dict[str, Any]:
        digest = input_digest(inputs)
        prev = next((r for r in await self.store.latest(self.lineage) if r["stage"] == stage), None)
        if prev is not None and prev["status"] == UNCERTAIN:
            raise NeedsReconciliation(f"stage {stage} of an earlier attempt has an unconfirmed {prev.get('effect') or 'effect'}; reconcile it first")
        if prev is not None and prev["status"] in DONE:
            if prev.get("input_digest") == digest:
                self._note(stage, "reused")
                return dict(prev.get("output_ref") or {})
            n = await self.store.invalidate(self.lineage, int(prev.get("stage_order", order)), "inputs_changed")
            self._note(stage, "invalidated")
            log.info(f"Stage {stage}: its inputs changed since its checkpoint; it runs again and {n} checkpoint(s) from it on are invalidated", extra={"event": "stage_invalidated", "stage": stage, "count": n})
        if effect and key:
            done = await self.store.effect(key)
            if done is not None:  # made already under this key (an earlier attempt, a callback delivered twice)
                await self.store.start(self._row(stage, order, digest, effect, key, article_id))
                await self.store.mark(self.lineage, stage, self.run_id, self.attempt, RECONCILED, dict(done.get("output_ref") or {}))
                self._note(stage, "duplicate")
                return dict(done.get("output_ref") or {})
        await self.store.start(self._row(stage, order, digest, effect, key, article_id))
        if effect and key:
            async with failures.side_effect(self.run_id, effect, key):
                out = await fn()
        else:
            out = await fn()
        got = await self.store.commit(self.lineage, stage, self.run_id, self.attempt, dict(out or {}))
        if got.get("duplicate"):
            self._note(stage, "duplicate")
            return dict(got.get("output_ref") or {})
        self._note(stage, "ran")
        return dict(out or {})

    def _row(self, stage: str, order: int, digest: str, effect: str | None, key: str | None, article_id: str | None) -> dict[str, Any]:
        return {"lineage": self.lineage, "run_id": self.run_id, "stage": stage[:80], "stage_order": int(order), "attempt": self.attempt, "input_digest": digest, "effect": effect, "idempotency_key": key, "article_id": article_id}

    def _note(self, stage: str, what: str) -> None:
        self.events.append((stage, what))
        metrics.STAGE_CHECKPOINTS.labels(flow=metrics.flow_label(self.flow), stage="any", result=what).inc()


DRAFT_EFFECT = "draft"


def draft_key(draft_id: str, document: Any) -> str:
    """The idempotency key of a draft save: the draft and what is saved into it (the save is an upsert by draft id)."""
    return f"{DRAFT_EFFECT}:{draft_id}:{input_digest(document)[:32]}"


async def checkpointed(
    stage: str,
    order: int,
    inputs: Any,
    fn: Callable[[], Awaitable[dict[str, Any]]],
    *,
    effect: str | None = None,
    key: str | None = None,
    article_id: str | None = None,
) -> dict[str, Any]:
    """A live flow's stage: through the run's ledger when FLOW_RECOVERY gave the attempt one, else just `fn()` as before."""
    led = CURRENT_LEDGER.get()
    if led is None:
        return dict(await fn() or {})
    return await led.run(stage, order, inputs, fn, effect=effect, key=key, article_id=article_id)


def draft_reconciler(web: Any) -> Reconciler:
    """Settles a draft save that started and was never confirmed, from the draft's own status in the web app: only a
    save makes a draft ready_for_review (committed); one still generating was not saved (absent: the upsert runs again
    under the same key); anything else (rejected, published …) is for a person."""

    async def check(row: Mapping[str, Any]) -> dict[str, Any] | bool | None:
        parts = str(row.get("idempotency_key") or "").split(":")
        if len(parts) < 3 or parts[0] != DRAFT_EFFECT or not parts[1]:
            return None
        status = str((await web.draft_summary(parts[1])).get("status") or "")
        if status == "ready_for_review":
            return {"draftId": parts[1]}
        if status == "generating":
            return False
        return None

    return check


async def reconcile(store: CheckpointStore, row: Mapping[str, Any], reconcilers: Mapping[str, Reconciler]) -> str:
    """Decides an effect that started and was never confirmed: committed (found under its idempotency key: nothing is
    made again), absent (shown never to have happened: the stage may run again under the same key) or manual."""
    lineage, stage, run_id, attempt = str(row["lineage"]), str(row["stage"]), str(row["run_id"]), int(row["attempt"])
    key = str(row.get("idempotency_key") or "")
    found = await store.effect(key) if key else None
    result: str
    if found is not None:
        await store.mark(lineage, stage, run_id, attempt, RECONCILED, dict(found.get("output_ref") or {}))
        result = "committed"
    else:
        check = reconcilers.get(str(row.get("effect") or ""))
        answer = None
        if check is not None and key:
            try:
                answer = await check(row)
            except Exception as e:  # a reconciler that fails cannot tell
                log.warning(f"Could not check the {row.get('effect')} effect of stage {stage}: {type(e).__name__}", extra={"event": "reconcile_failed", "stage": stage})
                answer = None
        if isinstance(answer, dict):
            await store.mark(lineage, stage, run_id, attempt, RECONCILED, answer)
            result = "committed"
        elif answer is False:
            await store.mark(lineage, stage, run_id, attempt, INVALIDATED)
            result = "absent"
        else:
            await store.mark(lineage, stage, run_id, attempt, UNCERTAIN)
            result = "manual"
    metrics.FLOW_RECONCILIATIONS.labels(result=result).inc()
    log.info(f"Reconciled the {row.get('effect') or 'effect'} of stage {stage}: {result}", extra={"event": "stage_reconciled", "stage": stage, "result": result})
    return result


class Recovery:
    """What the run manager asks when an attempt was interrupted or ended ambiguously (FLOW_RECOVERY on)."""

    def __init__(self, store: CheckpointStore, *, reconcilers: Mapping[str, Reconciler] | None = None, auto_retry: bool = True, resume_attempts: int = 3):
        self.store = store
        self.reconcilers = dict(reconcilers or {})
        self.auto_retry = auto_retry
        self.resume_attempts = max(1, int(resume_attempts))

    @classmethod
    def from_settings(cls, s: Any, store: CheckpointStore, reconcilers: Mapping[str, Reconciler] | None = None) -> Recovery | None:
        if not bool(getattr(s, "flow_recovery", False)):
            return None
        return cls(store, reconcilers=reconcilers, auto_retry=bool(getattr(s, "flow_auto_retry", True)), resume_attempts=int(getattr(s, "flow_resume_attempts", 3) or 3))

    def ledger(self, row: Mapping[str, Any], flow: str) -> StageLedger:
        return StageLedger(self.store, run_id=str(row["run_id"]), lineage=lineage_of(row), attempt=int(row.get("attempt") or 1), flow=flow)

    async def decide(self, row: Mapping[str, Any]) -> str:
        """resume (from the last valid checkpoint), manual (an effect nobody can confirm: a person reconciles it) or fail
        (as before D-411: the run fails; a person reruns it)."""
        rows = await self.store.latest(lineage_of(row))
        pending = [r for r in rows if r.get("effect") and r["status"] in (STARTED, UNCERTAIN)]
        results = [await reconcile(self.store, r, self.reconcilers) for r in pending]
        if "manual" in results:
            return "manual"
        if not self.auto_retry:
            return "fail"  # rollback: no automatic retry or resume; the checkpoints stay for a person's rerun
        valid = [r for r in rows if r["status"] in DONE] or results
        if valid and int(row.get("attempt") or 1) < self.resume_attempts:
            return "resume"
        return "fail"


def classify_end(e: BaseException | None, run_id: str, *, error_type: str | None = None) -> str:
    return failures.classify(e, error_type=error_type, effect_in_flight=bool(failures.in_flight(run_id)))
