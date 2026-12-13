"""The lab's shared emulator pool (D-238, KAN-98): off until listed, picked from the command, one space per run, and
that space deleted when the run ends."""

from __future__ import annotations

import json
import socket
import struct
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, ClassVar

import pytest

from app.execution import lab_pool
from app.execution.lab import build_lab_job
from app.execution.lab_pool import POOL, account_for, cleanup, pool_env, pool_for, setup

ALL = tuple(POOL)


@pytest.mark.parametrize(
    ("command", "want"),
    [
        ("aws s3 ls", ["localstack"]),
        ("python3 -c 'import boto3; boto3.client(\"s3\")'", ["localstack"]),
        ("kafka-topics.sh --list --bootstrap-server $KAFKA_BOOTSTRAP_SERVERS", ["redpanda"]),
        ("rpk topic create orders", ["redpanda"]),
        ("curl -s $OPENSEARCH_URL/_cat/indices", ["opensearch"]),
        ("kcadm.sh get realms", ["keycloak"]),
        ("gcloud pubsub topics create t && gcloud firestore indexes list", ["gcp-pubsub", "gcp-firestore"]),
        ("curl localhost:8080  # lab:emulators=keycloak,opensearch", ["opensearch", "keycloak"]),
        ("rabbitmqadmin list queues", ["rabbitmq"]),
        ("python3 -c 'import pika'", ["rabbitmq"]),
        ("nats pub greet hi", ["nats"]),
        ("clickhouse-client -q 'select 1'", ["clickhouse"]),
        ("curl $DEX_ISSUER/.well-known/openid-configuration", ["dex"]),
        ("ldapsearch -x -H $LDAP_URI -b $LDAP_BASE_DN", ["openldap"]),
        ("curl -s $PROMETHEUS_URL/api/v1/query?query=up", ["prometheus"]),
        ("telemetrygen traces --otlp-insecure", ["otel-collector"]),
        ("ls -la", []),
    ],
)
def test_a_command_gets_the_pool_emulators_it_needs(command: str, want: list[str]) -> None:
    assert pool_for(command, ALL) == want


def test_the_pool_is_off_until_the_owner_lists_emulators() -> None:
    assert pool_for("aws s3 ls", ()) == []
    assert pool_for("aws s3 ls && rpk topic list", ("redpanda",)) == ["redpanda"]
    assert pool_env([], "abc", "jithendar") == {}


def test_each_run_gets_its_own_space_and_only_emulator_credentials() -> None:
    a = pool_env(["localstack", "redpanda", "keycloak", "gcp-pubsub"], "a1b2c3", "jithendar")
    b = pool_env(["localstack"], "d4e5f6", "jithendar")
    assert a["AWS_ENDPOINT_URL"] == "http://lab-pool-localstack.jithendar.svc.cluster.local:4566"
    assert len(a["AWS_ACCESS_KEY_ID"]) == 12 and a["AWS_ACCESS_KEY_ID"].isdigit() and a["AWS_ACCESS_KEY_ID"] != b["AWS_ACCESS_KEY_ID"]
    assert a["AWS_ACCESS_KEY_ID"] == account_for("a1b2c3")
    assert (a["LAB_TOPIC_PREFIX"], a["KEYCLOAK_REALM"], a["PUBSUB_PROJECT_ID"]) == ("lab-a1b2c3-", "lab-a1b2c3", "lab-a1b2c3")
    assert (a["LAB_POOL"], a["LAB_RUN_ID"]) == ("localstack,redpanda,keycloak,gcp-pubsub", "a1b2c3")


def test_the_job_gets_the_pool_env_without_replacing_the_lab_settings() -> None:
    template = {"spec": {"template": {"spec": {"containers": [{"name": "lab", "image": "lab:{build}", "env": [{"name": "AWS_REGION", "value": "eu-west-1"}]}]}}}}
    kw = {"job_name": "seo-lab-x", "namespace": "jithendar", "command": "aws s3 ls", "capture": "none", "callback_url": "http://cb", "callback_token": "t", "deadline_s": 60, "ttl_s": 60}
    job = build_lab_job(template, mode="sandbox", extra_env={**pool_env(["localstack"], "r1", "jithendar"), "LAB_COMMAND": "rm -rf /"}, **kw)  # type: ignore[arg-type]
    env = {e["name"]: e.get("value") for e in job["spec"]["template"]["spec"]["containers"][0]["env"]}
    assert env["LAB_COMMAND"] == "aws s3 ls" and env["AWS_REGION"] == "eu-west-1"
    assert env["AWS_ENDPOINT_URL"].startswith("http://lab-pool-localstack.") and env["LAB_POOL"] == "localstack"


class _Fake(BaseHTTPRequestHandler):
    calls: ClassVar[list[tuple[str, str, str]]] = []
    routes: ClassVar[dict[tuple[str, str], tuple[int, bytes]]] = {}

    def log_message(self, *a: Any) -> None:
        return

    def _do(self) -> None:
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode() if n else ""
        self.calls.append((self.command, self.path, body + " " + (self.headers.get("Authorization") or "")))
        status, out = self.routes.get((self.command, self.path.split("?")[0]), (200, b""))
        if self.command == "POST" and "Action=ListQueues" in body:
            status, out = 200, b"<QueueUrl>http://x/000000000001/q1</QueueUrl>"
        self.send_response(status)
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_GET = do_POST = do_DELETE = do_PUT = _do


@pytest.fixture
def fake():
    _Fake.calls, _Fake.routes = [], {}
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"127.0.0.1:{server.server_address[1]}"
    server.shutdown()


def test_cleanup_deletes_the_runs_aws_buckets_objects_and_queues(fake: str) -> None:
    env = {"AWS_ENDPOINT_URL": f"http://{fake}", "AWS_ACCESS_KEY_ID": "123456789012"}
    _Fake.routes = {("GET", "/"): (200, b"<Name>b1</Name>"), ("GET", "/b1"): (200, b"")}
    assert cleanup(["localstack"], env) == []
    done = [(m, p) for m, p, _ in _Fake.calls]
    assert ("DELETE", "/b1") in done and any("Action=DeleteQueue" in b for _, _, b in _Fake.calls)
    assert all("Credential=123456789012/" in b for _, _, b in _Fake.calls)  # only this run's account


def test_keycloak_gets_a_realm_per_run_and_loses_it_after(fake: str) -> None:
    env = {"KEYCLOAK_URL": f"http://{fake}", "KEYCLOAK_REALM": "lab-r1", "KEYCLOAK_ADMIN": "admin", "KEYCLOAK_ADMIN_PASSWORD": "admin"}
    _Fake.routes = {("POST", "/realms/master/protocol/openid-connect/token"): (200, b'{"access_token": "tok"}'), ("POST", "/admin/realms"): (201, b"")}
    assert setup(["keycloak"], env) == [] and cleanup(["keycloak"], env) == []
    paths = [(m, p) for m, p, _ in _Fake.calls]
    assert ("POST", "/admin/realms") in paths and ("DELETE", "/admin/realms/lab-r1") in paths
    assert '"realm": "lab-r1"' in next(b for m, p, b in _Fake.calls if p == "/admin/realms")


def test_opensearch_pubsub_and_firestore_lose_only_the_runs_data(fake: str) -> None:
    env = {
        "OPENSEARCH_URL": f"http://{fake}", "LAB_INDEX_PREFIX": "lab-r1-",
        "PUBSUB_EMULATOR_HOST": fake, "PUBSUB_PROJECT_ID": "lab-r1",
        "FIRESTORE_EMULATOR_HOST": fake, "GOOGLE_CLOUD_PROJECT": "lab-r1",
    }
    _Fake.routes = {
        ("GET", "/v1/projects/lab-r1/topics"): (200, json.dumps({"topics": [{"name": "projects/lab-r1/topics/t"}]}).encode()),
        ("GET", "/v1/projects/lab-r1/subscriptions"): (200, json.dumps({"subscriptions": [{"name": "projects/lab-r1/subscriptions/s"}]}).encode()),
    }
    assert cleanup(["opensearch", "gcp-pubsub", "gcp-firestore"], env) == []
    deletes = [p for m, p, _ in _Fake.calls if m == "DELETE"]
    assert deletes == [
        "/lab-r1-*?expand_wildcards=all",
        "/v1/projects/lab-r1/subscriptions/s",
        "/v1/projects/lab-r1/topics/t",
        "/emulator/v1/projects/lab-r1/databases/(default)/documents",
    ]


def test_redpanda_deletes_the_runs_topics_over_the_kafka_api(fake: str) -> None:
    _Fake.routes = {("GET", "/topics"): (200, json.dumps(["lab-r1-orders", "lab-r2-x", "other"]).encode())}
    got: list[bytes] = []
    kafka = socket.socket()
    kafka.bind(("127.0.0.1", 0))
    kafka.listen(1)

    def serve() -> None:
        conn, _ = kafka.accept()
        with conn:
            size = struct.unpack(">i", conn.recv(4))[0]
            got.append(conn.recv(size))
            conn.sendall(struct.pack(">i", 4) + struct.pack(">i", 1))

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    # The HTTP proxy (:8082) and the broker are on the same host in the pool; here the fake HTTP server stands in.
    host, http_port = fake.split(":")
    orig = lab_pool._http
    lab_pool._http = lambda m, url, *a, **k: orig(m, url.replace(":8082", f":{http_port}"), *a, **k)  # type: ignore[assignment]
    try:
        assert cleanup(["redpanda"], {"KAFKA_BOOTSTRAP_SERVERS": f"{host}:{kafka.getsockname()[1]}", "LAB_TOPIC_PREFIX": "lab-r1-"}) == []
    finally:
        lab_pool._http = orig  # type: ignore[assignment]
        kafka.close()
    t.join(5)
    assert got and struct.unpack(">h", got[0][:2])[0] == 20  # DeleteTopics
    assert b"lab-r1-orders" in got[0] and b"lab-r2-x" not in got[0] and b"other" not in got[0]


def test_a_failing_emulator_is_reported_not_fatal() -> None:
    errors = cleanup(["opensearch"], {"OPENSEARCH_URL": "http://127.0.0.1:9", "LAB_INDEX_PREFIX": "lab-r1-"})
    assert len(errors) == 1 and errors[0].startswith("opensearch cleanup: ")


def test_the_runner_cleans_up_even_when_the_command_fails(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    from app import lab_runner

    calls: list[str] = []
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(lab_pool, "setup", lambda names, env: calls.append("setup") or [])
    monkeypatch.setattr(lab_pool, "cleanup", lambda names, env: calls.append("cleanup") or ["redpanda cleanup: down"])
    monkeypatch.setattr(lab_runner, "run_sandbox", lambda *a, **k: (calls.append("run") or (3, "", "boom", {})))
    monkeypatch.setattr(lab_runner, "_post_callback", lambda url, token, payload: sent.append(payload))
    for k, v in {"LAB_MODE": "sandbox", "LAB_COMMAND": "rpk topic list", "LAB_CALLBACK_URL": "http://cb", "LAB_CALLBACK_TOKEN": "t", "LAB_POOL": "redpanda"}.items():
        monkeypatch.setenv(k, v)
    assert lab_runner.main() == 0
    assert calls == ["setup", "run", "cleanup"]
    assert sent[0]["exit_code"] == 3 and sent[0]["emulators"] == ["redpanda"] and sent[0]["emulator_errors"] == ["redpanda cleanup: down"]


def test_the_setting_lists_known_emulators_only() -> None:
    from app.config import load_settings

    assert load_settings({"SEO_LAB_POOL_EMULATORS": "redpanda, nope ,keycloak"}).lab_pool_emulators == ("redpanda", "keycloak")
    assert load_settings({}).lab_pool_emulators == ()


async def test_a_cloud_call_runs_on_the_pool_when_its_emulator_is_on(web, monkeypatch: pytest.MonkeyPatch) -> None:
    from tests.test_drafting_and_lab import _lab_flow

    body = '```bash verify="sandbox"\naws s3 ls\n```\n\n```bash verify="sandbox"\ngcloud compute instances list\n```'
    ran: list[str] = []

    async def lab(blk: Any) -> dict[str, Any]:
        ran.append(blk.command)
        return {"exit_code": 0, "stdout": "", "stderr": "", "emulators": ["localstack"]}

    monkeypatch.setenv("SEO_LAB_POOL_EMULATORS", "localstack")
    flow = _lab_flow(web, body, lab_run=lab)
    await flow.verify()
    flags = {f["claim"]: f["reason"] for f in flow.state.document["fact_check_flags"]}
    assert ran == ["aws s3 ls"]  # the gcloud call has no emulator on: still "can't verify"
    assert flags["aws s3 ls"] == "Verified on emulator, not the real service: localstack"
    assert flags["gcloud compute instances list"].startswith("Can't verify in the lab")


def test_the_new_emulators_get_a_space_named_for_the_run() -> None:
    env = pool_env(["rabbitmq", "nats", "clickhouse", "dex", "openldap", "prometheus", "otel-collector"], "r1", "jithendar")
    assert env["AMQP_URL"] == "amqp://lab:lab@lab-pool-rabbitmq.jithendar.svc.cluster.local:5672/lab-r1"
    assert env["LAB_SUBJECT_PREFIX"] == "lab.r1." and env["CLICKHOUSE_DATABASE"] == "lab_r1"
    assert env["OIDC_ISSUER"] == "http://lab-pool-dex.jithendar.svc.cluster.local:5556/dex"
    assert env["LDAP_BASE_DN"] == "ou=lab-r1,dc=lab,dc=local" and env["LAB_RUN_LABEL"] == 'lab_run="r1"'
    assert env["OTEL_EXPORTER_OTLP_ENDPOINT"] == "http://lab-pool-otel.jithendar.svc.cluster.local:4318"
    assert env["OTEL_RESOURCE_ATTRIBUTES"] == "lab.run=r1"


def test_rabbitmq_clickhouse_and_prometheus_lose_only_the_runs_data(fake: str) -> None:
    env = {
        "RABBITMQ_MANAGEMENT_URL": f"http://{fake}", "RABBITMQ_VHOST": "lab-r1", "RABBITMQ_USER": "lab", "RABBITMQ_PASSWORD": "lab",
        "CLICKHOUSE_URL": f"http://{fake}", "CLICKHOUSE_USER": "lab", "CLICKHOUSE_PASSWORD": "lab", "CLICKHOUSE_DATABASE": "lab_r1",
        "PROMETHEUS_URL": f"http://{fake}", "LAB_RUN_LABEL": 'lab_run="r1"',
    }
    _Fake.routes = {("PUT", "/api/vhosts/lab-r1"): (201, b""), ("PUT", "/api/permissions/lab-r1/lab"): (201, b"")}
    assert setup(["rabbitmq", "clickhouse"], env) == []
    assert cleanup(["rabbitmq", "clickhouse", "prometheus"], env) == []
    calls = [(m, p.split("?")[0]) for m, p, _ in _Fake.calls]
    assert ("PUT", "/api/vhosts/lab-r1") in calls and ("DELETE", "/api/vhosts/lab-r1") in calls
    sql = [b.strip() for m, p, b in _Fake.calls if m == "POST" and p == "/"]
    assert sql == ["CREATE DATABASE IF NOT EXISTS lab_r1", "DROP DATABASE IF EXISTS lab_r1 SYNC"]
    prom = next(p for m, p, _ in _Fake.calls if "delete_series" in p)
    assert "lab_run%3D%22r1%22" in prom
    with pytest.raises(ValueError):
        lab_pool._ident("x; DROP DATABASE default")


def test_openldap_gets_an_ou_per_run_and_loses_its_whole_subtree() -> None:
    from app.execution.lab_pool import _int, _read_tlv, _str, _tlv

    ops: list[tuple[int, bytes]] = []
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(2)
    tree = ["ou=lab-r1,dc=lab,dc=local", "cn=a,ou=lab-r1,dc=lab,dc=local"]

    def reply(conn: socket.socket, mid: int, tag: int, body: bytes) -> None:
        conn.sendall(_tlv(0x30, _int(mid) + _tlv(tag, body)))

    def serve() -> None:
        for _ in range(2):
            conn, _ = srv.accept()
            with conn:
                buf = b""
                while True:
                    chunk = conn.recv(65536)
                    if not chunk:
                        break
                    buf += chunk
                    while len(buf) >= 2 and len(buf) >= 2 + buf[1]:
                        _, msg, end = _read_tlv(buf, 0)
                        buf = buf[end:]
                        _, mid, j = _read_tlv(msg, 0)
                        tag, op, _ = _read_tlv(msg, j)
                        n = int.from_bytes(mid, "big")
                        ops.append((tag, op))
                        ok = _int(0, 0x0A) + _str("") + _str("")
                        if tag == 0x60:
                            reply(conn, n, 0x61, ok)
                        elif tag == 0x68:
                            reply(conn, n, 0x69, ok)
                        elif tag == 0x63:
                            for dn in tree:
                                reply(conn, n, 0x64, _str(dn) + _tlv(0x30, b""))
                            reply(conn, n, 0x65, ok)
                        elif tag == 0x4A:
                            reply(conn, n, 0x6B, ok)

    t = threading.Thread(target=serve, daemon=True)
    t.start()
    env = {"LDAP_URI": f"ldap://127.0.0.1:{srv.getsockname()[1]}", "LDAP_BASE_DN": tree[0], "LDAP_BIND_DN": "cn=admin,dc=lab,dc=local", "LDAP_BIND_PASSWORD": "admin"}
    try:
        assert setup(["openldap"], env) == [] and cleanup(["openldap"], env) == []
    finally:
        t.join(5)
        srv.close()
    tags = [tag for tag, _ in ops if tag != 0x42]
    assert tags == [0x60, 0x68, 0x60, 0x63, 0x4A, 0x4A]
    assert tree[0].encode() in ops[1][1]
    assert [op for tag, op in ops if tag == 0x4A] == [tree[1].encode(), tree[0].encode()]  # leaves first
