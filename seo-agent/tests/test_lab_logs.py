"""D-274: lab runs say what they are for and what happens in them. The lab pod writes one JSON line per step (with
the run id and trace id seo-agent gave it); seo-agent logs lab_run_started / lab_pod_* / lab_run_finished with the same
run id, records one lab.run span (the caller's trace) and the pod's steps as child spans; httpx's per-request lines are
off at INFO."""

from __future__ import annotations

import io
import json
import logging
from typing import Any

import pytest
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app import lab_runner
from app.execution.lab import LOG_TEXT_MARK, LOG_TEXT_MAX, LabManager, _ev, build_lab_job, record_steps
from app.logs import configure_logging

TRACE = "4bf92f3577b34da6a3ce929d0e0e4736"
PARENT = "00f067aa0ba902b7"
TP = f"00-{TRACE}-{PARENT}-01"
EXPORTER = InMemorySpanExporter()


@pytest.fixture
def spans(monkeypatch: pytest.MonkeyPatch):
    """A private provider (as test_langfuse does), so the session's global one (test_observability's) is never set here."""
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(EXPORTER))
    monkeypatch.setattr(trace, "get_tracer", lambda name, *a, **kw: provider.get_tracer(name))
    EXPORTER.clear()
    yield EXPORTER
    EXPORTER.clear()


def _lines(text: str) -> list[dict[str, Any]]:
    return [json.loads(x) for x in text.splitlines() if x.strip()]


# --- the lab pod ---------------------------------------------------------------------------------------------------


def test_every_pod_line_has_the_run_id_and_trace_id() -> None:
    out = io.StringIO()
    log = lab_runner.RunLog({"LAB_RUN_ID": "abc123", "TRACEPARENT": TP, "HOSTNAME": "seo-lab-x-abc"}, out=out)
    log.emit("lab_run_started", "lab run started", mode="sandbox", empty="")
    line = _lines(out.getvalue())[0]
    assert line["lab_run_id"] == "abc123" and line["trace_id"] == TRACE and line["span_id"] == PARENT and line["pod"] == "seo-lab-x-abc"
    assert line["msg"] == "lab run started" and "empty" not in line


def test_pod_msg_and_purpose_are_capped_with_a_mark() -> None:
    out = io.StringIO()
    lab_runner.RunLog({}, out=out).emit("lab_run_started", "m" * 900, purpose="p" * 900, command="c" * 900)
    line = _lines(out.getvalue())[0]
    assert len(line["msg"]) == LOG_TEXT_MAX and line["msg"].endswith(LOG_TEXT_MARK)
    assert len(line["purpose"]) == LOG_TEXT_MAX and line["purpose"].endswith(LOG_TEXT_MARK)
    assert line["command"] == "c" * 900  # only msg and purpose are capped here


def test_agent_lab_lines_cap_msg_and_purpose(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.INFO, logger="seo_agent.lab"):
        _ev(logging.INFO, "lab_run_started", "x" * 600, purpose="y" * 600)
        _ev(logging.INFO, "lab_run_started", "short", purpose="short purpose")
    long, short = caplog.records[-2:]
    assert len(long.getMessage()) == LOG_TEXT_MAX and long.getMessage().endswith(LOG_TEXT_MARK)
    assert len(long.purpose) == LOG_TEXT_MAX  # type: ignore[attr-defined]
    assert short.getMessage() == "short" and short.purpose == "short purpose"  # type: ignore[attr-defined]


def test_a_bad_traceparent_is_left_out() -> None:
    out = io.StringIO()
    lab_runner.RunLog({"TRACEPARENT": "nonsense"}, out=out).emit("x", "y")
    assert "trace_id" not in _lines(out.getvalue())[0]


def test_an_install_is_one_line_and_one_step() -> None:
    out = io.StringIO()
    log = lab_runner.RunLog({}, out=out)
    log.install("python set ml", True, 12.34, 1)
    log.install("helm 3.17.0", False, 0.5, 2, "HTTP Error 502: Bad Gateway")
    ok, bad = _lines(out.getvalue())
    assert ok["event"] == "lab_install" and ok["ok"] is True and ok["seconds"] == 12.34 and "installed python set ml" in ok["msg"]
    assert bad["level"] == "warning" and bad["attempt"] == 2 and "502" in bad["reason"] and "could not install helm" in bad["msg"]
    assert [s["name"] for s in log.steps] == ["lab.install", "lab.install"] and log.installs_ok == 1 and log.installs_failed == 1
    assert round(log.install_s, 2) == 12.84


def _run_main(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], command: str, **env: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    sent: dict[str, Any] = {}

    def fake_post(url: str, token: str, payload: dict[str, Any], **kw: Any) -> bool:
        sent.update(payload)
        return True

    base = {
        "LAB_MODE": "sandbox", "LAB_COMMAND": command, "LAB_CAPTURE": "none", "LAB_CALLBACK_URL": "http://cb/x", "LAB_CALLBACK_TOKEN": "tok-SECRET-123",
        "LAB_TIMEOUT_SECONDS": "20", "LAB_RUN_ID": "run42", "LAB_PURPOSE": "command block 2 of draft d1 in flow run r1", "TRACEPARENT": TP,
        "LAB_WHY": "the shared pool's browser (the writer tagged it)",
    }
    for k, v in {**base, **env}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("LAB_TOOL_CACHE_URL", raising=False)
    monkeypatch.delenv("LAB_EMULATORS", raising=False)
    monkeypatch.delenv("LAB_POOL", raising=False)
    monkeypatch.setattr(lab_runner, "_post_callback", fake_post)
    monkeypatch.setattr(lab_runner, "SCRATCH_ROOT", "/tmp")
    assert lab_runner.main() == 0
    return _lines(capsys.readouterr().out), sent


def test_the_pod_logs_each_step_without_the_output_or_the_token(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    lines, sent = _run_main(monkeypatch, capsys, 'echo "OUT-$((6*7))-tp=${TRACEPARENT:-none}"')
    events = [x["event"] for x in lines]
    assert events == ["lab_run_started", "lab_command_started", "lab_command_finished", "lab_run_finished"]
    start, _, done, fin = lines
    assert "command block 2 of draft d1" in start["msg"] and "browser" in start["msg"] and start["command"].startswith("echo")
    assert done["exit_code"] == 0 and done["timed_out"] is False and done["stdout_bytes"] > 0
    assert fin["verdict"] == "passed" and all(x["lab_run_id"] == "run42" and x["trace_id"] == TRACE for x in lines)
    blob = json.dumps(lines)
    assert "OUT-42" not in blob and "tok-SECRET-123" not in blob  # never the command's output, never the token
    assert sent["stdout"].strip() == "OUT-42-tp=none"  # the command does not see the run's TRACEPARENT
    assert [s["name"] for s in sent["steps"]] == ["lab.command"] and sent["timing"]["command_s"] >= 0


def test_a_failed_command_is_a_warning_with_its_exit_code(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    lines, sent = _run_main(monkeypatch, capsys, "exit 3")
    fin = lines[-1]
    assert fin["event"] == "lab_run_finished" and fin["level"] == "warning" and fin["exit_code"] == 3 and fin["verdict"] == "failed"
    assert sent["steps"][0]["error"] == "exit code 3"


def test_the_callback_lines_keep_lab_callback_unclaimed(capsys: pytest.CaptureFixture[str]) -> None:
    import urllib.error

    def opener(req: Any, timeout: float = 0) -> Any:
        raise urllib.error.HTTPError("http://cb", 401, "no", None, None)  # type: ignore[arg-type]

    log = lab_runner.RunLog({"LAB_RUN_ID": "r1"})
    assert lab_runner._post_callback("http://cb", "t", {"exit_code": 0}, opener=opener, sleep=lambda s: None, log=log) is False
    line = _lines(capsys.readouterr().out)[0]
    assert line["event"] == "lab_callback_unclaimed" and line["status"] == 401 and "restarted" in line["message"] and line["lab_run_id"] == "r1"


# --- seo-agent -----------------------------------------------------------------------------------------------------


def test_the_job_carries_the_run_env() -> None:
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}"}]}}}}
    job = build_lab_job(
        template, job_name="seo-lab-x", namespace="jithendar", mode="sandbox", command="true", capture="none", callback_url="http://cb", callback_token="t",
        deadline_s=60, ttl_s=60, run_env={"LAB_RUN_ID": "r1", "LAB_PURPOSE": "p", "TRACEPARENT": TP, "LAB_WHY": ""},
    )
    env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_RUN_ID"] == "r1" and env["TRACEPARENT"] == TP and env["LAB_PURPOSE"] == "p" and "LAB_WHY" not in env


def test_pod_steps_become_child_spans_and_untrusted_fields_are_dropped(spans: InMemorySpanExporter) -> None:
    tracer = trace.get_tracer("t")
    with tracer.start_as_current_span("lab.attempt") as parent:
        n = record_steps(
            [
                {"name": "lab.install", "start_ns": 1, "end_ns": 5, "attrs": {"lab.install.what": "python set ml", "evil": "x", "lab.big": {"a": 1}}},
                {"name": "lab.command", "start_ns": 10, "end_ns": 20, "attrs": {"lab.exit_code": 1}, "error": "exit code 1"},
                {"name": "not-lab", "start_ns": 1, "end_ns": 2},
                "junk",
            ],
            floor_ns=3, now_ns=15,
        )
    assert n == 2
    got = {s.name: s for s in spans.get_finished_spans() if s.name.startswith("lab.") and s.name != "lab.attempt"}
    inst, cmd = got["lab.install"], got["lab.command"]
    assert inst.parent.span_id == parent.get_span_context().span_id
    assert dict(inst.attributes) == {"lab.install.what": "python set ml"}
    assert inst.start_time == 3 and cmd.end_time == 15  # clamped inside the attempt
    assert cmd.status.status_code == trace.StatusCode.ERROR


def _template(tmp_path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


async def test_a_run_logs_start_pod_and_finish_with_one_run_id_and_a_span(tmp_path, spans: InMemorySpanExporter, caplog: pytest.LogCaptureFixture) -> None:
    created: list[dict[str, Any]] = []

    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            created.append(job)

        async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            env = {e["name"]: e.get("value") for e in created[-1]["spec"]["template"]["spec"]["containers"][0]["env"]}
            mgr.submit_callback(env["LAB_CALLBACK_URL"].rsplit("/", 1)[-1], env["LAB_CALLBACK_TOKEN"], {
                "exit_code": 0, "stdout": "1.5.2", "stderr": "", "node": "worker-1", "arch": "arm64", "installed": ["python set ml"],
                "timing": {"install_s": 30.5, "command_s": 1.2}, "steps": [{"name": "lab.command", "start_ns": 0, "end_ns": 1, "attrs": {}}],
            })
            return [{"spec": {"nodeName": "worker-1"}, "status": {"containerStatuses": [{"name": "lab", "state": {"running": {}}, "imageID": "ghcr.io/x@sha256:abc"}]}}]

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://seo-agent:8080", starter="seo-agent-abc", pod_ip="", timeout_s=5)  # type: ignore[arg-type]
    with caplog.at_level(logging.INFO, logger="seo_agent.lab"):
        res = await mgr.run(mode="sandbox", command="python3 -c 'import sklearn'", run_hint="r1", purpose="command block 1 of draft d1", traceparent=TP)
    assert res["exit_code"] == 0 and "steps" not in res
    recs = [r for r in caplog.records if getattr(r, "event", "").startswith("lab_")]
    events = [r.event for r in recs]  # type: ignore[attr-defined]
    assert events[0] == "lab_run_started" and events[-1] == "lab_run_finished"
    assert {"lab_job_created", "lab_pod_scheduled", "lab_pod_started"} <= set(events)
    run_ids = {r.lab_run_id for r in recs}  # type: ignore[attr-defined]
    env = {e["name"]: e.get("value") for e in created[0]["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert run_ids == {env["LAB_RUN_ID"]} and env["LAB_PURPOSE"] == "command block 1 of draft d1"
    fin = recs[-1]
    assert fin.verdict == "passed" and fin.node == "worker-1" and fin.install_s == 30.5 and "command block 1" in fin.purpose  # type: ignore[attr-defined]
    by = {s.name: s for s in spans.get_finished_spans()}
    run, attempt, step = by["lab.run"], by["lab.attempt"], by["lab.command"]
    assert format(run.context.trace_id, "032x") == TRACE and format(run.parent.span_id, "016x") == PARENT  # the caller's trace
    assert attempt.parent.span_id == run.context.span_id and step.parent.span_id == attempt.context.span_id
    assert run.attributes["lab.exit_code"] == 0 and run.attributes["lab.node"] == "worker-1" and run.attributes["lab.install_seconds"] == 30.5
    assert env["TRACEPARENT"].split("-")[1] == TRACE and env["TRACEPARENT"].split("-")[2] == format(attempt.context.span_id, "016x")


async def test_a_pod_that_does_not_start_logs_why(tmp_path, caplog: pytest.LogCaptureFixture) -> None:
    class Kube:
        async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
            return None

        async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
            return [{"spec": {}, "status": {"conditions": [{"type": "PodScheduled", "status": "False", "reason": "Unschedulable", "message": "0/3 nodes"}]}}]

        async def delete_job(self, namespace: str, name: str) -> None:
            return None

    mgr = LabManager(Kube(), namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="", callback_base_url="http://seo-agent:8080", starter="s", pod_ip="", timeout_s=5)  # type: ignore[arg-type]
    with caplog.at_level(logging.INFO, logger="seo_agent.lab"):
        res = await mgr.run(mode="sandbox", command="true")
    assert res["not_started"]
    last = [r for r in caplog.records if getattr(r, "event", "").startswith("lab_")][-1]
    assert last.event == "lab_run_not_started" and "linux-lab could not take the Lab pod" in last.why and "no other worker" in last.why  # type: ignore[attr-defined]


def test_httpx_request_lines_are_off_at_info(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOG_LEVEL", "INFO")
    before = {n: logging.getLogger(n).level for n in ("httpx", "httpcore")}
    try:
        configure_logging()
        assert not logging.getLogger("httpx").isEnabledFor(logging.INFO)
        assert logging.getLogger("httpx").isEnabledFor(logging.WARNING)
    finally:
        for n, lvl in before.items():
            logging.getLogger(n).setLevel(lvl)
