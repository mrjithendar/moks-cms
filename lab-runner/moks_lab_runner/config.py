"""The runner's configuration file (TOML) and its state directory."""

from __future__ import annotations

import json
import os
import re
import tomllib
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

DEFAULT_CONFIG = "/etc/moks-lab-runner/runner.toml"
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
CREDENTIAL_RE = re.compile(r"^lr_[A-Za-z0-9_-]{20,200}$")


class ConfigError(Exception):
    """The configuration is missing or not valid. The message names the field, never a secret."""


@dataclass(frozen=True)
class Config:
    server_url: str
    name: str
    heartbeat_seconds: int
    state_dir: Path

    @property
    def credential_path(self) -> Path:
        return self.state_dir / "credential"

    @property
    def paused_path(self) -> Path:
        return self.state_dir / "paused"

    @property
    def last_heartbeat_path(self) -> Path:
        return self.state_dir / "last_heartbeat.json"


def _check_server_url(value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise ConfigError("server_url is missing")
    parts = urlsplit(value)
    if parts.username or parts.password or parts.query or parts.fragment:
        raise ConfigError("server_url must be a plain origin")
    if parts.scheme == "https" and parts.hostname:
        pass
    elif parts.scheme == "http" and parts.hostname in ("127.0.0.1", "localhost"):
        pass
    else:
        raise ConfigError("server_url must use https://")
    return value.rstrip("/")


def parse(data: dict[str, Any]) -> Config:
    name = data.get("name", "linux-lab")
    if not isinstance(name, str) or not NAME_RE.match(name):
        raise ConfigError("name must match ^[a-z0-9][a-z0-9-]{1,39}$")
    beat = data.get("heartbeat_seconds", 30)
    if not isinstance(beat, int) or isinstance(beat, bool) or not 10 <= beat <= 600:
        raise ConfigError("heartbeat_seconds must be a whole number from 10 to 600")
    state_dir = data.get("state_dir", "/var/lib/moks-lab-runner")
    if not isinstance(state_dir, str) or not state_dir.startswith("/"):
        raise ConfigError("state_dir must be an absolute path")
    return Config(server_url=_check_server_url(data.get("server_url")), name=name, heartbeat_seconds=beat, state_dir=Path(state_dir))


def load(path: str | None = None) -> Config:
    target = Path(path or os.environ.get("MOKS_LAB_RUNNER_CONFIG") or DEFAULT_CONFIG)
    try:
        with target.open("rb") as handle:
            data = tomllib.load(handle)
    except FileNotFoundError as exc:
        raise ConfigError(f"configuration file {target} not found") from exc
    except (OSError, tomllib.TOMLDecodeError) as exc:
        raise ConfigError(f"configuration file {target} cannot be read: {type(exc).__name__}") from exc
    return parse(data)


def read_credential(config: Config) -> str | None:
    try:
        text = config.credential_path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None
    return text if CREDENTIAL_RE.match(text) else None


def write_private(path: Path, text: str) -> None:
    """Write a file only its owner can read, replacing it atomically."""
    tmp = path.with_name(f".{path.name}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def write_credential(config: Config, credential: str) -> None:
    if not CREDENTIAL_RE.match(credential):
        raise ValueError("the site answered with a credential of an unexpected form")
    write_private(config.credential_path, credential + "\n")


def is_paused(config: Config) -> bool:
    return config.paused_path.exists()


def set_paused(config: Config, paused: bool) -> None:
    if paused:
        write_private(config.paused_path, "paused\n")
    else:
        config.paused_path.unlink(missing_ok=True)


def save_last_heartbeat(config: Config, record: dict[str, Any]) -> None:
    write_private(config.last_heartbeat_path, json.dumps(record, sort_keys=True) + "\n")


def last_heartbeat(config: Config) -> dict[str, Any] | None:
    try:
        data = json.loads(config.last_heartbeat_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None
