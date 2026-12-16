"""HTTPS calls to the site (docs/engineering/lab-runner-protocol.md section 2). Outbound only, TLS verified by the
system's trust store, no redirects followed, small bodies."""

from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.request
from typing import Any

from moks_lab_runner import version

MAX_RESPONSE = 256 * 1024
TIMEOUT_S = 20


class ApiError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(f"HTTP {status}: {message}" if status else message)
        self.status = status
        self.message = message


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def _opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(_NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context()))


def _clean(text: str) -> str:
    """At most 300 printable characters of an error message from the site; never echoes a credential."""
    out = "".join(ch if ch.isprintable() else " " for ch in text)[:300]
    return " ".join(word if not word.startswith(("lr_", "jk_")) else "[redacted]" for word in out.split())


def call(server_url: str, method: str, path: str, token: str | None = None, body: dict[str, Any] | None = None) -> tuple[int, Any]:
    if not server_url.startswith(("https://", "http://127.0.0.1", "http://localhost")) or not path.startswith("/"):
        raise ApiError(0, "only the configured https site can be called")
    data = None if body is None else json.dumps(body, separators=(",", ":")).encode()
    request = urllib.request.Request(server_url + path, data=data, method=method)  # noqa: S310 (scheme checked above)
    request.add_header("User-Agent", f"moks-lab-runner/{version()}")
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    try:
        with _opener().open(request, timeout=TIMEOUT_S) as response:
            status = response.status
            raw = response.read(MAX_RESPONSE + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        raw = exc.read(MAX_RESPONSE + 1) if exc.fp else b""
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        raise ApiError(0, f"cannot reach the site: {_clean(str(reason))}") from exc
    if len(raw) > MAX_RESPONSE:
        raise ApiError(status, "the answer is too large")
    payload: Any = None
    if raw:
        try:
            payload = json.loads(raw)
        except ValueError:
            payload = None
    if status >= 400 or (300 <= status < 400):
        message = ""
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            message = str(payload["error"].get("message", ""))
        raise ApiError(status, _clean(message) or "request failed")
    if isinstance(payload, dict) and "data" in payload:
        return status, payload["data"]
    return status, payload
