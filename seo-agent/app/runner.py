"""The run pod (D-114, docs/seo/EXECUTION.md): runs one recorded flow run, then exits.

    RUN_ID=<run id> python -m app.runner

The execution manager (app/execution/manager.py) creates one Job per run. This process builds the same dependencies as
the service, claims the run (queued → running), runs the flow with the same code as everywhere (app/runs.py), writes
its log, steps, result and metric counts, and exits. It serves nothing and has no Kubernetes access: a flow this run
starts is only recorded, and gets a pod of its own.

It stops for: the flow's time limit; a cancel (it notices its row within a few seconds); SIGTERM (Kubernetes ending the
pod: a deadline, an eviction, a node drain), which records the run failed with that reason.

Exit code 0: the run's end is recorded (whatever it was), or there was nothing to run. 1: this process could not do
that; the manager records the run from the Job's status."""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import sys

from . import metrics
from .config import load_secret_files, load_settings
from .crews import config as crew_config
from .langfuse import LangfuseConfig
from .llm_gateway import list_aliases
from .logs import configure_logging
from .main import Container, _close_history, build_container
from .run_history import install as install_run_log
from .runs import BUILD
from .tracing import setup_tracing

log = logging.getLogger("seo_agent.runner")
STOPPED = "Kubernetes stopped its pod (time limit, eviction or node drain) before it ended; rerun to start again"
# Database connections of one run pod: many pods share the database role's limit with the site.
POOL_MAX, SYNC_POOL_MAX = 3, 1


async def execute(c: Container, run_id: str) -> str | None:
    """Runs `run_id` in this process and saves what it counted. Returns its end status, or None: nothing to run."""
    loop = asyncio.get_running_loop()
    stopping: set[asyncio.Task[None]] = set()

    def terminate() -> None:
        log.warning("asked to stop", extra={"event": "runner_sigterm", "run_id": run_id})
        stopping.add(asyncio.create_task(c.runner.stop(run_id, STOPPED)))

    loop.add_signal_handler(signal.SIGTERM, terminate)
    background = [asyncio.create_task(c.runner.maintain_forever(sweep_every_s=float("inf")))]  # notices a cancel
    if c.history is not None:
        install_run_log(c.history)
        background.append(asyncio.create_task(c.history.run_forever()))
    try:
        before = metrics.snapshot()
        status = await c.runner.execute(run_id)
        if status is not None:
            counted = metrics.changes(before, metrics.snapshot())
            if counted:
                await c.store.update(run_id, pod_metrics=counted)
        return status
    finally:
        loop.remove_signal_handler(signal.SIGTERM)
        for t in background:
            t.cancel()
        await _close_history(c)


async def run(run_id: str) -> None:
    settings = load_settings()
    setup_tracing(settings.otel_endpoint, settings.service_name, BUILD, LangfuseConfig.from_settings(settings))
    pool_max = int(os.environ.get("SEO_AGENT_DB_POOL_MAX") or POOL_MAX)
    c = await build_container(settings, pool_max=max(2, pool_max), sync_pool_max=SYNC_POOL_MAX, prepare_schema=False)
    for reason in c.reasons:  # what this run will be without (e.g. the article index)
        log.warning(reason, extra={"event": "runner_degraded", "run_id": run_id})
    # A flow this one starts is recorded for a pod of its own, never run here.
    c.runner.isolated = True
    try:
        if c.gateway.configured:
            listed = await list_aliases(c.gateway)
            if listed is not None:
                crew_config.remember_aliases(listed=listed)
        status = await execute(c, run_id)
        if status is None:
            log.info("nothing to run: the run is not waiting (unknown, cancelled or already taken)", extra={"event": "runner_idle", "run_id": run_id})
        else:
            log.info(f"run pod done: {status}", extra={"event": "runner_done", "run_id": run_id, "status": status})
    finally:
        rag = c.deps.extra.get("rag")
        if rag is not None:
            await rag.close()
        if c.pool is not None:
            await c.pool.close()
        if c.sync_pool is not None:
            c.sync_pool.close()


def main() -> None:
    load_secret_files()
    configure_logging()
    run_id = (sys.argv[1] if len(sys.argv) > 1 else os.environ.get("RUN_ID", "")).strip()
    code = 0
    if not run_id:
        log.error("RUN_ID is not set", extra={"event": "runner_no_run"})
        code = 2
    else:
        try:
            asyncio.new_event_loop().run_until_complete(run(run_id))
        except BaseException:
            log.exception("the run pod failed", extra={"event": "runner_failed", "run_id": run_id})
            code = 1
    logging.shutdown()
    sys.stdout.flush()
    sys.stderr.flush()
    # Not sys.exit: a crew's worker thread still inside a model call (after a cancel) must not keep the pod alive.
    os._exit(code)


if __name__ == "__main__":
    main()
