"""The lab's shared emulator pool (D-238, KAN-98): heavy emulators that run once in namespace jithendar and serve every
sandbox lab run, instead of starting in each run's pod (the light ones are per-run sidecars, KAN-96).

    localstack      AWS (S3, SQS, DynamoDB, Lambda…)          lab-pool-localstack:4566
    redpanda        Kafka API                                 lab-pool-redpanda:9092 (HTTP proxy :8082)
    opensearch      OpenSearch / Elasticsearch API            lab-pool-opensearch:9200
    keycloak        OIDC / SAML identity provider             lab-pool-keycloak:8080
    gcp-pubsub      Google Cloud Pub/Sub emulator             lab-pool-gcp:8085
    gcp-firestore   Google Cloud Firestore emulator           lab-pool-gcp:8086
    rabbitmq        AMQP 0-9-1 broker (management API)        lab-pool-rabbitmq:5672 (:15672)
    nats            NATS (core, no JetStream)                 lab-pool-nats:4222
    clickhouse      ClickHouse                                lab-pool-clickhouse:8123 (native :9000)
    dex             OIDC provider (static client and user)    lab-pool-dex:5556
    openldap        LDAP directory                            lab-pool-openldap:389
    prometheus      Prometheus (remote write + OTLP in)       lab-pool-prometheus:9090
    otel-collector  OpenTelemetry Collector (debug exporter)  lab-pool-otel:4317 (gRPC) / :4318 (HTTP)
    browser         headless Chromium, Playwright run-server  lab-pool-browser:3000 (LAB_BROWSER_WS, D-259)

The browser (D-259, KAN-111) is the one pool emulator with internet access: its own pod (never a sidecar, which would
share the lab pod's network), egress to public addresses only. Each connection gets its own browser process, closed
when the run disconnects, so runs share no cookies or storage. Downloads are refused and every page it opens is logged
(seo-agent/lab/browser/server.js).

Fallbacks (D-251): when redpanda or opensearch does not become Ready within the wake time (SEO_LAB_POOL_WAKE_SECONDS),
the run uses its fallback instead, with the same env and its own space, deleted the same way:

    redpanda   → kafka          Apache Kafka in KRaft mode        lab-pool-kafka:9092 (topics lab-<run>-…)
    opensearch → elasticsearch  Elasticsearch, security off       lab-pool-elasticsearch:9200 (indices lab-<run>-…)

Off until the owner lists the emulators to use in SEO_LAB_POOL_EMULATORS (and scales their Deployments up in
jithendar.com kubernetes/seo-agent-55-lab-pool.yaml): pool memory, the AWS default (moto sidecar or LocalStack) and
which emulators are worth running are the owner's decisions (plan, step 7).

A run uses an emulator when its command needs it (the command scan, as for tools) or names it with
`lab:emulators=opensearch,keycloak` anywhere in the command. Each run gets its own space in a shared emulator and that
space is deleted when the run ends, by the lab runner in the run's own pod:

    localstack      its own AWS account (the access key is a 12-digit account id); S3 buckets and SQS queues deleted
    redpanda        topics named LAB_TOPIC_PREFIX (lab-<run>-…); deleted
    opensearch      indices named LAB_INDEX_PREFIX (lab-<run>-…); deleted
    keycloak        its own realm (KEYCLOAK_REALM), created before the command and deleted after
    gcp-pubsub      its own project (lab-<run>); topics and subscriptions deleted
    gcp-firestore   its own project (lab-<run>); documents deleted
    rabbitmq        its own vhost (lab-<run>), created before the command and deleted after (D-240)
    nats            subjects under LAB_SUBJECT_PREFIX (lab.<run>.); core NATS keeps nothing, so nothing to delete
    clickhouse      its own database (lab_<run>), created before and dropped after
    dex             nothing per run: one static client and user, memory storage (tokens expire)
    openldap        its own OU (ou=lab-<run>,dc=lab,dc=local), created before and deleted with everything under it
    prometheus      series a run writes carry LAB_RUN_LABEL (lab_run="<run>"); deleted through the admin API
    otel-collector  nothing kept: it prints what it receives to its log
    browser         nothing kept: a browser per connection, closed when the run disconnects

Standard library only: the lab image runs this file too (app/lab_runner.py).
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import socket
import struct
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass, field

from .lab_tools import commands_in

_TAG_RE = re.compile(r"lab:emulators=([a-z0-9,_-]+)")


@dataclass(frozen=True)
class PoolEmulator:
    name: str
    service: str
    commands: tuple[str, ...] = ()  # command names that need it (commands_in)
    patterns: tuple[str, ...] = ()  # or text in the command that needs it
    env: dict[str, str] = field(default_factory=dict)  # {host}, {run}, {account} filled in
    example: str = ""  # D-279: one connect command the writer is shown; it selects this emulator (a test checks)


POOL: dict[str, PoolEmulator] = {
    e.name: e
    for e in (
        PoolEmulator(
            "localstack", "lab-pool-localstack",
            commands=("aws", "awslocal", "tflocal", "samlocal", "cdklocal"),
            patterns=(r"\bimport boto3\b", r"\bboto3\.",),
            env={
                "AWS_ENDPOINT_URL": "http://{host}:4566", "AWS_ACCESS_KEY_ID": "{account}", "AWS_SECRET_ACCESS_KEY": "test",
                "AWS_DEFAULT_REGION": "us-east-1", "AWS_REGION": "us-east-1", "LOCALSTACK_HOST": "{host}:4566",
            },
            example='python3 -c "import boto3; s3 = boto3.client(\'s3\'); s3.create_bucket(Bucket=\'demo\'); print([b[\'Name\'] for b in s3.list_buckets()[\'Buckets\']])"',
        ),
        PoolEmulator(
            "redpanda", "lab-pool-redpanda",
            commands=("rpk", "kcat", "kafkacat", "kafka-topics", "kafka-console-producer", "kafka-console-consumer"),
            patterns=(r"\bkafka-[a-z-]+\.sh\b",),
            env={"KAFKA_BOOTSTRAP_SERVERS": "{host}:9092", "RPK_BROKERS": "{host}:9092", "LAB_TOPIC_PREFIX": "lab-{run}-"},
            example='rpk topic create "${LAB_TOPIC_PREFIX}demo" && rpk topic list',
        ),
        PoolEmulator(
            "opensearch", "lab-pool-opensearch",
            patterns=(r"\bopensearch", r":9200\b"),
            env={"OPENSEARCH_URL": "http://{host}:9200", "ELASTICSEARCH_URL": "http://{host}:9200", "LAB_INDEX_PREFIX": "lab-{run}-"},
            example='curl -s "$OPENSEARCH_URL/_cluster/health" | jq .status',
        ),
        PoolEmulator(
            "keycloak", "lab-pool-keycloak",
            commands=("kcadm.sh", "kcadm"),
            patterns=(r"\bkeycloak",),
            env={"KEYCLOAK_URL": "http://{host}:8080", "KEYCLOAK_REALM": "lab-{run}", "KEYCLOAK_ADMIN": "admin", "KEYCLOAK_ADMIN_PASSWORD": "admin"},
            example='curl -s "$KEYCLOAK_URL/realms/$KEYCLOAK_REALM/.well-known/openid-configuration" | jq .issuer',
        ),
        PoolEmulator(
            "gcp-pubsub", "lab-pool-gcp",
            patterns=(r"\bgcloud\s+pubsub\b", r"google\.cloud\s+import\s+pubsub", r"\bpubsub_v1\b"),
            env={
                "PUBSUB_EMULATOR_HOST": "{host}:8085", "PUBSUB_PROJECT_ID": "lab-{run}", "CLOUDSDK_CORE_PROJECT": "lab-{run}",
                "CLOUDSDK_API_ENDPOINT_OVERRIDES_PUBSUB": "http://{host}:8085/",
            },
            example='curl -s -X PUT "http://$PUBSUB_EMULATOR_HOST/v1/projects/$PUBSUB_PROJECT_ID/topics/demo"  # lab:emulators=gcp-pubsub',
        ),
        PoolEmulator(
            "gcp-firestore", "lab-pool-gcp",
            patterns=(r"\bgcloud\s+firestore\b", r"google\.cloud\s+import\s+firestore", r"\bfirestore\.Client\b"),
            env={"FIRESTORE_EMULATOR_HOST": "{host}:8086", "GOOGLE_CLOUD_PROJECT": "lab-{run}", "CLOUDSDK_CORE_PROJECT": "lab-{run}"},
            example='curl -s "http://$FIRESTORE_EMULATOR_HOST/"  # lab:emulators=gcp-firestore',
        ),
        # D-240: the pool emulators D-238 left out. Test credentials only (lab/lab, admin/admin), set in their images.
        PoolEmulator(
            "rabbitmq", "lab-pool-rabbitmq",
            commands=("rabbitmqadmin",),
            patterns=(r"\bamqps?://", r"\bimport pika\b", r"\bpika\.", r"\brabbitmq", r":5672\b", r":15672\b"),
            env={
                "AMQP_URL": "amqp://lab:lab@{host}:5672/lab-{run}", "RABBITMQ_URL": "amqp://lab:lab@{host}:5672/lab-{run}",
                "RABBITMQ_MANAGEMENT_URL": "http://{host}:15672", "RABBITMQ_VHOST": "lab-{run}",
                "RABBITMQ_USER": "lab", "RABBITMQ_PASSWORD": "lab",
            },
            example='curl -s -u "$RABBITMQ_USER:$RABBITMQ_PASSWORD" "$RABBITMQ_MANAGEMENT_URL/api/overview" | jq .rabbitmq_version',
        ),
        PoolEmulator(
            "nats", "lab-pool-nats",
            commands=("nats",),
            patterns=(r"\bnats://", r"\bimport nats\b", r":4222\b"),
            env={"NATS_URL": "nats://{host}:4222", "LAB_SUBJECT_PREFIX": "lab.{run}."},
            example='python3 -c "import os, socket; h, p = os.environ[\'NATS_URL\'][7:].split(\':\'); print(socket.create_connection((h, int(p)), 5).recv(200))"  # lab:emulators=nats',
        ),
        PoolEmulator(
            "clickhouse", "lab-pool-clickhouse",
            commands=("clickhouse-client", "clickhouse"),
            patterns=(r"\bclickhouse", r":8123\b"),
            env={
                "CLICKHOUSE_HOST": "{host}", "CLICKHOUSE_PORT": "9000", "CLICKHOUSE_URL": "http://{host}:8123",
                "CLICKHOUSE_USER": "lab", "CLICKHOUSE_PASSWORD": "lab", "CLICKHOUSE_DATABASE": "lab_{run}",
            },
            example='curl -s "$CLICKHOUSE_URL/?user=$CLICKHOUSE_USER&password=$CLICKHOUSE_PASSWORD" --data-binary \'SELECT version()\'',
        ),
        PoolEmulator(
            "dex", "lab-pool-dex",
            patterns=(r"\bdex\b", r"\$\{?(DEX|OIDC)_ISSUER", r"/dex/", r":5556\b"),
            env={
                "DEX_ISSUER": "http://{host}:5556/dex", "OIDC_ISSUER": "http://{host}:5556/dex",
                "OIDC_CLIENT_ID": "lab", "OIDC_CLIENT_SECRET": "lab", "OIDC_USERNAME": "lab@example.com", "OIDC_PASSWORD": "lab",
            },
            example='curl -s "$DEX_ISSUER/.well-known/openid-configuration" | jq .issuer',
        ),
        PoolEmulator(
            "openldap", "lab-pool-openldap",
            commands=("ldapsearch", "ldapadd", "ldapmodify", "ldapdelete", "ldapwhoami", "ldappasswd"),
            patterns=(r"\bldaps?://", r"\bimport ldap3\b", r"\bldap3\.", r"\bopenldap"),
            env={
                "LDAP_URI": "ldap://{host}:389", "LDAP_BASE_DN": "ou=lab-{run},dc=lab,dc=local", "LDAP_ROOT_DN": "dc=lab,dc=local",
                "LDAP_BIND_DN": "cn=admin,dc=lab,dc=local", "LDAP_BIND_PASSWORD": "admin",
            },
            example='h=${LDAP_URI#ldap://}; nc -zv -w 3 "${h%:*}" "${h##*:}"  # lab:emulators=openldap',
        ),
        PoolEmulator(
            "prometheus", "lab-pool-prometheus",
            patterns=(r"\$\{?PROMETHEUS_URL", r":9090\b", r"/api/v1/(query|query_range|write|otlp|series|labels)\b"),
            env={"PROMETHEUS_URL": "http://{host}:9090", "LAB_RUN_LABEL": 'lab_run="{run}"', "LAB_RUN_ID_LABEL": "{run}"},
            example='curl -s "$PROMETHEUS_URL/api/v1/query?query=up" | jq .status',
        ),
        PoolEmulator(
            "otel-collector", "lab-pool-otel",
            commands=("telemetrygen", "otel-cli"),
            patterns=(r"\bOTEL_EXPORTER_OTLP", r":431[78]\b", r"\botelcol\b", r"\bopentelemetry-instrument\b"),
            env={
                "OTEL_EXPORTER_OTLP_ENDPOINT": "http://{host}:4318", "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
                "OTEL_RESOURCE_ATTRIBUTES": "lab.run={run}", "OTEL_SERVICE_NAME": "lab-{run}",
            },
            example='curl -s -X POST "$OTEL_EXPORTER_OTLP_ENDPOINT/v1/traces" -H \'Content-Type: application/json\' -d \'{"resourceSpans": []}\'',
        ),
        # D-259: Playwright clients connect with chromium.connect(os.environ["LAB_BROWSER_WS"]); the lab pod has no
        # browser of its own, so any Playwright command needs this one.
        PoolEmulator(
            "browser", "lab-pool-browser",
            commands=("playwright", "playwright-core"),
            patterns=(r"\bplaywright", r"\bLAB_BROWSER_WS\b", r"\bchromium\.connect\b"),
            env={"LAB_BROWSER_WS": "ws://{host}:3000/"},
            example='python3 -c "import os; from playwright.sync_api import sync_playwright; print(sync_playwright().start().chromium.connect(os.environ[\'LAB_BROWSER_WS\']).version)"',
        ),
    )
}


# D-251: used only when the primary did not become Ready within the wake time. Same env keys as the primary, so the
# command does not change; `LAB_POOL` names the fallback, so the run's result (and its flag) says which one ran.
FALLBACKS: dict[str, PoolEmulator] = {
    "redpanda": PoolEmulator(
        "kafka", "lab-pool-kafka",
        env={"KAFKA_BOOTSTRAP_SERVERS": "{host}:9092", "RPK_BROKERS": "{host}:9092", "LAB_TOPIC_PREFIX": "lab-{run}-"},
    ),
    "opensearch": PoolEmulator(
        "elasticsearch", "lab-pool-elasticsearch",
        env={"OPENSEARCH_URL": "http://{host}:9200", "ELASTICSEARCH_URL": "http://{host}:9200", "LAB_INDEX_PREFIX": "lab-{run}-"},
    ),
}


def pool_for(command: str, enabled: tuple[str, ...] | list[str], tags: tuple[str, ...] | list[str] = ()) -> list[str]:
    """The enabled pool emulators this command needs, in POOL order. `tags`: pool names the run asked for in its
    `emulators` list (D-259), as `lab:emulators=` in the command."""
    if not enabled:
        return []
    names = set(commands_in(command))
    tagged = {n for m in _TAG_RE.finditer(command) for n in m.group(1).split(",")} | {t.strip().lower() for t in tags}
    out = []
    for e in POOL.values():
        if e.name not in enabled:
            continue
        if e.name in tagged or names & set(e.commands) or any(re.search(p, command, re.IGNORECASE) for p in e.patterns):
            out.append(e.name)
    return out


def connect_lines(names: tuple[str, ...] | list[str]) -> list[str]:
    """For the writer, one line per enabled pool emulator: the env a run gets (the run's own names as <run>) and its
    connect example, from POOL (D-279). The host is the Service's short name, which resolves in the lab's namespace."""
    out = []
    for n in names:
        e = POOL.get(n)
        if e is None:
            continue
        env = {k: v.format(host=e.service, run="<run>", account="<account id>") for k, v in e.env.items()}
        shown = ", ".join(f"{k}={v}" if len(v) <= 48 else k for k, v in env.items())
        out.append(f"{n}: env {shown}" + (f"; e.g. `{e.example}`" if e.example else ""))
    return out


def account_for(run_id: str) -> str:
    """A 12-digit AWS account id for this run: LocalStack keeps every account's resources apart."""
    n = int(hashlib.sha256(run_id.encode()).hexdigest(), 16) % 10**12
    return f"{n or 1:012d}"


def run_key(run_id: str) -> str:
    return re.sub(r"[^a-z0-9]", "", run_id.lower())[:16] or "run"


def pool_env(names: list[str], run_id: str, namespace: str, fallbacks: frozenset[str] | set[str] = frozenset()) -> dict[str, str]:
    """The env a run's lab container gets for its pool emulators (never secrets: emulator test credentials only).
    `fallbacks`: names whose FALLBACKS entry serves this run instead (D-251)."""
    if not names:
        return {}
    run = run_key(run_id)
    used = [FALLBACKS[n] if n in fallbacks and n in FALLBACKS else POOL[n] for n in names]
    env: dict[str, str] = {"LAB_POOL": ",".join(e.name for e in used), "LAB_RUN_ID": run}
    for e in used:
        host = f"{e.service}.{namespace}.svc.cluster.local"
        for k, v in e.env.items():
            env.setdefault(k, v.format(host=host, run=run, account=account_for(run)))
    return env


# --- Setup and cleanup, run in the lab pod (app/lab_runner.py) -----------------------------------------------------


def _http(method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None, timeout: float = 10) -> tuple[int, bytes]:
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})  # noqa: S310 - in-cluster emulator URLs only
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 - in-cluster emulator URLs only
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def _aws_auth(env: dict[str, str], service: str) -> dict[str, str]:
    # LocalStack reads the account from the access key in the Authorization header; it does not check the signature.
    key = env["AWS_ACCESS_KEY_ID"]
    return {"Authorization": f"AWS4-HMAC-SHA256 Credential={key}/20260101/us-east-1/{service}/aws4_request, SignedHeaders=host, Signature=0"}


def _clean_localstack(env: dict[str, str]) -> None:
    base = env["AWS_ENDPOINT_URL"].rstrip("/")
    _, body = _http("GET", base + "/", headers=_aws_auth(env, "s3"))
    for bucket in re.findall(r"<Name>([^<]+)</Name>", body.decode(errors="replace")):
        b = urllib.parse.quote(bucket)
        while True:
            _, listing = _http("GET", f"{base}/{b}?list-type=2", headers=_aws_auth(env, "s3"))
            keys = re.findall(r"<Key>([^<]+)</Key>", listing.decode(errors="replace"))
            for k in keys:
                _http("DELETE", f"{base}/{b}/{urllib.parse.quote(k)}", headers=_aws_auth(env, "s3"))
            if not keys:
                break
        _http("DELETE", f"{base}/{b}", headers=_aws_auth(env, "s3"))
    form = {"Content-Type": "application/x-www-form-urlencoded", **_aws_auth(env, "sqs")}
    _, body = _http("POST", base + "/", b"Action=ListQueues&Version=2012-11-05", form)
    for q in re.findall(r"<QueueUrl>([^<]+)</QueueUrl>", body.decode(errors="replace")):
        _http("POST", base + "/", urllib.parse.urlencode({"Action": "DeleteQueue", "Version": "2012-11-05", "QueueUrl": q}).encode(), form)


def _s16(s: str) -> bytes:
    b = s.encode()
    return struct.pack(">h", len(b)) + b


def _kafka_call(bootstrap: str, api_key: int, version: int, body: bytes, timeout: float = 10) -> bytes:
    """One Kafka request (non-flexible header v1) and its response body (after the correlation id)."""
    host, port = bootstrap.rsplit(":", 1)
    msg = struct.pack(">hhi", api_key, version, 1) + _s16("lab-pool") + body
    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.sendall(struct.pack(">i", len(msg)) + msg)
        head = b""
        while len(head) < 4:
            chunk = sock.recv(4 - len(head))
            if not chunk:
                raise RuntimeError("kafka: connection closed")
            head += chunk
        left, out = struct.unpack(">i", head)[0], b""
        while left > 0:
            chunk = sock.recv(min(65536, left))
            if not chunk:
                break
            out += chunk
            left -= len(chunk)
    return out[4:]


def _kafka_delete_topics(bootstrap: str, topics: list[str], timeout: float = 10, version: int = 0) -> None:
    """Kafka DeleteTopics (API key 20): the one request this needs, so no Kafka client in the image. v0 and v1 have the
    same request; Kafka 4 dropped v0 (KIP-896), so the kafka fallback asks for v1."""
    body = struct.pack(">i", len(topics)) + b"".join(_s16(t) for t in topics) + struct.pack(">i", int(timeout * 1000))
    _kafka_call(bootstrap, 20, version, body, timeout)


def _kafka_topics(bootstrap: str, timeout: float = 10) -> list[str]:
    """Every topic name, from a Kafka Metadata v4 request (API key 3; Kafka 4 dropped v0-v3, KIP-896)."""
    data = _kafka_call(bootstrap, 3, 4, struct.pack(">ib", -1, 0), timeout)  # all topics, never create one
    i = 4  # throttle_time_ms

    def i16() -> int:
        nonlocal i
        i += 2
        return int(struct.unpack(">h", data[i - 2 : i])[0])

    def i32() -> int:
        nonlocal i
        i += 4
        return int(struct.unpack(">i", data[i - 4 : i])[0])

    def string() -> str:
        nonlocal i
        n = i16()
        if n < 0:
            return ""
        i += n
        return data[i - n : i].decode(errors="replace")

    for _ in range(i32()):  # brokers: node_id, host, port, rack
        i32(), string(), i32(), string()
    string()  # cluster_id
    i32()  # controller_id
    names = []
    for _ in range(i32()):
        i16()  # error_code
        names.append(string())
        i += 1  # is_internal
        for _ in range(i32()):  # partitions: error_code, index, leader, replicas[], isr[]
            i16(), i32(), i32()
            for _ in range(2):  # replica and ISR node ids
                n = i32()
                i += 4 * n
    return names


def _clean_redpanda(env: dict[str, str]) -> None:
    host = env["KAFKA_BOOTSTRAP_SERVERS"].rsplit(":", 1)[0]
    _, body = _http("GET", f"http://{host}:8082/topics")
    prefix = env["LAB_TOPIC_PREFIX"]
    topics = [t for t in json.loads(body or b"[]") if isinstance(t, str) and t.startswith(prefix)]
    if topics:
        _kafka_delete_topics(env["KAFKA_BOOTSTRAP_SERVERS"], topics)


def _clean_opensearch(env: dict[str, str]) -> None:
    _http("DELETE", f"{env['OPENSEARCH_URL'].rstrip('/')}/{env['LAB_INDEX_PREFIX']}*?expand_wildcards=all")


def _clean_kafka(env: dict[str, str]) -> None:
    """D-251: Kafka has no HTTP proxy (Redpanda's :8082), so the topics are listed over the Kafka API too."""
    prefix = env["LAB_TOPIC_PREFIX"]
    topics = [t for t in _kafka_topics(env["KAFKA_BOOTSTRAP_SERVERS"]) if t.startswith(prefix)]
    if topics:
        _kafka_delete_topics(env["KAFKA_BOOTSTRAP_SERVERS"], topics, version=1)


def _clean_elasticsearch(env: dict[str, str]) -> None:
    """D-251: the run's indices by name (Elasticsearch refuses wildcard deletes unless told otherwise)."""
    base, prefix = env["ELASTICSEARCH_URL"].rstrip("/"), env["LAB_INDEX_PREFIX"]
    status, body = _http("GET", f"{base}/_cat/indices/{urllib.parse.quote(prefix)}*?h=index&format=json&expand_wildcards=all")
    if status == 404:
        return
    if status != 200:
        raise RuntimeError(f"elasticsearch list indices: HTTP {status} {body[:120]!r}")
    names = [str(x.get("index")) for x in json.loads(body or b"[]") if str(x.get("index") or "").startswith(prefix)]
    if names:
        status, body = _http("DELETE", f"{base}/{urllib.parse.quote(','.join(names), safe=',')}?expand_wildcards=all")
        if status not in (200, 404):
            raise RuntimeError(f"elasticsearch delete indices: HTTP {status} {body[:120]!r}")


def _keycloak_token(env: dict[str, str]) -> str:
    form = urllib.parse.urlencode({"grant_type": "password", "client_id": "admin-cli", "username": env["KEYCLOAK_ADMIN"], "password": env["KEYCLOAK_ADMIN_PASSWORD"]}).encode()
    status, body = _http("POST", f"{env['KEYCLOAK_URL']}/realms/master/protocol/openid-connect/token", form, {"Content-Type": "application/x-www-form-urlencoded"})
    if status != 200:
        raise RuntimeError(f"keycloak admin token: HTTP {status}")
    return str(json.loads(body)["access_token"])


def _setup_keycloak(env: dict[str, str]) -> None:
    token = _keycloak_token(env)
    status, _ = _http("POST", f"{env['KEYCLOAK_URL']}/admin/realms", json.dumps({"realm": env["KEYCLOAK_REALM"], "enabled": True}).encode(), {"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    if status not in (201, 409):
        raise RuntimeError(f"keycloak realm {env['KEYCLOAK_REALM']}: HTTP {status}")


def _clean_keycloak(env: dict[str, str]) -> None:
    token = _keycloak_token(env)
    _http("DELETE", f"{env['KEYCLOAK_URL']}/admin/realms/{env['KEYCLOAK_REALM']}", headers={"Authorization": f"Bearer {token}"})


def _clean_pubsub(env: dict[str, str]) -> None:
    base, project = f"http://{env['PUBSUB_EMULATOR_HOST']}/v1/projects/{env['PUBSUB_PROJECT_ID']}", env["PUBSUB_PROJECT_ID"]
    for kind, key in (("subscriptions", "subscriptions"), ("topics", "topics")):
        _, body = _http("GET", f"{base}/{kind}")
        for item in json.loads(body or b"{}").get(key, []):
            name = item.get("name", "")
            if name.startswith(f"projects/{project}/"):
                _http("DELETE", f"http://{env['PUBSUB_EMULATOR_HOST']}/v1/{name}")


def _clean_firestore(env: dict[str, str]) -> None:
    _http("DELETE", f"http://{env['FIRESTORE_EMULATOR_HOST']}/emulator/v1/projects/{env['GOOGLE_CLOUD_PROJECT']}/databases/(default)/documents")


def _rabbit(env: dict[str, str], method: str, path: str, body: dict[str, str] | None = None) -> int:
    auth = base64.b64encode(f"{env['RABBITMQ_USER']}:{env['RABBITMQ_PASSWORD']}".encode()).decode()
    headers = {"Authorization": f"Basic {auth}", "Content-Type": "application/json"}
    status, _ = _http(method, env["RABBITMQ_MANAGEMENT_URL"].rstrip("/") + path, json.dumps(body).encode() if body is not None else None, headers)
    return status


def _setup_rabbitmq(env: dict[str, str]) -> None:
    vhost = urllib.parse.quote(env["RABBITMQ_VHOST"], safe="")
    for path, body in ((f"/api/vhosts/{vhost}", {}), (f"/api/permissions/{vhost}/{env['RABBITMQ_USER']}", {"configure": ".*", "write": ".*", "read": ".*"})):
        status = _rabbit(env, "PUT", path, body)
        if status not in (201, 204):
            raise RuntimeError(f"rabbitmq {path}: HTTP {status}")


def _clean_rabbitmq(env: dict[str, str]) -> None:
    _rabbit(env, "DELETE", f"/api/vhosts/{urllib.parse.quote(env['RABBITMQ_VHOST'], safe='')}")


def _clickhouse(env: dict[str, str], sql: str) -> None:
    headers = {"X-ClickHouse-User": env["CLICKHOUSE_USER"], "X-ClickHouse-Key": env["CLICKHOUSE_PASSWORD"]}
    status, body = _http("POST", env["CLICKHOUSE_URL"].rstrip("/") + "/", sql.encode(), headers)
    if status != 200:
        raise RuntimeError(f"clickhouse `{sql}`: HTTP {status} {body[:120]!r}")


def _setup_clickhouse(env: dict[str, str]) -> None:
    _clickhouse(env, f"CREATE DATABASE IF NOT EXISTS {_ident(env['CLICKHOUSE_DATABASE'])}")


def _clean_clickhouse(env: dict[str, str]) -> None:
    _clickhouse(env, f"DROP DATABASE IF EXISTS {_ident(env['CLICKHOUSE_DATABASE'])} SYNC")


def _ident(name: str) -> str:
    if not re.fullmatch(r"[a-z0-9_]+", name):
        raise ValueError(f"not a plain identifier: {name!r}")
    return name


def _clean_prometheus(env: dict[str, str]) -> None:
    base = env["PROMETHEUS_URL"].rstrip("/")
    match = urllib.parse.quote("{" + env["LAB_RUN_LABEL"] + "}")
    status, body = _http("POST", f"{base}/api/v1/admin/tsdb/delete_series?match[]={match}")
    if status not in (200, 204):
        raise RuntimeError(f"prometheus delete_series: HTTP {status} {body[:120]!r}")
    _http("POST", f"{base}/api/v1/admin/tsdb/clean_tombstones")


# --- A minimal LDAP v3 client (BER by hand: bind, add, search, delete), standard library only ----------------------


def _ber_len(n: int) -> bytes:
    if n < 0x80:
        return bytes([n])
    b = n.to_bytes((n.bit_length() + 7) // 8, "big")
    return bytes([0x80 | len(b)]) + b


def _tlv(tag: int, content: bytes) -> bytes:
    return bytes([tag]) + _ber_len(len(content)) + content


def _int(n: int, tag: int = 0x02) -> bytes:
    return _tlv(tag, n.to_bytes(max(1, (n.bit_length() + 8) // 8), "big", signed=True))


def _str(s: str, tag: int = 0x04) -> bytes:
    return _tlv(tag, s.encode())


def _read_tlv(data: bytes, i: int) -> tuple[int, bytes, int]:
    """(tag, content, next index) of the element at data[i]."""
    tag, n = data[i], data[i + 1]
    i += 2
    if n & 0x80:
        k = n & 0x7F
        n, i = int.from_bytes(data[i : i + k], "big"), i + k
    return tag, data[i : i + n], i + n


class _Ldap:
    def __init__(self, uri: str, timeout: float = 10):
        hostport = uri.split("://", 1)[1].rstrip("/")
        host, _, port = hostport.partition(":")
        self.sock = socket.create_connection((host, int(port or 389)), timeout=timeout)
        self.msg_id = 0
        self.buf = b""

    def _send(self, op: bytes) -> int:
        self.msg_id += 1
        self.sock.sendall(_tlv(0x30, _int(self.msg_id) + op))
        return self.msg_id

    def _take(self) -> bytes | None:
        """One whole LDAPMessage's content from the buffer, or None until it has all arrived."""
        if len(self.buf) < 2:
            return None
        n, head = self.buf[1], 2
        if n & 0x80:
            head += n & 0x7F
            if len(self.buf) < head:
                return None
            n = int.from_bytes(self.buf[2:head], "big")
        if len(self.buf) < head + n:
            return None
        content, self.buf = self.buf[head : head + n], self.buf[head + n :]
        return content

    def _recv(self) -> tuple[int, bytes]:
        """The next message's protocolOp tag and content."""
        while (content := self._take()) is None:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise RuntimeError("ldap: connection closed")
            self.buf += chunk
        _, _, j = _read_tlv(content, 0)  # messageID
        op_tag, op, _ = _read_tlv(content, j)
        return op_tag, op

    @staticmethod
    def _result(op: bytes) -> tuple[int, str]:
        _, code, j = _read_tlv(op, 0)
        _, _, j = _read_tlv(op, j)
        _, msg, _ = _read_tlv(op, j)
        return int.from_bytes(code, "big"), msg.decode(errors="replace")

    def call(self, op: bytes, want: int, ok: tuple[int, ...] = (0,)) -> int:
        self._send(op)
        tag, content = self._recv()
        code, msg = self._result(content)
        if tag != want or code not in ok:
            raise RuntimeError(f"ldap: result {code} {msg}".strip())
        return code

    def bind(self, dn: str, password: str) -> None:
        self.call(_tlv(0x60, _int(3) + _str(dn) + _str(password, 0x80)), 0x61)

    def add(self, dn: str, attrs: dict[str, list[str]], ok: tuple[int, ...] = (0,)) -> int:
        body = b"".join(_tlv(0x30, _str(k) + _tlv(0x31, b"".join(_str(v) for v in vs))) for k, vs in attrs.items())
        return self.call(_tlv(0x68, _str(dn) + _tlv(0x30, body)), 0x69, ok)

    def delete(self, dn: str) -> None:
        self.call(_str(dn, 0x4A), 0x6B, (0, 32))  # 32: already gone

    def subtree(self, base: str) -> list[str]:
        """Every DN at and under base (empty when base does not exist)."""
        flt = _str("objectClass", 0x87)  # (objectClass=*)
        req = _str(base) + _int(2, 0x0A) + _int(0, 0x0A) + _int(0) + _int(0) + _tlv(0x01, b"\x00") + flt + _tlv(0x30, _str("1.1"))
        self._send(_tlv(0x63, req))
        dns: list[str] = []
        while True:
            tag, content = self._recv()
            if tag == 0x64:
                _, dn, _ = _read_tlv(content, 0)
                dns.append(dn.decode())
            elif tag == 0x65:
                code, msg = self._result(content)
                if code not in (0, 32):
                    raise RuntimeError(f"ldap search: result {code} {msg}".strip())
                return dns

    def close(self) -> None:
        try:
            self.sock.sendall(_tlv(0x30, _int(self.msg_id + 1) + bytes([0x42, 0])))
        finally:
            self.sock.close()


def _ldap(env: dict[str, str]) -> _Ldap:
    c = _Ldap(env["LDAP_URI"])
    c.bind(env["LDAP_BIND_DN"], env["LDAP_BIND_PASSWORD"])
    return c


def _setup_openldap(env: dict[str, str]) -> None:
    c = _ldap(env)
    try:
        ou = env["LDAP_BASE_DN"].split(",", 1)[0].split("=", 1)[1]
        c.add(env["LDAP_BASE_DN"], {"objectClass": ["organizationalUnit"], "ou": [ou]}, ok=(0, 68))  # 68: already there
    finally:
        c.close()


def _clean_openldap(env: dict[str, str]) -> None:
    c = _ldap(env)
    try:
        for dn in sorted(c.subtree(env["LDAP_BASE_DN"]), key=lambda d: d.count(","), reverse=True):  # leaves first
            c.delete(dn)
    finally:
        c.close()


SETUP: dict[str, Callable[[dict[str, str]], None]] = {
    "keycloak": _setup_keycloak, "rabbitmq": _setup_rabbitmq, "clickhouse": _setup_clickhouse, "openldap": _setup_openldap,
}
CLEANUP: dict[str, Callable[[dict[str, str]], None]] = {
    "localstack": _clean_localstack, "redpanda": _clean_redpanda, "opensearch": _clean_opensearch,
    "keycloak": _clean_keycloak, "gcp-pubsub": _clean_pubsub, "gcp-firestore": _clean_firestore,
    "rabbitmq": _clean_rabbitmq, "clickhouse": _clean_clickhouse, "openldap": _clean_openldap, "prometheus": _clean_prometheus,
    "kafka": _clean_kafka, "elasticsearch": _clean_elasticsearch,  # D-251 fallbacks
}


def _each(table: dict[str, Callable[[dict[str, str]], None]], names: list[str], env: dict[str, str], what: str) -> list[str]:
    errors = []
    for name in names:
        fn = table.get(name)
        if fn is None:
            continue
        try:
            fn(env)
        except Exception as e:  # never fails the run: reported instead
            errors.append(f"{name} {what}: {str(e)[:200]}")
    return errors


def setup(names: list[str], env: dict[str, str]) -> list[str]:
    return _each(SETUP, names, env, "setup")


def cleanup(names: list[str], env: dict[str, str]) -> list[str]:
    return _each(CLEANUP, names, env, "cleanup")
