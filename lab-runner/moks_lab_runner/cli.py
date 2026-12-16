"""Commands of the MOKS Lab runner (docs/engineering/lab-runner-protocol.md section 3)."""

from __future__ import annotations

import argparse
import json
import os
import pwd
import random
import signal
import stat
import sys
import threading
from datetime import UTC, datetime
from typing import Any

from moks_lab_runner import config as cfg
from moks_lab_runner import probes, version
from moks_lab_runner.client import ApiError, call

EXPECTED_USER = "moks-runner"
OK, FAILED, USAGE, NOT_REGISTERED = 0, 1, 2, 3
MAX_BACKOFF_S = 300


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _print(data: dict[str, Any]) -> None:
    print(json.dumps(data, indent=2, sort_keys=True))


def _log(msg: str, **fields: Any) -> None:
    print(json.dumps({"time": _now(), "msg": msg, **fields}, sort_keys=True), flush=True)


def _err(msg: str) -> None:
    print(f"moks-lab-runner: {msg}", file=sys.stderr)


def _state(config: cfg.Config) -> str:
    return "paused" if cfg.is_paused(config) else "active"


def heartbeat(config: cfg.Config, credential: str, *, with_probes: bool = True) -> dict[str, Any]:
    body: dict[str, Any] = {"version": version(), "state": _state(config)}
    if with_probes:
        body["capabilities"] = probes.capabilities()
        body["host"] = probes.host_facts(str(config.state_dir))
    _, data = call(config.server_url, "POST", "/api/v1/lab/runner/heartbeat", credential, body)
    record = {"at": _now(), "ok": True, "state": body["state"], "status": (data or {}).get("status")}
    cfg.save_last_heartbeat(config, record)
    return data or {}


def _record_failure(config: cfg.Config, error: ApiError) -> None:
    try:
        cfg.save_last_heartbeat(config, {"at": _now(), "ok": False, "httpStatus": error.status, "error": error.message})
    except OSError:
        pass


# ── commands ──────────────────────────────────────────────────────────────────────────────────────────────────────


def cmd_version(_config: cfg.Config | None) -> int:
    print(version())
    return OK


def _check(name: str, ok: bool, detail: str, required: bool = True) -> dict[str, Any]:
    return {"check": name, "ok": ok, "detail": detail, "required": required}


def cmd_preflight(config_path: str | None) -> int:
    checks: list[dict[str, Any]] = []
    config: cfg.Config | None = None
    try:
        config = cfg.load(config_path)
        checks.append(_check("configuration", True, "valid"))
    except cfg.ConfigError as exc:
        checks.append(_check("configuration", False, str(exc)))
    euid = os.geteuid()
    checks.append(_check("not root", euid != 0, "runs as root" if euid == 0 else "unprivileged"))
    try:
        user = pwd.getpwuid(euid).pw_name
    except KeyError:
        user = str(euid)
    checks.append(_check("runner user", user == EXPECTED_USER, f"runs as {user}"))
    if config is not None:
        try:
            st = config.state_dir.stat()
            private = st.st_uid == euid and stat.S_IMODE(st.st_mode) & 0o077 == 0
            checks.append(_check("state directory", private, "owned by the runner, mode 0700" if private else "must be owned by the runner with mode 0700"))
        except OSError as exc:
            checks.append(_check("state directory", False, f"{config.state_dir}: {type(exc).__name__}"))
        try:
            call(config.server_url, "GET", "/api/health")
            checks.append(_check("site reachable", True, "GET /api/health answered"))
        except ApiError as exc:
            checks.append(_check("site reachable", False, exc.message))
        checks.append(
            _check(
                "registered",
                cfg.read_credential(config) is not None,
                "credential present" if cfg.read_credential(config) else "not registered yet",
                required=False,
            )
        )
    caps = probes.capabilities()
    ok = all(c["ok"] for c in checks if c["required"])
    _print({"ok": ok, "version": version(), "checks": checks, "capabilities": caps})
    return OK if ok else FAILED


def cmd_register(config: cfg.Config) -> int:
    key = sys.stdin.readline().strip()
    if not key.startswith("jk_") or len(key) > 300:
        _err("register reads the enrolment key (jk_…) from one line of standard input")
        return USAGE
    body = {"name": config.name, "version": version(), "capabilities": probes.capabilities(), "host": probes.host_facts(str(config.state_dir))}
    try:
        _, data = call(config.server_url, "POST", "/api/v1/lab/runners/register", key, body)
    except ApiError as exc:
        _err(f"registration failed: {exc}")
        return FAILED
    credential = (data or {}).get("credential")
    if not isinstance(credential, str):
        _err("registration failed: the site sent no credential")
        return FAILED
    cfg.write_credential(config, credential)
    _print({"registered": True, "runnerId": data.get("runnerId"), "name": data.get("name")})
    return OK


def cmd_status(config: cfg.Config) -> int:
    _print(
        {
            "version": version(),
            "name": config.name,
            "registered": cfg.read_credential(config) is not None,
            "paused": cfg.is_paused(config),
            "lastHeartbeat": cfg.last_heartbeat(config),
        }
    )
    return OK


def cmd_verify(config: cfg.Config) -> int:
    credential = cfg.read_credential(config)
    if credential is None:
        _err("not registered")
        return NOT_REGISTERED
    caps = probes.capabilities()
    try:
        _, me = call(config.server_url, "GET", "/api/v1/lab/runner/self", credential)
        beat = heartbeat(config, credential)
    except ApiError as exc:
        _record_failure(config, exc)
        _err(f"verify failed: {exc}")
        return NOT_REGISTERED if exc.status == 401 else FAILED
    _print({"ok": True, "runnerId": (me or {}).get("runnerId"), "status": beat.get("status"), "paused": cfg.is_paused(config), "capabilities": caps})
    return OK


def _set_pause(config: cfg.Config, paused: bool) -> int:
    cfg.set_paused(config, paused)
    credential = cfg.read_credential(config)
    sent = False
    if credential is not None:
        try:
            heartbeat(config, credential, with_probes=False)
            sent = True
        except ApiError as exc:
            _record_failure(config, exc)
            _err(f"{'paused' if paused else 'resumed'} locally; the site was not told: {exc}")
            return FAILED
    _print({"paused": paused, "siteTold": sent})
    return OK


def cmd_unregister(config: cfg.Config) -> int:
    credential = cfg.read_credential(config)
    if credential is None:
        _err("not registered")
        return NOT_REGISTERED
    try:
        call(config.server_url, "POST", "/api/v1/lab/runner/unregister", credential)
    except ApiError as exc:
        if exc.status != 401:
            _err(f"unregister failed: {exc}")
            return FAILED
    config.credential_path.unlink(missing_ok=True)
    _print({"registered": False})
    return OK


def cmd_serve(config: cfg.Config, stop: threading.Event | None = None, max_beats: int | None = None) -> int:
    stop = stop or threading.Event()
    if threading.current_thread() is threading.main_thread():
        for sig in (signal.SIGTERM, signal.SIGINT):
            signal.signal(sig, lambda *_: stop.set())
    credential = cfg.read_credential(config)
    if credential is None:
        _log("not registered; stopping")
        return NOT_REGISTERED
    _log("runner started", version=version(), name=config.name)
    failures = 0
    beats = 0
    while not stop.is_set():
        try:
            data = heartbeat(config, credential)
            if failures:
                _log("site reachable again", failures=failures)
            failures = 0
            wait = int(data.get("heartbeatSeconds") or config.heartbeat_seconds)
            wait = min(max(wait, 10), 600)
        except ApiError as exc:
            _record_failure(config, exc)
            if exc.status == 401:
                _log("the site no longer accepts this runner's credential; stopping")
                return NOT_REGISTERED
            failures += 1
            wait = min(config.heartbeat_seconds * 2 ** min(failures, 6), MAX_BACKOFF_S)
            _log("heartbeat failed", httpStatus=exc.status, error=exc.message, retryInSeconds=wait)
        beats += 1
        if max_beats is not None and beats >= max_beats:
            break
        stop.wait(wait * random.uniform(0.9, 1.1))
    _log("runner stopped")
    return OK


COMMANDS = ("preflight", "register", "status", "verify", "pause", "resume", "unregister", "serve", "version")


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog="moks-lab-runner", description="MOKS Lab runner")
    parser.add_argument("--config", help="configuration file (default MOKS_LAB_RUNNER_CONFIG or /etc/moks-lab-runner/runner.toml)")
    parser.add_argument("command", choices=COMMANDS)
    try:
        args = parser.parse_args(argv)
    except SystemExit as exc:
        return USAGE if exc.code else OK
    os.umask(0o077)
    if args.command == "version":
        return cmd_version(None)
    if args.command == "preflight":
        return cmd_preflight(args.config)
    try:
        config = cfg.load(args.config)
    except cfg.ConfigError as exc:
        _err(str(exc))
        return FAILED
    handlers = {
        "register": cmd_register,
        "status": cmd_status,
        "verify": cmd_verify,
        "pause": lambda c: _set_pause(c, True),
        "resume": lambda c: _set_pause(c, False),
        "unregister": cmd_unregister,
        "serve": cmd_serve,
    }
    try:
        return handlers[args.command](config)
    except OSError as exc:
        _err(f"{args.command} failed: {type(exc).__name__}: {exc.strerror or exc}")
        return FAILED
