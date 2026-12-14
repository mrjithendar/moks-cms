"""Machine-learning Python sets (D-270, KAN-91): ml (scikit-learn, scipy), onnx, torch (CPU build from the PyTorch CPU
index) and sentence-transformers; the cache serves `+cpu` pins from that index."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from app.lab_packages import Packages, load_set_carries, load_sets, set_for
from app.tool_mirrors import Mirrors, lock_names, pytorch_cpu_names

ROOT = Path(__file__).resolve().parents[1]
SETS = ROOT / "lab" / "sets"
WHEEL = "torch-2.15.0%2Bcpu-cp314-cp314-manylinux_2_28_x86_64.whl"
SHA = "f" * 64


def _pins(name: str) -> dict[str, list[str]]:
    pins: dict[str, list[str]] = {}
    for pkg, ver, marker in re.findall(r"(?m)^([a-z0-9][a-z0-9._-]*)==(\S+)(?: ; ([^\\]+?))? \\", (SETS / f"{name}.txt").read_text(encoding="utf-8")):
        pins.setdefault(pkg, []).append(f"{ver} {marker}".strip())
    return pins


def test_the_ml_sets_are_locked_and_mapped() -> None:
    raw = (ROOT / "lab" / "python-sets.toml").read_text(encoding="utf-8")
    assert "scapy and impacket" in raw and "waiting on owner decisions" not in raw
    for name in ("ml", "onnx", "torch", "sentence-transformers"):
        assert f"[sets.{name}]" in raw and (SETS / f"{name}.txt").is_file()
    for name in ("ml", "onnx"):
        assert (SETS / f"{name}.in").is_file()
    for name in ("torch", "sentence-transformers"):  # torch from the PyTorch CPU index: a pyproject with an explicit index
        project = (SETS / name / "pyproject.toml").read_text(encoding="utf-8")
        assert 'torch = { index = "pytorch-cpu" }' in project and "https://download.pytorch.org/whl/cpu" in project and "explicit = true" in project
    assert {"scikit-learn", "scipy", "numpy"} <= set(_pins("ml")) and "torch" not in _pins("ml")
    assert {"onnxruntime", "numpy"} <= set(_pins("onnx")) and "torch" not in _pins("onnx")
    assert {"sentence-transformers", "transformers", "scikit-learn", "scipy", "torch"} <= set(_pins("sentence-transformers"))
    for name in ("torch", "sentence-transformers"):
        linux = [p for p in _pins(name)["torch"] if "darwin'" not in p or "!=" in p]
        assert linux and all("+cpu" in p for p in linux)  # Linux (amd64 and arm64) gets the CPU build
        assert not any(n.startswith("nvidia-") for n in _pins(name))  # no CUDA libraries
        assert "--hash=sha256:" in (SETS / f"{name}.txt").read_text(encoding="utf-8")


def test_imports_pick_the_ml_sets(tmp_path: Path) -> None:
    (tmp_path / "python-sets.toml").write_bytes((ROOT / "lab" / "python-sets.toml").read_bytes())  # laid out as in the image
    for lock in SETS.glob("*.txt"):
        (tmp_path / lock.name).write_bytes(lock.read_bytes())
    sets = load_sets(tmp_path)
    want = {"sklearn": "ml", "sklearn.linear_model": "ml", "scipy": "ml", "onnxruntime": "onnx", "torch": "torch", "torch.nn": "torch",
            "sentence_transformers": "sentence-transformers", "numpy": "data"}
    assert {m: set_for(m, sets) for m in want} == want
    assert "torch" in load_set_carries(tmp_path)["sentence-transformers"]
    assert load_set_carries(tmp_path)["torch"] == ("numpy",)


def test_the_torch_set_holds_numpy() -> None:
    """Without numpy in its lock `import torch` prints "Failed to initialize NumPy" (and `.numpy()` fails)."""
    assert {"torch", "numpy"} <= set(_pins("torch"))
    raw = (ROOT / "lab" / "python-sets.toml").read_text(encoding="utf-8")
    assert '[sets.torch]\nmodules = ["torch"]\ncarries = ["numpy"]' in raw


def test_torch_and_numpy_install_the_torch_set_only(tmp_path: Path) -> None:
    """`import torch, numpy`: the torch lock holds numpy, so the data set is not installed as well."""
    sets = tmp_path / "sets"
    sets.mkdir()
    (sets / "python-sets.toml").write_text(
        '[sets.data]\nmodules = ["pandas", "numpy"]\n[sets.torch]\nmodules = ["torch"]\ncarries = ["numpy"]\n', encoding="utf-8"
    )
    for name in ("data", "torch"):
        (sets / f"{name}.txt").write_text("x==1\n", encoding="utf-8")
    py = tmp_path / "py"
    py.write_text("#!/bin/sh\n", encoding="utf-8")
    py.chmod(0o755)
    p = Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=sets, python=str(py))
    assert p.need_modules(["torch", "numpy"]) is True and p.installed == ["python set torch"]
    assert p.need_modules(["numpy.linalg"]) is False and p.installed == ["python set torch"]  # later pass: carried
    assert p.need_modules(["pandas"]) is True and p.installed == ["python set torch", "python set data"]


def _packages(tmp_path: Path) -> tuple[Packages, Path]:
    sets = tmp_path / "sets"
    sets.mkdir()
    (sets / "python-sets.toml").write_text(
        '[sets.ml]\nmodules = ["sklearn"]\n[sets.torch]\nmodules = ["torch"]\n'
        '[sets.st]\nmodules = ["sentence_transformers"]\ncarries = ["torch", "sklearn"]\n',
        encoding="utf-8",
    )
    for name in ("ml", "torch", "st"):
        (sets / f"{name}.txt").write_text("x==1\n", encoding="utf-8")
    log = tmp_path / "argv"
    py = tmp_path / "py"
    py.write_text(f'#!/bin/sh\necho "$@" >> {log}\n', encoding="utf-8")
    py.chmod(0o755)
    return Packages("http://cache:8080", "amd64", tmp_path / "scratch", sets_dir=sets, python=str(py)), log


def test_a_set_that_carries_torch_installs_alone(tmp_path: Path) -> None:
    """`import sentence_transformers, torch`: one set, not torch twice inside the install time."""
    p, _ = _packages(tmp_path)
    assert p.need_modules(["torch", "sentence_transformers", "sklearn.svm"]) is True
    assert p.installed == ["python set st"]
    assert p.need_modules(["torch"]) is False and p.installed == ["python set st"]  # second pass: already carried


def test_sklearn_and_torch_install_two_sets(tmp_path: Path) -> None:
    p, log = _packages(tmp_path)
    assert p.need_modules(["sklearn", "torch"]) is True
    assert p.installed == ["python set ml", "python set torch"]
    assert log.read_text(encoding="utf-8").count("--index-url http://cache:8080/pypi/simple/") == 2  # one index: the cache's


def _mirrors(tmp_path: Path, pages: dict[str, bytes]) -> tuple[Mirrors, list[str]]:
    calls: list[str] = []
    (tmp_path / "sets").mkdir(parents=True, exist_ok=True)
    (tmp_path / "sets" / "torch.txt").write_text(
        "filelock==4.3.2 \\\n    --hash=sha256:" + "a" * 64 + "\n"
        "torch==2.15.0 ; sys_platform == 'darwin' \\\n    --hash=sha256:" + "b" * 64 + "\n"
        "torch==2.15.0+cpu ; sys_platform != 'darwin' \\\n    --hash=sha256:" + SHA + "\n",
        encoding="utf-8",
    )

    def get(url: str, headers: dict[str, str] | None = None) -> bytes:
        calls.append(url)
        return pages[url]

    return Mirrors(tmp_path / "store", frozenset({"pypi"}), tmp_path / "sets", get=get), calls


def test_cpu_pins_come_from_the_pytorch_cpu_index(tmp_path: Path) -> None:
    href = f"https://download-r2.pytorch.org/whl/cpu/{WHEEL}"
    page = f'<a href="{href}#sha256={SHA}" data-dist-info-metadata="sha256={"c" * 64}">x</a>'.encode()
    m, calls = _mirrors(tmp_path, {"https://download.pytorch.org/whl/cpu/torch/": page, href: b"wheel", f"{href}.metadata": b"Metadata-Version: 2.1\n"})
    assert pytorch_cpu_names(tmp_path / "sets") == {"torch"} and {"torch", "filelock"} <= lock_names(tmp_path / "sets")
    status, body, _, _ = m.serve("/pypi/simple/torch/", "cache")
    assert status == 200 and f'href="/pypi/pytorch/whl/cpu/{WHEEL}#sha256={SHA}"'.encode() in body
    assert calls == ["https://download.pytorch.org/whl/cpu/torch/"]  # not PyPI's page: its Linux torch pulls CUDA
    # The wheel: fetched from the page's URL and refused unless it has the page's sha256 ("wheel" does not).
    status, body, _, _ = m.serve(f"/pypi/pytorch/whl/cpu/{WHEEL}", "cache")
    assert status == 502 and SHA.encode() in body and calls[-1] == href
    status, body, _, _ = m.serve(f"/pypi/pytorch/whl/cpu/{WHEEL}.metadata", "cache")  # PEP 658: pip checks its hash
    assert status == 200 and calls[-1] == f"{href}.metadata"
    # Only packages a lock pins with +cpu, only from the CPU folder.
    assert m.serve("/pypi/pytorch/whl/cpu/numpy-2.5.5-cp314-cp314-manylinux_2_28_x86_64.whl", "cache")[0] == 404
    assert m.serve("/pypi/pytorch/whl/cu130/torch-2.15.0%2Bcu130-cp314-cp314-manylinux_2_28_x86_64.whl", "cache")[0] == 404
    assert m.serve("/pypi/pytorch/whl/cpu/..%2Ftorch-1.whl", "cache")[0] == 404


def test_the_right_wheel_is_kept(tmp_path: Path) -> None:
    data = b"the real wheel"
    sha = hashlib.sha256(data).hexdigest()
    href = f"https://download-r2.pytorch.org/whl/cpu/{WHEEL}"
    page = f'<a href="{href}#sha256={sha}">x</a>'.encode()
    m, calls = _mirrors(tmp_path, {"https://download.pytorch.org/whl/cpu/torch/": page, href: data})
    m.serve("/pypi/simple/torch/", "cache")
    status, body, _, extra = m.serve(f"/pypi/pytorch/whl/cpu/{WHEEL}", "cache")
    assert status == 200 and isinstance(body, Path) and body.read_bytes() == data and extra["X-Cache"] == "download"
    assert m.serve(f"/pypi/pytorch/whl/cpu/{WHEEL}", "cache")[3]["X-Cache"] == "cache" and calls.count(href) == 1
