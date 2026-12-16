"""Tests for the MOKS Lab runner against a local fake of the site's API (docs/engineering/lab-runner-protocol.md)."""

from __future__ import annotations

import io
import json
import os
import stat
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from moks_lab_runner import cli, client, probes, version
from moks_lab_runner import config as cfg

CRED = "lr_" + "a" * 43
KEY = "jk_" + "b" * 43


class FakeSite:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, str | None, Any]] = []
        self.revoked = False
        self.fail_heartbeat = 0
        self.status = "active"
        site = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args: Any) -> None:
                pass

            def _reply(self, code: int, payload: Any = None) -> None:
                raw = b"" if payload is None else json.dumps(payload).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _handle(self, method: str) -> None:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                auth = self.headers.get("Authorization", "")
                token = auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else None
                site.calls.append((method, self.path, token, body))
                assert self.headers.get("User-Agent", "").startswith("moks-lab-runner/")
                if self.path == "/api/health":
                    return self._reply(200, {"status": "ok"})
                if self.path == "/redirect":
                    self.send_response(302)
                    self.send_header("Location", "http://127.0.0.1:1/elsewhere")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return None
                if self.path == "/api/v1/lab/runners/register":
                    if token != KEY:
                        return self._reply(403, {"error": {"message": "This key lacks the lab:runner-enroll scope."}})
                    return self._reply(201, {"data": {"runnerId": "r1", "name": body["name"], "credential": CRED, "heartbeatSeconds": 30}})
                if token != CRED or site.revoked:
                    return self._reply(401, {"error": {"message": f"Unknown runner credential {token}"}})
                if self.path == "/api/v1/lab/runner/heartbeat":
                    if site.fail_heartbeat:
                        site.fail_heartbeat -= 1
                        return self._reply(503, {"error": {"message": "busy"}})
                    site.status = "paused" if body["state"] == "paused" else "active"
                    return self._reply(200, {"data": {"runnerId": "r1", "name": "linux-lab", "status": site.status, "heartbeatSeconds": 10}})
                if self.path == "/api/v1/lab/runner/self":
                    return self._reply(200, {"data": {"runnerId": "r1", "name": "linux-lab", "status": site.status}})
                if self.path == "/api/v1/lab/runner/unregister":
                    site.revoked = True
                    return self._reply(204)
                return self._reply(404, {"error": {"message": "not found"}})

            def do_GET(self) -> None:
                self._handle("GET")

            def do_POST(self) -> None:
                self._handle("POST")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def site() -> Any:
    s = FakeSite()
    yield s
    s.close()


@pytest.fixture
def conf(tmp_path: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch) -> Path:
    state = tmp_path / "state"
    state.mkdir(mode=0o700)
    path = tmp_path / "runner.toml"
    path.write_text(f'server_url = "{site.url}"\nname = "linux-lab"\nheartbeat_seconds = 10\nstate_dir = "{state}"\n')
    monkeypatch.setenv("MOKS_LAB_RUNNER_CONFIG", str(path))
    monkeypatch.setattr(probes, "capabilities", lambda runner=probes.run: [{"id": "linux.cli", "ok": True, "detail": "test"}])
    return path


def _load() -> cfg.Config:
    return cfg.load()


def _stdin(monkeypatch: pytest.MonkeyPatch, text: str) -> None:
    monkeypatch.setattr(sys, "stdin", io.StringIO(text))


# ── configuration ─────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "url",
    ["http://jithendar.com", "ftp://x", "https://user:pw@jithendar.com", "https://jithendar.com/?a=1", "", "http://10.0.0.1"],
)
def test_server_url_must_be_https(url: str) -> None:
    with pytest.raises(cfg.ConfigError):
        cfg.parse({"server_url": url})


def test_config_accepts_https_and_local_http() -> None:
    assert cfg.parse({"server_url": "https://jithendar.com/"}).server_url == "https://jithendar.com"
    assert cfg.parse({"server_url": "http://127.0.0.1:8080"}).name == "linux-lab"


@pytest.mark.parametrize("data", [{"name": "Linux Lab"}, {"heartbeat_seconds": 5}, {"heartbeat_seconds": True}, {"state_dir": "relative"}])
def test_config_rejects_bad_fields(data: dict[str, Any]) -> None:
    with pytest.raises(cfg.ConfigError):
        cfg.parse({"server_url": "https://jithendar.com", **data})


def test_missing_config_is_reported(tmp_path: Path) -> None:
    with pytest.raises(cfg.ConfigError, match="not found"):
        cfg.load(str(tmp_path / "none.toml"))


def test_version_file() -> None:
    assert version() == (Path(__file__).resolve().parent.parent / "VERSION").read_text().strip()


# ── commands ──────────────────────────────────────────────────────────────────────────────────────────────────────


def test_register_reads_key_from_stdin_and_stores_private_credential(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch) -> None:
    _stdin(monkeypatch, KEY + "\n")
    assert cli.main(["register"]) == cli.OK
    c = _load()
    assert cfg.read_credential(c) == CRED
    assert stat.S_IMODE(c.credential_path.stat().st_mode) == 0o600
    method, path, token, body = site.calls[-1]
    assert (method, path, token) == ("POST", "/api/v1/lab/runners/register", KEY)
    assert body["name"] == "linux-lab" and body["version"] == version()
    assert set(body["host"]) == {"os", "kernel", "arch", "cpus", "memoryBytes", "diskFreeBytes"}


def test_register_needs_a_key(conf: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    _stdin(monkeypatch, "\n")
    assert cli.main(["register"]) == cli.USAGE
    assert not _load().credential_path.exists()


def test_register_with_wrong_key_fails_and_keeps_nothing(conf: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    _stdin(monkeypatch, "jk_wrong\n")
    assert cli.main(["register"]) == cli.FAILED
    assert "403" in capsys.readouterr().err
    assert not _load().credential_path.exists()


def test_status_offline(conf: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["status"]) == cli.OK
    out = json.loads(capsys.readouterr().out)
    assert out["registered"] is False and out["paused"] is False and out["name"] == "linux-lab"


def test_verify_requires_registration(conf: Path) -> None:
    assert cli.main(["verify"]) == cli.NOT_REGISTERED


def _register(monkeypatch: pytest.MonkeyPatch) -> None:
    _stdin(monkeypatch, KEY + "\n")
    assert cli.main(["register"]) == cli.OK


def test_verify_calls_self_and_heartbeat(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    _register(monkeypatch)
    capsys.readouterr()
    assert cli.main(["verify"]) == cli.OK
    paths = [p for _, p, _, _ in site.calls]
    assert paths[-2:] == ["/api/v1/lab/runner/self", "/api/v1/lab/runner/heartbeat"]
    assert json.loads(capsys.readouterr().out)["status"] == "active"
    assert cfg.last_heartbeat(_load())["ok"] is True


def test_pause_and_resume_tell_the_site(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch) -> None:
    _register(monkeypatch)
    assert cli.main(["pause"]) == cli.OK
    assert cfg.is_paused(_load()) and site.status == "paused"
    assert site.calls[-1][3] == {"version": version(), "state": "paused"}
    assert cli.main(["resume"]) == cli.OK
    assert not cfg.is_paused(_load()) and site.status == "active"


def test_pause_works_offline_when_not_registered(conf: Path, site: FakeSite) -> None:
    assert cli.main(["pause"]) == cli.OK
    assert cfg.is_paused(_load())
    assert site.calls == []


def test_unregister_revokes_and_deletes_credential(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch) -> None:
    _register(monkeypatch)
    assert cli.main(["unregister"]) == cli.OK
    assert site.revoked and not _load().credential_path.exists()
    assert cli.main(["unregister"]) == cli.NOT_REGISTERED


def test_unregister_treats_401_as_done(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch) -> None:
    _register(monkeypatch)
    site.revoked = True
    assert cli.main(["unregister"]) == cli.OK
    assert not _load().credential_path.exists()


def test_serve_without_registration_exits_3(conf: Path) -> None:
    assert cli.cmd_serve(_load(), threading.Event()) == cli.NOT_REGISTERED


def test_serve_backs_off_then_recovers(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    _register(monkeypatch)
    site.fail_heartbeat = 2
    waits: list[float] = []

    class Stop(threading.Event):
        def wait(self, timeout: float | None = None) -> bool:
            waits.append(timeout or 0)
            return False

    assert cli.cmd_serve(_load(), Stop(), max_beats=4) == cli.OK
    assert len(waits) == 3
    assert 18 <= waits[0] <= 22 and 36 <= waits[1] <= 44  # 10 s doubled, then doubled again, with jitter
    assert 9 <= waits[2] <= 11  # the site's heartbeatSeconds once it answers
    logs = capsys.readouterr().out
    assert "heartbeat failed" in logs and "site reachable again" in logs


def test_serve_stops_when_credential_revoked(conf: Path, site: FakeSite, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    _register(monkeypatch)
    site.revoked = True
    assert cli.cmd_serve(_load(), threading.Event(), max_beats=3) == cli.NOT_REGISTERED
    out = capsys.readouterr().out
    assert CRED not in out
    assert "no longer accepts" in out


def test_errors_never_echo_credentials() -> None:
    assert "lr_" not in client._clean(f"Unknown runner credential {CRED}")
    assert "jk_" not in client._clean(f"bad key {KEY}")


def test_redirects_are_not_followed(site: FakeSite) -> None:
    with pytest.raises(client.ApiError) as err:
        client.call(site.url, "GET", "/redirect")
    assert err.value.status == 302


def test_unreachable_site_is_an_api_error() -> None:
    with pytest.raises(client.ApiError) as err:
        client.call("http://127.0.0.1:1", "GET", "/api/health")
    assert err.value.status == 0


def test_preflight_reports_checks(conf: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr(cli, "EXPECTED_USER", __import__("pwd").getpwuid(os.geteuid()).pw_name)
    code = cli.main(["preflight"])
    out = json.loads(capsys.readouterr().out)
    checks = {c["check"]: c for c in out["checks"]}
    assert checks["configuration"]["ok"] and checks["site reachable"]["ok"] and checks["state directory"]["ok"]
    assert checks["registered"]["required"] is False
    if os.geteuid() == 0:
        assert code == cli.FAILED and not checks["not root"]["ok"]
    else:
        assert code == cli.OK


def test_preflight_fails_for_wrong_user(conf: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert cli.main(["preflight"]) == cli.FAILED
    checks = {c["check"]: c for c in json.loads(capsys.readouterr().out)["checks"]}
    assert checks["runner user"]["ok"] is (__import__("pwd").getpwuid(os.geteuid()).pw_name == "moks-runner")


def test_unknown_command_is_usage() -> None:
    assert cli.main(["rm-rf"]) == cli.USAGE


# ── probes ────────────────────────────────────────────────────────────────────────────────────────────────────────


def test_probes_never_raise_for_missing_tools(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(probes.shutil, "which", lambda *a, **k: None)
    caps = {c["id"]: c for c in probes.capabilities(lambda argv: (127, ""))}
    assert caps["linux.cli"]["ok"] is True
    assert all(not c["ok"] for k, c in caps.items() if k != "linux.cli")
    assert all(len(c["detail"]) <= 200 for c in caps.values())


def test_podman_must_be_rootless(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(probes.shutil, "which", lambda name, **k: f"/usr/bin/{name}")
    caps = {c["id"]: c for c in probes.capabilities(lambda argv: (0, "false 4.9.3") if argv[0] == "podman" else (0, "v1.2.3"))}
    assert caps["container.podman.rootless"]["ok"] is False
    caps = {c["id"]: c for c in probes.capabilities(lambda argv: (0, "true 4.9.3") if argv[0] == "podman" else (0, "Python 3.12.3"))}
    assert caps["container.podman.rootless"] == {"id": "container.podman.rootless", "ok": True, "detail": "rootless podman works", "version": "4.9.3"}
    assert caps["lang.python3"]["version"] == "3.12.3"


def test_host_facts_carry_no_address_or_names() -> None:
    facts = probes.host_facts("/")
    assert set(facts) == {"os", "kernel", "arch", "cpus", "memoryBytes", "diskFreeBytes"}


def test_launcher_runs_isolated(tmp_path: Path) -> None:
    import subprocess

    launcher = Path(__file__).resolve().parent.parent / "moks-lab-runner"
    out = subprocess.run([sys.executable, "-I", str(launcher), "version"], capture_output=True, text=True, cwd=tmp_path, check=True)
    assert out.stdout.strip() == version()


@pytest.mark.parametrize("url", ["file:///etc", "ftp://x", "http://10.0.0.1"])
def test_client_only_calls_https(url: str) -> None:
    with pytest.raises(client.ApiError, match="only the configured https site"):
        client.call(url, "GET", "/api/health")
