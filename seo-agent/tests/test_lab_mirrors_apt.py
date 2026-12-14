"""The tool cache's apt mirror and the R2 copy of mirror files (D-256, KAN-94)."""

from __future__ import annotations

import hashlib
import lzma
import subprocess
from pathlib import Path
from typing import IO

from app.lab_packages import APT_SHELL, apt_env, mirror_env
from app.tool_mirrors import Mirrors

A = "http://archive.ubuntu.com/ubuntu"


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


DEB = b"!<arch>\nfake deb"
OTHER = b"!<arch>\nnot in the index"
PACKAGES = f"Package: jq\nFilename: pool/main/j/jq/jq_1.7_amd64.deb\nSHA256: {_sha(DEB)}\n\nPackage: nohash\nFilename: pool/main/n/nohash/nohash_1_amd64.deb\n\n".encode()
PACKAGES_XZ = lzma.compress(PACKAGES)
RELEASE = f"Origin: Ubuntu\nSuite: resolute\nSHA256:\n {_sha(PACKAGES_XZ)} {len(PACKAGES_XZ)} main/binary-amd64/Packages.xz\n".encode()


def _site() -> dict[str, bytes]:
    return {
        f"{A}/dists/resolute/Release": RELEASE, f"{A}/dists/resolute/Release.gpg": b"sig", f"{A}/dists/resolute/InRelease": b"signed",
        f"{A}/dists/resolute/main/binary-amd64/Packages.xz": PACKAGES_XZ,
        f"{A}/dists/resolute/main/binary-amd64/by-hash/SHA256/{_sha(PACKAGES_XZ)}": PACKAGES_XZ,
        f"{A}/pool/main/j/jq/jq_1.7_amd64.deb": DEB, f"{A}/pool/main/n/nohash/nohash_1_amd64.deb": OTHER,
    }


class FakeR2:
    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.pointers: dict[str, str] = {}

    def get_to(self, sha: str, out: IO[bytes]) -> bool:
        if sha not in self.objects:
            return False
        out.write(self.objects[sha])
        return True

    def has(self, sha: str) -> bool:
        return sha in self.objects

    def put_file(self, sha: str, path: Path) -> None:
        self.objects[sha] = path.read_bytes()

    def get_pointer(self, rel: str) -> str:
        return self.pointers.get(rel, "")

    def put_pointer(self, rel: str, sha: str) -> None:
        self.pointers[rel] = sha


def _mirrors(tmp_path: Path, site: dict[str, bytes], good_sig: bool = True, r2: FakeR2 | None = None, store: str = "store") -> tuple[Mirrors, list[str]]:
    calls: list[str] = []
    (tmp_path / "sets").mkdir(exist_ok=True)
    (tmp_path / "sets" / "data.txt").write_text("pandas==2.0.0 \\\n    --hash=sha256:" + "a" * 64 + "\n", encoding="utf-8")

    def get(url: str, headers: dict[str, str] | None = None) -> bytes:
        calls.append(url)
        if url not in site:
            raise OSError(f"404 {url}")
        return site[url]

    m = Mirrors(tmp_path / store, frozenset({"apt", "pypi", "npm"}), tmp_path / "sets", get=get, r2=r2, apt_verify=lambda rel, sig: good_sig and sig == b"sig")  # type: ignore[arg-type]
    return m, calls


def _body(r: tuple) -> bytes:
    return r[1].read_bytes() if isinstance(r[1], Path) else r[1]


def test_apt_is_off_until_named(tmp_path: Path) -> None:
    m = Mirrors(tmp_path / "s", frozenset(), tmp_path, get=lambda u, h=None: b"")
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/InRelease", "cache")[0] == 404


def test_release_files_pass_through_and_debs_need_a_checked_index(tmp_path: Path) -> None:
    m, _ = _mirrors(tmp_path, _site())
    r = m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/InRelease", "cache")
    assert r[0] == 200 and _body(r) == b"signed"
    deb = "/apt/archive.ubuntu.com/ubuntu/pool/main/j/jq/jq_1.7_amd64.deb"
    assert m.serve(deb, "cache")[0] == 404  # no Packages index read yet: no hash, no file
    r = m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/Packages.xz", "cache")
    assert r[0] == 200 and _body(r) == PACKAGES_XZ
    r = m.serve(deb, "cache")
    assert r[0] == 200 and _body(r) == DEB and r[3]["X-Cache"] == "download"
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/pool/main/n/nohash/nohash_1_amd64.deb", "cache")[0] == 404  # index gives no sha256
    # after a restart the kept index is read again
    m2, _ = _mirrors(tmp_path, _site())
    assert m2.serve(deb, "cache")[3]["X-Cache"] == "cache"


def test_by_hash_index_and_bad_files_are_refused(tmp_path: Path) -> None:
    site = _site()
    m, _ = _mirrors(tmp_path, site)
    assert m.serve(f"/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/by-hash/SHA256/{_sha(PACKAGES_XZ)}", "cache")[0] == 200
    assert m.serve(f"/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/by-hash/SHA256/{'0' * 64}", "cache")[0] == 404
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-arm64/Packages.xz", "cache")[0] == 404  # not in Release
    site[f"{A}/pool/main/j/jq/jq_1.7_amd64.deb"] = b"tampered"
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/pool/main/j/jq/jq_1.7_amd64.deb", "cache")[0] == 502
    assert m.serve("/apt/evil.example/ubuntu/dists/resolute/InRelease", "cache")[0] == 404
    assert m.serve("/apt/archive.ubuntu.com/ubuntu-ports/dists/resolute/InRelease", "cache")[0] == 404
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/pool/../dists/x.deb", "cache")[0] == 404


def test_a_release_with_a_bad_signature_is_never_trusted(tmp_path: Path) -> None:
    m, _ = _mirrors(tmp_path, _site(), good_sig=False)
    assert m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/Packages.xz", "cache")[0] == 502


def test_mirror_files_refill_from_r2_by_sha_or_pointer(tmp_path: Path) -> None:
    r2 = FakeR2()
    m, _ = _mirrors(tmp_path, _site(), r2=r2)
    m.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/Packages.xz", "cache")
    m.serve("/apt/archive.ubuntu.com/ubuntu/pool/main/j/jq/jq_1.7_amd64.deb", "cache")
    tgz = b"tarball"
    site = {**_site(), "https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz": tgz}
    m3, _ = _mirrors(tmp_path, site, r2=r2, store="s3")
    assert m3.serve("/npm/left-pad/-/left-pad-1.0.0.tgz", "cache")[3]["X-Cache"] == "download"
    assert r2.objects[_sha(DEB)] == DEB and r2.objects[_sha(tgz)] == tgz
    assert r2.pointers == {"npm/left-pad/-/left-pad-1.0.0.tgz": _sha(tgz)}  # the deb's path carries no hash, but its index does
    # an empty volume with the sites down: everything comes from R2
    empty, calls = _mirrors(tmp_path, {k: v for k, v in site.items() if "Release" in k}, r2=r2, store="fresh")
    r = empty.serve("/npm/left-pad/-/left-pad-1.0.0.tgz", "cache")
    assert r[0] == 200 and _body(r) == tgz and r[3]["X-Cache"] == "r2"
    assert empty.serve("/apt/archive.ubuntu.com/ubuntu/dists/resolute/main/binary-amd64/Packages.xz", "cache")[3]["X-Cache"] == "r2"
    r = empty.serve("/apt/archive.ubuntu.com/ubuntu/pool/main/j/jq/jq_1.7_amd64.deb", "cache")
    assert r[0] == 200 and r[3]["X-Cache"] == "r2"
    assert not any("pool/" in c or c.endswith(".tgz") for c in calls)


def test_a_damaged_r2_copy_falls_back_to_the_site(tmp_path: Path) -> None:
    r2 = FakeR2()
    r2.pointers["npm/left-pad/-/left-pad-1.0.0.tgz"] = _sha(b"tarball")
    r2.objects[_sha(b"tarball")] = b"tampered"
    m, _ = _mirrors(tmp_path, {"https://registry.npmjs.org/left-pad/-/left-pad-1.0.0.tgz": b"tarball"}, r2=r2)
    r = m.serve("/npm/left-pad/-/left-pad-1.0.0.tgz", "cache")
    assert _body(r) == b"tarball" and r[3]["X-Cache"] == "download"


def test_pypi_files_are_checked_against_the_kept_index_hash(tmp_path: Path) -> None:
    path = f"packages/ab/cd/{'e' * 60}/pandas-2.0.0-cp312-none-any.whl"
    page = f'<a href="https://files.pythonhosted.org/{path}#sha256={_sha(b"wheel")}">x</a>'.encode()
    m, _ = _mirrors(tmp_path, {"https://pypi.org/simple/pandas/": page, f"https://files.pythonhosted.org/{path}": b"bad wheel"})
    m.serve("/pypi/simple/pandas/", "cache")
    assert m.serve(f"/pypi/files/{path}", "cache")[0] == 502


def test_apt_env_moves_the_image_sources_to_the_cache(tmp_path: Path) -> None:
    src = tmp_path / "ubuntu.sources"
    src.write_text(
        "Types: deb\nURIs: http://azure.archive.ubuntu.com/ubuntu/\nSuites: resolute resolute-updates\nComponents: main universe\n"
        "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n\n"
        "Types: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: resolute-security\nComponents: main\n"
        "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n",
        encoding="utf-8",
    )
    env = apt_env("http://cache:8080", tmp_path / "scratch", src)
    sources = (tmp_path / "scratch" / "apt" / "sources.list.d" / "lab-cache.sources").read_text(encoding="utf-8")
    assert "URIs: http://cache:8080/apt/archive.ubuntu.com/ubuntu/" in sources and "URIs: http://cache:8080/apt/security.ubuntu.com/ubuntu/" in sources
    assert sources.count("Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg") == 2 and "Suites: resolute resolute-updates" in sources
    conf = Path(env["APT_CONFIG"]).read_text(encoding="utf-8")
    assert f'Dir::State::Lists "{tmp_path / "scratch" / "apt" / "lists"}";' in conf and 'Debug::NoLocking "true";' in conf
    assert Path(env["BASH_ENV"]).read_text(encoding="utf-8") == APT_SHELL
    assert {"APT_CONFIG", "BASH_ENV", "LAB_APT_ROOT"} <= set(mirror_env("http://cache:8080", tmp_path / "scratch"))


def test_the_apt_shell_function_downloads_and_unpacks(tmp_path: Path) -> None:
    log = tmp_path / "log"
    fake = tmp_path / "bin"
    fake.mkdir()
    (fake / "apt-get").write_text(f'#!/bin/bash\necho "apt-get $*" >> {log}\nfor a in "$@"; do [ "$a" = update ] && touch "$LAB_APT_DIR/lists/x_Packages"; done\n'
                                  f'[ "$3" = --download-only ] && touch "$LAB_APT_DIR/archives/jq.deb"\nexit 0\n')
    (fake / "dpkg-deb").write_text(f'#!/bin/bash\necho "dpkg-deb $*" >> {log}\n')
    for f in fake.iterdir():
        f.chmod(0o755)
    env = apt_env("http://cache:8080", tmp_path / "scratch")
    env = {**env, "PATH": f"{fake}:/usr/bin:/bin", "HOME": str(tmp_path)}
    p = subprocess.run(["/bin/bash", "-c", "sudo -E apt-get install -y -o Foo=bar jq && apt-get --version >/dev/null && echo \"$PATH\""], env=env, capture_output=True, text=True, check=False)
    assert p.returncode == 0, p.stderr
    lines = log.read_text().splitlines()
    assert lines[0] == "apt-get -q update" and lines[1] == "apt-get -q -y --download-only install jq"
    assert lines[2].startswith("dpkg-deb -x ") and lines[2].endswith(env["LAB_APT_ROOT"]) and lines[3] == "apt-get --version"
    assert p.stdout.startswith(f"{env['LAB_APT_ROOT']}/usr/local/bin:")
