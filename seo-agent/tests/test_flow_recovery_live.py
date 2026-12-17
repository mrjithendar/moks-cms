"""KAN-206 (D-411): the live drafting flows run their draft save through the stage ledger.

Mocked vs live, so nobody mistakes a pass here for a live check:
- MOCKED: the web app (FakeWebApp / BriefWeb), moks-rag and the agents (as in test_research_drafting.py), the ledger
  (MemoryCheckpointStore, which has the web app's rules: one committed row per idempotency key).
- REAL: content_research_agent_flow and draft_topic_flow, the run manager, Recovery and the draft reconciler.
"""

from __future__ import annotations

from typing import Any

from app.workflows.stages import (
    CURRENT_LEDGER,
    DRAFT_EFFECT,
    MemoryCheckpointStore,
    Recovery,
    StageLedger,
    checkpointed,
    draft_key,
    draft_reconciler,
    reconcile,
)
from tests.conftest import FakeWebApp
from tests.test_research_drafting import DRAFT, INPUTS, Agents, BriefWeb, FakeRag, container, research_output, settle_all, writer_output


def saves(web: FakeWebApp) -> list[str]:
    return [x[1] for x in web.calls if x[0] == "save"]


async def test_with_flow_recovery_the_live_draft_save_is_a_checkpointed_keyed_effect() -> None:
    web = BriefWeb()
    c = container(web, Agents(researcher=[research_output()], writer=[writer_output()]), FakeRag())
    cps = MemoryCheckpointStore()
    c.runner.recovery = Recovery(cps, reconcilers={DRAFT_EFFECT: draft_reconciler(web)})
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready"
    [row] = [r for r in cps.rows if r["stage"] == "save"]
    assert row["status"] == "committed" and row["effect"] == DRAFT_EFFECT and row["output_ref"] == {"draftId": DRAFT}
    assert str(row["idempotency_key"]).startswith(f"draft:{DRAFT}:") and row["lineage"] == f"run:{runs['draft_topic_flow']['run_id']}"
    assert saves(web) == [DRAFT]


async def test_without_flow_recovery_nothing_is_checkpointed_and_the_draft_is_saved_as_before() -> None:
    web = BriefWeb()
    c = container(web, Agents(researcher=[research_output()], writer=[writer_output()]), FakeRag())
    assert c.runner.recovery is None
    await c.runner.kickoff("content_research_agent_flow", INPUTS, triggered_by="manual")
    runs = await settle_all(c, 2)
    assert runs["draft_topic_flow"]["outputs"]["outcome"] == "draft_ready" and saves(web) == [DRAFT]
    calls: list[int] = []

    async def fn() -> dict[str, Any]:
        calls.append(1)
        return {"ok": True}

    assert CURRENT_LEDGER.get() is None and await checkpointed("s", 0, {}, fn) == {"ok": True} and calls == [1]


async def test_a_resumed_attempt_with_the_same_document_reuses_the_save_and_a_changed_one_saves_again() -> None:
    cps = MemoryCheckpointStore()
    saved: list[str] = []
    doc = {"title": "How cert-manager renews certificates"}

    async def attempt(n: int, document: dict[str, Any]) -> dict[str, Any]:
        async def save() -> dict[str, Any]:
            saved.append(str(document["title"]))
            return {"draftId": DRAFT}

        token = CURRENT_LEDGER.set(StageLedger(cps, run_id="run-1", lineage="run:run-1", attempt=n, flow="draft_topic_flow"))
        try:
            return await checkpointed("save", 50, {"draft_id": DRAFT, "document": document}, save, effect=DRAFT_EFFECT, key=draft_key(DRAFT, document))
        finally:
            CURRENT_LEDGER.reset(token)

    assert await attempt(1, doc) == {"draftId": DRAFT}
    assert await attempt(2, doc) == {"draftId": DRAFT} and saved == [doc["title"]]  # the restart's attempt: not saved twice
    assert await attempt(3, {"title": "Renewal, revised"}) == {"draftId": DRAFT} and len(saved) == 2
    assert [r["status"] for r in cps.rows if r["attempt"] == 1] == ["invalidated"]  # the old save's checkpoint, kept


async def test_an_unconfirmed_draft_save_is_settled_from_the_drafts_status() -> None:
    web = FakeWebApp()
    check = draft_reconciler(web)
    key = draft_key(DRAFT, {"title": "t"})
    web.drafts[DRAFT] = {"status": "ready_for_review"}
    assert await check({"idempotency_key": key}) == {"draftId": DRAFT}  # only a save makes it ready: committed
    web.drafts[DRAFT] = {"status": "generating"}
    assert await check({"idempotency_key": key}) is False  # never saved: the upsert may run again
    web.drafts[DRAFT] = {"status": "rejected"}
    assert await check({"idempotency_key": key}) is None  # a person decides
    assert await check({"idempotency_key": "upload:x:y"}) is None

    cps = MemoryCheckpointStore()
    led = StageLedger(cps, run_id="run-1", lineage="run:run-1", attempt=1)
    await cps.start(led._row("save", 50, "d", DRAFT_EFFECT, key, None))  # the process died mid-save
    web.drafts[DRAFT] = {"status": "ready_for_review"}
    row = cps.rows[0]
    assert await reconcile(cps, row, {DRAFT_EFFECT: check}) == "committed" and cps.rows[0]["status"] == "reconciled"
