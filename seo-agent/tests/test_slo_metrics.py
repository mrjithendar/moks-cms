"""KAN-207 (D-412): the agent side of the SLO rules (docs/slo/prometheus-rules.yml).

- Retries do not inflate success: seo_flow_runs_total, the flow success SLI's counter, counts a run once when it ends; a
  run that succeeds after two retried attempts adds one success, no failure, and two seo_flow_retries_total.
- Every agent metric the generated rules select is registered here, so the rules match what the agent exports.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

from app import metrics
from app.workflows.definition import WorkflowDefinition
from tests.test_workflows import RETRYABLE, due, make, settle

RULES = Path(__file__).resolve().parents[2] / "docs" / "slo" / "prometheus-rules.yml"


async def test_a_run_that_succeeds_after_two_retries_is_one_success() -> None:
    runner, store, script, now = make(
        [WorkflowDefinition("a_flow", retry=RETRYABLE)], flow_retry_attempts=2, flow_retry_backoff_s=10, flow_retry_backoff_max_s=100
    )
    script.plan["a_flow"] = ["fail", "fail", "ok"]
    ok, failed = metrics.FLOW_RUNS.labels(flow="other", status="succeeded"), metrics.FLOW_RUNS.labels(flow="other", status="failed")
    retries = metrics.FLOW_RETRIES.labels(flow="other", error_type="error")
    before = (ok._value.get(), failed._value.get(), retries._value.get())
    r = await runner.kickoff("a_flow", {"topic_id": "t-slo"})
    await settle(runner)
    await due(runner, now, store, r["run_id"])
    await due(runner, now, store, r["run_id"])
    assert store.rows[r["run_id"]]["status"] == "succeeded" and store.rows[r["run_id"]]["attempt"] == 3
    assert (ok._value.get() - before[0], failed._value.get() - before[1], retries._value.get() - before[2]) == (1, 0, 2)


def test_every_agent_metric_the_slo_rules_select_is_registered() -> None:
    doc = yaml.safe_load(RULES.read_text())
    exprs = [r["expr"] for g in doc["groups"] for r in g["rules"]]
    selected = {m for e in exprs for m in re.findall(r"([a-zA-Z_:][a-zA-Z0-9_:]*)\{", e) if m.startswith("seo_")}
    assert {"seo_flow_runs_total", "seo_flow_step_duration_seconds_bucket", "seo_llm_cost_usd_total", "seo_lab_evidence_total"} <= selected
    registered = set(metrics.REGISTRY._names_to_collectors)
    assert sorted(selected - registered) == []
