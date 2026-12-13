"""Pool fallbacks (D-251, KAN-98): Redpanda → Kafka (KRaft) and OpenSearch → Elasticsearch when the primary does not
become Ready within the wake time; and a sidecar that does not start hands its service to the pool emulator its env hid."""

from __future__ import annotations

import json
import socket
import struct
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, ClassVar

from app.execution import lab_pool
from app.execution.lab import LabManager, build_lab_job
from app.execution.lab_emulators import select
from app.execution.lab_pool import CLEANUP, FALLBACKS, POOL, cleanup, pool_env
from app.lab_runner import pool_takes_over


def test_each_fallback_has_the_primarys_env_keys_and_its_own_cleanup() -> None:
    assert {k: v.name for k, v in FALLBACKS.items()} == {"redpanda": "kafka", "opensearch": "elasticsearch"}
    for primary, fb in FALLBACKS.items():
        assert set(fb.env) == set(POOL[primary].env), primary  # the command does not change
        assert fb.name in CLEANUP and fb.service not in {e.service for e in POOL.values()}


def test_the_env_names_the_fallback_that_serves_the_run() -> None:
    env = pool_env(["redpanda", "opensearch", "keycloak"], "r1", "jithendar", frozenset({"opensearch"}))
    assert env["LAB_POOL"] == "redpanda,elasticsearch,keycloak"
    assert env["KAFKA_BOOTSTRAP_SERVERS"] == "lab-pool-redpanda.jithendar.svc.cluster.local:9092"
    assert env["OPENSEARCH_URL"] == env["ELASTICSEARCH_URL"] == "http://lab-pool-elasticsearch.jithendar.svc.cluster.local:9200"
    assert env["LAB_INDEX_PREFIX"] == "lab-r1-"
    assert pool_env(["redpanda"], "r1", "jithendar", frozenset({"redpanda"}))["KAFKA_BOOTSTRAP_SERVERS"].startswith("lab-pool-kafka.")


# --- The manager: primary first, the fallback only when the primary does not wake ----------------------------------


def _template(tmp_path) -> str:
    p = tmp_path / "sandbox.yaml"
    p.write_text(json.dumps({"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "moks-cms-lab:test"}]}}}}), encoding="utf-8")
    return str(p)


class _Kube:
    """Ready pods for the services in `up`; every other Deployment stays at zero."""

    def __init__(self, ref: list[LabManager], up: set[str]):
        self.ref, self.up = ref, up
        self.listed: list[str] = []
        self.jobs: list[dict[str, Any]] = []
        self.demand_at_job: dict[str, int] = {}

    async def create_job(self, namespace: str, job: dict[str, Any]) -> None:
        mgr = self.ref[0]
        self.jobs.append(job)
        self.demand_at_job = mgr.demand()
        job_id = job["metadata"]["name"].rsplit("-", 1)[-1]
        mgr.submit_callback(job_id, mgr._pending[job_id].token, {"exit_code": 0, "stdout": "ok", "stderr": ""})

    async def delete_job(self, namespace: str, name: str) -> None:
        return None

    async def list_pods(self, namespace: str, selector: str) -> list[dict[str, Any]]:
        svc = selector.removeprefix("app=")
        if not svc.startswith("lab-pool-"):
            return []  # the lab Job's own pod
        self.listed.append(svc)
        ready = "True" if svc in self.up else "False"
        return [{"metadata": {}, "status": {"conditions": [{"type": "Ready", "status": ready}]}}]


def _mgr(tmp_path, up: set[str]) -> tuple[LabManager, _Kube]:
    ref: list[LabManager] = []
    kube = _Kube(ref, up)
    mgr = LabManager(
        kube, namespace="jithendar", sandbox_template_path=_template(tmp_path), k3s_ro_template_path="",  # type: ignore[arg-type]
        callback_base_url="http://cb", timeout_s=5, pool_emulators=("opensearch", "redpanda", "keycloak"), pool_wake_s=1, wake_poll_s=0,
    )
    ref.append(mgr)
    return mgr, kube


def _env(job: dict[str, Any]) -> dict[str, str]:
    return {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}


async def test_a_primary_that_does_not_wake_hands_the_run_to_its_fallback(tmp_path) -> None:
    mgr, kube = _mgr(tmp_path, up={"lab-pool-elasticsearch"})
    assert mgr.demand()["lab-pool-elasticsearch"] == 0 and mgr.demand()["lab-pool-kafka"] == 0  # every key, for KEDA
    res = await mgr.run(mode="sandbox", command="curl -s $OPENSEARCH_URL/_cat/indices lab:emulators=opensearch")
    env = _env(kube.jobs[-1])
    assert env["LAB_POOL"] == "elasticsearch" and env["OPENSEARCH_URL"].startswith("http://lab-pool-elasticsearch.")
    assert kube.demand_at_job["lab-pool-elasticsearch"] == 1 and kube.demand_at_job["lab-pool-opensearch"] == 1
    assert res["pool_fallbacks"] == ["opensearch → elasticsearch (lab-pool-opensearch did not start within 1 s)"]
    assert res["pool_wake"]["lab-pool-opensearch"]["ready"] is False and res["pool_wake"]["lab-pool-elasticsearch"]["ready"] is True
    assert "emulator_errors" not in res  # the fallback ran it: not "the emulator is not available"
    assert all(v == 0 for v in mgr.demand().values())  # released when the run ends


async def test_a_primary_that_wakes_is_used_and_the_fallback_is_never_woken(tmp_path) -> None:
    mgr, kube = _mgr(tmp_path, up={"lab-pool-opensearch", "lab-pool-elasticsearch"})
    res = await mgr.run(mode="sandbox", command="curl -s $OPENSEARCH_URL lab:emulators=opensearch")
    assert set(kube.listed) == {"lab-pool-opensearch"} and kube.demand_at_job["lab-pool-elasticsearch"] == 0
    assert _env(kube.jobs[-1])["LAB_POOL"] == "opensearch" and "pool_fallbacks" not in res


async def test_when_both_fail_the_run_uses_the_primary_and_names_both(tmp_path) -> None:
    mgr, kube = _mgr(tmp_path, up=set())
    res = await mgr.run(mode="sandbox", command="rpk topic list")
    assert _env(kube.jobs[-1])["LAB_POOL"] == "redpanda" and "pool_fallbacks" not in res
    assert res["emulator_errors"] == [
        "lab-pool-redpanda did not start within 1 s (SEO_LAB_POOL_WAKE_SECONDS)",
        "lab-pool-kafka did not start within 1 s (SEO_LAB_POOL_WAKE_SECONDS)",
    ]


async def test_an_emulator_without_a_fallback_just_reports_its_wake_failure(tmp_path) -> None:
    mgr, kube = _mgr(tmp_path, up={"lab-pool-kafka", "lab-pool-elasticsearch"})
    res = await mgr.run(mode="sandbox", command="echo lab:emulators=keycloak")
    assert set(kube.listed) == {"lab-pool-keycloak"} and "pool_fallbacks" not in res
    assert res["emulator_errors"] == ["lab-pool-keycloak did not start within 1 s (SEO_LAB_POOL_WAKE_SECONDS)"]


# --- Cleanup in the fallbacks -------------------------------------------------------------------------------------


def _kafka_metadata_v4(topics: list[str]) -> bytes:
    def s(x: str) -> bytes:
        return struct.pack(">h", len(x)) + x.encode()

    body = struct.pack(">i", 0)  # throttle
    body += struct.pack(">i", 1) + struct.pack(">i", 1) + s("lab-pool-kafka") + struct.pack(">i", 9092) + struct.pack(">h", -1)
    body += s("cluster") + struct.pack(">i", 1)
    body += struct.pack(">i", len(topics))
    for t in topics:
        # error, name, is_internal; one partition: error, index, leader, replicas [1], isr [1]
        body += struct.pack(">h", 0) + s(t) + b"\x00" + struct.pack(">i", 1) + struct.pack(">hii", 0, 0, 1) + struct.pack(">ii", 1, 1) + struct.pack(">ii", 1, 1)
    return body


def test_kafka_lists_and_deletes_the_runs_topics_over_the_kafka_api() -> None:
    got: list[bytes] = []
    kafka = socket.socket()
    kafka.bind(("127.0.0.1", 0))
    kafka.listen(2)

    def recv_exact(conn: socket.socket, n: int) -> bytes:
        out = b""
        while len(out) < n:
            out += conn.recv(n - len(out))
        return out

    def serve() -> None:
        for _ in range(2):
            conn, _ = kafka.accept()
            with conn:
                req = recv_exact(conn, struct.unpack(">i", recv_exact(conn, 4))[0])
                got.append(req)
                api = struct.unpack(">h", req[:2])[0]
                resp = struct.pack(">i", 1) + (_kafka_metadata_v4(["lab-r1-orders", "lab-r2-x", "__consumer_offsets"]) if api == 3 else struct.pack(">ii", 0, 0))
                conn.sendall(struct.pack(">i", len(resp)) + resp)

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    try:
        assert cleanup(["kafka"], {"KAFKA_BOOTSTRAP_SERVERS": f"127.0.0.1:{kafka.getsockname()[1]}", "LAB_TOPIC_PREFIX": "lab-r1-"}) == []
    finally:
        kafka.close()
    t.join(5)
    assert [struct.unpack(">hh", r[:4]) for r in got] == [(3, 4), (20, 1)]  # Metadata v4, DeleteTopics v1 (Kafka 4)
    assert b"lab-r1-orders" in got[1] and b"lab-r2-x" not in got[1] and b"__consumer_offsets" not in got[1]


class _Fake(BaseHTTPRequestHandler):
    calls: ClassVar[list[tuple[str, str]]] = []

    def log_message(self, *a: Any) -> None:
        return

    def _do(self) -> None:
        self.calls.append((self.command, self.path))
        out = json.dumps([{"index": "lab-r1-a"}, {"index": "lab-r1-b"}]).encode() if self.command == "GET" else b"{}"
        self.send_response(200)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_DELETE = _do


def test_elasticsearch_deletes_the_runs_indices_by_name() -> None:
    _Fake.calls = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}"
        assert cleanup(["elasticsearch"], {"ELASTICSEARCH_URL": url, "OPENSEARCH_URL": url, "LAB_INDEX_PREFIX": "lab-r1-"}) == []
    finally:
        server.shutdown()
    assert _Fake.calls == [("GET", "/_cat/indices/lab-r1-*?h=index&format=json&expand_wildcards=all"), ("DELETE", "/lab-r1-a,lab-r1-b?expand_wildcards=all")]


def test_a_fallback_that_is_down_is_reported_not_fatal() -> None:
    errors = cleanup(["elasticsearch"], {"ELASTICSEARCH_URL": "http://127.0.0.1:9", "LAB_INDEX_PREFIX": "lab-r1-"})
    assert len(errors) == 1 and errors[0].startswith("elasticsearch cleanup: ")
    assert lab_pool.SETUP.get("kafka") is None and lab_pool.SETUP.get("elasticsearch") is None  # nothing to make per run


# --- Sidecar → pool (step 5) --------------------------------------------------------------------------------------

TEMPLATE: dict[str, Any] = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab"}]}}}}
JOB: dict[str, Any] = {"job_name": "seo-lab-x", "namespace": "jithendar", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}


def test_the_job_keeps_the_pool_values_a_sidecar_hid() -> None:
    chosen, _ = select("aws s3 ls", [], ["moto"])
    pool = pool_env(["localstack"], "r1", "jithendar")
    job = build_lab_job(TEMPLATE, mode="sandbox", command="aws s3 ls", emulators=chosen, extra_env=pool, **JOB)
    env = _env(job)
    assert env["AWS_ENDPOINT_URL"] == "http://127.0.0.1:5000"  # the sidecar still wins (D-238)
    shadow = json.loads(env["LAB_POOL_FALLBACK"])
    assert set(shadow) == {"moto"}
    assert shadow["moto"]["AWS_ENDPOINT_URL"] == "http://lab-pool-localstack.jithendar.svc.cluster.local:4566"
    assert shadow["moto"]["AWS_ACCESS_KEY_ID"] == pool["AWS_ACCESS_KEY_ID"]
    assert "AWS_REGION" not in shadow["moto"]  # same value on both sides: nothing to put back
    no_pool = _env(build_lab_job(TEMPLATE, mode="sandbox", command="aws s3 ls", emulators=chosen, **JOB))
    assert "LAB_POOL_FALLBACK" not in no_pool


def test_a_sidecar_that_does_not_answer_hands_its_service_to_the_pool() -> None:
    shadow = json.dumps({"moto": {"AWS_ENDPOINT_URL": "http://lab-pool-localstack:4566", "AWS_ACCESS_KEY_ID": "000000000001"}})
    environ = {"AWS_ENDPOINT_URL": "http://127.0.0.1:5000", "AWS_ACCESS_KEY_ID": "testing"}
    errors, took = pool_takes_over("moto:5000,postgres:5432", [], ["moto did not answer on port 5000 within 60s", "postgres did not answer on port 5432 within 60s"], shadow, environ)
    assert environ == {"AWS_ENDPOINT_URL": "http://lab-pool-localstack:4566", "AWS_ACCESS_KEY_ID": "000000000001"}
    assert errors == ["postgres did not answer on port 5432 within 60s"]  # postgres has no pool stand-in
    assert took == ["moto → the shared pool (AWS_ACCESS_KEY_ID, AWS_ENDPOINT_URL)"]
    environ = {"AWS_ENDPOINT_URL": "http://127.0.0.1:5000"}
    assert pool_takes_over("moto:5000", ["moto"], [], shadow, environ) == ([], []) and environ["AWS_ENDPOINT_URL"].endswith(":5000")
    assert pool_takes_over("moto:5000", [], ["moto did not answer"], "", environ) == (["moto did not answer"], [])
