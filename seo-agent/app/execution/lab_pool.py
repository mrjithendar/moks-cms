"""The lab's shared emulator pool (D-238, KAN-98): heavy emulators that run once in namespace jithendar and serve every
sandbox lab run, instead of starting in each run's pod (the light ones are per-run sidecars, KAN-96).

    localstack      AWS (S3, SQS, DynamoDB, Lambda…)          lab-pool-localstack:4566
    redpanda        Kafka API                                 lab-pool-redpanda:9092 (HTTP proxy :8082)
    opensearch      OpenSearch / Elasticsearch API            lab-pool-opensearch:9200
    keycloak        OIDC / SAML identity provider             lab-pool-keycloak:8080
    gcp-pubsub      Google Cloud Pub/Sub emulator             lab-pool-gcp:8085
    gcp-firestore   Google Cloud Firestore emulator           lab-pool-gcp:8086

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

Standard library only: the lab image runs this file too (app/lab_runner.py).
"""

from __future__ import annotations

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
        ),
        PoolEmulator(
            "redpanda", "lab-pool-redpanda",
            commands=("rpk", "kcat", "kafkacat", "kafka-topics", "kafka-console-producer", "kafka-console-consumer"),
            patterns=(r"\bkafka-[a-z-]+\.sh\b",),
            env={"KAFKA_BOOTSTRAP_SERVERS": "{host}:9092", "RPK_BROKERS": "{host}:9092", "LAB_TOPIC_PREFIX": "lab-{run}-"},
        ),
        PoolEmulator(
            "opensearch", "lab-pool-opensearch",
            patterns=(r"\bopensearch", r":9200\b"),
            env={"OPENSEARCH_URL": "http://{host}:9200", "ELASTICSEARCH_URL": "http://{host}:9200", "LAB_INDEX_PREFIX": "lab-{run}-"},
        ),
        PoolEmulator(
            "keycloak", "lab-pool-keycloak",
            commands=("kcadm.sh", "kcadm"),
            patterns=(r"\bkeycloak",),
            env={"KEYCLOAK_URL": "http://{host}:8080", "KEYCLOAK_REALM": "lab-{run}", "KEYCLOAK_ADMIN": "admin", "KEYCLOAK_ADMIN_PASSWORD": "admin"},
        ),
        PoolEmulator(
            "gcp-pubsub", "lab-pool-gcp",
            patterns=(r"\bgcloud\s+pubsub\b", r"google\.cloud\s+import\s+pubsub", r"\bpubsub_v1\b"),
            env={
                "PUBSUB_EMULATOR_HOST": "{host}:8085", "PUBSUB_PROJECT_ID": "lab-{run}", "CLOUDSDK_CORE_PROJECT": "lab-{run}",
                "CLOUDSDK_API_ENDPOINT_OVERRIDES_PUBSUB": "http://{host}:8085/",
            },
        ),
        PoolEmulator(
            "gcp-firestore", "lab-pool-gcp",
            patterns=(r"\bgcloud\s+firestore\b", r"google\.cloud\s+import\s+firestore", r"\bfirestore\.Client\b"),
            env={"FIRESTORE_EMULATOR_HOST": "{host}:8086", "GOOGLE_CLOUD_PROJECT": "lab-{run}", "CLOUDSDK_CORE_PROJECT": "lab-{run}"},
        ),
    )
}


def pool_for(command: str, enabled: tuple[str, ...] | list[str]) -> list[str]:
    """The enabled pool emulators this command needs, in POOL order."""
    if not enabled:
        return []
    names = set(commands_in(command))
    tagged = {n for m in _TAG_RE.finditer(command) for n in m.group(1).split(",")}
    out = []
    for e in POOL.values():
        if e.name not in enabled:
            continue
        if e.name in tagged or names & set(e.commands) or any(re.search(p, command, re.IGNORECASE) for p in e.patterns):
            out.append(e.name)
    return out


def account_for(run_id: str) -> str:
    """A 12-digit AWS account id for this run: LocalStack keeps every account's resources apart."""
    n = int(hashlib.sha256(run_id.encode()).hexdigest(), 16) % 10**12
    return f"{n or 1:012d}"


def run_key(run_id: str) -> str:
    return re.sub(r"[^a-z0-9]", "", run_id.lower())[:16] or "run"


def pool_env(names: list[str], run_id: str, namespace: str) -> dict[str, str]:
    """The env a run's lab container gets for its pool emulators (never secrets: emulator test credentials only)."""
    if not names:
        return {}
    run = run_key(run_id)
    env: dict[str, str] = {"LAB_POOL": ",".join(names), "LAB_RUN_ID": run}
    for name in names:
        e = POOL[name]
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


def _kafka_delete_topics(bootstrap: str, topics: list[str], timeout: float = 10) -> None:
    """Kafka DeleteTopics v0 (API key 20): the one request this needs, so no Kafka client in the image."""
    host, port = bootstrap.rsplit(":", 1)

    def s16(s: str) -> bytes:
        b = s.encode()
        return struct.pack(">h", len(b)) + b

    body = struct.pack(">i", len(topics)) + b"".join(s16(t) for t in topics) + struct.pack(">i", int(timeout * 1000))
    msg = struct.pack(">hhi", 20, 0, 1) + s16("lab-pool") + body
    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.sendall(struct.pack(">i", len(msg)) + msg)
        size = struct.unpack(">i", sock.recv(4))[0]
        left = size
        while left > 0:
            chunk = sock.recv(min(65536, left))
            if not chunk:
                break
            left -= len(chunk)


def _clean_redpanda(env: dict[str, str]) -> None:
    host = env["KAFKA_BOOTSTRAP_SERVERS"].rsplit(":", 1)[0]
    _, body = _http("GET", f"http://{host}:8082/topics")
    prefix = env["LAB_TOPIC_PREFIX"]
    topics = [t for t in json.loads(body or b"[]") if isinstance(t, str) and t.startswith(prefix)]
    if topics:
        _kafka_delete_topics(env["KAFKA_BOOTSTRAP_SERVERS"], topics)


def _clean_opensearch(env: dict[str, str]) -> None:
    _http("DELETE", f"{env['OPENSEARCH_URL'].rstrip('/')}/{env['LAB_INDEX_PREFIX']}*?expand_wildcards=all")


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


SETUP: dict[str, Callable[[dict[str, str]], None]] = {"keycloak": _setup_keycloak}
CLEANUP: dict[str, Callable[[dict[str, str]], None]] = {
    "localstack": _clean_localstack, "redpanda": _clean_redpanda, "opensearch": _clean_opensearch,
    "keycloak": _clean_keycloak, "gcp-pubsub": _clean_pubsub, "gcp-firestore": _clean_firestore,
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
