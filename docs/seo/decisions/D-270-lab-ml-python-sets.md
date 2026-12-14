## D-270 Lab: machine-learning Python sets, torch CPU-only from the PyTorch CPU index (KAN-91, 2026-12-14)

- **Owner decision (KAN-91).** Keep the large machine-learning set; leave scapy and impacket out (no security tools
  set). `seo-agent/lab/python-sets.toml` says so in its header.
- **Sets.** Split by install time, not one `ml` lock: a lab run installs its sets inside the 180 s install time
  (`SEO_LAB_START_TIMEOUT_SECONDS`, unchanged), the sandbox has 0.5 CPU, and pip's time goes on unpacking files (D-258).
  - `ml`: scikit-learn, scipy, numpy (modules `sklearn`, `scipy`). About 6,000 files, 59 MB of wheels, 263 MB installed.
  - `onnx`: onnxruntime, numpy (module `onnxruntime`). About 2,200 files, 42 MB, 147 MB installed.
  - `torch`: torch 2.15.0+cpu (module `torch`). About 20,500 files, 210 MB (amd64) / 171 MB (arm64), 920 MB installed.
  - `sentence-transformers`: its own set with torch (CPU), transformers, scikit-learn and scipy. About 35,500 files,
    300 MB, 1.4 GB installed. New `carries` key: imports of torch, transformers, sklearn, scipy, numpy… in the same
    command install nothing more, so `import sentence_transformers, torch` does not add the torch set as well.
  `import sklearn, torch` installs `ml` and `torch` (two folders on PYTHONPATH). `numpy` still maps to the `data` set.
- **torch CPU-only.** PyPI's Linux x86_64 torch depends on ~3 GB of `nvidia-*` CUDA wheels. The torch inputs are
  `lab/sets/torch/pyproject.toml` and `lab/sets/sentence-transformers/pyproject.toml` (a `.in` file cannot name an
  index per package): torch comes from `https://download.pytorch.org/whl/cpu` as an explicit index, everything else
  from PyPI. `lab/sets/compile.sh` locks them with the same `uv pip compile --universal --generate-hashes --only-binary
  :all:`. The PyTorch CPU index has `+cpu` wheels for Linux amd64 and arm64 (cp312–cp314), all hashed in the locks.
- **Cache.** The PyPI mirror (`app/tool_mirrors.py`) serves a package that a lock pins with a `+cpu` version from the
  PyTorch CPU index: `/pypi/simple/torch/` is that index's page with links pointed at `/pypi/pytorch/whl/cpu/<file>`,
  which fetches from download-r2.pytorch.org and refuses a wheel whose sha256 is not the page's (`.whl.metadata` too,
  PEP 658). Still the `pypi` mirror (no new LAB_TOOL_CACHE_MIRRORS name); the lab runner's pip command is unchanged.
- **Sizes and times.** Measured on a Mac (pip into `--target`, wheels local): ml 4.8 s, onnx 1.9 s, torch 11 s,
  sentence-transformers 22 s; the `data` set took 8 s there and ~70 s of install in a live sandbox, so live is about
  9× slower.
- **Live (2026-12-14, sandbox on x86_64, run time from request to answer, pod start included).**
  `import sklearn, torch` 156 s (cold cache) and 198 s (new lab image pulled first): `1.9.1 2.15.0+cpu`. torch alone
  147 s (the container ran 140 s: install plus import). ml alone 64 s, onnx alone 42 s. sentence-transformers did not
  fit: "installing python set sentence-transformers took longer than 180 s". torch fits with little room; the
  sentence-transformers set needs a longer install time or more CPU for the sandbox (owner numbers, unchanged here).
  torch warns "Failed to initialize NumPy" when numpy is not imported too; `import numpy` installs the `data` set.
- **numpy in the torch set (2026-12-14, progress 2026-12-14-45).** The torch lock now holds numpy 2.5.5 (the `data`
  set's version), so `import torch` gets it without the warning, and the torch set `carries = ["numpy"]`:
  `import torch, numpy` installs the torch set only, not `data` as well. `import numpy` alone still installs `data`.
