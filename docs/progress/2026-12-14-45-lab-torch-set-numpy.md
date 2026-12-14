## Lab: numpy in the torch set (D-270, 2026-12-14)

- `import torch` in a lab run printed "Failed to initialize NumPy": the torch set's lock had no numpy, and importing
  numpy as well installed the large `data` set on top of torch inside the 180 s install time.
- `seo-agent/lab/sets/torch/pyproject.toml` now asks for numpy too; `torch.txt` relocked with `compile.sh`'s command
  (numpy 2.5.5 from PyPI, hashed for every platform; torch still 2.15.0+cpu from the PyTorch CPU index, no CUDA).
- `seo-agent/lab/python-sets.toml`: the torch set `carries = ["numpy"]`, so `import torch, numpy` installs the torch set
  only. `import numpy` on its own still installs `data`.
- Tests: `tests/test_lab_ml_sets.py` checks the torch lock pins numpy and that torch + numpy installs one set.
