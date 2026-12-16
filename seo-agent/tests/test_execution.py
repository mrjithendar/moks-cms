"""Isolated execution (D-114, app/execution/, app/runner.py): the service only records runs, a fake cluster stands in for
the Kubernetes API, and each "pod" is a separate run manager that shares nothing but the run table and the advisory
locks, as a real pod does. The last test runs the store's SQL on PostgreSQL with migrations 0036 and 0048."""

from __future__ import annotations

import asyncio
import copy
import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import yaml

from app import metrics
from app.config import load_secret_files, load_settings
from app.execution.jobs import CONTAINER, MANAGER, NAME_MAX, RUN_LABEL, TemplateError, build_job, config_env, job_name, load_template
from app.execution.kube import Kube, KubeError
from app.execution.manager import GONE_ERROR, STOP_GRACE_S, ExecutionManager
from app.main import memory_container
from app.runner import STOPPED, execute
from app.runs import ISOLATED, FlowRunner
from tests.conftest import ARTICLE, DRAFT, FakeOptimizationCrew, FakeWebApp, settings
from tests.moks_cms import www
from tests.test_postgres import pool  # noqa: F401 - the PostgreSQL fixture

OPT = {"article_id": ARTICLE, "draft_id": DRAFT}
TEMPLATE = {
    "apiVersion": "batch/v1",
    "kind": "Job",
    "metadata": {"labels": {"app.kubernetes.io/part-of": "site"}},
    "spec": {
        "template": {
            "metadata": {"labels": {"app": "flow-run"}},
            "spec": {"serviceAccountName": "flow-runner", "containers": [{"name": CONTAINER, "image": "runner:latest", "env": [{"name": "LOG_LEVEL", "value": "DEBUG"}]}]},
        }
    },
}


class FakeCluster:
    """The five API calls the manager makes. With `pod`, a created Job runs it and is marked Complete or Failed."""

    def __init__(self, pod: Any = None):
        self.jobs: dict[str, dict[str, Any]] = {}
        self.created: list[dict[str, Any]] = []
        self.deleted: list[str] = []
        self.pods: dict[str, list[dict[str, Any]]] = {}
        self.refuse: KubeError | None = None
        self.pod = pod
        self.tasks: list[asyncio.Task[None]] = []

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        if self.refuse:
            raise self.refuse
        name = job["metadata"]["name"]
        if name in self.jobs:
            raise KubeError(409, "already exists")
        self.jobs[name] = copy.deepcopy(job)
        self.created.append(copy.deepcopy(job))
        if self.pod:
            self.tasks.append(asyncio.create_task(self._run(name, job["metadata"]["labels"][RUN_LABEL])))

    async def _run(self, name: str, run_id: str) -> None:
        await self.pod(run_id)
        self.end(run_id, "Complete")

    def end(self, run_id: str, condition: str, reason: str = "", at: datetime | None = None) -> None:
        job = next((j for j in self.jobs.values() if j["metadata"]["labels"][RUN_LABEL] == run_id), None)
        if job is not None:
            when = (at or datetime.now(UTC)).isoformat()
            job["status"] = {"conditions": [{"type": condition, "status": "True", "reason": reason, "lastTransitionTime": when}], "completionTime": when}

    async def list_jobs(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        assert selector == f"app.kubernetes.io/managed-by={MANAGER}"
        return copy.deepcopy(list(self.jobs.values()))

    async def delete_job(self, namespace: str, name: str) -> None:
        self.jobs.pop(name, None)
        self.deleted.append(name)

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        return self.pods.get(selector.split("=", 1)[1], [])


@pytest.fixture
def template(tmp_path: Path) -> str:
    path = tmp_path / "job.yaml"
    path.write_text(yaml.safe_dump(TEMPLATE))
    return str(path)


def service(llm: Any, web: FakeWebApp, template: str, *, cluster: FakeCluster | None = None, crew: Any = None, **kw: Any) -> tuple[Any, ExecutionManager, FakeCluster]:
    c = memory_container(
        settings(flow_execution=ISOLATED, flow_runs_namespace="runs", flow_job_template=template, **kw),
        llm=llm, web=web, history=True, optimization_crew=crew or (lambda: FakeOptimizationCrew()),
    )
    cluster = cluster or FakeCluster()
    manager = ExecutionManager(c.runner, cluster, c.settings)  # type: ignore[arg-type]
    c.runner.wake = manager.wake
    return c, manager, cluster


def pod_of(c: Any) -> FlowRunner:
    """The run manager inside one pod: its own process, the same table and locks."""
    r = FlowRunner(c.runner.specs, c.store, c.runner.locks, c.runner.persistence, c.deps, timeout_s=c.runner.timeout_s, policy=c.runner.policy)
    r.isolated = True
    return r


def row(c: Any, run_id: str) -> dict[str, Any]:
    return c.store.rows[run_id]


async def until(done: Any, manager: ExecutionManager, seconds: float = 10) -> None:
    async with asyncio.timeout(seconds):
        while not done():
            await manager.tick()
            await asyncio.sleep(0.02)


async def test_the_service_only_records_a_run_and_executes_nothing(llm, web, template) -> None:
    c, _, _ = service(llm, web, template)
    r = await c.runner.kickoff("optimize_article_flow", OPT, actor="admin")
    await asyncio.sleep(0.05)
    assert r["status"] == "queued" and c.runner.tasks == {}
    assert row(c, r["run_id"])["status"] == "queued" and row(c, r["run_id"])["executor"] == ISOLATED
    assert web.calls == []  # no flow step ran here
    again = await c.runner.kickoff("optimize_article_flow", OPT)
    assert again == {"run_id": r["run_id"], "status": "queued", "existing": True}  # one active run per flow + target


async def test_a_run_gets_one_job_however_often_the_manager_looks(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template, flow_timeout_s=900, flow_pod_start_s=100)
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    for _ in range(3):
        await manager.tick()
    assert [j["metadata"]["name"] for j in cluster.created] == ["optimize-article-flow-1"]  # <flow>-<run number>
    job = cluster.created[0]
    assert job["spec"]["activeDeadlineSeconds"] == 1000 and job["spec"]["backoffLimit"] == 0
    env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["RUN_ID"] == r["run_id"] and env["RUN_FLOW"] == "optimize_article_flow"
    assert DRAFT not in json.dumps(job)  # inputs stay in the run's row, never in the pod spec


async def test_a_pod_runs_the_flow_records_it_and_is_removed(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template, flow_job_keep_s=30)
    cluster.pod = lambda run_id: execute_in(c, run_id)
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    await until(lambda: row(c, r["run_id"])["status"] == "succeeded", manager)
    await asyncio.gather(*cluster.tasks)
    got = row(c, r["run_id"])
    assert got["definition"]["flow"] == "optimize_article_flow" and got["definition"]["build"]
    await manager.tick()
    assert cluster.deleted == []  # kept a moment so its last log lines are collected
    manager.now = lambda: datetime.now(UTC) + timedelta(seconds=31)
    await manager.tick()
    assert cluster.deleted == ["optimize-article-flow-1"] and cluster.jobs == {}


async def execute_in(c: Any, run_id: str) -> None:
    await pod_of(c).execute(run_id)


async def test_a_second_pod_of_a_run_does_nothing(llm, web, template) -> None:
    gate = asyncio.Event()

    class Slow(FakeOptimizationCrew):
        async def run(self, context: Any, **kw: Any) -> Any:
            await gate.wait()
            return await super().run(context, **kw)

    c, _, _ = service(llm, web, template, crew=lambda: Slow())
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    first = asyncio.create_task(pod_of(c).execute(r["run_id"]))
    await asyncio.sleep(0.05)
    assert await pod_of(c).execute(r["run_id"]) is None
    assert row(c, r["run_id"])["status"] == "running"
    gate.set()
    assert await first == "succeeded"
    assert await pod_of(c).execute(r["run_id"]) is None  # a finished run is never run again


async def test_the_limit_holds_back_runs_people_start_but_never_child_runs(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template, flow_max_concurrent=1)
    first = await c.runner.kickoff("gsc_sync_flow")
    await c.runner.kickoff("ga4_sync_flow")
    await manager.tick()
    await manager.tick()
    assert [j["metadata"]["name"] for j in cluster.created] == ["gsc-sync-flow-1"]
    child = str(uuid.uuid4())
    await c.store.create({"run_id": child, "flow_name": "tech_audit_flow", "target_id": "site", "status": "queued", "inputs": {}, "triggered_by": "flow", "executor": ISOLATED, "parent_run_id": first["run_id"]})
    await manager.tick()
    assert [j["metadata"]["name"] for j in cluster.created][1:] == ["tech-audit-flow-1"]
    await c.store.update(first["run_id"], status="succeeded", finished_at=datetime.now(UTC))
    cluster.end(first["run_id"], "Complete")
    await manager.tick()
    assert cluster.created[-1]["metadata"]["name"] == "ga4-sync-flow-1"


async def test_no_pod_limit_is_said_once_in_the_log(llm, web, template, caplog) -> None:
    # G-RUN-11: with no limit a burst of run pods used up the database's connections on 2026-12-14.
    _, manager, _ = service(llm, web, template)
    with caplog.at_level("WARNING", logger="seo_agent.execution"):
        await manager.tick()
        await manager.tick()
    said = [r for r in caplog.records if getattr(r, "event", None) == "flow_pods_unlimited"]
    assert len(said) == 1 and "Flow pods at once" in said[0].getMessage()
    caplog.clear()
    _, limited, _ = service(llm, web, template, flow_max_concurrent=4)
    with caplog.at_level("WARNING"):
        await limited.tick()
    assert not [r for r in caplog.records if getattr(r, "event", None) == "flow_pods_unlimited"]


def test_a_pool_timeout_says_which_setting_holds_runs_back() -> None:
    from psycopg_pool import PoolTimeout

    from app.runs import run_error_text

    said = run_error_text(PoolTimeout("couldn't get a connection after 30.00 sec"))
    assert said.startswith("PoolTimeout: couldn't get a connection after 30.00 sec (the database had no free connection")
    assert "Flow pods at once" in said and "FLOW_MAX_CONCURRENT" in said
    assert run_error_text(ValueError("bad input")) == "ValueError: bad input"


async def test_a_run_and_the_runs_it_starts_each_get_a_pod(llm, web, template) -> None:
    web.weekly_items = [{"articleId": ARTICLE, "draftId": DRAFT, "recommendationIds": []}]
    c, manager, cluster = service(llm, web, template, flow_max_concurrent=1)  # the parent holds the only slot
    cluster.pod = lambda run_id: execute_in(c, run_id)
    r = await c.runner.kickoff("weekly_recommendations_flow")
    await until(lambda: row(c, r["run_id"])["status"] not in ("queued", "running"), manager)
    children = [x for x in c.store.rows.values() if x.get("parent_run_id") == r["run_id"]]
    assert [x["flow_name"] for x in children] == ["optimize_article_flow"]
    assert row(c, r["run_id"])["status"] == "succeeded" and children[0]["status"] == "succeeded"
    assert len(cluster.created) == 2
    await asyncio.gather(*cluster.tasks)


@pytest.mark.parametrize(
    ("condition", "reason", "pods", "says", "status"),
    [
        ("Failed", "BackoffLimitExceeded", [{"status": {"containerStatuses": [{"name": CONTAINER, "state": {"terminated": {"reason": "OOMKilled", "exitCode": 137}}}]}}], "out of memory", "failed"),
        ("Failed", "BackoffLimitExceeded", [{"status": {"containerStatuses": [{"name": CONTAINER, "state": {"terminated": {"reason": "Error", "exitCode": 1}}}]}}], "exited with code 1", "failed"),
        # D-176: the deadline itself is a time limit (timed_out); a pod that could not start or find a node is not.
        ("Failed", "DeadlineExceeded", [], "time limit", "timed_out"),
        ("Failed", "DeadlineExceeded", [{"status": {"containerStatuses": [{"name": CONTAINER, "state": {"waiting": {"reason": "ImagePullBackOff"}}}]}}], "ImagePullBackOff", "failed"),
        ("Failed", "DeadlineExceeded", [{"status": {"conditions": [{"type": "PodScheduled", "status": "False", "message": "Insufficient memory"}]}}], "no node had room", "failed"),
        ("Complete", "", [], "without recording a result", "failed"),
    ],
)
async def test_a_job_that_ends_without_a_result_fails_the_run_and_says_why(llm, web, template, condition, reason, pods, says, status) -> None:
    c, manager, cluster = service(llm, web, template)
    web.drafts[DRAFT] = {"status": "generating"}  # what the web app reserves before a drafting run
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    await manager.tick()
    cluster.pods[r["run_id"]] = pods
    cluster.end(r["run_id"], condition, reason)
    before = metrics.FLOW_RUNS.labels(flow="optimize_article_flow", status=status)._value.get()
    await manager.tick()
    got = row(c, r["run_id"])
    assert got["status"] == status and says in got["error"]
    assert got["error_type"] == ("timeout" if status == "timed_out" else "lost")
    assert metrics.FLOW_RUNS.labels(flow="optimize_article_flow", status=status)._value.get() == before + 1
    assert web.drafts[DRAFT]["status"] == "generation_failed"  # the review queue offers "regenerate"


async def test_a_running_run_whose_job_is_gone_is_failed_after_a_grace(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template)
    r = await c.runner.kickoff("gsc_sync_flow")
    await manager.tick()
    await c.store.claim(r["run_id"])
    cluster.jobs.clear()
    await manager.tick()
    assert row(c, r["run_id"])["status"] == "running"
    row(c, r["run_id"])["updated_at"] = datetime.now(UTC) - timedelta(seconds=60)
    await manager.tick()
    assert row(c, r["run_id"])["status"] == "failed" and row(c, r["run_id"])["error"] == GONE_ERROR


async def test_the_services_own_sweep_leaves_pod_runs_alone(llm, web, template) -> None:
    c, _, _ = service(llm, web, template)
    r = await c.runner.kickoff("gsc_sync_flow")
    row(c, r["run_id"])["started_at"] = datetime.now(UTC) - timedelta(hours=5)  # queued long, no lock: still not lost
    assert await c.runner.recover() == [] and row(c, r["run_id"])["status"] == "queued"


async def test_a_pod_run_left_queued_past_the_bound_is_failed_and_frees_its_target(llm, web, template) -> None:
    from app.runs import QUEUED_MAX_WAIT_S

    c, _, _ = service(llm, web, template)  # no execution manager ticks: nobody gives the run a pod (G-RUN-2)
    r = await c.runner.kickoff("gsc_sync_flow")
    row(c, r["run_id"])["started_at"] = datetime.now(UTC) - timedelta(seconds=QUEUED_MAX_WAIT_S + 120)
    row(c, r["run_id"])["updated_at"] = datetime.now(UTC) - timedelta(seconds=QUEUED_MAX_WAIT_S - 60)
    assert await c.runner.recover() == [] and row(c, r["run_id"])["status"] == "queued"  # a backlog may still drain
    row(c, r["run_id"])["updated_at"] = datetime.now(UTC) - timedelta(seconds=QUEUED_MAX_WAIT_S + 60)
    assert await c.runner.recover() == [r["run_id"]]
    ended = row(c, r["run_id"])
    assert ended["status"] == "failed" and ended["error_type"] == "lost" and "in the queue and no pod started it" in ended["error"]
    again = await c.runner.kickoff("gsc_sync_flow")  # the (flow, target) slot is free again
    assert again["run_id"] != r["run_id"] and again["status"] == "queued"


async def test_the_queue_sweep_never_ends_a_run_a_pod_claimed_meanwhile(llm, web, template) -> None:
    c, _, _ = service(llm, web, template)
    r = await c.runner.kickoff("gsc_sync_flow")
    assert await pod_of(c).store.claim(r["run_id"])  # the pod claimed it between the sweep's read and its update
    assert await c.runner.fail_lost(r["run_id"], "late sweep", only_queued=True) is False
    assert row(c, r["run_id"])["status"] == "running"
    assert await c.store.fail_active(r["run_id"], "late sweep", only_from=("queued",)) is None


async def test_cancelling_a_queued_run_means_no_pod(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template)
    r = await c.runner.kickoff("gsc_sync_flow")
    assert (await c.runner.cancel(r["run_id"]))["status"] == "cancelled"
    await manager.tick()
    assert cluster.created == [] and await pod_of(c).execute(r["run_id"]) is None


async def test_a_cancelled_run_stops_in_its_pod_and_a_stuck_pod_is_deleted(llm, web, template) -> None:
    gate = asyncio.Event()

    class Stuck(FakeOptimizationCrew):
        async def run(self, context: Any, **kw: Any) -> Any:
            await gate.wait()
            return await super().run(context, **kw)

    c, manager, cluster = service(llm, web, template, crew=lambda: Stuck())
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    await manager.tick()
    pod = pod_of(c)
    running = asyncio.create_task(pod.execute(r["run_id"]))
    await asyncio.sleep(0.05)
    await c.runner.cancel(r["run_id"])  # the request reaches the service, not the pod
    await manager.tick()
    assert cluster.deleted == []  # the pod gets a moment to stop by itself
    assert await pod.stop_runs_ended_elsewhere() == [r["run_id"]]
    assert await running == "cancelled" and row(c, r["run_id"])["error"] == "cancelled"
    manager.now = lambda: datetime.now(UTC) + timedelta(seconds=STOP_GRACE_S + 1)
    await manager.tick()  # still "active" to Kubernetes: deleted
    assert cluster.deleted == ["optimize-article-flow-1"]


async def test_sigterm_records_why_the_run_stopped(llm, web, template) -> None:
    class Forever(FakeOptimizationCrew):
        async def run(self, context: Any, **kw: Any) -> Any:
            await asyncio.Event().wait()

    c, _, _ = service(llm, web, template, crew=lambda: Forever())
    web.drafts[DRAFT] = {"status": "generating"}
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    pod = pod_of(c)
    running = asyncio.create_task(pod.execute(r["run_id"]))
    await asyncio.sleep(0.05)
    await pod.stop(r["run_id"], STOPPED)
    assert await running == "failed" and row(c, r["run_id"])["error"] == STOPPED
    assert web.drafts[DRAFT]["status"] == "generation_failed" and pod.locks.held == set()


async def test_the_runner_saves_its_metric_counts_and_the_manager_adds_them_once(llm, web, template) -> None:
    c, manager, _ = service(llm, web, template)
    r = await c.runner.kickoff("optimize_article_flow", OPT)
    c.runner = pod_of(c)  # what app/runner.py does with its own container
    counter = metrics.FLOW_RUNS.labels(flow="optimize_article_flow", status="succeeded")
    before = counter._value.get()
    assert await execute(c, r["run_id"]) == "succeeded"
    saved = row(c, r["run_id"])["pod_metrics"]
    assert saved["seo_flow_runs"]["rows"]
    in_this_process = counter._value.get() - before  # one process plays both here
    await manager.tick()
    await manager.tick()
    assert counter._value.get() == before + 2 * in_this_process and row(c, r["run_id"]).get("pod_metrics") is None


async def test_kubernetes_refusing_fails_the_run_and_being_busy_keeps_it_queued(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template)
    r = await c.runner.kickoff("gsc_sync_flow")
    for transient in (KubeError(0, "unreachable"), KubeError(503, "busy"), KubeError(403, "exceeded quota: runs")):
        cluster.refuse = transient
        await manager.tick()
        assert row(c, r["run_id"])["status"] == "queued"
    cluster.refuse = KubeError(403, "jobs.batch is forbidden")
    await manager.tick()
    assert row(c, r["run_id"])["status"] == "failed" and "forbidden" in row(c, r["run_id"])["error"]


async def test_the_same_idempotency_key_never_starts_a_second_run(llm, web, template) -> None:
    c, _, _ = service(llm, web, template)
    first = await c.runner.kickoff("gsc_sync_flow", idempotency_key="form-1")
    await c.store.update(first["run_id"], status="succeeded")
    assert await c.runner.kickoff("gsc_sync_flow", idempotency_key="form-1") == {"run_id": first["run_id"], "status": "succeeded", "existing": True}
    assert (await c.runner.kickoff("gsc_sync_flow", idempotency_key="form-2"))["run_id"] != first["run_id"]


DNS_LABEL = re.compile(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?")


def test_a_pod_is_named_after_its_flow_and_run_number(llm, web, template) -> None:
    run_id = "0" * 36
    assert job_name("backup_flow", 12, run_id) == "backup-flow-12"
    assert job_name("backup_flow", None, run_id) == f"flow-{run_id}"  # no number: the run's id
    longest = "a" + "b" * 39 + "_flow"  # the longest name a custom flow may have (migration 0041)
    assert len(job_name(longest, 2**31 - 1, run_id)) <= NAME_MAX
    assert job_name("ab_c_flow", 1, run_id) != job_name("a_bc_flow", 1, run_id)
    c, _, _ = service(llm, web, template)
    names = [job_name(flow, 1, run_id) for flow in c.runner.specs]
    assert len(set(names)) == len(names) and all(DNS_LABEL.fullmatch(n) and len(n) <= NAME_MAX for n in names)


async def test_the_next_run_of_a_flow_gets_the_next_number(llm, web, template) -> None:
    c, manager, cluster = service(llm, web, template)
    first = await c.runner.kickoff("gsc_sync_flow")
    await manager.tick()
    await c.store.update(first["run_id"], status="succeeded", finished_at=datetime.now(UTC))
    await c.runner.kickoff("gsc_sync_flow")
    await manager.tick()
    assert [j["metadata"]["name"] for j in cluster.created] == ["gsc-sync-flow-1", "gsc-sync-flow-2"]


def test_the_job_fixes_what_matters_whatever_the_template_says(tmp_path: Path) -> None:
    config = tmp_path / "config"
    config.mkdir()
    (config / "LOG_LEVEL").write_text("INFO")
    (config / "SITE_URL").write_text("https://example.test")
    (config / "..data").mkdir()  # a ConfigMap volume's own entries
    loose = copy.deepcopy(TEMPLATE)
    loose["spec"]["template"]["spec"].update({"restartPolicy": "Always", "automountServiceAccountToken": True})
    loose["spec"]["backoffLimit"] = 6
    loose["spec"]["template"]["spec"]["containers"][0]["image"] = "registry.test/runner:sha-{build}"
    job = build_job(loose, run_id="0" * 36, flow="custom_flow", namespace="runs", env=config_env(str(config)), deadline_s=60, ttl_s=90, build="abc123")
    assert job["spec"]["template"]["spec"]["containers"][0]["image"] == "registry.test/runner:sha-abc123"
    pod = job["spec"]["template"]["spec"]
    assert pod["restartPolicy"] == "Never" and pod["automountServiceAccountToken"] is False and job["spec"]["backoffLimit"] == 0
    assert job["spec"]["parallelism"] == job["spec"]["completions"] == 1 and job["spec"]["ttlSecondsAfterFinished"] == 90
    env = {e["name"]: e.get("value") for e in pod["containers"][0]["env"]}
    assert env == {"LOG_LEVEL": "DEBUG", "SITE_URL": "https://example.test", "RUN_ID": "0" * 36, "RUN_FLOW": "custom_flow"}
    assert job["spec"]["template"]["metadata"]["labels"]["app"] == "flow-run" and job["metadata"]["namespace"] == "runs"
    assert loose["spec"]["backoffLimit"] == 6  # the template itself is not changed


def test_a_template_without_the_flow_container_is_refused(tmp_path: Path) -> None:
    path = tmp_path / "job.yaml"
    path.write_text("spec: {template: {spec: {containers: [{name: other}]}}}")
    with pytest.raises(TemplateError):
        load_template(str(path))
    with pytest.raises(TemplateError):
        load_template(str(tmp_path / "missing.yaml"))


def test_secrets_are_read_from_files_without_overriding_the_environment(tmp_path: Path) -> None:
    (tmp_path / "DATABASE_URL").write_text("postgresql://from-file\n")
    (tmp_path / "LITELLM_API_KEY").write_text("file-key")
    (tmp_path / "not-a-name").write_text("x")
    env = {"SEO_AGENT_SECRETS_DIR": str(tmp_path), "LITELLM_API_KEY": "env-key"}
    assert load_secret_files(env) == ["DATABASE_URL"]
    assert env["DATABASE_URL"] == "postgresql://from-file" and env["LITELLM_API_KEY"] == "env-key" and "not-a-name" not in env


def test_flow_execution_is_local_unless_said_and_a_typo_is_refused() -> None:
    assert load_settings({}).flow_execution == "local"
    assert load_settings({"FLOW_EXECUTION": "kubernetes"}).flow_execution == "kubernetes"
    with pytest.raises(ValueError, match="local or kubernetes"):
        load_settings({"FLOW_EXECUTION": "kubernets"})


async def test_the_kubernetes_client_calls(tmp_path: Path) -> None:
    token = tmp_path / "token"
    token.write_text("t1\n")
    seen: list[tuple[str, str, str]] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, req.url.raw_path.decode(), req.headers["authorization"]))
        if req.method == "DELETE":
            return httpx.Response(404, json={"message": "not found"})
        if req.method == "POST":
            return httpx.Response(403, json={"message": "jobs.batch is forbidden"})
        return httpx.Response(200, json={"items": [{"a": 1}]})

    kube = Kube(httpx.AsyncClient(base_url="https://api.test", transport=httpx.MockTransport(handler)), str(token))
    assert await kube.list_jobs("runs", "x=y") == [{"a": 1}]
    token.write_text("t2")
    await kube.delete_job("runs", "flow-1")  # gone already is fine
    with pytest.raises(KubeError) as e:
        await kube.create_job("runs", {})
    assert e.value.status == 403 and not e.value.transient
    assert seen == [
        ("GET", "/apis/batch/v1/namespaces/runs/jobs?labelSelector=x%3Dy", "Bearer t1"),
        ("DELETE", "/apis/batch/v1/namespaces/runs/jobs/flow-1?propagationPolicy=Background", "Bearer t2"),
        ("POST", "/apis/batch/v1/namespaces/runs/jobs", "Bearer t2"),
    ]
    await kube.close()


@pytest.mark.postgres
async def test_the_pod_columns_on_postgres(pool) -> None:  # noqa: F811
    from app.runs import PgRunStore, RunConflict

    async with pool.connection() as conn:
        # 0036 numbers the runs (its trigger names the schema it is installed in; here that is the test's own).
        for migration in ("0036_flow_run_history", "0048_flow_run_pods"):
            for statement in www(f"src/db/migrations/{migration}.sql").read_text().replace(" SET search_path = public", "").split("--> statement-breakpoint"):
                await conn.execute(statement)
    store = PgRunStore(pool)
    run_id, parent = str(uuid.uuid4()), str(uuid.uuid4())
    new = {"run_id": run_id, "flow_name": "gsc_sync_flow", "target_id": "site", "status": "queued", "inputs": {"a": 1}, "triggered_by": "flow", "executor": ISOLATED, "parent_run_id": parent, "idempotency_key": "k1"}
    await store.create(new)
    with pytest.raises(RunConflict) as same:
        await store.create({**new, "run_id": str(uuid.uuid4()), "target_id": "other"})  # the same key, another target
    assert str(same.value.existing["run_id"]) == run_id
    assert str((await store.by_idempotency_key("gsc_sync_flow", "k1"))["run_id"]) == run_id
    [active] = await store.isolated_active()
    assert active["run_id"] == run_id and active["parent_run_id"] == parent and active["age_s"] >= 0 and active["idle_s"] >= 0
    assert active["run_number"] == 1  # what the pod is named after
    assert (await store.active_runs(0))[0]["executor"] == ISOLATED
    assert await store.claim(run_id) is True and await store.claim(run_id) is False
    await store.update(run_id, definition={"build": "abc"}, pod_metrics={"seo_flow_runs": {"type": "counter", "rows": {}}})
    assert (await store.get(run_id))["definition"] == {"build": "abc"}
    assert await store.runs_with_pod_metrics() == [run_id]
    assert (await store.take_pod_metrics(run_id))["seo_flow_runs"]["type"] == "counter"
    assert await store.take_pod_metrics(run_id) is None and await store.runs_with_pod_metrics() == []
    assert (await store.fail_active(run_id, "its pod ran out of memory"))["status"] == "failed"
    assert await store.fail_active(run_id, "again") is None and await store.isolated_active() == []


