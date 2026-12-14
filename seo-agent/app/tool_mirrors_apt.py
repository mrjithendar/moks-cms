"""The tool cache's apt mirror (D-256, KAN-94): Ubuntu's archive for the lab image's distro, off until `apt` is named in
LAB_TOOL_CACHE_MIRRORS.

    GET /apt/<host>/<root>/dists/<suite>/InRelease|Release|Release.gpg
                                     as signed upstream; apt checks the signature with the image's keyring
    GET /apt/<host>/<root>/dists/<suite>/<file>
                                     an index file (Packages.xz, by-hash/SHA256/<sha>, ...), only when the cache's own
                                     checked Release names it, and refused unless its sha256 is the Release's
    GET /apt/<host>/<root>/pool/.../<file>.deb
                                     a package, only when a checked Packages index names it, and refused unless its
                                     sha256 is that index's: no hash, no file

<host>/<root> is one of archive.ubuntu.com/ubuntu, security.ubuntu.com/ubuntu, ports.ubuntu.com/ubuntu-ports.

The cache trusts a Release only after `sqv` or `gpgv` checks Release.gpg with the Ubuntu archive keyring
(LAB_TOOL_CACHE_APT_KEYRING, default the image's /usr/share/keyrings/ubuntu-archive-keyring.gpg). From there the chain is
Release → index sha256 → .deb sha256, the same chain apt checks on the lab side. Upstream is plain HTTP, as in the image's
own sources: the signatures are what is trusted. Standard library only.
"""

from __future__ import annotations

import bz2
import gzip
import io
import json
import lzma
import os
import re
import shutil
import subprocess
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path

ARCHIVES = {"archive.ubuntu.com": "ubuntu", "security.ubuntu.com": "ubuntu", "ports.ubuntu.com": "ubuntu-ports"}
KEYRING = "/usr/share/keyrings/ubuntu-archive-keyring.gpg"

_PATH = re.compile(r"^/apt/(?P<host>[a-z0-9.-]+)/(?P<root>ubuntu|ubuntu-ports)/(?P<rest>(?:dists|pool)/[A-Za-z0-9._+~/-]+)$")
_RELEASE = re.compile(r"^dists/(?P<suite>[a-z0-9-]+)/(?P<name>InRelease|Release|Release\.gpg)$")
_DIST_FILE = re.compile(r"^dists/(?P<suite>[a-z0-9-]+)/(?P<file>[A-Za-z0-9._+~/-]+)$")
_BY_HASH = re.compile(r"/by-hash/SHA256/(?P<sha>[0-9a-f]{64})$")
_DEB = re.compile(r"^pool/[A-Za-z0-9._+~/-]+\.u?deb$")
_SHA = re.compile(r"^[0-9a-f]{64}$")

Response = tuple[int, bytes | Path, str, dict[str, str]]


def parse_release_sha256(text: str) -> dict[str, str]:
    """The SHA256 section of a Release file: index path (relative to dists/<suite>/) → sha256."""
    out: dict[str, str] = {}
    section = False
    for line in text.splitlines():
        if not line.startswith(" "):
            section = line.strip() == "SHA256:"
            continue
        if section:
            parts = line.split()
            if len(parts) == 3 and _SHA.match(parts[0]):
                out[parts[2]] = parts[0]
    return out


def parse_packages(lines: io.TextIOBase | list[str]) -> dict[str, str]:
    """Filename → SHA256 from a Packages index, read line by line (universe is tens of MB uncompressed)."""
    out: dict[str, str] = {}
    fname = sha = ""
    for line in lines:
        if not line.strip():
            if fname and _SHA.match(sha):
                out[fname] = sha
            fname = sha = ""
        elif line.startswith("Filename:"):
            fname = line.split(":", 1)[1].strip()
        elif line.startswith("SHA256:"):
            sha = line.split(":", 1)[1].strip()
    if fname and _SHA.match(sha):
        out[fname] = sha
    return out


def _open_index(path: Path, name: str) -> io.TextIOBase:
    if name.endswith(".xz"):
        return lzma.open(path, "rt", encoding="utf-8", errors="replace")
    if name.endswith(".gz"):
        return gzip.open(path, "rt", encoding="utf-8", errors="replace")
    if name.endswith(".bz2"):
        return bz2.open(path, "rt", encoding="utf-8", errors="replace")
    return open(path, encoding="utf-8", errors="replace")


def verify_signature(release: bytes, signature: bytes, keyring: str = "") -> bool:
    """Check Release.gpg over Release with the Ubuntu archive keyring, using sqv (apt's checker on newer Ubuntu) or
    gpgv. Raises when neither is installed: without a checker nothing is trusted."""
    keyring = keyring or os.environ.get("LAB_TOOL_CACHE_APT_KEYRING") or KEYRING
    tool = shutil.which("sqv") or shutil.which("gpgv")
    if not tool:
        raise RuntimeError("neither sqv nor gpgv is installed: the apt mirror cannot check Release signatures")
    with tempfile.TemporaryDirectory(prefix="apt-verify-") as d:
        (Path(d) / "Release").write_bytes(release)
        (Path(d) / "Release.gpg").write_bytes(signature)
        p = subprocess.run([tool, "--keyring", keyring, str(Path(d) / "Release.gpg"), str(Path(d) / "Release")], capture_output=True, timeout=60, check=False)  # noqa: S603
    return p.returncode == 0


class AptMirror:
    """The apt part of the mirrors. `file` and `document` are the Mirrors' own (disk, R2 and stale copies)."""

    def __init__(self, root: Path, get: Callable[..., bytes], file: Callable[..., Response], document: Callable[..., Response], verify: Callable[[bytes, bytes], bool] = verify_signature):
        self.root, self.get, self.file, self.document, self.verify = root, get, file, document, verify
        self._releases: dict[tuple[str, str, str], dict[str, str]] = {}  # (host, root, suite) → path → sha256
        self._debs: dict[tuple[str, str], dict[str, str]] = {}  # (host, root) → pool filename → sha256
        self._reloaded: set[tuple[str, str]] = set()  # kept indexes read again once after a restart
        self._lock = threading.Lock()

    def serve(self, path: str) -> Response:
        m = _PATH.match(path)
        if not m or ARCHIVES.get(m["host"]) != m["root"] or ".." in m["rest"] or "//" in m["rest"]:
            return 404, b"not an apt mirror path (archive.ubuntu.com/ubuntu, security.ubuntu.com/ubuntu, ports.ubuntu.com/ubuntu-ports)\n", "text/plain", {}
        host, root, rest = m["host"], m["root"], m["rest"]
        url = f"http://{host}/{root}/{rest}"
        if _RELEASE.match(rest):  # signed upstream; apt checks it
            return self.document(f"apt/{host}/{root}/{rest}", url, lambda b: b, "application/octet-stream")
        if d := _DIST_FILE.match(rest):
            found = self._index_sha(host, root, d["suite"], d["file"])
            if found is None:
                return 404, f"{rest} is not in the signed Release of {host}/{root} {d['suite']}\n".encode(), "text/plain", {}
            sha, name = found
            resp = self.file(f"apt/{host}/{root}/by-sha256/{sha}", url, sha)
            if resp[0] == 200 and isinstance(resp[1], Path) and Path(name).name.split(".")[0] == "Packages":
                self._learn(host, root, sha, name, resp[1])
            return resp
        if _DEB.match(rest):
            deb_sha = self._deb_sha(host, root, rest)
            if deb_sha is None:
                return 404, f"no signed Packages index the cache has read names {rest} (run apt-get update first)\n".encode(), "text/plain", {}
            return self.file(f"apt/{host}/{root}/{rest}", url, deb_sha)
        return 404, b"not an apt mirror path\n", "text/plain", {}

    # --- Release: fetched with its detached signature, trusted only once checked ------------------------------------

    def _release(self, host: str, root: str, suite: str, refresh: bool = False) -> dict[str, str]:
        key = (host, root, suite)
        if key in self._releases and not refresh:
            return self._releases[key]
        base = f"http://{host}/{root}/dists/{suite}"
        kept = self.root / "apt" / host / root / "checked" / suite
        try:
            release, sig = self.get(f"{base}/Release"), self.get(f"{base}/Release.gpg")
            if not self.verify(release, sig):
                raise RuntimeError(f"{base}/Release: bad signature")
            kept.mkdir(parents=True, exist_ok=True)
            (kept / "Release").write_bytes(release)
            (kept / "Release.gpg").write_bytes(sig)
        except Exception:
            if not (kept / "Release").is_file():
                raise
            release, sig = (kept / "Release").read_bytes(), (kept / "Release.gpg").read_bytes()  # site down: last checked copy
            if not self.verify(release, sig):
                raise
        shas = parse_release_sha256(release.decode("utf-8", "replace"))
        self._releases[key] = shas
        return shas

    def _index_sha(self, host: str, root: str, suite: str, file: str) -> tuple[str, str] | None:
        """(sha256, index path) for a dists/<suite>/ file the checked Release names, by path or by hash."""
        for refresh in (False, True):  # apt may hold a newer Release than the cache's: read it again once
            shas = self._release(host, root, suite, refresh)
            if bh := _BY_HASH.search("/" + file):
                names = [p for p, s in shas.items() if s == bh["sha"]]
                if names:
                    return bh["sha"], names[0]
            elif file in shas:
                return shas[file], file
        return None

    # --- Packages indexes: each checked one is read once for its .deb hashes ----------------------------------------

    def _learned_file(self, host: str, root: str) -> Path:
        return self.root / "apt" / host / root / "learned.json"

    def _learn(self, host: str, root: str, sha: str, name: str, path: Path) -> None:
        learned_file = self._learned_file(host, root)
        with self._lock:
            learned = json.loads(learned_file.read_text()) if learned_file.is_file() else {}
            if learned.get(name) == sha and (host, root) in self._debs:
                return
            with _open_index(path, name) as f:
                debs = parse_packages(f)
            self._debs.setdefault((host, root), {}).update(debs)
            learned[name] = sha  # the newest index per path; older .deb hashes stay known until a restart
            learned_file.parent.mkdir(parents=True, exist_ok=True)
            learned_file.write_text(json.dumps(learned, indent=1))

    def _deb_sha(self, host: str, root: str, filename: str) -> str | None:
        with self._lock:
            sha = self._debs.get((host, root), {}).get(filename)
            if sha is not None or (host, root) in self._reloaded:
                return sha
            self._reloaded.add((host, root))
            learned_file = self._learned_file(host, root)  # after a restart: read the kept indexes again
            learned = json.loads(learned_file.read_text()) if learned_file.is_file() else {}
            debs = self._debs.setdefault((host, root), {})
            for name, isha in learned.items():
                p = self.root / "apt" / host / root / "by-sha256" / isha
                if p.is_file():
                    with _open_index(p, name) as f:
                        debs.update(parse_packages(f))
            return debs.get(filename)
