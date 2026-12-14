"""The lab tool cache's second copy in R2 (D-236, KAN-107). Standard library only (the lab image has no boto3).

Each good file is written once to the site's bucket at `lab-tool-cache/sha256/<sha256>` and never overwritten; the
cache's manifest goes to `lab-tool-cache/manifest.json`, which a full site backup copies (src/lib/backup). Both sit
outside the site's files (`jithendar/`), so a backup never holds the tools themselves. S3 API with Signature V4, path
style, so it works with R2, S3 and MinIO alike.

    LAB_TOOL_CACHE_R2_BUCKET             the site's media bucket (where a backup looks for the manifest)
    LAB_TOOL_CACHE_R2_ENDPOINT           https://<account>.r2.cloudflarestorage.com (or R2_ACCOUNT_ID)
    LAB_TOOL_CACHE_R2_ACCESS_KEY_ID      the cache's own key
    LAB_TOOL_CACHE_R2_SECRET_ACCESS_KEY

Unset: no second copy, the cache works as before.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import os
import shutil
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import IO

PREFIX = "lab-tool-cache/"
MANIFEST_KEY = PREFIX + "manifest.json"


def sha_key(sha256: str) -> str:
    return f"{PREFIX}sha256/{sha256}"


def pointer_key(rel: str) -> str:
    """A mirror file's path → its sha256 (D-256), for files whose request does not carry the hash."""
    return f"{PREFIX}mirrors/{rel}"


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


class R2Copy:
    def __init__(self, endpoint: str, bucket: str, key_id: str, secret: str, region: str = "auto", now: Callable[[], dt.datetime] | None = None):
        self.endpoint = endpoint.rstrip("/")
        self.bucket, self.key_id, self.secret, self.region = bucket, key_id, secret, region
        self.now = now or (lambda: dt.datetime.now(dt.UTC))

    def _request(self, method: str, key: str, body: bytes = b"", content_type: str = "", file: Path | None = None, file_sha256: str = "", out: IO[bytes] | None = None) -> tuple[int, bytes]:
        """One signed S3 call. `file` (with its known sha256) is sent from disk; with `out` a 200 body is written there
        in pieces instead of returned: a tool is never held whole in memory."""
        url = f"{self.endpoint}/{self.bucket}/{urllib.parse.quote(key)}"
        parts = urllib.parse.urlsplit(url)
        t = self.now()
        amz_date, day = t.strftime("%Y%m%dT%H%M%SZ"), t.strftime("%Y%m%d")
        payload = file_sha256 if file is not None else hashlib.sha256(body).hexdigest()
        headers = {"host": parts.netloc, "x-amz-content-sha256": payload, "x-amz-date": amz_date}
        if content_type:
            headers["content-type"] = content_type
        signed = ";".join(sorted(headers))
        canonical = "\n".join([method, parts.path, "", "".join(f"{k}:{headers[k]}\n" for k in sorted(headers)), signed, payload])
        scope = f"{day}/{self.region}/s3/aws4_request"
        to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        k = _sign(_sign(_sign(_sign(f"AWS4{self.secret}".encode(), day), self.region), "s3"), "aws4_request")
        sig = hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()
        headers["Authorization"] = f"AWS4-HMAC-SHA256 Credential={self.key_id}/{scope}, SignedHeaders={signed}, Signature={sig}"
        send = {k: v for k, v in headers.items() if k != "host"}
        f = open(file, "rb") if file is not None else None  # closed below
        try:
            data: object = f if f is not None else (body if method == "PUT" else None)
            if f is not None:
                send["Content-Length"] = str(file.stat().st_size)  # type: ignore[union-attr]
            req = urllib.request.Request(url, data=data, method=method, headers=send)  # type: ignore[arg-type]  # noqa: S310 - https endpoint from config
            with urllib.request.urlopen(req, timeout=300) as r:  # noqa: S310
                if out is not None and r.status == 200:
                    shutil.copyfileobj(r, out, 1 << 20)
                    return r.status, b""
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return 404, b""
            raise
        finally:
            if f is not None:
                f.close()

    def get(self, sha256: str) -> bytes | None:
        status, data = self._request("GET", sha_key(sha256))
        return data if status == 200 else None

    def has(self, sha256: str) -> bool:
        return self._request("HEAD", sha_key(sha256))[0] == 200

    def put(self, sha256: str, data: bytes) -> None:
        self._request("PUT", sha_key(sha256), data, "application/octet-stream")

    def get_to(self, sha256: str, out: IO[bytes]) -> bool:
        """Write the copy into `out` in pieces. False when R2 does not have it."""
        return self._request("GET", sha_key(sha256), out=out)[0] == 200

    def put_file(self, sha256: str, path: Path) -> None:
        """Send the file from disk; its sha256 (the key) is the signed payload hash, so it is never read whole."""
        self._request("PUT", sha_key(sha256), content_type="application/octet-stream", file=path, file_sha256=sha256)

    def get_pointer(self, rel: str) -> str:
        status, data = self._request("GET", pointer_key(rel))
        sha = data.decode("ascii", "replace").strip() if status == 200 else ""
        return sha if len(sha) == 64 and all(c in "0123456789abcdef" for c in sha) else ""

    def put_pointer(self, rel: str, sha256: str) -> None:
        self._request("PUT", pointer_key(rel), sha256.encode(), "text/plain")

    def put_manifest(self, data: bytes) -> None:
        self._request("PUT", MANIFEST_KEY, data, "application/json")


def from_env(env: dict[str, str] | None = None) -> R2Copy | None:
    e = os.environ if env is None else env
    bucket, key_id, secret = e.get("LAB_TOOL_CACHE_R2_BUCKET", ""), e.get("LAB_TOOL_CACHE_R2_ACCESS_KEY_ID", ""), e.get("LAB_TOOL_CACHE_R2_SECRET_ACCESS_KEY", "")
    endpoint = e.get("LAB_TOOL_CACHE_R2_ENDPOINT", "") or (f"https://{e['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com" if e.get("R2_ACCOUNT_ID") else "")
    if not (bucket and key_id and secret and endpoint):
        return None
    return R2Copy(endpoint, bucket, key_id, secret)
